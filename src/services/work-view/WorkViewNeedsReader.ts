import { createWorkViewReadWorker } from './WorkViewReadWorkerClient.js';
import type { WorkViewNeedsReadRequest, WorkViewNeedsReadResponse } from './WorkViewReadProtocol.js';
import type { RefreshNeeds } from './request-groups.mjs';

/** A due-work read with no reply by this deadline is a hung reader, as for the projection reader (#5374). */
export const WORK_VIEW_NEEDS_TIMEOUT_MS = 120_000;
/** Stop waiting for a hung reader's terminate() after this, as for the projection reader. */
export const WORK_VIEW_NEEDS_TERMINATE_TIMEOUT_MS = 2_000;

type Pending = { resolve(needs: RefreshNeeds): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

interface NeedsWorkerHandle {
  postMessage(message: WorkViewNeedsReadRequest): void;
  on(event: 'message', listener: (response: WorkViewNeedsReadResponse) => void): void;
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

/**
 * Runs the refresh scheduler's due-work read in a worker thread, so a large database's read cannot stop the worker's
 * HTTP event loop and /api/health (#7003). It uses the same packaged reader entrypoint as the projection reads, with a
 * separate thread and queue so a slow due-work read cannot delay a My Work snapshot either. A read that gets no reply
 * by the deadline retires the thread; its terminate() is bounded, so a reader stuck in native SQLite code cannot block
 * shutdown or the next read's replacement.
 */
export class WorkViewNeedsReader {
  private worker: NeedsWorkerHandle | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private closed = false;
  private readonly requestTimeoutMs: number;
  private readonly terminateTimeoutMs: number;
  private readonly openWorker: () => NeedsWorkerHandle;

  constructor(
    private readonly workerData: { databasePath: string; ledgerDir: string },
    options: { requestTimeoutMs?: number; terminateTimeoutMs?: number; createWorker?: () => NeedsWorkerHandle } = {},
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? WORK_VIEW_NEEDS_TIMEOUT_MS;
    this.terminateTimeoutMs = options.terminateTimeoutMs ?? WORK_VIEW_NEEDS_TERMINATE_TIMEOUT_MS;
    this.openWorker = options.createWorker ?? (() => createWorkViewReadWorker({ kind: 'refresh-needs', ...this.workerData }));
  }

  read(now: number, localDeviceId: string): Promise<RefreshNeeds> {
    let worker: NeedsWorkerHandle;
    try { worker = this.getWorker(); }
    catch (error) { return Promise.reject(error); }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const pending: Pending = {
        resolve, reject,
        timer: setTimeout(() => {
          if (this.pending.get(id) !== pending) return;
          this.retireWorker(worker, new Error(`Work view needs reader timed out after ${this.requestTimeoutMs}ms`));
        }, this.requestTimeoutMs),
      };
      unrefTimer(pending.timer);
      this.pending.set(id, pending);
      worker.ref();
      try { worker.postMessage({ id, kind: 'refresh-needs', now, localDeviceId }); }
      catch (error) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        if (!this.pending.size) worker.unref();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const worker = this.worker;
    this.worker = null;
    this.rejectPending(new Error('Work view needs reader closed'));
    if (!worker) return;
    worker.unref();
    await this.boundedTerminate(worker);
  }

  private getWorker(): NeedsWorkerHandle {
    if (this.closed) throw new Error('Work view needs reader closed');
    if (this.worker) return this.worker;
    const worker = this.openWorker();
    this.worker = worker;
    worker.on('message', (response: WorkViewNeedsReadResponse) => {
      const pending = this.pending.get(response.id);
      if (!pending) return;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      if (response.ok) pending.resolve(response.needs);
      else pending.reject(Object.assign(new Error(response.error.message), { name: response.error.name }));
      if (!this.pending.size) worker.unref();
    });
    worker.on('error', error => this.failWorker(worker, error instanceof Error ? error : new Error(String(error))));
    worker.on('exit', code => this.failWorker(worker, new Error(`Work view needs reader exited with code ${code}`)));
    return worker;
  }

  private failWorker(worker: NeedsWorkerHandle, error: Error): void {
    this.detachWorker(worker, error);
  }

  private retireWorker(worker: NeedsWorkerHandle, error: Error): void {
    if (!this.detachWorker(worker, error)) return;
    worker.unref();
    void this.boundedTerminate(worker);
  }

  private detachWorker(worker: NeedsWorkerHandle, error: Error): boolean {
    if (this.worker !== worker) return false;
    this.worker = null;
    this.rejectPending(error);
    return true;
  }

  private rejectPending(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private boundedTerminate(worker: NeedsWorkerHandle): Promise<void> {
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
    return Promise.race([terminated, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }
}
