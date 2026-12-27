/**
 * Endless Mode for Claude Code, with nothing between Claude Code and its
 * provider: after Claude ends a turn, the tool work that claude-mem has already
 * written an observation for leaves the conversation, and the observations'
 * timeline rows stand in its place (fold.ts has the rules).
 *
 * It uses Claude Code's own compaction. The mod asks for one, then answers it
 * itself with the folded conversation, so no summarizer runs and no model is
 * called (register.ts).
 *
 * An observation takes a few seconds to land, so the fold is tried a few times
 * after a turn. A conversation is folded at most once per turn: each fold
 * changes the bytes after the folded work, which the provider then reads again.
 */
import { foldConversation, textsLost, toolUseIdsOf, type Fold, type ObservationRow } from './fold.js';
import type { ApiMessage, CompactResult, HttpAnswer, SessionMessage } from './mod-api.js';
import type { LocalWorker } from './settings.js';

/** When a fold is tried after a turn ends. The last try folds what is covered by then; the ones before it wait for all of it. */
export const FOLD_TRIES_AFTER_MS = [3_000, 10_000, 30_000, 60_000] as const;

/** The worker takes at most this many ids per lookup (MAX_TOOL_USE_IDS_PER_LOOKUP in WireRoutes.ts). */
const TOOL_USE_IDS_PER_LOOKUP = 500;

/** What the controller needs from Claude Code. */
export interface EndlessModeHost {
  /** Where to ask for observations, or null while Endless Mode is off. */
  worker(): Promise<LocalWorker | null>;
  isInteractive(): Promise<boolean>;
  sessionId(): Promise<string>;
  messages(): Promise<readonly SessionMessage[]>;
  apiMessages(): Promise<readonly ApiMessage[]>;
  compact(): Promise<CompactResult>;
  append(text: string): Promise<void>;
  /** POST /api/wire/tool-observations on the worker. */
  lookUpObservations(worker: LocalWorker, body: string): Promise<HttpAnswer>;
  after(ms: number, task: () => Promise<void>): void;
  debug(text: string): void;
}

interface ToolObservationsAnswer {
  observations?: Array<{ toolUseId?: unknown; observationId?: unknown; row?: unknown }>;
}

/** What ends a try at folding. */
type FoldTry = 'finished' | 'try-again';

export class EndlessModeController {
  /** Counts finished turns: a try scheduled for an earlier one does nothing. */
  private turnsFinished = 0;
  /** The rows of the compaction this mod is asking for right now; null outside of it. */
  private rowsOfOwnFold: ReadonlyMap<string, readonly ObservationRow[]> | null = null;
  /**
   * Whether Claude Code has passed a SessionStart through this plugin's hooks
   * module. Where an organization's security default skips the module's hooks,
   * the compaction this mod asks for could go to Claude Code's own summarizer,
   * so nothing is folded until a SessionStart shows the hooks are heard.
   */
  private areHooksHeard = false;

  /** Whether the latest compaction was this mod's own and Claude Code has not raised its SessionStart yet. */
  private doesOwnFoldAwaitSessionStart = false;

  /**
   * A SessionStart of `source`. True when it is the one Claude Code raises
   * after this mod's own fold: the plugins' SessionStart hooks, which put
   * their context back after a compaction, then have nothing to put back.
   */
  onSessionStart(source: string): boolean {
    this.areHooksHeard = true;
    const isOwnFolds = source === 'compact' && this.doesOwnFoldAwaitSessionStart;
    this.doesOwnFoldAwaitSessionStart = false;
    return isOwnFolds;
  }

  /** True while the compaction under way is this mod's own. */
  get isFolding(): boolean {
    return this.rowsOfOwnFold !== null;
  }

  async onTurnAnswered(host: EndlessModeHost): Promise<void> {
    this.turnsFinished += 1;
    if (!this.areHooksHeard || !(await host.worker()) || !(await host.isInteractive())) return;
    this.scheduleTry(host, this.turnsFinished, 0);
  }

  private scheduleTry(host: EndlessModeHost, turn: number, tryIndex: number): void {
    const waited = tryIndex === 0 ? 0 : FOLD_TRIES_AFTER_MS[tryIndex - 1];
    host.after(FOLD_TRIES_AFTER_MS[tryIndex] - waited, async () => {
      if (turn !== this.turnsFinished) return;
      const isLastTry = tryIndex === FOLD_TRIES_AFTER_MS.length - 1;
      let outcome: FoldTry = 'try-again';
      try {
        outcome = await this.tryToFold(host, turn, isLastTry);
      } catch (error) {
        // A turn is running again, the worker is down, another plugin refused a call: the conversation stands as it is.
        host.debug(`claude-mem Endless Mode could not fold this time: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (outcome === 'try-again' && !isLastTry && turn === this.turnsFinished) this.scheduleTry(host, turn, tryIndex + 1);
    });
  }

  private async tryToFold(host: EndlessModeHost, turn: number, isLastTry: boolean): Promise<FoldTry> {
    const worker = await host.worker();
    if (!worker) return 'finished';
    const messages = await host.messages();
    const toolUseIds = toolUseIdsOf(messages);
    if (toolUseIds.length === 0) return 'finished';

    const rows = await this.observationRows(host, worker, toolUseIds);
    const fold = foldConversation(messages, rows);
    if (!fold || (!fold.isComplete && !isLastTry)) return 'try-again';

    const before = await host.apiMessages();
    // A turn may have ended while the worker answered: its own tries take it from here.
    if (turn !== this.turnsFinished) return 'finished';
    this.rowsOfOwnFold = rows;
    let result: CompactResult;
    try {
      result = await host.compact();
    } finally {
      this.rowsOfOwnFold = null;
    }
    if (result.skip !== undefined) {
      host.debug(`claude-mem Endless Mode did not fold: ${result.skip}`);
      return 'finished';
    }
    for (const text of textsLost(before, await host.apiMessages())) await host.append(text);
    host.debug(`claude-mem Endless Mode folded ${fold.foldedCalls} tool calls into ${fold.rows} timeline rows`);
    return 'finished';
  }

  /** The folded conversation for this mod's own compaction, or null when there is nothing to fold in it. */
  answerOwnCompaction(messages: readonly SessionMessage[]): Fold | null {
    const fold = this.rowsOfOwnFold ? foldConversation(messages, this.rowsOfOwnFold) : null;
    this.doesOwnFoldAwaitSessionStart = fold !== null;
    return fold;
  }

  /** Someone else compacts the conversation: the SessionStart after it is theirs. */
  onOtherCompaction(): void {
    this.doesOwnFoldAwaitSessionStart = false;
  }

  private async observationRows(
    host: EndlessModeHost,
    worker: LocalWorker,
    toolUseIds: readonly string[],
  ): Promise<Map<string, ObservationRow[]>> {
    const contentSessionId = await host.sessionId();
    const rows = new Map<string, ObservationRow[]>();
    for (let start = 0; start < toolUseIds.length; start += TOOL_USE_IDS_PER_LOOKUP) {
      const answer = await host.lookUpObservations(worker, JSON.stringify({
        platformSource: 'claude',
        contentSessionId,
        toolUseIds: toolUseIds.slice(start, start + TOOL_USE_IDS_PER_LOOKUP),
      }));
      if (!answer.ok) throw new Error(`claude-mem's worker answered the observation lookup with HTTP ${answer.status}`);
      for (const { toolUseId, observationId, row } of (JSON.parse(answer.text) as ToolObservationsAnswer).observations ?? []) {
        if (typeof toolUseId !== 'string' || typeof observationId !== 'number' || typeof row !== 'string' || row === '') continue;
        rows.set(toolUseId, [...(rows.get(toolUseId) ?? []), { observationId, row }]);
      }
    }
    return rows;
  }
}
