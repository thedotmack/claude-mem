import { describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as workerClient from '../../src/services/work-view/WorkViewReadWorkerClient.js';

// A scheduled My Work check runs every ten minutes for the life of the worker. Each check used to start a fresh
// read thread and terminate it, so the worker's private memory only went up with uptime even when nothing happened
// (#7121). The reader thread must be reused across checks instead.
const workerClientPath = join(import.meta.dir, '../../src/services/work-view/WorkViewReadWorkerClient.js');
const realCreateWorker = workerClient.createWorkViewReadWorker;
let created = 0;
mock.module(workerClientPath, () => ({
  ...workerClient,
  createWorkViewReadWorker: (workerData: object) => { created += 1; return realCreateWorker(workerData); },
}));
const { readNeedsOffThread } = await import('../../src/services/work-view/refresh-needs-reader.mjs');

const DAY = 86400000, NOW = 100 * DAY;
const SCHEMA = `CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
  CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
  CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
  CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`;

describe('the scheduled refresh reader keeps one thread across checks (#7121)', () => {
  it('reuses the reader thread instead of starting and terminating one per check', async () => {
    created = 0;
    const dir = mkdtempSync(join(tmpdir(), 'refresh-reader-reuse-'));
    try {
      const databasePath = join(dir, 'claude-mem.db');
      const database = new Database(databasePath);
      database.exec(SCHEMA);
      database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(1, 'claude', 'a', 'm1', 'repo/tree', 'Build the release cards', NOW - 3 * DAY);
      database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(1, 1, 'Build the release cards', NOW - 3 * DAY);
      database.close();
      const ledgerDir = join(dir, 'work-view');
      mkdirSync(ledgerDir, { recursive: true });

      for (let check = 0; check < 3; check++) {
        const needs = await readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 60000 });
        expect(needs).toMatchObject({ needed: true, ungrouped: 1 });
      }
      expect(created).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('answers two overlapping checks correctly from the one reader thread', async () => {
    created = 0;
    const dir = mkdtempSync(join(tmpdir(), 'refresh-reader-reuse-'));
    try {
      const databasePath = join(dir, 'claude-mem.db');
      const database = new Database(databasePath);
      database.exec(SCHEMA);
      database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(1, 'claude', 'a', 'm1', 'repo/tree', 'Build the release cards', NOW - 3 * DAY);
      database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(1, 1, 'Build the release cards', NOW - 3 * DAY);
      database.close();
      const ledgerDir = join(dir, 'work-view');
      mkdirSync(ledgerDir, { recursive: true });

      const [first, second] = await Promise.all([
        readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 60000 }),
        readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 60000 }),
      ]);
      expect(first).toMatchObject({ needed: true, ungrouped: 1 });
      expect(second).toMatchObject({ needed: true, ungrouped: 1 });
      expect(created).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('retires a timed-out thread and opens a replacement for the next check', async () => {
    created = 0;
    const dir = mkdtempSync(join(tmpdir(), 'refresh-reader-reuse-'));
    try {
      const databasePath = join(dir, 'claude-mem.db');
      const database = new Database(databasePath);
      database.exec(SCHEMA);
      database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(1, 'claude', 'a', 'm1', 'repo/tree', 'Build the release cards', NOW - 3 * DAY);
      database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(1, 1, 'Build the release cards', NOW - 3 * DAY);
      const lock = new Database(databasePath);
      const ledgerDir = join(dir, 'work-view');
      mkdirSync(ledgerDir, { recursive: true });
      lock.exec('BEGIN EXCLUSIVE');
      try {
        let rejection: unknown = null;
        try { await readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 100 }); }
        catch (error) { rejection = error; }
        expect(String((rejection as Error)?.message)).toContain('timed out');
      } finally {
        if (lock.inTransaction) lock.exec('ROLLBACK');
        lock.close();
      }
      const needs = await readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs: 60000 });
      expect(needs).toMatchObject({ needed: true, ungrouped: 1 });
      expect(created).toBe(2);
      database.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
