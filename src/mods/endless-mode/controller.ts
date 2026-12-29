/**
 * Endless Mode for Claude Code, with nothing between Claude Code and its
 * provider: after Claude ends a turn, the tool work that claude-mem has already
 * written an observation for leaves the conversation, and the observations'
 * timeline rows stand in its place (fold.ts has the rules).
 *
 * It uses Claude Code's own compaction. The mod runs `/compact`, then answers
 * that compaction itself with the folded conversation, so no summarizer runs
 * and no model is called (register.ts).
 *
 * An observation takes a few seconds to land, so the fold is tried a few times
 * after a turn. A conversation is folded at most once per turn: each fold
 * changes the bytes after the folded work, which the provider then reads again.
 */
import { foldConversation, holdsMediaBesideToolResults, textsLost, toolUseIdsSent, type Fold, type ObservationRow } from './fold.js';
import type { ApiMessage, HttpAnswer, SessionMessage } from './mod-api.js';
import type { LocalWorker } from './settings.js';

/** When a fold is tried after a turn ends. The last try folds what is covered by then; the ones before it wait for all of it. */
export const FOLD_TRIES_AFTER_MS = [3_000, 10_000, 30_000, 60_000] as const;

/** The worker takes at most this many ids per lookup (MAX_TOOL_USE_IDS_PER_LOOKUP in WireRoutes.ts). */
const TOOL_USE_IDS_PER_LOOKUP = 500;

/** Claude Code raises a compaction's SessionStart as it lands; one later than this belongs to another compaction. */
const SESSION_START_AFTER_FOLD_MS = 5_000;

/** What the controller needs from Claude Code. */
export interface EndlessModeHost {
  /** Where to ask for observations, or null while Endless Mode is off. */
  worker(): Promise<LocalWorker | null>;
  isInteractive(): Promise<boolean>;
  sessionId(): Promise<string>;
  messages(): Promise<readonly SessionMessage[]>;
  apiMessages(): Promise<readonly ApiMessage[]>;
  /** Whether nothing runs and nothing waits on the person right now. */
  isIdle(): Promise<boolean>;
  /** Runs the compaction that this mod answers itself; resolves when it is done. */
  compact(): Promise<void>;
  append(text: string): Promise<void>;
  /** POST /api/wire/tool-observations on the worker. */
  lookUpObservations(worker: LocalWorker, body: string): Promise<HttpAnswer>;
  after(ms: number, task: () => Promise<void>): void;
  debug(text: string): void;
  /** A line in the transcript, for the person. */
  warn(text: string): void;
}

interface ToolObservationsAnswer {
  captured?: unknown[];
  observations?: Array<{ toolUseId?: unknown; observationId?: unknown; row?: unknown }>;
}

/** What ends a try at folding. */
type FoldTry = 'finished' | 'try-again';

/** What the worker knows of the conversation's calls. */
interface CallsLookedUp {
  rows: Map<string, ObservationRow[]>;
  /** The calls looked up, without the ones made before this session. */
  foldable: Set<string>;
}

/** The compaction this mod asks for and answers. */
interface OwnFold extends CallsLookedUp {
  /** What this mod's hook made of it; null until the hook hears it. */
  answer: 'folded' | 'left-as-it-is' | null;
  /** The conversation as it stood when the hook answered: a turn can run between the asking and that. */
  sent: readonly ApiMessage[];
  listed: readonly SessionMessage[];
}

export class EndlessModeController {
  /** Counts finished turns: a try scheduled for an earlier one does nothing. */
  private turnsFinished = 0;
  /** The compaction this mod is asking for right now; null outside of it. */
  private ownFold: OwnFold | null = null;
  /** Whether this mod's own fold just landed and its SessionStart is still to come. */
  private doesOwnFoldAwaitSessionStart = false;
  /**
   * Whether Claude Code has passed a SessionStart through this plugin's hooks
   * module. Where an organization's security default skips the module's hooks,
   * the compaction this mod asks for would go to Claude Code's own summarizer,
   * so nothing is folded until a SessionStart shows the hooks are heard.
   */
  private areHooksHeard = false;
  /** Set when a compaction this mod asked for went past its hook: it asks for no other. */
  private isStopped = false;
  /** A fork starts with its parent's calls, captured under the parent's session: they stay as they are. */
  private callsBeforeSession: { sessionId: string; toolUseIds: ReadonlySet<string> } | null = null;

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
    return this.ownFold !== null;
  }

  async onTurnFinished(host: EndlessModeHost, isAnswered: boolean): Promise<void> {
    this.turnsFinished += 1;
    this.doesOwnFoldAwaitSessionStart = false;
    if (!isAnswered || this.isStopped || !this.areHooksHeard || !(await host.worker()) || !(await host.isInteractive())) return;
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
    const sent = await host.apiMessages();
    const toolUseIds = toolUseIdsSent(sent);
    if (toolUseIds.length === 0) return 'finished';

    const calls = await this.lookUpCalls(host, worker, toolUseIds);
    const listed = await host.messages();
    const fold = foldConversation(listed, calls.rows, calls.foldable);
    if (!fold || (!fold.isComplete && !isLastTry)) return 'try-again';

    if (holdsMediaBesideToolResults(sent, listed)) {
      host.debug('claude-mem Endless Mode leaves this conversation as it is: it holds a picture or file sent while Claude worked');
      return 'finished';
    }
    // Claude Code would keep the command waiting behind a running turn or an open dialog, in the person's sight.
    if (!(await host.isIdle())) return 'try-again';
    // A turn may have ended while the worker answered: its own tries take it from here.
    if (turn !== this.turnsFinished) return 'finished';
    if (this.ownFold) return 'try-again';
    const ownFold: OwnFold = { ...calls, answer: null, sent, listed };
    this.ownFold = ownFold;
    try {
      await host.compact();
    } finally {
      this.ownFold = null;
      host.after(SESSION_START_AFTER_FOLD_MS, async () => {
        if (turn === this.turnsFinished) this.doesOwnFoldAwaitSessionStart = false;
      });
    }
    if (ownFold.answer === 'left-as-it-is') return 'finished';
    const after = await host.apiMessages();
    if (ownFold.answer === null) {
      this.isStopped = true;
      const callsAfter = new Set(toolUseIdsSent(after));
      host.warn(`claude-mem Endless Mode is off until Claude Code restarts: another plugin or your organization's settings keep it from folding. ${
        toolUseIds.every(toolUseId => callsAfter.has(toolUseId)) ? 'Your conversation is as it was.' : 'Claude Code compacted this conversation itself.'}`);
      return 'finished';
    }
    for (const text of textsLost(ownFold.sent, after, ownFold.listed)) await host.append(text);
    host.debug(`claude-mem Endless Mode folded ${fold.foldedCalls} tool calls into ${fold.rows} timeline rows`);
    return 'finished';
  }

  /**
   * The folded conversation for this mod's own compaction, or null when it stays
   * as it is. `listed` is what Claude Code compacts, `sent` what the model reads.
   */
  answerOwnCompaction(listed: readonly SessionMessage[], sent: readonly ApiMessage[]): Fold | null {
    if (!this.ownFold) return null;
    const fold = holdsMediaBesideToolResults(sent, listed) ? null : foldConversation(listed, this.ownFold.rows, this.ownFold.foldable);
    Object.assign(this.ownFold, { answer: fold ? 'folded' : 'left-as-it-is', sent, listed } satisfies Partial<OwnFold>);
    this.doesOwnFoldAwaitSessionStart = fold !== null;
    return fold;
  }

  /** This mod's hook failed on its own compaction, which then ends with the conversation as it is. */
  leaveOwnCompaction(): void {
    if (this.ownFold) this.ownFold.answer = 'left-as-it-is';
  }

  private async lookUpCalls(host: EndlessModeHost, worker: LocalWorker, toolUseIds: readonly string[]): Promise<CallsLookedUp> {
    const contentSessionId = await host.sessionId();
    const rows = new Map<string, ObservationRow[]>();
    const captured = new Set<unknown>();
    for (let start = 0; start < toolUseIds.length; start += TOOL_USE_IDS_PER_LOOKUP) {
      const answer = await host.lookUpObservations(worker, JSON.stringify({
        platformSource: 'claude',
        contentSessionId,
        toolUseIds: toolUseIds.slice(start, start + TOOL_USE_IDS_PER_LOOKUP),
      }));
      if (!answer.ok) throw new Error(`claude-mem's worker answered the observation lookup with HTTP ${answer.status}`);
      const body = JSON.parse(answer.text) as ToolObservationsAnswer;
      for (const toolUseId of body.captured ?? []) captured.add(toolUseId);
      for (const { toolUseId, observationId, row } of body.observations ?? []) {
        if (typeof toolUseId !== 'string' || typeof observationId !== 'number' || typeof row !== 'string' || row === '') continue;
        rows.set(toolUseId, [...(rows.get(toolUseId) ?? []), { observationId, row }]);
      }
    }
    const firstCaptured = toolUseIds.findIndex(toolUseId => captured.has(toolUseId));
    if (this.callsBeforeSession?.sessionId !== contentSessionId && firstCaptured !== -1) {
      this.callsBeforeSession = { sessionId: contentSessionId, toolUseIds: new Set(toolUseIds.slice(0, firstCaptured)) };
    }
    const callsBefore = this.callsBeforeSession?.sessionId === contentSessionId ? this.callsBeforeSession.toolUseIds : new Set<string>();
    return { rows, foldable: new Set(toolUseIds.filter(toolUseId => !callsBefore.has(toolUseId))) };
  }
}
