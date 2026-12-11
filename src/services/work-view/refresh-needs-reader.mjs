// Reads for the My Work auto-refresh (#7003), each in a worker thread of its own. On a multi-GiB database these
// reads walk most of claude-mem.db — refreshNeeds measured at 5–20 minutes on a 4 GiB one — and on the worker's own
// event loop they took /api/health down, so the wedged-worker reclaim killed a busy worker, which booted and ran the
// same read again. Two kinds of read run here: the scheduled check's "what is due" (refreshNeeds) and the refresh
// job's own reads between agent questions (the read-only request-groups commands and the judge's grouping input).
// One read, one thread, one deadline; the thread is always terminated afterwards, so nothing idles between reads.
import { createWorkViewReadWorker } from './WorkViewReadWorkerClient.js';

/** A read that gets no reply by this deadline is abandoned and its thread terminated (bounded, below). These reads
 * have no deadline of their own and legitimately take minutes on a large database (#7003: refreshNeeds measured at
 * 5–20 minutes on a 4 GiB one; the job's grouping-input and pending walks scan the same tables), so this stays far
 * above the 120 s work-view projection deadline (WorkViewReadWorkerClient). */
export const REFRESH_NEEDS_READ_TIMEOUT_MS = 20 * 60000;

/** A healthy thread terminates in milliseconds; one stuck in native SQLite code may never finish (#5374). */
export const REFRESH_NEEDS_TERMINATE_TIMEOUT_MS = 2000;

const unrefTimer = (timer) => { const unref = timer?.unref; if (typeof unref === 'function') unref.call(timer); };

/** The reader thread could not start (a packaged entry is missing, worker threads unavailable). The caller
 * falls back to the synchronous read: slower, but scheduled refresh keeps working. A read failure — a locked
 * or corrupt database — is NOT this and propagates instead, because falling back there would block the very
 * loop the reader exists to protect. */
export class RefreshNeedsSpawnError extends Error {
  constructor(cause, role = 'refresh-needs') {
    super(`Work view ${role} reader could not start: ${String(cause?.message ?? cause)}`);
    this.code = 'REFRESH_NEEDS_SPAWN_FAILED';
    this.cause = cause;
  }
}

/** One message to a fresh thread of the packaged work-view reader entry in `workerData.kind`'s role, one reply. */
function readInThread(workerData, message, timeoutMs) {
  const role = workerData.kind;
  return new Promise((resolve, reject) => {
    let worker;
    try { worker = createWorkViewReadWorker(workerData); }
    catch (error) {
      reject(new RefreshNeedsSpawnError(error, role));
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
      () => finish(() => reject(new Error(`Work view ${role} read timed out after ${timeoutMs}ms`))),
      timeoutMs,
    );
    unrefTimer(timer);
    worker.unref();
    worker.on('message', (reply) => {
      if (reply?.ok) finish(() => resolve(reply.result));
      else finish(() => reject(new Error(String(reply?.error ?? `Work view ${role} read failed`))));
    });
    worker.on('error', (error) => finish(() => reject(new RefreshNeedsSpawnError(error, role))));
    worker.on('exit', (code) => {
      if (!settled) finish(() => reject(new Error(`Work view ${role} reader exited before replying (code ${code})`)));
    });
    worker.postMessage(message);
  });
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
  return readInThread({ kind: 'refresh-needs', databasePath, dir }, { now, localDeviceId }, timeoutMs);
}

/**
 * One of the refresh job's reads (refresh-task.ts) in a dedicated thread, in the `refresh-cli` role:
 * - `{ kind: 'cli', argv, now }`: a read-only request-groups command (REFRESH_CLI_READ_COMMANDS, request-groups.mjs); resolves with what
 *   it prints. Any other command is refused in the thread.
 * - `{ kind: 'grouping-input', ledger, sinceEpoch, skip }`: the judge's groupingInput over the ledger view it is
 *   routing (routeUndecided), with no batch limit; `skip` lists the conversation keys it set aside.
 * @param {object} options
 * @param {string} options.databasePath claude-mem.db (read read-only inside the thread)
 * @param {string} options.dir          ledger folder (~/.claude-mem/work-view)
 * @param {string} options.localDeviceId the worker's sync device id
 * @param {object} options.request      the read, as above
 * @param {number} [options.timeoutMs]  deadline for the read
 */
export function readRefreshOffThread({ databasePath, dir, localDeviceId, request, timeoutMs = REFRESH_NEEDS_READ_TIMEOUT_MS }) {
  return readInThread({ kind: 'refresh-cli', databasePath, dir }, { ...request, localDeviceId }, timeoutMs);
}
