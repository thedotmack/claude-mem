import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { ContextReadMethods, ContextReadReply, ContextReadRequest, ContextReadResult, ContextRenderRequest } from './ContextReadProtocol.js';
import type { WorkStateEntry } from '../sqlite/work-state.js';
import type { ObservationSearchResult, SearchOptions, SessionSummarySearchResult, UserPromptSearchResult } from '../sqlite/types.js';
import type { KeywordSearchResult } from '../sqlite/SessionSearch.js';
import { CONTEXT_PLACEHOLDER_NONCE } from '../../shared/context-cache.js';

const MAX_PENDING_READS = 64;

// Give injections one normal cache debounce interval per read, even when they keep arriving.
const MAX_REFRESH_WAIT_MS = 2_000;
const refresh = new AsyncLocalStorage<AbortSignal>();

export function runContextRefresh(signal: AbortSignal, render: () => Promise<void>): Promise<void> {
  return refresh.run(signal, render);
}

/**
 * A read with no reply by this deadline is a hung context reader (#5374).
 * The number is a margin over a measurement, not a provider limit: the slowest
 * read measured on a large database is a cold timeline query at 42 s (#4938).
 * The reader answers one message at a time and this clock starts when a read
 * is queued, so 120 s covers this read plus one as slow ahead of it, with margin.
 * SQLite's busy wait (SQLITE_BUSY_TIMEOUT_MS, 5 s) fits well inside it.
 */
export const CONTEXT_READ_REQUEST_TIMEOUT_MS = 120_000;

/**
 * close() and hung-reader retirement stop waiting for terminate() after this.
 * A healthy reader closed in 15 ms at most (measured: 20 open-read-close cycles
 * on Bun 1.4.4), while one stuck in native SQLite code may never finish (#5374).
 * Shutdown runs this before closing the database, all inside the 10 s base
 * WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS, so a stuck reader takes at most a
 * fifth of that deadline.
 */
export const CONTEXT_READ_TERMINATE_TIMEOUT_MS = 2_000;

/**
 * Timed-out reads of one method that may still be running before that method is
 * refused (#7399). terminate() does not stop a SQLite statement: the thread
 * holds a core until the statement ends. One stuck read gets another try on a
 * new reader, so a single hang never turns a method off. When that one gets
 * stuck too, the method itself is slow, and another thread would only slow it
 * further. Other methods keep their reader, so slow searches never cost a
 * session its context.
 */
const MAX_STUCK_READS_PER_METHOD = 2;

export type ContextReadMethod = keyof ContextReadMethods;

/**
 * The reader retired after a read ran past the deadline. Every read pending on
 * that reader gets this error, and it names the read that timed out: the
 * oldest one, which the reader was running because it answers in order.
 * The message carries that read's method and its queued/running split (#7399),
 * so the log line alone tells a slow statement from time spent in the queue.
 */
export class ContextReadTimeoutError extends Error {
  constructor(
    timeoutMs: number,
    readonly method: ContextReadMethod,
    /** Time that read waited behind earlier reads before the reader started it. */
    readonly queuedMs: number,
    readonly runningMs: number,
  ) {
    super(`Context reader timed out after ${timeoutMs}ms (method=${method}, queued=${queuedMs}ms, running=${runningMs}ms)`);
    this.name = 'ContextReadTimeoutError';
  }
}

/** Refused at once: earlier reads of this method timed out and are still running. */
export class ContextReadPausedError extends Error {
  constructor(readonly method: ContextReadMethod) {
    super(`Context ${method} reads are paused: ${MAX_STUCK_READS_PER_METHOD} timed-out ones are still running. They resume when one finishes, or after "npx claude-mem restart"`);
    this.name = 'ContextReadPausedError';
  }
}

/**
 * Log fields for a read that ran past the deadline or was refused behind ones
 * that did, else null. Both are expected on a slow store, so callers log them as
 * a warning and leave error tracking to real failures.
 */
export function slowContextReadFields(error: unknown): Record<string, unknown> | null {
  if (error instanceof ContextReadTimeoutError) {
    return { method: error.method, queuedMs: error.queuedMs, runningMs: error.runningMs };
  }
  return error instanceof ContextReadPausedError ? { method: error.method, paused: true } : null;
}

type PendingRead = {
  method: ContextReadMethod;
  queuedAt: number;
  /** Set when every earlier read has replied, so the reader runs this one. */
  startedAt?: number;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

interface ContextReadWorkerHandle {
  postMessage(message: ContextReadRequest): void;
  on(event: 'message', listener: (reply: ContextReadReply) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'exit', listener: (code: number) => void): void;
  ref(): void;
  unref(): void;
  terminate(): Promise<number>;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const unref = (timer as { unref?: () => void }).unref;
  if (typeof unref === 'function') unref.call(timer);
}

export class ContextReadWorkerClient {
  private worker: ContextReadWorkerHandle | null = null;
  private readonly injections = new Set<() => void>();
  private readonly waitingRefreshes = new Set<() => void>();
  private readonly pending = new Map<number, PendingRead>();
  /** Timed-out readers whose terminate() has not settled, so their thread still runs, and the read each is stuck in. */
  private readonly stuckReaders = new Map<ContextReadWorkerHandle, ContextReadMethod>();
  private nextId = 0;
  private closed = false;
  private timeoutListener: ((error: ContextReadTimeoutError) => void) | null = null;
  private readonly requestTimeoutMs: number;
  private readonly terminateTimeoutMs: number;
  private readonly openWorker: () => ContextReadWorkerHandle;

  constructor(options: {
    requestTimeoutMs?: number;
    terminateTimeoutMs?: number;
    createWorker?: () => ContextReadWorkerHandle;
  } = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? CONTEXT_READ_REQUEST_TIMEOUT_MS;
    this.terminateTimeoutMs = options.terminateTimeoutMs ?? CONTEXT_READ_TERMINATE_TIMEOUT_MS;
    this.openWorker = options.createWorker ?? (() => this.spawnWorker());
  }

  /** Keep priority across the gaps between reads in one HTTP request. */
  beginInjection(): () => void {
    const finish = () => {
      if (this.injections.delete(finish) && this.injections.size === 0) this.resumeRefreshes();
    };
    if (!this.closed) this.injections.add(finish);
    return finish;
  }

  private waitForInjections(signal: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      let due = false;
      const resume = () => {
        if (!this.closed && !signal.aborted) {
          if (!due && this.injections.size) return;
          // A due refresh gets the next free slot without exceeding the queue limit.
          if (this.pending.size >= MAX_PENDING_READS) return;
        }
        clearTimeout(timer);
        signal.removeEventListener('abort', resume);
        this.waitingRefreshes.delete(resume);
        resolve();
      };
      const timer = setTimeout(() => {
        due = true;
        resume();
      }, MAX_REFRESH_WAIT_MS);
      unrefTimer(timer);
      signal.addEventListener('abort', resume);
      this.waitingRefreshes.add(resume);
    });
  }

  private resumeRefreshes(): void {
    for (const resume of this.waitingRefreshes) resume();
  }

  async render(request: ContextRenderRequest): Promise<ContextReadResult> {
    return this.request('render', request);
  }

  async readKeys(projects: string[]): Promise<string[]> {
    return this.request('readKeys', { projects });
  }

  async workState(projects: string[], localDeviceId = '', checkoutProjects?: string[]): Promise<WorkStateEntry[]> {
    return this.request('workState', { projects, localDeviceId, checkoutProjects });
  }

  async hasObservations(projects: string[], platformSource?: string): Promise<boolean> {
    return this.request('hasObservations', { projects, platformSource });
  }

  async projectsForCwd(cwd: string): Promise<string[]> {
    return this.request('projectsForCwd', { cwd });
  }

  async searchObservations(query: string | undefined, options: SearchOptions): Promise<ObservationSearchResult[]> {
    return this.request('searchObservations', { query, options });
  }

  async searchSessions(query: string | undefined, options: SearchOptions): Promise<SessionSummarySearchResult[]> {
    return this.request('searchSessions', { query, options });
  }

  async searchUserPrompts(query: string | undefined, options: SearchOptions): Promise<UserPromptSearchResult[]> {
    return this.request('searchUserPrompts', { query, options });
  }

  async searchObservationsWithMatch(query: string | undefined, options: SearchOptions): Promise<KeywordSearchResult<ObservationSearchResult>> {
    return this.request('searchObservationsWithMatch', { query, options });
  }

  async searchSessionsWithMatch(query: string | undefined, options: SearchOptions): Promise<KeywordSearchResult<SessionSummarySearchResult>> {
    return this.request('searchSessionsWithMatch', { query, options });
  }

  /** Called once each time a read runs past the deadline and retires the reader. */
  setTimeoutListener(listener: ((error: ContextReadTimeoutError) => void) | null): void {
    this.timeoutListener = listener;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const finish of this.injections) finish();
    const worker = this.worker;
    this.worker = null;
    this.rejectPending(new Error('Context reader closed'));
    if (!worker) return;
    worker.unref();
    await this.boundedTerminate(worker);
  }

  private getWorker(): ContextReadWorkerHandle {
    if (this.closed) throw new Error('Context reader closed');
    if (this.worker) return this.worker;
    const worker = this.openWorker();
    this.worker = worker;
    worker.on('message', (reply: ContextReadReply) => {
      const request = this.pending.get(reply.id);
      if (!request) return;
      this.pending.delete(reply.id);
      this.resumeRefreshes();
      clearTimeout(request.timer);
      const next = this.pending.values().next().value;
      if (next && next.startedAt === undefined) next.startedAt = Date.now();
      if (reply.ok) request.resolve(reply.result);
      else request.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }));
      if (this.pending.size === 0) worker.unref();
    });
    worker.on('error', error => {
      this.failWorker(worker, error instanceof Error ? error : new Error(String(error)));
    });
    worker.on('exit', code => this.failWorker(worker, new Error(`Context reader exited with code ${code}`)));
    return worker;
  }

  private spawnWorker(): ContextReadWorkerHandle {
    const candidates = ['context-read-worker.ts', 'context-read-worker.cjs']
      .map(name => new URL(name, import.meta.url));
    // Standalone builds embed this entrypoint under its emitted JavaScript name.
    const entry = candidates.find(candidate => existsSync(candidate))
      ?? new URL('./context-read-worker.js', import.meta.url);
    return new Worker(entry, { workerData: { contextPlaceholderNonce: CONTEXT_PLACEHOLDER_NONCE } });
  }

  private async request<Method extends ContextReadMethod>(
    method: Method,
    input: ContextReadMethods[Method]['input'],
  ): Promise<ContextReadMethods[Method]['result']> {
    const signal = refresh.getStore();
    if (signal) {
      if (!signal.aborted && this.injections.size) await this.waitForInjections(signal);
      signal.throwIfAborted();
    }
    if (this.pending.size >= MAX_PENDING_READS) return Promise.reject(new Error('Context reader queue is full'));
    const stuckReads = [...this.stuckReaders.values()].filter(stuck => stuck === method).length;
    if (stuckReads >= MAX_STUCK_READS_PER_METHOD) return Promise.reject(new ContextReadPausedError(method));
    const worker = this.getWorker();
    const id = ++this.nextId;
    const queuedAt = Date.now();
    return new Promise((resolve, reject) => {
      const pending: PendingRead = {
        method,
        queuedAt,
        startedAt: this.pending.size === 0 ? queuedAt : undefined,
        resolve: value => resolve(value as ContextReadMethods[Method]['result']),
        reject,
        timer: setTimeout(() => {
          if (this.pending.get(id) !== pending) return;
          const now = Date.now();
          const startedAt = pending.startedAt ?? now;
          const error = new ContextReadTimeoutError(this.requestTimeoutMs, method, startedAt - queuedAt, now - startedAt);
          if (this.retireWorker(worker, error)) this.timeoutListener?.(error);
        }, this.requestTimeoutMs),
      };
      unrefTimer(pending.timer);
      this.pending.set(id, pending);
      worker.ref();
      try {
        worker.postMessage({ id, method, input } as ContextReadRequest);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (this.pending.size === 0) worker.unref();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private failWorker(worker: ContextReadWorkerHandle, error: Error): void {
    this.detachWorker(worker, error);
  }

  private retireWorker(worker: ContextReadWorkerHandle, error: ContextReadTimeoutError): boolean {
    if (!this.detachWorker(worker, error)) return false;
    worker.unref();
    this.stuckReaders.set(worker, error.method);
    void this.boundedTerminate(worker);
    return true;
  }

  /** Drop this thread from the client. A later read opens a replacement. */
  private detachWorker(worker: ContextReadWorkerHandle, error: Error): boolean {
    if (this.worker !== worker) return false;
    this.worker = null;
    this.rejectPending(error);
    return true;
  }

  private rejectPending(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.resumeRefreshes();
    for (const request of pending) {
      clearTimeout(request.timer);
      request.reject(error);
    }
  }

  private boundedTerminate(worker: ContextReadWorkerHandle): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(resolve, this.terminateTimeoutMs);
      unrefTimer(timer);
    });
    let terminated: Promise<void>;
    try {
      terminated = Promise.resolve(worker.terminate()).then(() => undefined, () => undefined);
    } catch {
      terminated = Promise.resolve();
    }
    void terminated.then(() => this.stuckReaders.delete(worker));
    return Promise.race([terminated, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }
}

const readerState: { client?: ContextReadWorkerClient } = {};

export function getContextReadWorker(): ContextReadWorkerClient {
  readerState.client ??= new ContextReadWorkerClient();
  return readerState.client;
}

export async function closeContextReadWorker(): Promise<void> {
  await readerState.client?.close();
}
