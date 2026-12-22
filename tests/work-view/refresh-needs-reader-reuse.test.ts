import { describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as workerClient from '../../src/services/work-view/WorkViewReadWorkerClient.js';

// Each My Work refresh read used to start a thread and terminate it, and on Bun 1.3.14 every terminated thread left
// native memory behind in the worker (measured on macOS). The reads must share one kept thread per role instead.
const workerClientPath = join(import.meta.dir, '../../src/services/work-view/WorkViewReadWorkerClient.js');
const realCreateWorker = workerClient.createWorkViewReadWorker;
let created = 0;
let createWorker: (workerData: object) => any = realCreateWorker;
mock.module(workerClientPath, () => ({
  ...workerClient,
  createWorkViewReadWorker: (workerData: object) => { created += 1; return createWorker(workerData); },
}));
const { readNeedsOffThread, readRefreshOffThread } = await import('../../src/services/work-view/refresh-needs-reader.mjs');

const DAY = 86400000, NOW = 100 * DAY;
const SCHEMA = `CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
  CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
  CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
  CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`;
const seedSession = (database: Database, id: number, contentSessionId: string, startedAt: number) => {
  database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'claude', contentSessionId, `m${id}`, 'repo/tree', 'Build the release cards', startedAt);
  database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(id, 1, 'Build the release cards', startedAt);
};

/** One database and ledger folder. Readers are kept per folder, so every test gets its own. */
async function withFixture(run: (fixture: { databasePath: string; readNeeds: (options?: { now?: number; timeoutMs?: number }) => Promise<any>; readRefresh: (request: object) => Promise<any> }) => Promise<void>) {
  created = 0;
  const dir = mkdtempSync(join(tmpdir(), 'refresh-reader-reuse-'));
  try {
    const databasePath = join(dir, 'claude-mem.db'), ledgerDir = join(dir, 'work-view');
    mkdirSync(ledgerDir, { recursive: true });
    const database = new Database(databasePath);
    database.exec(SCHEMA);
    seedSession(database, 1, 'a', NOW - 3 * DAY);
    database.close();
    await run({
      databasePath,
      readNeeds: ({ now = NOW, timeoutMs = 60000 } = {}) => readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now, timeoutMs }),
      readRefresh: request => readRefreshOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', request }),
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Reader threads the test answers by hand, so a deadline is tested without depending on how long a read takes. */
class ManualWorker extends EventEmitter {
  received: Array<{ id: number; now: number }> = [];
  terminated = false;
  postMessage(message: { id: number; now: number }) { this.received.push(message); }
  answer(index: number) { this.emit('message', { id: this.received[index].id, ok: true, result: { now: this.received[index].now } }); }
  ref() {}
  unref() {}
  async terminate() { this.terminated = true; return 0; }
}
async function withManualWorkers(run: (workers: ManualWorker[]) => Promise<void>) {
  const workers: ManualWorker[] = [];
  createWorker = () => { const worker = new ManualWorker(); workers.push(worker); return worker; };
  try { await run(workers); } finally { createWorker = realCreateWorker; }
}

describe('the refresh reads share one kept thread per role (#7121, #7143)', () => {
  it('reuses the reader thread, and a reused thread sees rows written since its last read', () => withFixture(async ({ databasePath, readNeeds }) => {
    expect(await readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
    expect(await readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
    const database = new Database(databasePath);
    seedSession(database, 2, 'b', NOW - 2 * DAY);
    database.close();
    expect(await readNeeds()).toMatchObject({ needed: true, ungrouped: 2 });
    expect(created).toBe(1);
  }));

  it('gives each of two overlapping checks its own answer', () => withFixture(async ({ databasePath, readNeeds }) => {
    // 20 days later the first session has left the window, so the two checks count different conversations.
    const database = new Database(databasePath);
    seedSession(database, 2, 'b', NOW + 17 * DAY);
    seedSession(database, 3, 'c', NOW + 17 * DAY);
    database.close();
    const alone = [await readNeeds({ now: NOW }), await readNeeds({ now: NOW + 20 * DAY })];
    expect(alone.map(needs => needs.ungrouped)).toEqual([3, 2]);
    const overlapping = await Promise.all([readNeeds({ now: NOW }), readNeeds({ now: NOW + 20 * DAY })]);
    expect(overlapping).toEqual(alone);
    expect(created).toBe(1);
  }));

  it('starts a waiting read\'s deadline only when the read ahead of it is answered', () => withManualWorkers(workers => withFixture(async ({ readNeeds }) => {
    const first = readNeeds({ now: 1 });
    const second = readNeeds({ now: 2, timeoutMs: 40 });
    await Bun.sleep(120); // three times the second read's deadline, all of it spent waiting
    workers[0].answer(0);
    workers[0].answer(1);
    expect(await Promise.all([first, second])).toEqual([{ now: 1 }, { now: 2 }] as any);

    // Once it is the read being worked on, the deadline applies.
    const third = readNeeds({ now: 3 });
    const fourth = readNeeds({ now: 4, timeoutMs: 40 }).catch((error: Error) => error);
    workers[0].answer(2);
    expect(await third).toEqual({ now: 3 } as any);
    expect(String((await fourth as Error).message)).toContain('timed out after 40ms');
    expect(workers[0].terminated).toBe(true);
  })));

  it('answers a read waiting behind a timed-out one from the replacement thread', () => withManualWorkers(workers => withFixture(async ({ readNeeds }) => {
    const stuck = readNeeds({ now: 1, timeoutMs: 40 }).catch((error: Error) => error);
    const waiting = readNeeds({ now: 2 });
    expect(String((await stuck as Error).message)).toContain('timed out after 40ms');
    expect(workers.length).toBe(2);
    workers[1].answer(0);
    expect(await waiting).toEqual({ now: 2 } as any);
  })));

  it('retires a timed-out thread and opens a replacement for the next check', () => withFixture(async ({ databasePath, readNeeds }) => {
    const lock = new Database(databasePath);
    try {
      lock.exec('BEGIN EXCLUSIVE');
      const failure = await readNeeds({ timeoutMs: 100 }).catch((error: Error) => error);
      expect(String(failure.message)).toContain('timed out');
    } finally {
      if (lock.inTransaction) lock.exec('ROLLBACK');
      lock.close();
    }
    expect(await readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
    expect(created).toBe(2);
  }));

  it('reuses one refresh-cli thread for a refresh job\'s reads, and a failed read keeps it', () => withFixture(async ({ readRefresh }) => {
    const groupingInput = await readRefresh({ kind: 'grouping-input', ledger: { groups: { conversations: {}, ignored: {}, groups: {} }, progress: {}, agentWrittenPromptIds: new Set<string>() }, sinceEpoch: NOW - 14 * DAY, skip: [] });
    expect(groupingInput).toMatchObject({ root: 'repo', remaining: 0, conversations: [{ conversationKey: '["conversation","claude","a"]' }] });
    const pending = { kind: 'cli', argv: ['pending'], now: NOW };
    const answer = await readRefresh(pending);
    expect(answer).toBeDefined();
    const failure = await readRefresh({ kind: 'cli', argv: ['apply'], now: NOW }).catch((error: Error) => error);
    expect(String(failure.message)).toContain('only read-only request-groups commands');
    expect(await readRefresh(pending)).toEqual(answer);
    expect(created).toBe(1);
  }));
});
