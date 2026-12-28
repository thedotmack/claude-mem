// Keeps My Work current without anyone running a skill: every ten minutes (CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN) it
// asks refreshNeeds() whether anything is due (ungrouped conversations, due
// reviews, stale goals, requests not placed in a focus area) and, if so, runs one agent job.
// Owner rule (Oct 22): AI magic, not speed. No minimum interval, no day
// window, no group cap, and a run is never stopped for taking long; it ends
// when the agent finishes or fails. One run at a time. The one exception:
// after failed runs, and runs that left groups without a review, the scheduled
// check backs off (below). A run that finishes everything due, and runNow, keep
// no minimum interval.
// Status lives in refresh.json beside the ledger; My Work shows it live.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refreshNeeds, writeJsonAtomic } from './request-groups.mjs';

/** The reason of a run the owner started with My Work's Refresh (POST /api/work-view/refresh). Scheduled checks use
 * 'scheduled', and the setup scan 'setup-scan'. */
export const OWNER_REFRESH_REASON = 'manual';

const TEN_MINUTES_MS = 10 * 60000;
// setInterval stores its delay in a 32-bit signed integer and fires at once for anything larger.
const MAX_CHECK_MS = 2 ** 31 - 1;

/**
 * How often the scheduled check runs, from CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN (minutes).
 * Each check is a cheap read-only look at the database; an agent runs only when something is due.
 * Empty, non-numeric or non-positive values keep the ten-minute default, anything under one minute
 * is raised to one minute, and the result never exceeds what setInterval can hold (about 24 days).
 * The worker reads this once at start, so a change applies after the worker restarts.
 * @param {string | number | null | undefined} minutes
 * @returns {number} milliseconds
 */
export function refreshIntervalMs(minutes) {
  const value = typeof minutes === 'string' ? Number(minutes.trim() === '' ? NaN : minutes) : Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return TEN_MINUTES_MS;
  return Math.min(MAX_CHECK_MS, Math.max(60000, Math.round(value * 60000)));
}
// After a failed run the next scheduled one waits twice as long each time, up to four hours, and a run
// that works resets it. Oct 25: a run that failed on the same due groups was restarted every ten minutes
// all afternoon, each time re-asking every agent from the start.
// Four hours: the subscription plans' usage limit resets on a 5-hour window (Oct 25: "You've hit your
// session limit · resets 2:30pm"), so the longest wait stays inside one window and a run blocked by that
// limit is tried again in the window after it resets, never skipping one.
// An interval set longer than four hours (CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN) caps the wait at one
// interval instead: the timer only ticks once per interval, so a shorter wait would show a next check that never happens.
// A run that left groups without a review (#6432) counts with the failed ones for this wait, though it is reported
// ok and its other work is saved: those groups are still due, so the next ten-minute check would start a run that
// asks the model for the same groups again, which is the Oct 25 loop. Such a run was a failed run before #6432, so
// the model is asked for those groups exactly as often as it was.
const MAX_FAILURE_BACKOFF_MS = 4 * 60 * 60000;
// The wait above slows repeated failures but never stops them. After this many failed runs in a row, the
// scheduled check stops asking the agent until the owner presses Refresh: #6992's four runs (three different
// failures, then the Claude session limit) were exactly that loop. The count, not the wait, is the limit.
const MAX_FAILED_RUNS = 3;
const PAUSED_AFTER_FAILURES = `Scheduled refresh is paused after ${MAX_FAILED_RUNS} failed runs in a row. Press Refresh to try again.`;

// EPERM: the process exists but belongs to another user.
const processIsAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

export class AutoRefreshWorker {
  /**
   * @param {object} options
   * @param {string} options.dir                ledger folder (~/.claude-mem/work-view)
   * @param {() => any} options.openDatabase    read-only claude-mem.db handle with close()
   * @param {(job: {needs: object, reason: string}) => Promise<{state: string, agent: string|null, result: string|null, error: string|null, groupsLeftWithoutReview?: number}>} options.runJob
   *   runs the job on the first logged-in agent; 'waiting-for-agent' when there is none yet (agent-runner/run.ts).
   *   groupsLeftWithoutReview: due groups an ok run left without a review (refresh-task.ts)
   * @param {() => boolean} [options.enabled]   scheduled refresh on: setup not running and CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH, read on every check
   * @param {() => boolean} [options.setupRunning]  setup is running, so no refresh may spend tokens, not even one the owner asks for
   * @param {(() => Promise<object>) | null} [options.readNeedsOffThread] reads what is due in a worker thread
   *   (refresh-needs-reader.mjs, #7003): on a multi-GiB database refreshNeeds walks most of claude-mem.db and the
   *   synchronous read blocks the worker's event loop, taking /api/health down with it. Null keeps the synchronous
   *   read. A spawn failure (REFRESH_NEEDS_SPAWN_FAILED) falls back to the synchronous read; any other rejection
   *   propagates, so a timed-out or failed read counts like a failed run instead of blocking the loop.
   * @param {() => string} options.localDeviceId the worker's sync device id ('' when cloud sync never started), so my-focus
   *   rows replay in its order; required
   * @param {(() => Promise<object | null>) | null} [options.labelWorkState] Jev labels for open work-state items
   *   (work-state-labels.mjs labelOpenWorkState); null when the install has no Jev. Runs on every check while refresh is on.
   */
  constructor({ dir, openDatabase, runJob, enabled = () => true, setupRunning = () => false, checkMs = TEN_MINUTES_MS, now = Date.now, log = () => {}, localDeviceId, labelWorkState = null, readNeedsOffThread = null }) {
    if (typeof localDeviceId !== 'function') throw new TypeError('AutoRefreshWorker needs localDeviceId, the worker\'s sync device id.');
    Object.assign(this, { dir, openDatabase, runJob, enabled, setupRunning, checkMs, now, log, localDeviceId, labelWorkState, readNeedsOffThread });
    this.timer = null; this.closed = false; this.busy = false; this.reading = false; this.repairPending = false; this.labeling = null; this.runSeq = 0;
  }

  /**
   * Labels open work-state items with Jev beside the agent run, which it never waits for or blocks: it needs no
   * logged-in agent. One labeling run at a time; a check that finds one still going starts no other. Returns the
   * run's promise, which never rejects: a failure is logged and the next check runs again.
   */
  labelInBackground() {
    if (!this.labelWorkState || this.labeling) return this.labeling;
    this.labeling = Promise.resolve()
      .then(() => this.labelWorkState())
      .then((result) => {
        if (result?.failed) this.log('warn', 'Work state labeling stopped at a failed Jev call', { result });
        else if (result?.serviceFailure) this.log('warn', 'Work state labeling paused: Jev refused or failed a call; the rest is asked at the next check', { result });
        else if (result?.labeled) this.log('info', 'Work state labeled', { result });
        return result;
      })
      .catch((error) => { this.log('warn', 'Work state labeling failed', { error: String(error?.message ?? error) }); return null; })
      .finally(() => { this.labeling = null; });
    return this.labeling;
  }

  path() { return join(this.dir, 'refresh.json'); }

  status() {
    try { return JSON.parse(readFileSync(this.path(), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  /**
   * status(), with an unreadable refresh.json (bytes that are not JSON) read as no status, for the callers that write
   * a new status next and so replace the bad file. Before this, the scheduled check threw on such a file at every
   * check, so the file stayed bad until the owner pressed Refresh now.
   */
  replaceableStatus() {
    try { return this.status(); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      this.log('warn', 'Work view refresh status could not be read; a new status replaces it', { error: String(error.message) });
      return null;
    }
  }

  write(status) { writeJsonAtomic(this.path(), status); }

  start() { this.repairInterrupted(); this.tick(); this.timer = setInterval(() => this.tick(), this.checkMs); this.timer.unref?.(); }

  /** Another live worker process owns a run in progress. */
  otherWorkerIsRunning(status) { return status?.state === 'running' && status.pid !== process.pid && status.pid && processIsAlive(status.pid); }

  /**
   * At startup this worker has no run, so a "running" record no other live worker owns was cut off by a restart. Repaired
   * here whether or not scheduled refresh is on: check() stops early when it is off, and My Work would otherwise show that
   * run, with its Refresh now button disabled, forever.
   * A cut-off scheduled run counts as a failed run (#7003): the wedged-worker reclaim killed a worker whose run blocked
   * /api/health, and the next boot's check started the same run again, every boot. Counting it gives the normal back-off,
   * and repeated cut-offs open the circuit (MAX_FAILED_RUNS) like any failed run. A cut-off owner-started run is not
   * counted: no check restarts it on boot, and the owner's own retry decides.
   * This runs inside the worker's startup, so a failed write is logged, never thrown: on 2026-11-11 the shared-ledger
   * write behind it hit SQLITE_BUSY (the cut-off run's agent still held the database) and the throw failed the whole
   * worker's initialization, leaving memory down until the next restart. The record then stays "running" with a dead
   * pid, and the next check tries this repair again first, whether or not scheduled refresh is on.
   */
  repairInterrupted() {
    let previous;
    try { previous = this.status(); }
    catch (error) { this.log('warn', 'Work view refresh status could not be read at startup', { error: String(error?.message ?? error) }); return; }
    if (previous?.state !== 'running' || this.otherWorkerIsRunning(previous)) return;
    this.repairPending = false;
    const error = 'The previous refresh stopped before finishing.';
    const counted = previous.reason === 'scheduled';
    // An uncounted cut-off keeps a count only to hold an open circuit; otherwise it would back off the next check.
    const { failures: startedWith, ...cutOff } = previous;
    const failures = counted ? Number(startedWith ?? 0) + 1 : previous.paused ? startedWith : undefined;
    const paused = previous.paused || (counted && failures >= MAX_FAILED_RUNS);
    try {
      this.write({ ...cutOff, state: 'failed', error: paused ? `${error} ${PAUSED_AFTER_FAILURES}` : error,
        finishedAt: this.iso(), nextAt: paused ? null : this.iso(this.now() + (counted ? this.failureWaitMs(failures) : this.checkMs)),
        ...(failures ? { failures } : {}), ...(paused ? { paused: true } : {}) });
    }
    catch (error) {
      this.repairPending = true;
      this.log('warn', 'Work view refresh status could not be repaired at startup; the next check tries again', { error: String(error?.message ?? error) });
    }
  }

  /** A timer check: a failure (e.g. no database yet) is logged and the next check tries again. */
  tick() { this.check().catch((error) => this.log('warn', 'Work view refresh check failed', { error: String(error?.message ?? error) })); }

  close() { this.closed = true; clearInterval(this.timer); }

  iso(epoch = this.now()) { return new Date(epoch).toISOString(); }

  /** The wait after `failures` failed runs in a row: doubling from one interval, up to four hours or one interval if longer. */
  failureWaitMs(failures) { return Math.min(this.checkMs * 2 ** (failures - 1), Math.max(MAX_FAILURE_BACKOFF_MS, this.checkMs)); }

  async readNeeds() {
    // refreshNeeds walks most of the database on a large install (#7003), so when the off-thread reader is wired
    // the check never blocks the worker's event loop. If the reader cannot start (a packaged entry is missing,
    // no worker threads) the read falls back to the synchronous path; a read failure (a locked or corrupt
    // database) propagates instead — falling back there would block the very loop the reader exists to protect.
    if (this.readNeedsOffThread) {
      try { return await this.readNeedsOffThread(); }
      catch (error) {
        if (error?.code !== 'REFRESH_NEEDS_SPAWN_FAILED') throw error;
        this.log('warn', 'Work view refresh-needs reader unavailable; reading what is due on the worker thread', { error: String(error?.message ?? error) });
      }
    }
    const database = this.openDatabase();
    try { return refreshNeeds({ dir: this.dir, database, now: this.now(), localDeviceId: this.localDeviceId() }); }
    finally { database.close(); }
  }

  /** The ten-minute check: run when something is due, otherwise record that nothing is. */
  async check() {
    if (this.closed) return 'closed';
    if (this.repairPending && !this.busy) this.repairInterrupted();
    if (!this.enabled()) return 'disabled';
    this.labelInBackground();
    if (this.busy) return 'running';
    const previous = this.replaceableStatus();
    if (this.otherWorkerIsRunning(previous)) return 'running';
    // The circuit is open after repeated failed runs: only the owner's explicit Refresh tries again.
    if (previous?.paused) return 'paused';
    // Backing off after failed runs, or ok runs that left groups without a review: wait for the time the last one set.
    if (previous?.failures && this.now() < Date.parse(previous.nextAt)) return 'backing-off';
    // Off-thread readNeeds (#7003) can take minutes on a large database. A check that is still reading is not a
    // second run waiting to happen: the timer tick that lands while this one reads returns here.
    if (this.reading) return 'reading';
    this.reading = true;
    const runSeqBeforeRead = this.runSeq;
    try {
      const needs = await this.readNeeds();
      if (this.closed) return 'closed';
      // The owner can turn scheduled refresh off while the off-thread read is pending.
      if (!this.enabled()) return 'disabled';
      // A Refresh now that landed while this check read (minutes on a large database, #7003) has already dealt with
      // what was due: a run still in flight keeps this check out ('running'), and a run that finished inside the
      // read window makes this needs snapshot stale ('superseded') — the next tick re-reads instead of refreshing
      // the same work a second time. Before the off-thread read these interleavings could not happen: the
      // synchronous read blocked the event loop, so runNow could not start while a check was reading.
      if (this.busy) return 'running';
      if (this.runSeq !== runSeqBeforeRead) return 'superseded';
      if (!needs.needed) {
        // A run this worker never finished was cut off by a restart.
        const interrupted = previous?.state === 'running';
        this.write({ ...previous, state: interrupted ? 'failed' : previous?.state ?? 'idle', ...(interrupted ? { error: 'The previous refresh stopped before finishing.' } : {}), checkedAt: this.iso(), nextAt: this.iso(this.now() + this.checkMs), needs });
        return 'idle';
      }
      return await this.run(needs, 'scheduled');
    } finally { this.reading = false; }
  }

  /** The explicit setup scan may run its own extraction. Other on-demand work waits until setup finishes. */
  async runNow({ reason }) {
    if (this.closed) return 'closed';
    if (this.busy) return 'running';
    if (reason !== 'setup-scan' && this.setupRunning()) return 'setup-running';
    const previous = this.replaceableStatus();
    if (this.otherWorkerIsRunning(previous)) return 'running';
    this.busy = true;
    const startedAt = this.iso();
    try {
      let needs;
      try { needs = await this.readNeeds(); }
      catch (error) {
        // Surface failures that happen before run() can write its normal status, so My Work can explain
        // why an on-demand refresh did not start (for example, a database or saved-ledger read failure).
        const failures = Number(previous?.failures ?? 0) + 1;
        const message = String(error?.message ?? error).slice(0, 500);
        const finishedAt = this.iso();
        const paused = failures >= MAX_FAILED_RUNS;
        const wait = this.failureWaitMs(failures);
        this.write({ state: 'failed', reason, startedAt, finishedAt, needs: null, result: null,
          error: paused ? `${message} ${PAUSED_AFTER_FAILURES}` : message,
          nextAt: paused ? null : this.iso(this.now() + wait), failures, ...(paused ? { paused: true } : {}) });
        this.log('warn', `Work view refresh failed before starting (${reason})`, { error: message });
        return 'failed';
      }
      // A re-scan that found nothing new starts no agent. The owner's Refresh also asks again the sub focus areas whose last
      // pass failed on the same requests, which no scheduled check asks (refresh-task.ts).
      if (this.closed) return 'closed';
      if (!needs.needed && !(reason === OWNER_REFRESH_REASON && needs.subFocusFailed)) return 'idle';
      return await this.run(needs, reason);
    } finally { this.busy = false; }
  }

  async run(needs, reason) {
    this.runSeq += 1;
    this.busy = true;
    try {
      // With no logged-in agent yet the job says 'waiting-for-agent', and the next ten-minute check tries again.
      const previous = this.replaceableStatus();
      const previousFailures = previous?.failures ?? 0;
      const startedAt = this.iso();
      // An interrupted on-demand retry must not reopen the circuit to scheduled work after a restart, and a restart that
      // cuts this run off counts on from the failures it started with (repairInterrupted).
      this.write({ state: 'running', pid: process.pid, reason, startedAt, needs, nextAt: null,
        ...(previousFailures ? { failures: previousFailures } : {}), ...(previous?.paused ? { paused: true } : {}) });
      this.log('info', `Work view refresh started (${reason})`, { needs });
      let outcome;
      try { outcome = await this.runJob({ needs, reason }); }
      catch (error) { outcome = { state: 'failed', agent: null, result: null, error: String(error?.message ?? error).slice(0, 500) }; }
      const finishedAt = this.iso();
      const leftReviewsDue = outcome.state === 'ok' && outcome.groupsLeftWithoutReview > 0;
      const failed = outcome.state === 'failed';
      // Only failed runs open the circuit; an on-demand retry that could not run does not close it.
      const keptPause = previous?.paused && outcome.state !== 'ok';
      const failures = failed || leftReviewsDue ? previousFailures + 1 : keptPause ? previousFailures : 0;
      const paused = keptPause || (failed && failures >= MAX_FAILED_RUNS);
      const wait = failures ? this.failureWaitMs(failures) : this.checkMs;
      this.write({
        state: outcome.state, reason, agent: outcome.agent ?? null, startedAt, finishedAt, needs,
        result: outcome.result ?? null,
        error: paused ? [outcome.error, PAUSED_AFTER_FAILURES].filter(Boolean).join(' ') : outcome.error ?? null,
        nextAt: paused ? null : this.iso(this.now() + wait),
        ...(failures ? { failures } : {}),
        ...(paused ? { paused: true } : {}),
        // Per-step timings for measuring runs; My Work does not show them.
        ...(outcome.steps ? { steps: outcome.steps } : {}),
      });
      this.log(outcome.state === 'ok' ? 'info' : 'warn', `Work view refresh ${outcome.state} (${reason})`, { agent: outcome.agent, error: outcome.error });
      return outcome.state;
    } finally { this.busy = false; }
  }
}
