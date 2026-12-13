// #7003, the second freeze: after "Agent run (scheduled) starting" the reporter's /api/health went unanswered for 17
// minutes. The refresh job read the database on the worker's event loop between agent questions: the judge's
// grouping-input walk and every read-only request-groups CLI command (grouping-input, pending, show, title-input,
// focus-input, sub-focus-input, story-input). On a 4 GiB database those walks take minutes each.
//
// The first test holds an EXCLUSIVE lock and runs a real refresh task in a child process wired the way the worker
// wires it; the parent measures the child's event-loop drift while the job's first read waits on the lock. RED on
// the synchronous reads: the loop is frozen for the whole busy wait. GREEN when the reads run in the reader thread.
// The second test runs a whole refresh with the thread reader and checks which commands went through it: every
// read-only command, and no write.
import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRefreshTask } from '../../src/services/work-view/refresh-task.js';
import * as refreshReader from '../../src/services/work-view/refresh-needs-reader.mjs';
import { everyRequestInOther, focusWriter } from '../helpers/fake-focus-writer.js';
import { scratchDir } from '../helpers/scratch-dir.js';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const PLUGIN_ROOT = join(REPO_ROOT, 'plugin');
const TICK_MS = 50;
const BUSY_TIMEOUT_MS = 1500;
const DAY = 86400000;
const key = (session: string) => JSON.stringify(['conversation', 'claude', session]);

const SCHEMA = `CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
  CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
  CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
  CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`;

describe('the refresh job reads the database off the worker event loop (#7003)', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps the event loop free while a refresh run\'s read waits on a locked database',
    async () => {
      const dataDir = scratchDir('refresh-reads-locked');
      const ledgerDir = join(dataDir, 'work-view');
      mkdirSync(ledgerDir);
      const databasePath = join(dataDir, 'claude-mem.db');
      const database = new Database(databasePath);
      database.exec(SCHEMA);
      // The run below is the worker's runJob step for one ungrouped conversation, wired as defaultAutoRefresh wires it:
      // a read-only handle with the same busy timeout for the worker's own work, and the thread reader for the reads.
      const childScript = `
const { Database } = await import('bun:sqlite');
const { buildRefreshTask } = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'services', 'work-view', 'refresh-task.ts'))});
const reader = await import(${JSON.stringify(join(REPO_ROOT, 'src', 'services', 'work-view', 'refresh-needs-reader.mjs'))});
const databasePath = ${JSON.stringify(databasePath)}, ledgerDir = ${JSON.stringify(ledgerDir)};
const openDatabase = () => { const database = new Database(databasePath, { readonly: true, create: false }); database.exec('PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}'); return database; };
// Before the fix there is no thread reader to wire, and every read runs on this thread.
const readOffThread = reader.readRefreshOffThread ? (request) => reader.readRefreshOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', request }) : undefined;
const TICK_MS = ${TICK_MS};
let last = Date.now();
let maxTickDriftMs = 0;
const timer = setInterval(() => {
  const now = Date.now();
  maxTickDriftMs = Math.max(maxTickDriftMs, now - last - TICK_MS);
  last = now;
}, TICK_MS);
const task = buildRefreshTask({
  localDeviceId: () => '', needs: { due: 0, ungrouped: 1, goalsStale: false, unplaced: 0, needed: true }, reason: 'scheduled',
  dataDir: ${JSON.stringify(dataDir)}, ledgerDir, pluginRoot: ${JSON.stringify(PLUGIN_ROOT)}, openDatabase, readOffThread,
});
const startedAt = Date.now();
let result = null, error = null;
try { result = await task.run(async () => { throw new Error('no question is asked: the first read waits on the lock'); }, 'claude-code'); }
catch (failure) { error = String(failure?.message ?? failure); }
const callMs = Date.now() - startedAt;
await new Promise(resolve => setTimeout(resolve, TICK_MS * 4));
clearInterval(timer);
console.log('PROBE:' + JSON.stringify({ result, error, callMs, maxTickDriftMs }));
process.exit(0);
`;

      database.exec('BEGIN EXCLUSIVE');
      try {
        const child = Bun.spawn([process.execPath, '-e', childScript], {
          cwd: REPO_ROOT,
          env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: dataDir, CLAUDE_MEM_TELEMETRY_ENABLED: 'false' },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        // Keep the lock until the child's read has hit the busy timeout and the child has reported.
        const exitCode = await Promise.race([child.exited, Bun.sleep(20_000).then(() => -1)]);
        if (exitCode === -1) child.kill();
        const stdout = await new Response(child.stdout).text();
        const stderr = await new Response(child.stderr).text();
        expect({ exitCode, stderr: exitCode === 0 ? '' : stderr }).toEqual({ exitCode: 0, stderr: '' });
        const probeLine = stdout.split('\n').find(line => line.startsWith('PROBE:'));
        expect(probeLine).toBeDefined();
        const probe = JSON.parse(probeLine!.slice('PROBE:'.length)) as { result: string | null; error: string | null; callMs: number; maxTickDriftMs: number };
        // The lock held: the run's read waited for SQLite's busy timeout and failed, instead of returning quickly.
        expect(probe.error).toMatch(/locked/i);
        expect(probe.callMs).toBeGreaterThanOrEqual(BUSY_TIMEOUT_MS * 0.9);
        // The wait happened off the event loop: its 50 ms timer never stalled for the read.
        expect(probe.maxTickDriftMs).toBeLessThan(500);
      } finally {
        if (database.inTransaction) database.exec('ROLLBACK');
        database.close();
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it('sends every read-only request-groups command through the reader thread and keeps every write on the worker', async () => {
    const dir = scratchDir('refresh-reads-routing');
    const databasePath = join(dir, 'claude-mem.db');
    const database = new Database(databasePath);
    try {
      const now = Date.now();
      database.exec(SCHEMA);
      database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(1, 'claude', 'a', 'm1', 'repo/tree', 'Build the release cards', now - 3 * DAY);
      database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(1, 1, 'Build the release cards', now - 3 * DAY);
      writeFileSync(join(dir, 'settings.json'), '{}');
      const openDatabase = () => { const handle = new Database(databasePath, { readonly: true, create: false }); handle.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`); return handle; };
      const offThread: string[] = [];
      const readOffThread = (request: any) => {
        offThread.push(request.kind === 'cli' ? [request.argv[0], ...request.argv.filter((arg: string) => arg.startsWith('--'))].join(' ') : request.kind);
        return (refreshReader as any).readRefreshOffThread({ databasePath, dir, localDeviceId: '', request });
      };
      const task = buildRefreshTask({
        localDeviceId: () => '', needs: { due: 0, ungrouped: 1, goalsStale: false, unplaced: 0, needed: true }, reason: 'scheduled',
        dataDir: dir, ledgerDir: dir, pluginRoot: PLUGIN_ROOT, openDatabase, now: () => now, saveFocus: focusWriter(database).save,
        readOffThread,
      } as any);
      const summary = await task.run(async (prompt: string) => {
        if (prompt.includes('Do only section 1')) return JSON.stringify({ groups: [{ title: 'Release cards', conversations: [key('a')] }] });
        if (prompt.includes('Do only section 2')) {
          const file = /is in (.+?\.json)/.exec(prompt)![1];
          const shows = JSON.parse(prompt.split(`--- ${file} ---\n`)[1]);
          return JSON.stringify({ reviews: shows.map((show: any) => ({ groupId: show.groupId, state: 'in-progress', percent: 10, summary: 'Started.', reviewBasis: show.reviewBasis })) });
        }
        if (prompt.includes('Do only section 4')) return everyRequestInOther(prompt);
        if (prompt.includes('Do only section 5')) return JSON.stringify({ narrative: 'Started.', preferences: [] });
        throw new Error(`Unexpected prompt: ${prompt.slice(-200)}`);
      }, 'gemini');
      // The same run, the same result as the synchronous reads give (auto-refresh.test.ts).
      expect(summary).toBe('1 new conversations grouped, 1 requests reviewed, 1 requests placed, story written.');
      expect([...new Set(offThread)].sort()).toEqual([
        'focus-input --limit', 'focus-input --other', 'grouping-input', 'grouping-input --days', 'pending --days --limit', 'show',
        'story-input', 'sub-focus-input', 'title-input --limit',
      ].sort());
    } finally {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
