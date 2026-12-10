// Reads what the My Work auto-refresh is due (#7003) in a worker thread of its own. On a multi-GiB database
// refreshNeeds walks most of claude-mem.db — measured at 5–20 minutes on a 4 GiB one — and on the worker's own
// event loop that read took /api/health down, so the wedged-worker reclaim killed a busy worker, which booted
// and ran the same read again. One read, one thread, one deadline; the thread is always terminated afterwards,
// so nothing idles between the ten-minute checks.
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

/** A refresh-needs read that gets no reply by this deadline is abandoned and its thread terminated (bounded,
 * below). refreshNeeds has no deadline of its own and legitimately takes minutes on a large database (#7003),
 * so this stays far above the 120 s work-view projection deadline (WorkViewReadWorkerClient). */
export const REFRESH_NEEDS_READ_TIMEOUT_MS = 20 * 60000;

/** A healthy thread terminates in milliseconds; one stuck in native SQLite code may never finish (#5374). */
export const REFRESH_NEEDS_TERMINATE_TIMEOUT_MS = 2000;

const unrefTimer = (timer) => { const unref = timer?.unref; if (typeof unref === 'function') unref.call(timer); };

/** The reader thread could not start (a packaged entry is missing, worker threads unavailable). The caller
 * falls back to the synchronous read: slower, but scheduled refresh keeps working. A read failure — a locked
 * or corrupt database — is NOT this and propagates instead, because falling back there would block the very
 * loop the reader exists to protect. */
export class RefreshNeedsSpawnError extends Error {
  constructor(cause) {
    super(`Work view refresh-needs reader could not start: ${String(cause?.message ?? cause)}`);
    this.code = 'REFRESH_NEEDS_SPAWN_FAILED';
    this.cause = cause;
  }
}

/**
 * Computes refreshNeeds() in a dedicated thread and resolves with it. Same packaged entrypoint as the other
 * work-view readers; the `refresh-needs` role keeps its own database connection so a long walk neither stalls
 * HTTP nor sits ahead of a requested work-view projection.
 * @param {object} options
 * @param {string} options.databasePath claude-mem.db (read read-only inside the thread)
 * @param {string} options.dir          ledger folder (~/.claude-mem/work-view)
 * @param {string} options.localDeviceId the worker's sync device id, required by refreshNeeds
 * @param {number | null} [options.now] epoch ms for the needs computation; null uses the thread's clock
 * @param {number} [options.timeoutMs]  deadline for the whole read
 * @returns {Promise<object>} the refreshNeeds() result ({ due, ungrouped, goalsStale, ... needed })
 */
export function readNeedsOffThread({ databasePath, dir, localDeviceId, now = null, timeoutMs = REFRESH_NEEDS_READ_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      const candidates = ['work-view-read-worker.ts', 'work-view-read-worker.cjs'].map(name => new URL(name, import.meta.url));
      const entry = candidates.find(candidate => existsSync(candidate)) ?? new URL('./work-view-read-worker.js', import.meta.url);
      worker = new Worker(entry, { workerData: { kind: 'refresh-needs', databasePath, dir } });
    } catch (error) {
      reject(new RefreshNeedsSpawnError(error));
      return;
    }
    let settled = false;
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeAllListeners('message');
      worker.removeAllListeners('error');
      worker.removeAllListeners('exit');
      // terminate() on a thread stuck in native SQLite code may never settle; stop waiting after the bound.
      const bounded = new Promise(done => { const t = setTimeout(done, REFRESH_NEEDS_TERMINATE_TIMEOUT_MS); unrefTimer(t); });
      void Promise.race([worker.terminate().catch(() => {}), bounded]);
      settle();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`Work view refresh-needs read timed out after ${timeoutMs}ms`))),
      timeoutMs,
    );
    unrefTimer(timer);
    worker.unref();
    worker.on('message', (reply) => {
      if (reply?.ok) finish(() => resolve(reply.result));
      else finish(() => reject(new Error(String(reply?.error ?? 'Work view refresh-needs read failed'))));
    });
    worker.on('error', (error) => finish(() => reject(new RefreshNeedsSpawnError(error))));
    worker.on('exit', (code) => {
      if (!settled) finish(() => reject(new Error(`Work view refresh-needs reader exited before replying (code ${code})`)));
    });
    worker.postMessage({ now, localDeviceId });
  });
}
