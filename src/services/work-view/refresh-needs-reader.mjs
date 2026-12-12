// Reads for the My Work auto-refresh (#7003) in a worker thread, so a multi-GiB database walk (refreshNeeds measured
// at 5–20 minutes on a 4 GiB one) never blocks /api/health. Two kinds of read run here: the scheduled check's "what
// is due" (refreshNeeds) and the refresh job's own reads between agent questions (the read-only request-groups
// commands and the judge's grouping input).
//
// One reader thread is kept per role and database folder, not one per read. The scheduled check runs every ten
// minutes for the life of the worker; starting and terminating a thread on every check left the terminated threads'
// native memory in the worker, so its private bytes grew with uptime even while idle (#7121). The thread opens its
// database connection for one read and closes it before replying, so it holds no file handle between checks. A read
// that misses its deadline retires the thread (bounded terminate) and the next read opens a replacement.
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

/** One reader thread per role and database folder, reused by every read instead of started per read (#7121). */
const readers = new Map();
let nextReadId = 0;

const readerKey = (workerData) => JSON.stringify([workerData.kind, workerData.databasePath, workerData.dir]);

/** Drop this reader and reject everything waiting on it. terminate() is bounded: a thread stuck in native SQLite
 * code may never settle (#5374). */
function retireReader(reader, error) {
  if (reader.closed) return;
  reader.closed = true;
  if (readers.get(reader.key) === reader) readers.delete(reader.key);
  const pending = [...reader.pending.values()];
  reader.pending.clear();
  for (const entry of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
  }
  reader.worker.unref?.();
  const bounded = new Promise(done => { const t = setTimeout(done, REFRESH_NEEDS_TERMINATE_TIMEOUT_MS); unrefTimer(t); });
  void Promise.race([reader.worker.terminate().catch(() => {}), bounded]);
}

function openReader(workerData) {
  const key = readerKey(workerData);
  const existing = readers.get(key);
  if (existing && !existing.closed) return existing;
  const worker = createWorkViewReadWorker(workerData);
  const role = workerData.kind;
  const reader = { key, role, worker, pending: new Map(), closed: false };
  worker.on('message', (reply) => {
    const entry = reader.pending.get(reply?.id);
    if (!entry) return;
    reader.pending.delete(reply.id);
    clearTimeout(entry.timer);
    if (!reader.pending.size) worker.unref?.();
    if (reply.ok) entry.resolve(reply.result);
    else entry.reject(new Error(String(reply?.error ?? `Work view ${role} read failed`)));
  });
  worker.on('error', (error) => retireReader(reader, new RefreshNeedsSpawnError(error, role)));
  worker.on('exit', (code) => {
    if (!reader.closed) retireReader(reader, new Error(`Work view ${role} reader exited before replying (code ${code})`));
  });
  readers.set(key, reader);
  worker.unref?.();
  return reader;
}

/** One message to the role's reader thread, one reply carrying the request's id. */
function readInThread(workerData, message, timeoutMs) {
  const role = workerData.kind;
  let reader;
  try { reader = openReader(workerData); }
  catch (error) { return Promise.reject(new RefreshNeedsSpawnError(error, role)); }
  const id = ++nextReadId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => {
        if (!reader.pending.has(id) || reader.closed) return;
        retireReader(reader, new Error(`Work view ${role} read timed out after ${timeoutMs}ms`));
      },
      timeoutMs,
    );
    unrefTimer(timer);
    reader.pending.set(id, { resolve, reject, timer });
    reader.worker.ref?.();
    try { reader.worker.postMessage({ ...message, id }); }
    catch (error) {
      if (!reader.pending.has(id)) return;
      reader.pending.delete(id);
      clearTimeout(timer);
      if (!reader.pending.size) reader.worker.unref?.();
      reject(error instanceof Error ? error : new Error(String(error)));
      retireReader(reader, error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Computes refreshNeeds() in the reusable `refresh-needs` reader thread and resolves with it. Same packaged
 * entrypoint as the other work-view readers; the role opens its own connection per read, so a long walk neither
 * stalls HTTP nor sits ahead of a requested work-view projection.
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
