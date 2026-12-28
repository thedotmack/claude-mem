// #7003: a scheduled run cut off by the wedged-worker reclaim was repaired as "failed" without counting toward the
// back-off, so the next boot's first check started the same blocking run again. Every reboot repeated it. A repaired
// interrupted scheduled run now counts as a failed run: the normal back-off applies, and repeated interruptions open
// the circuit (MAX_FAILED_RUNS) like any other failed run.
import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutoRefreshWorker, OWNER_REFRESH_REASON } from '../../src/services/work-view/auto-refresh-worker.mjs';
import { scratchDir } from '../helpers/scratch-dir.js';

const DAY = 86400000, NOW = 100 * DAY, MINUTE = 60000;
// No process has this pid (above the largest pid macOS and default Linux hand out), so the run's owner is dead.
const DEAD_PID = 2 ** 22 + 12345;

function workerIn(dir: string, runJob: () => Promise<any> = async () => { throw new Error('repair must not start a run'); }) {
  const database = new Database(':memory:');
  return new AutoRefreshWorker({
    localDeviceId: () => '', dir, now: () => NOW, enabled: () => true,
    openDatabase: () => ({ prepare: database.prepare.bind(database), close() {} }),
    runJob,
  });
}

const writeRunning = (dir: string, fields: Record<string, unknown>) =>
  writeFileSync(join(dir, 'refresh.json'), JSON.stringify({ state: 'running', pid: DEAD_PID, startedAt: new Date(NOW - DAY).toISOString(), nextAt: null, ...fields }));

describe('a scheduled run cut off by a restart counts toward the back-off (#7003)', () => {
  it('counts the first interrupted scheduled run as one failed run, with the one-interval wait', () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      writeRunning(dir, { reason: 'scheduled' });
      const worker = workerIn(dir);
      worker.repairInterrupted();
      expect(worker.status()).toMatchObject({
        state: 'failed', reason: 'scheduled', failures: 1,
        error: 'The previous refresh stopped before finishing.',
        nextAt: new Date(NOW + worker.failureWaitMs(1)).toISOString(),
      });
      expect(worker.status().paused).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('adds to the failures the cut-off run started with, and waits as failureWaitMs says', () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      writeRunning(dir, { reason: 'scheduled', failures: 1 });
      const worker = workerIn(dir);
      worker.repairInterrupted();
      expect(worker.failureWaitMs(2)).toBe(20 * MINUTE);
      expect(worker.status()).toMatchObject({ state: 'failed', failures: 2, nextAt: new Date(NOW + worker.failureWaitMs(2)).toISOString() });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('the back-off holds the next boot\'s check instead of starting the same run again', async () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      // The running record exactly as a first scheduled run writes it: no failures yet.
      writeRunning(dir, { reason: 'scheduled' });
      let runs = 0;
      const worker = workerIn(dir, async () => { runs++; return { state: 'ok', agent: 'claude-code', result: 'done', error: null }; });
      worker.repairInterrupted();
      expect(await worker.check()).toBe('backing-off');
      expect(runs).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('the third interrupted scheduled run in a row opens the circuit like any failed run', () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      writeRunning(dir, { reason: 'scheduled', failures: 2 });
      const worker = workerIn(dir);
      worker.repairInterrupted();
      expect(worker.status()).toMatchObject({
        state: 'failed', failures: 3, paused: true, nextAt: null,
        error: expect.stringContaining('Press Refresh to try again.'),
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('an interrupted owner-started run still starts no back-off: no scheduled check restarts it on boot', async () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      // Started after an earlier failed scheduled run: the cut-off must not hold the next scheduled check either.
      writeRunning(dir, { reason: OWNER_REFRESH_REASON, failures: 1 });
      let runs = 0;
      const worker = workerIn(dir, async () => { runs++; return { state: 'ok', agent: 'claude-code', result: 'done', error: null }; });
      worker.repairInterrupted();
      expect(worker.status()).toMatchObject({ state: 'failed', reason: OWNER_REFRESH_REASON, nextAt: new Date(NOW + 10 * MINUTE).toISOString() });
      expect(worker.status().failures).toBeUndefined();
      (worker as any).readNeeds = async () => ({ due: 1, ungrouped: 0, goalsStale: false, unplaced: 0, needed: true });
      expect(await worker.check()).toBe('ok');
      expect(runs).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('a scheduled run records the failures it started with, so a restart can count on from them', async () => {
    const dir = scratchDir('auto-refresh-interrupted');
    try {
      writeFileSync(join(dir, 'refresh.json'), JSON.stringify({ state: 'failed', reason: 'scheduled', failures: 1, nextAt: new Date(NOW - MINUTE).toISOString() }));
      let running: any = null;
      const worker = workerIn(dir, async () => { running = worker.status(); return { state: 'ok', agent: 'claude-code', result: 'done', error: null }; });
      // Something is due on the fixture-free database only through the stub below.
      (worker as any).readNeeds = async () => ({ due: 1, ungrouped: 0, goalsStale: false, unplaced: 0, needed: true });
      expect(await worker.check()).toBe('ok');
      expect(running).toMatchObject({ state: 'running', reason: 'scheduled', failures: 1 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
