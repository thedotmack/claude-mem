import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ParsedObservation } from '../../sdk/parser.js';
import { isTranscriptArchiveEnabled } from '../../shared/archived-turn.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { loadDocument } from '../../shared/settings-document.js';
import { isObserverQuotaCooldownActive, isObserverUnhealthy, readObserverHealth } from '../../shared/observer-health.js';
import { logger } from '../../utils/logger.js';
import { ModeManager } from '../domain/ModeManager.js';
import type { ModeConfig } from '../domain/types.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { HARD_CAP_RECOVERY_MAX_PAID_SENDS } from '../sqlite/observer-coverage.js';
import {
  isConversationObservationRunning, shouldObserveConversation, type ConversationObserverCall,
} from '../worker/conversation-observation.js';
import { candidates, lastPrompt, readCandidate } from './titans-source.js';
import { parseTitansReply, titansPrompts } from './titans-inference.js';

/**
 * Applying sends each window to the person's own Claude-Mem observer, the same
 * one-request path live TITANS uses. Only a person running the command applies.
 * maxPaidSends is an optional per-run limit someone can pass from the CLI;
 * without it a run covers all history.
 */
export const backfillOptions = z.object({
  apply: z.boolean(),
  maxPaidSends: z.number().int().positive().max(HARD_CAP_RECOVERY_MAX_PAID_SENDS).optional(),
  limit: z.number().int().positive().optional(),
}).strict().refine(o => o.apply || (!o.maxPaidSends && !o.limit));
type Options = z.infer<typeof backfillOptions>;

interface Dependencies {
  store: SessionStore;
  active: (id: number) => boolean;
  workspaceAccount?: () => string | undefined;
  shutdown: () => boolean;
  configured: () => ConversationObserverCall | null;
  settings?: () => SettingsDefaults;
  mode?: () => ModeConfig;
  health?: typeof readObserverHealth;
  home?: string;
  /** Where the automatic pass shows its count. Defaults to the worker log. */
  notify?: (message: string) => void;
}

/** What the automatic pass shows: how many past turns wait and the command that observes them. */
export const TITANS_BACKFILL_COMMAND = 'npx claude-mem observer backfill-titans --apply';
export function titansHistoryNotice(turns: number, requests: number): string {
  return `TITANS history: ${turns} past ${turns === 1 ? 'turn is' : 'turns are'} not observed yet `
    + `(about ${requests} observer ${requests === 1 ? 'request' : 'requests'}). Nothing was sent. `
    + `To observe them on your Claude-Mem observer, run: ${TITANS_BACKFILL_COMMAND} `
    + '(add --max-paid-sends N to cap the requests).';
}

function settings() {
  if (loadDocument(USER_SETTINGS_PATH).error) throw new Error('Unreadable settings');
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
}

export function titansBackfillEnabled(s: SettingsDefaults) {
  return s.CLAUDE_MEM_RUNTIME === 'worker' && !s.CLAUDE_MEM_WORKER_URL.trim()
    && shouldObserveConversation(s) && isTranscriptArchiveEnabled(s);
}

function counts() {
  return { scanned: 0, existing: 0, eligible: 0, native: 0, windows: 0, calls: 0, completed: 0,
    stored: 0, nothingNoted: 0, failed: 0, changed: 0, busy: 0, limited: false, stopped: false };
}
type Counts = ReturnType<typeof counts>;

/**
 * Historical TITANS is stateless across turns. A reconstruction boundary is
 * one exact exchange, including every window. Only terminal results survive.
 *
 * A run someone starts with --apply sends every window to their own Claude-Mem
 * observer (the provider and model in settings) through the same one-request
 * path live TITANS uses: one paid send per request, no retry. Ollama answers
 * only when someone chose it as their observer. The observer's off switch, an
 * unhealthy observer and a quota cooldown stop a run before the first request
 * and between requests.
 *
 * The automatic pass never sends anything. Saved source data must not trigger
 * automatic paid backfill, and nothing resumes paused work later
 * (docs/architecture/observer-lifecycle.md, AGENTS.md). It counts the waiting
 * turns once and shows that count with the command to run them.
 */
export class TitansBackfill {
  private running = false;
  private attempted = false;
  private through = 0;
  constructor(private readonly deps: Dependencies) {}

  /** After Layer 3 initialization, freeze the upgrade boundary with one indexed
   * lookup. Never let a restart turn failed live sends into new history. */
  prepare(): void {
    const { db } = this.deps.store;
    db.transaction(() => {
      db.run(`CREATE TABLE IF NOT EXISTS titans_history (
        id INTEGER PRIMARY KEY CHECK(id=1), through_prompt INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0
      )`);
      db.run('INSERT OR IGNORE INTO titans_history(id,through_prompt) SELECT 1,coalesce(max(id),0) FROM user_prompts');
      this.through = db.query<{ n: number }, []>('SELECT through_prompt AS n FROM titans_history WHERE finished=0').get()?.n ?? 0;
    }).immediate();
  }

  /** Session completion is when the worker counts the fixed upgrade snapshot,
   * once. It only previews: no observer is selected and no request is sent.
   * The live request never waits for the scan. */
  onSessionCompleted(): void {
    if (!this.through || this.attempted || this.running || this.deps.shutdown()) return;
    this.attempted = true;
    setImmediate(() => {
      if (this.deps.shutdown() || this.running) return;
      void this.execute({ apply: false }, this.through, this.deps.shutdown, true).then(result => {
        // An interrupted count is shown at a later worker start. Counting sends nothing.
        if (result.stopped || this.deps.shutdown()) return;
        // A busy session's turns are not counted yet. Count again at a later session end, so the
        // one notice covers them. This is only a count: it never sends.
        if (result.busy) { this.attempted = false; return; }
        this.deps.store.db.run('UPDATE titans_history SET finished=1 WHERE id=1');
        this.through = 0;
        if (!result.eligible) return;
        const notify = this.deps.notify ?? ((message: string) => logger.info('WORKER', message));
        notify(titansHistoryNotice(result.eligible, result.windows));
      }).catch(() => {
        logger.debug('WORKER', 'TITANS history not counted. Check capture and archive settings.');
      });
    });
  }

  async run(options: Options, cancel: () => boolean, progress?: (counts: Counts) => void) {
    const input = backfillOptions.parse(options);
    return this.execute(input, lastPrompt(this.deps.store), () => this.deps.shutdown() || cancel(), false, progress);
  }

  private async execute(options: Options, through: number, stop: () => boolean, automatic: boolean, progress?: (counts: Counts) => void) {
    if (this.running) throw new Error('TITANS history is already running');
    this.running = true;
    try {
      return await this.scan(options, through, stop, automatic, progress);
    } finally {
      this.running = false;
    }
  }

  private async scan(options: Options, through: number, stop: () => boolean, automatic: boolean, progress?: (counts: Counts) => void) {
    const { store, active, settings: read = settings } = this.deps;
    const result = counts();
    const initial = read();
    if (!titansBackfillEnabled(initial)) throw new Error('TITANS capture or archive disabled');
    const excluded = initial.CLAUDE_MEM_EXCLUDED_PROJECTS;
    const account = this.deps.workspaceAccount?.();
    const allowed = () => {
      if (stop()) return false;
      const s = read();
      return titansBackfillEnabled(s) && s.CLAUDE_MEM_EXCLUDED_PROJECTS === excluded
        && this.deps.workspaceAccount?.() === account;
    };
    const mode = this.deps.mode?.() ?? ModeManager.getInstance().getActiveMode();
    // Applying always uses the person's own observer. A preview never selects one.
    const configured = options.apply ? this.deps.configured() : null;
    if (options.apply && !configured) throw new Error('Configured observer unavailable');
    const paused = () => {
      const state = (this.deps.health ?? readObserverHealth)();
      return isObserverUnhealthy(state) || isObserverQuotaCooldownActive(state);
    };
    // Checked before the scan too, so a paused run costs no archive reads.
    if (!allowed() || (configured && paused())) return { ...result, stopped: true };

    // Avoid inflating megabytes of archive data before every window.
    // data_version sees other writers, total_changes sees this connection.
    const revision = () => store.db.query<{ v: string }, []>(
      "SELECT total_changes() || '/' || data_version AS v FROM pragma_data_version").get()!.v;
    turns: for await (const candidate of candidates(store, through, excluded, stop, this.deps.home)) {
      if (stop() || (result.scanned % 128 === 0 && !allowed())) { result.stopped = true; break; }
      if (!candidate.native) result.scanned++;
      const sourceRevision = options.apply ? revision() : null;
      let turn;
      try { turn = readCandidate(store, candidate, excluded, account, automatic); }
      catch { result.failed++; continue; } // One damaged gzip member does not invalidate other sessions.
      if (turn === 'existing') {
        if (!candidate.native) result.existing++;
        continue;
      }
      if (!turn) continue;
      const { sessionDbId, contentSessionId, project, platformSource, promptNumber, digest, key } = turn;
      const busy = () => active(sessionDbId) || isConversationObservationRunning(sessionDbId);
      if (busy()) { result.busy++; continue; }
      result.eligible++;
      if (candidate.native) result.native++;
      let windows = 0;
      for (const _ of titansPrompts(turn.exchange, mode)) windows++;
      result.windows += windows;
      if (!options.apply) continue;
      if (options.maxPaidSends && result.calls + windows > options.maxPaidSends) {
        result.limited = true;
        // Another turn may still fit the remaining budget.
        if (result.calls === options.maxPaidSends) break;
        continue;
      }
      const current = (commit = false) => {
        if ((commit && !allowed()) || busy()) return false;
        if (!commit && sourceRevision === revision()) return candidate.native?.valid() ?? true;
        const now = readCandidate(store, candidate, excluded, account, automatic);
        return !!now && now !== 'existing' && now.digest === digest;
      };
      const observations: ParsedObservation[] = [];
      let generatedBy: string | undefined;
      for (const prompt of titansPrompts(turn.exchange, mode)) {
        if (!allowed()) { result.stopped = true; break turns; }
        if (!current()) { result.changed++; continue turns; }
        if (paused()) { result.stopped = true; break turns; }
        result.calls++;
        progress?.(result);
        const reply = await configured!({ sessionDbId, contentSessionId, project, platformSource, promptNumber, prompt });
        generatedBy = reply.model;
        const parsed = parseTitansReply(reply.text);
        if (!parsed) { result.failed++; continue turns; }
        observations.push(...parsed);
      }

      // A competing save, edit, opt-out or deletion during inference wins.
      // The outer transaction owns both the ordinary memories and their receipt.
      const ids = store.db.transaction(() => {
        if (!current(true)) return null;
        let inserted: number[] = [];
        if (observations.length) {
          const memoryId = turn.memoryId ?? store.ensureMemorySessionIdRegistered(sessionDbId, randomUUID());
          inserted = store.storeObservations(memoryId, project,
            observations.map(({ attachments: _, ...o }) => ({ ...o, metadata: JSON.stringify({ sourceFingerprint: key }) })),
            null, promptNumber, 0, turn.at, generatedBy, { skipTitleDedup: true, sourceEventKey: key }).insertedObservationIds;
        }
        store.db.query('INSERT INTO history_replay_receipts(source_key,source_digest,observation_ids) VALUES (?,?,?)')
          .run(key, digest, JSON.stringify(inserted));
        return inserted;
      }).immediate();
      if (!ids) { result.changed++; continue; }
      store.notifySearchDocumentsSaved(ids);
      result.stored += ids.length;
      result.completed++;
      if (!observations.length) result.nothingNoted++;
      if (options.limit && result.completed >= options.limit) { result.limited = true; break; }
    }
    result.stopped ||= stop();
    return result;
  }
}
