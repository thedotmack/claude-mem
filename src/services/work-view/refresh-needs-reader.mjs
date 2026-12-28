// Reads for the My Work auto-refresh (#7003) in a worker thread, so a multi-GiB database walk (refreshNeeds measured
// at 5–20 minutes on a 4 GiB one) never blocks /api/health. Two kinds of read run here: the scheduled check's "what
// is due" (refreshNeeds) and the refresh job's own reads between agent questions (the read-only request-groups
// commands and the judge's grouping input).
//
// One reader thread is kept per role and database folder and answers one read at a time. Starting and terminating a
// thread per read left native memory behind in the worker: on Bun 1.3.14 on macOS, at least 1 MB per read of a 387 MB
// database (Bun 1.4.5: close to none). A refresh job makes a dozen or more of these reads.
// A read that misses its deadline retires the thread (bounded terminate), and the next read opens a replacement.
import { createWorkViewReadWorker } from './WorkViewReadWorkerClient.js';

/** A read that gets no reply by this deadline is abandoned and its thread terminated (bounded, below). The clock
 * starts when the read reaches the front of its reader's queue, so it never covers the read ahead of it. These reads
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

/** The live reader threads, by role and database folder. */
const readers = new Map();
let nextReadId = 0;

const readerKey = (workerData) => JSON.stringify([workerData.kind, workerData.databasePath, workerData.dir]);

/** Drop this reader and return the reads it had not answered. terminate() is bounded: a thread stuck in native SQLite
 * code may never settle (#5374). */
function retireReader(reader) {
  if (reader.closed) return [];
  reader.closed = true;
  if (readers.get(reader.key) === reader) readers.delete(reader.key);
  const unanswered = [...reader.pending.values()];
  reader.pending.clear();
  for (const read of unanswered) clearTimeout(read.timer);
  reader.worker.unref?.();
  const bounded = new Promise(done => { const t = setTimeout(done, REFRESH_NEEDS_TERMINATE_TIMEOUT_MS); unrefTimer(t); });
  void Promise.race([reader.worker.terminate().catch(() => {}), bounded]);
  return unanswered;
}

/** Start the deadline of the read the thread is working on: the oldest one. The reads behind it have not started. */
function armFrontDeadline(reader) {
  const front = reader.pending.values().next().value;
  if (!front || front.timer) return;
  front.timer = setTimeout(() => {
    // Only the front read ran out of time. The ones waiting behind it never started, so a replacement answers them.
    const [timedOut, ...waiting] = retireReader(reader);
    timedOut?.reject(new Error(`Work view ${reader.workerData.kind} read timed out after ${front.timeoutMs}ms`));
    for (const read of waiting) sendRead(reader.workerData, read);
  }, front.timeoutMs);
  unrefTimer(front.timer);
}

function openReader(workerData) {
  const key = readerKey(workerData);
  const existing = readers.get(key);
  if (existing) return existing;
  const role = workerData.kind;
  const worker = createWorkViewReadWorker(workerData);
  const reader = { key, workerData, worker, pending: new Map(), closed: false };
  const fail = (error) => { for (const read of retireReader(reader)) read.reject(error); };
  worker.on('message', (reply) => {
    const read = reader.pending.get(reply?.id);
    if (!read) return;
    reader.pending.delete(reply.id);
    clearTimeout(read.timer);
    armFrontDeadline(reader);
    if (!reader.pending.size) worker.unref?.();
    if (reply.ok) read.resolve(reply.result);
    else read.reject(new Error(String(reply.error ?? `Work view ${role} read failed`)));
  });
  worker.on('error', (error) => fail(new RefreshNeedsSpawnError(error, role)));
  worker.on('exit', (code) => fail(new Error(`Work view ${role} reader exited before replying (code ${code})`)));
  readers.set(key, reader);
  worker.unref?.();
  return reader;
}

/** Queue one read on its role's reader thread; the reply carries the read's id. */
function sendRead(workerData, read) {
  let reader;
  try { reader = openReader(workerData); }
  catch (error) { read.reject(new RefreshNeedsSpawnError(error, workerData.kind)); return; }
  const id = ++nextReadId;
  // A message that cannot be sent fails this read alone: the thread never saw it.
  try { reader.worker.postMessage({ ...read.message, id }); }
  catch (error) { read.reject(error instanceof Error ? error : new Error(String(error))); return; }
  reader.pending.set(id, read);
  reader.worker.ref?.();
  armFrontDeadline(reader);
}

function readInThread(workerData, message, timeoutMs) {
  return new Promise((resolve, reject) => sendRead(workerData, { message, timeoutMs, resolve, reject, timer: null }));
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
 * @param {number} [options.timeoutMs]  deadline for the read, from when the thread can start it
 * @returns {Promise<object>} the refreshNeeds() result ({ due, ungrouped, goalsStale, ... needed })
 */
export function readNeedsOffThread({ databasePath, dir, localDeviceId, now = null, timeoutMs = REFRESH_NEEDS_READ_TIMEOUT_MS }) {
  return readInThread({ kind: 'refresh-needs', databasePath, dir }, { now, localDeviceId }, timeoutMs);
}

/**
 * One of the refresh job's reads (refresh-task.ts) in the reusable `refresh-cli` reader thread:
 * - `{ kind: 'cli', argv, now }`: a read-only request-groups command (REFRESH_CLI_READ_COMMANDS, request-groups.mjs); resolves with what
 *   it prints. Any other command is refused in the thread.
 * - `{ kind: 'grouping-input', ledger, sinceEpoch, skip }`: the judge's groupingInput over the ledger view it is
 *   routing (routeUndecided), with no batch limit; `skip` lists the conversation keys it set aside.
 * @param {object} options
 * @param {string} options.databasePath claude-mem.db (read read-only inside the thread)
 * @param {string} options.dir          ledger folder (~/.claude-mem/work-view)
 * @param {string} options.localDeviceId the worker's sync device id
 * @param {object} options.request      the read, as above
 * @param {number} [options.timeoutMs]  deadline for the read, from when the thread can start it
 */
export function readRefreshOffThread({ databasePath, dir, localDeviceId, request, timeoutMs = REFRESH_NEEDS_READ_TIMEOUT_MS }) {
  return readInThread({ kind: 'refresh-cli', databasePath, dir }, { ...request, localDeviceId }, timeoutMs);
}
