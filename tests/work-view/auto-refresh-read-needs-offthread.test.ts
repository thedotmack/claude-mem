import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutoRefreshWorker } from '../../src/services/work-view/auto-refresh-worker.mjs';
import { readNeedsOffThread } from '../../src/services/work-view/refresh-needs-reader.mjs';

const DAY = 86400000, NOW = 100 * DAY;
const SCHEMA = `CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
  CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
  CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
  CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`;
const seedOneSession = (database: Database) => {
  database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(1, 'claude', 'a', 'm1', 'repo/tree', 'Build the release cards', NOW - 3 * DAY);
  database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(1, 1, 'Build the release cards', NOW - 3 * DAY);
};

/** A synchronous open here would mean the check is back on the event loop — the bug this reader exists for. */
const neverOpen = () => { throw new Error('the scheduled check must not read the database on the worker thread'); };
const okJob = (jobs: Array<{ needs: any }>) => async (job: { needs: any }) => { jobs.push(job); return { state: 'ok', agent: 'claude-code', result: 'done', error: null }; };
const due = (needed: boolean, ungrouped = 1) =>
  ({ needed, ungrouped, goalsStale: false, due: 0, unplaced: 0, otherChanged: false, subFocusDue: 0, subFocusFailed: [] });

describe('auto refresh reads what is due off the event loop (#7003)', () => {
  it('starts the run from the off-thread read and never opens the synchronous database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
    try {
      const jobs: Array<{ needs: any }> = [];
      const worker = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: neverOpen,
        readNeedsOffThread: async () => due(true, 2), now: () => NOW, runJob: okJob(jobs),
      });
      expect(await worker.check()).toBe('ok');
      expect(jobs).toHaveLength(1);
      expect(worker.status()).toMatchObject({ state: 'ok', needs: { needed: true, ungrouped: 2 } });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  for (const needed of [true, false]) {
    it(`does not start a scheduled job or write status if refresh is disabled during the read (needed=${needed})`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
      try {
        const jobs: Array<{ needs: any }> = [];
        let enabled = true;
        let releaseRead!: (value: ReturnType<typeof due>) => void;
        const read = new Promise<ReturnType<typeof due>>(resolve => { releaseRead = resolve; });
        let reads = 0;
        const worker = new AutoRefreshWorker({
          localDeviceId: () => '', dir, openDatabase: neverOpen, enabled: () => enabled,
          readNeedsOffThread: () => { reads += 1; return read; },
          now: () => NOW, runJob: okJob(jobs),
        });
        const checking = worker.check();
        expect(reads).toBe(1);
        enabled = false;
        releaseRead(due(needed));
        const result = await checking;
        expect(jobs).toHaveLength(0);
        expect(worker.status()).toBeNull();
        expect(result).toBe('disabled');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }

  it('a check that is still reading is not a second run: the next check returns "reading"', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
    try {
      const jobs: Array<{ needs: any }> = [];
      let wake: (() => void) | null = null;
      const firstRead = new Promise<void>(resolve => { wake = resolve; });
      let reads = 0;
      const worker = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: neverOpen,
        readNeedsOffThread: () => (++reads === 1 ? firstRead.then(() => due(true)) : Promise.resolve(due(false))),
        now: () => NOW, runJob: okJob(jobs),
      });
      const first = worker.check();
      expect(await worker.check()).toBe('reading');
      wake!();
      expect(await first).toBe('ok');
      expect(await worker.check()).toBe('idle');
      expect(jobs).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('a reader that cannot start falls back to the synchronous read and says so; a read failure does not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
    try {
      const database = new Database(':memory:');
      database.exec(SCHEMA);
      seedOneSession(database);
      const warnings: string[] = [];
      const jobs: Array<{ needs: any }> = [];
      let opened = 0;
      const open = () => { opened += 1; return { prepare: database.prepare.bind(database), close() {} } as any; };
      // Spawn failure (packaged entry missing): warn and read synchronously, so scheduled refresh keeps working.
      const spawner = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: open,
        readNeedsOffThread: async () => { throw Object.assign(new Error('no entry'), { code: 'REFRESH_NEEDS_SPAWN_FAILED' }); },
        now: () => NOW, log: (level, message) => { if (level === 'warn') warnings.push(message); }, runJob: okJob(jobs),
      });
      expect(await spawner.check()).toBe('ok');
      expect(jobs).toHaveLength(1);
      expect(warnings.some(message => message.includes('reader unavailable'))).toBe(true);
      // Read failure (timeout, locked database): propagates instead of falling back onto the event loop.
      const failing = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: open,
        readNeedsOffThread: async () => { throw new Error('Work view refresh-needs read timed out'); },
        now: () => NOW, runJob: okJob(jobs),
      });
      let rejection: unknown = null;
      try { await failing.check(); } catch (error) { rejection = error; }
      expect(String((rejection as Error)?.message)).toContain('timed out');
      expect(jobs).toHaveLength(1);
      expect(opened).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('a manual run still in flight when the read returns keeps the check out: never two runJob at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
    try {
      const jobs: Array<{ needs: any }> = [];
      let concurrent = 0, maxConcurrent = 0;
      let openRead: (() => void) | null = null, openJob: (() => void) | null = null, jobEntered: (() => void) | null = null;
      const readGate = new Promise<void>(resolve => { openRead = resolve; });
      const jobGate = new Promise<void>(resolve => { openJob = resolve; });
      const entered = new Promise<void>(resolve => { jobEntered = resolve; });
      let reads = 0;
      const worker = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: neverOpen,
        readNeedsOffThread: () => (++reads === 1 ? readGate.then(() => due(true)) : Promise.resolve(due(true))),
        now: () => NOW,
        runJob: async (job: { needs: any }) => {
          jobs.push(job);
          maxConcurrent = Math.max(maxConcurrent, ++concurrent);
          jobEntered!();
          await jobGate;
          --concurrent;
          return { state: 'ok', agent: 'claude-code', result: 'done', error: null };
        },
      });
      const scheduled = worker.check();
      const manual = worker.runNow({ reason: 'manual' });
      await entered;
      openRead!();
      // Let the check's post-read continuation settle: fixed, it bails at the busy re-check; broken, it starts a
      // second runJob here and this file fails on the assertions below instead of deadlocking on the gates.
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(jobs).toHaveLength(1);
      expect(maxConcurrent).toBe(1);
      openJob!();
      expect(await manual).toBe('ok');
      expect(await scheduled).toBe('running');
      expect(maxConcurrent).toBe(1);
      expect(concurrent).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('a manual run that finishes inside the read window supersedes the check: no rerun on stale needs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-refresh-offthread-'));
    try {
      const jobs: Array<{ needs: any }> = [];
      let openRead: (() => void) | null = null;
      const readGate = new Promise<void>(resolve => { openRead = resolve; });
      let reads = 0;
      const worker = new AutoRefreshWorker({
        localDeviceId: () => '', dir, openDatabase: neverOpen,
        readNeedsOffThread: () => (++reads === 1 ? readGate.then(() => due(true)) : reads === 2 ? Promise.resolve(due(true)) : Promise.resolve(due(false))),
        now: () => NOW, runJob: okJob(jobs),
      });
      const scheduled = worker.check();
      expect(await worker.runNow({ reason: 'manual' })).toBe('ok');
      expect(jobs).toHaveLength(1);
      openRead!();
      expect(await scheduled).toBe('superseded');
      expect(jobs).toHaveLength(1);
      expect(worker.status()).toMatchObject({ state: 'ok' });
      expect(await worker.check()).toBe('idle');
      expect(reads).toBe(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('the real reader thread answers refreshNeeds against a fixture database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'refresh-needs-reader-'));
    try {
      const databasePath = join(dir, 'claude-mem.db');
      const database = new Database(databasePath);
      database.exec(SCHEMA);
      seedOneSession(database);
      database.close();
      const ledgerDir = join(dir, 'work-view');
      mkdirSync(ledgerDir, { recursive: true });
      const needs = await readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 60000 });
      expect(needs).toMatchObject({ needed: true, ungrouped: 1, goalsStale: true });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
