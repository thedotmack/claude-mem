/**
 * Hands GBrain pages to the Claude-Mem worker through the endpoints every
 * other host uses, in sessions of a fixed number of pages:
 *
 *   batch starts → POST /api/sessions/init          (the request the observer reads; mode gbrain)
 *   each page    → POST /api/sessions/observations  (one "tool" event: the page text)
 *   batch ends   → POST /api/sessions/session-end   (no summarize: that would be a paid call per batch)
 *
 * One bounded attempt per call and no retry, outbox or replay
 * (docs/architecture/observer-lifecycle.md). `skipped` is final. Before each
 * page the sink waits while the worker's queue is deep, so the import never
 * fills the observer buffer and nothing it sends sits long enough to expire.
 */
import { createHash } from 'node:crypto';
import { formatPageText } from './page-text.js';
import {
  WorkerBusyError,
  WorkerRefusedError,
  WorkerUnavailableError,
  type GbrainListedPage,
  type GbrainPage,
  type ImportLog,
  type WorkerGet,
  type WorkerPost,
  pageKey,
} from './types.js';

/** Platform source of every import session. Maps to the gbrain mode (session-mode.ts). */
export const PLATFORM_SOURCE = 'gbrain';
export const MODE_ID = 'gbrain';
export const TOOL_NAME = 'GBrainPage';
export const DEFAULT_PROJECT = 'gbrain';
/** Pages per observer session. Far under the 128-message per-session buffer. */
export const PAGES_PER_SESSION = 20;
/** Send the next page only while the worker holds at most this much active work. */
export const MAX_QUEUE_DEPTH = 8;
export const PACING_POLL_MS = 2_000;
/** Past this wait for room, the run stops: the observer is stalled, not busy. */
export const PACING_MAX_WAIT_MS = 10 * 60_000;

export const IMPORT_PROMPT = 'Read these pages from my GBrain and remember the durable knowledge in them: '
  + 'who people are, what companies and projects do, meetings, decisions, ideas and facts. '
  + 'Each page arrives as one GBrainPage event; cite its slug.';

export function shortHash(value: string, length = 16): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

/** Stable per page version: the same page key (source and slug) and revision (or update time) is the same tool use. */
export function toolUseIdFor(key: string, version: string): string {
  return `gbrain-${shortHash(key)}-${shortHash(version)}`;
}

/** Epoch ms of an ISO time. gbrain's `updated_at_iso` has microseconds; keep milliseconds so every runtime parses it. */
function epochOf(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type PageOutcome =
  | { kind: 'queued' }
  | { kind: 'skipped'; reason: string }
  | { kind: 'error'; reason: string };

export interface GbrainWorkerSinkOptions {
  post: WorkerPost;
  get: WorkerGet;
  project: string;
  /** Identifies this run in content session ids (`gbrain-<runId>-<n>`). */
  runId: string;
  log: ImportLog;
  pagesPerSession?: number;
  maxQueueDepth?: number;
  pollMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class GbrainWorkerSink {
  private readonly options: Required<Omit<GbrainWorkerSinkOptions, 'log'>> & { log: ImportLog };
  private sessionNumber = 0;
  private openSession: { contentSessionId: string; pages: number } | null = null;
  private warnedNoDepth = false;
  /** Content session ids this sink opened, in order. */
  readonly sessions: string[] = [];

  constructor(options: GbrainWorkerSinkOptions) {
    this.options = {
      ...options,
      pagesPerSession: options.pagesPerSession ?? PAGES_PER_SESSION,
      maxQueueDepth: options.maxQueueDepth ?? MAX_QUEUE_DEPTH,
      pollMs: options.pollMs ?? PACING_POLL_MS,
      maxWaitMs: options.maxWaitMs ?? PACING_MAX_WAIT_MS,
      sleep: options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
      now: options.now ?? Date.now,
    };
  }

  private async start(): Promise<{ contentSessionId: string; pages: number }> {
    if (this.openSession) return this.openSession;
    this.sessionNumber += 1;
    const contentSessionId = `gbrain-${this.options.runId}-${this.sessionNumber}`;
    let reply: { skipped?: boolean; reason?: string } | null;
    try {
      reply = await this.options.post('/api/sessions/init', {
        contentSessionId,
        project: this.options.project,
        prompt: IMPORT_PROMPT,
        platformSource: PLATFORM_SOURCE,
        projectMode: MODE_ID,
        customTitle: 'GBrain import',
        eventOccurredAtEpochMs: this.options.now(),
      }) as { skipped?: boolean; reason?: string } | null;
    } catch (error) {
      if (error instanceof WorkerUnavailableError) throw error;
      throw new WorkerUnavailableError(`The worker could not start an import session: ${describe(error)}`);
    }
    if (reply?.skipped === true && reply.reason !== 'duplicate') {
      throw new WorkerRefusedError(`The worker turned the import session away (${reply.reason ?? 'skipped'}). Nothing was sent.`);
    }
    this.openSession = { contentSessionId, pages: 0 };
    this.sessions.push(contentSessionId);
    return this.openSession;
  }

  /** Wait while the worker's active work is above the limit. Throws when the worker cannot be read or stays busy. */
  private async waitForRoom(): Promise<void> {
    const started = this.options.now();
    for (;;) {
      let reply: unknown;
      try {
        reply = await this.options.get('/api/processing-status');
      } catch (error) {
        if (error instanceof WorkerUnavailableError) throw error;
        throw new WorkerUnavailableError(`Could not read the worker's queue: ${describe(error)}`);
      }
      const depth = (reply as { queueDepth?: unknown } | null)?.queueDepth;
      if (typeof depth !== 'number' || !Number.isFinite(depth)) {
        if (!this.warnedNoDepth) this.options.log.warn('The worker did not report its queue depth; sending without pacing.');
        this.warnedNoDepth = true;
        return;
      }
      if (depth <= this.options.maxQueueDepth) return;
      if (this.options.now() - started >= this.options.maxWaitMs) {
        throw new WorkerBusyError(`The worker still had ${depth} observations waiting after ${Math.round(this.options.maxWaitMs / 1000)}s. `
          + 'Stopped so nothing waits long enough to expire; run the import again later to continue.');
      }
      await this.options.sleep(this.options.pollMs);
    }
  }

  /**
   * Send one page. `queued` is the only outcome the caller records. Throws
   * (and the run stops) when the worker is unreachable, refuses the session,
   * or stays busy.
   */
  async send(page: GbrainPage, listed: GbrainListedPage): Promise<PageOutcome> {
    const session = await this.start();
    await this.waitForRoom();
    const version = page.revision !== undefined ? `rev:${page.revision}` : `at:${listed.updated}`;
    const occurredAt = epochOf(listed.updatedAtIso ?? listed.updated) ?? epochOf(page.updatedAt);
    let reply: { status?: string; reason?: string } | null;
    session.pages += 1;
    try {
      reply = await this.options.post('/api/sessions/observations', {
        contentSessionId: session.contentSessionId,
        platformSource: PLATFORM_SOURCE,
        tool_name: TOOL_NAME,
        tool_input: {
          slug: page.slug,
          ...(listed.sourceId ? { source_id: listed.sourceId } : {}),
          type: page.type,
          title: page.title,
          updated: listed.updated,
        },
        tool_response: formatPageText(page),
        tool_use_id: toolUseIdFor(pageKey(listed), version),
        ...(occurredAt !== undefined ? { eventOccurredAtEpochMs: occurredAt } : {}),
        enqueuedAtEpochMs: this.options.now(),
      }) as { status?: string; reason?: string } | null;
    } catch (error) {
      if (error instanceof WorkerUnavailableError) throw error;
      // The worker answered with an error for this page. Final for the page; no retry.
      return { kind: 'error', reason: describe(error) };
    } finally {
      if (session.pages >= this.options.pagesPerSession) await this.end();
    }
    if (reply?.status === 'queued') return { kind: 'queued' };
    if (reply?.status === 'skipped') return { kind: 'skipped', reason: reply.reason ?? 'skipped' };
    return { kind: 'error', reason: 'unexpected reply from the worker' };
  }

  /** Close the open session, if any. A failure is logged; nothing is retried. */
  async end(): Promise<void> {
    const session = this.openSession;
    this.openSession = null;
    if (!session) return;
    try {
      await this.options.post('/api/sessions/session-end', {
        contentSessionId: session.contentSessionId,
        platformSource: PLATFORM_SOURCE,
        reason: 'import_batch_done',
      });
    } catch (error) {
      this.options.log.warn(`Could not close import session ${session.contentSessionId}: ${describe(error)}`);
    }
  }
}
