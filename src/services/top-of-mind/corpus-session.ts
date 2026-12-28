// SPDX-License-Identifier: Apache-2.0
/**
 * The corpus and its primed Claude sessions (docs/architecture/top-of-mind.md,
 * "Asking"). This service owns the derived corpus file, appends new records
 * to it in the background, and keeps one primed session ("head") per account,
 * config folder, cwd, model, thinking, system text and cache lifetime. Each
 * prompt's question forks from a fresh head (model.ts); prime, extend and the
 * corpus sync never run on the prompt path.
 *
 * - prime: one persisted one-turn query with the whole corpus; its session is the head.
 * - extend: resume the head with forkSession and only the new entries; the new
 *   session becomes the head.
 * - re-prime: when the corpus needs one (corpusNeedsReprime) or a head failed
 *   to resume; the corpus is rebuilt with only its live entries.
 * One job runs at a time per service (single flight). A provider that is held,
 * top of mind turned off, or an empty corpus runs nothing. A key whose turn
 * failed waits before its next one (1 minute, doubling to 1 hour, cleared by a
 * turn that succeeds), so a failing provider is not sent the corpus on every prompt.
 */
import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import {
  corpusNeedsReprime, emptyCorpusState, readCorpusState, rebuildCorpus, renderCorpusEntriesFrom, renderCorpusPrefix, syncCorpusEntries,
  writeCorpusState, type TopOfMindCorpusHead, type TopOfMindCorpusState,
} from './corpus.js';
import { TOP_OF_MIND_PROJECT } from './top-of-mind.js';

/** Everything a head depends on: change any of it and the head no longer matches. */
export interface TopOfMindCorpusSessionKey {
  /** The Claude account profile (observer-account.ts), or '' for the worker's own. */
  profile: string;
  /** The child's CLAUDE_CONFIG_DIR: sessions are stored under it, so prime and fork must share it. */
  configDir: string;
  /** The child's cwd: sessions are stored per cwd. */
  cwd: string;
  model: string;
  thinking: string;
  systemHash: string;
  ttl: '5m' | '1h';
}

/** The wait after a key's first failed turn; each failure in a row doubles it. */
export const TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS = 60_000;
/** The longest wait between failed turns. */
export const TOP_OF_MIND_CORPUS_BACKOFF_MAX_MS = 3_600_000;

export function corpusSessionKeyId(key: TopOfMindCorpusSessionKey): string {
  return createHash('sha256').update(JSON.stringify([
    key.profile, key.configDir, key.cwd, key.model, key.thinking, key.systemHash, key.ttl,
  ])).digest('hex').slice(0, 24);
}

/** One persisted Claude turn: a prime (no resume) or an extend (resume a head, forked). Returns the new session id. */
export type TopOfMindCorpusTurn = (input: { prompt: string; resume?: string }) => Promise<{ sessionId: string; cacheWriteTokens?: number }>;

/** What the prompt path hands the service when it finds no fresh head: how to run turns for that key. */
export interface TopOfMindCorpusLaunch {
  key: TopOfMindCorpusSessionKey;
  runTurn: TopOfMindCorpusTurn;
  /** False while this launch's provider is held (quota or credentials): its head waits. */
  mayRun?: () => boolean;
}

export interface TopOfMindCorpusServiceOptions {
  db: () => Database;
  localDeviceId: () => string;
  path: string;
  /** Top of mind on, and its provider not held: false runs no job. */
  mayRun?: () => boolean;
  /** Debounce after a write before the corpus is synced and heads extended. */
  extendDebounceMs?: number;
  now?: () => number;
  /** Told after each prime, extend or re-prime (telemetry). */
  onJob?: (job: { action: 'prime' | 'extend' | 'reprime' | 'sync'; outcome: 'ok' | 'failed'; durationMs: number; entries: number; tokens: number; cacheWriteTokens?: number }) => void;
}

export class TopOfMindCorpusService {
  private state: TopOfMindCorpusState | null = null;
  private readonly launches = new Map<string, TopOfMindCorpusLaunch>();
  private readonly stale = new Set<string>();
  /** Keys whose last turn failed: how many in a row, and when the next may run. */
  private readonly failures = new Map<string, { count: number; until: number }>();
  private running: Promise<void> | null = null;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: TopOfMindCorpusServiceOptions) {}

  /** The corpus as last synced (read from its file once). The prompt path reads only this. */
  current(): TopOfMindCorpusState {
    if (!this.state) this.state = readCorpusState(this.options.path);
    return this.state;
  }

  /** The corpus prefix and its entry count, as the prompt path sends them. */
  snapshot(): { prefix: string; entryCount: number } {
    const state = this.current();
    return { prefix: renderCorpusPrefix(state), entryCount: state.entries.length };
  }

  /** A head that holds every entry, for this key; null when there is none, it is stale, or it is behind. */
  freshHead(key: TopOfMindCorpusSessionKey): TopOfMindCorpusHead | null {
    const id = corpusSessionKeyId(key);
    const head = this.current().heads[id];
    if (!head || this.stale.has(id) || head.entryCount !== this.current().entries.length) return null;
    return head;
  }

  /** The prompt path found no fresh head: remember how to run turns for this key and schedule a job. */
  requestPrime(launch: TopOfMindCorpusLaunch): void {
    this.launches.set(corpusSessionKeyId(launch.key), launch);
    this.schedule(0);
  }

  /** A fork could not resume the head: drop it and prime again. */
  markStale(key: TopOfMindCorpusSessionKey): void {
    const id = corpusSessionKeyId(key);
    this.stale.add(id);
    this.schedule(0);
  }

  /** A top-of-mind record was written or synced in: sync the corpus and extend heads after a short debounce. */
  noteWrite(): void {
    this.schedule(this.options.extendDebounceMs ?? 5_000);
  }

  /** The highest local id of each store's top-of-mind records (cheap: two MAX(id) reads). */
  private maxIds(): { workState: number; observation: number } {
    const db = this.options.db();
    const workState = (db.prepare(`SELECT MAX(id) AS id FROM work_state_entries WHERE project COLLATE NOCASE = ? AND list_name = 'top-of-mind:items'`)
      .get(TOP_OF_MIND_PROJECT) as { id: number | null }).id ?? 0;
    const observation = (db.prepare(`SELECT MAX(id) AS id FROM observations WHERE project = ? AND type = 'top_of_mind'`)
      .get(TOP_OF_MIND_PROJECT) as { id: number | null }).id ?? 0;
    return { workState, observation };
  }

  /**
   * True when the database holds records the corpus has not read yet, or the
   * corpus has read past what the database holds (a restored or replaced
   * database), which a re-prime fixes.
   */
  hasUnread(): boolean {
    const seen = this.current().seen;
    const max = this.maxIds();
    return max.workState !== seen.workState || max.observation !== seen.observation;
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Run the job now and wait for it (tests, and the first sync at start). */
  async runNow(): Promise<void> {
    if (this.running) {
      this.pending = true;
      await this.running;
      if (!this.pending) return;
    }
    this.pending = false;
    this.running = this.job().finally(() => { this.running = null; });
    await this.running;
    if (this.pending) await this.runNow();
  }

  private schedule(delayMs: number): void {
    if (this.timer) {
      if (delayMs > 0) return;
      clearTimeout(this.timer);
    }
    const timer = setTimeout(() => {
      this.timer = null;
      void this.runNow().catch(error => logger.debug('WORKER', 'top of mind: corpus job failed', {
        error: error instanceof Error ? error.message : String(error),
      }));
    }, delayMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.timer = timer;
  }

  /** One pass: sync the corpus, re-prime when it needs one, then bring every known head up to date. */
  private async job(): Promise<void> {
    const db = this.options.db();
    const deviceId = this.options.localDeviceId();
    // A corpus that read past this database belongs to another one: start over.
    const max = this.maxIds();
    if (max.workState < this.current().seen.workState || max.observation < this.current().seen.observation) this.state = emptyCorpusState();
    const state = this.current();
    const syncStarted = Date.now();
    let changed = syncCorpusEntries(db, state, deviceId);
    let reprime = false;
    if (corpusNeedsReprime(state)) {
      const rebuilt = rebuildCorpus(db, deviceId);
      this.state = rebuilt;
      reprime = true;
      changed = true;
    }
    const corpus = this.current();
    if (changed) {
      writeCorpusState(this.options.path, corpus);
      this.options.onJob?.({ action: 'sync', outcome: 'ok', durationMs: Date.now() - syncStarted, entries: corpus.entries.length, tokens: tokensOf(corpus) });
    }
    if (this.options.mayRun && !this.options.mayRun()) return;
    if (corpus.entries.length === 0) return;
    const now = this.options.now ?? Date.now;
    for (const [id, launch] of this.launches) {
      if (launch.mayRun && !launch.mayRun()) continue;
      const failure = this.failures.get(id);
      if (failure && now() < failure.until) continue;
      const head = corpus.heads[id];
      const fresh = head && !this.stale.has(id) && !reprime;
      if (fresh && head.entryCount === corpus.entries.length) continue;
      const started = Date.now();
      const action: 'prime' | 'extend' | 'reprime' = fresh ? 'extend' : head ? 'reprime' : 'prime';
      try {
        const result = fresh
          ? await launch.runTurn({ prompt: `${renderCorpusEntriesFrom(corpus, head.entryCount)}\n\nReply OK.`, resume: head.sessionId })
          : await launch.runTurn({ prompt: `${renderCorpusPrefix(corpus)}\n\nReply OK.` });
        corpus.heads[id] = { sessionId: result.sessionId, entryCount: corpus.entries.length, primedAt: now() };
        this.stale.delete(id);
        this.failures.delete(id);
        writeCorpusState(this.options.path, corpus);
        this.options.onJob?.({ action, outcome: 'ok', durationMs: Date.now() - started, entries: corpus.entries.length, tokens: tokensOf(corpus), cacheWriteTokens: result.cacheWriteTokens });
      } catch (error) {
        const count = (failure?.count ?? 0) + 1;
        const wait = Math.min(TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS * 2 ** (count - 1), TOP_OF_MIND_CORPUS_BACKOFF_MAX_MS);
        this.failures.set(id, { count, until: now() + wait });
        logger.debug('WORKER', `top of mind: corpus ${action} failed`, { error: error instanceof Error ? error.message : String(error), retryInMs: wait });
        this.options.onJob?.({ action, outcome: 'failed', durationMs: Date.now() - started, entries: corpus.entries.length, tokens: tokensOf(corpus) });
      }
    }
  }
}

const tokensOf = (state: TopOfMindCorpusState): number => state.entries.reduce((sum, entry) => sum + entry.tokens, 0);
