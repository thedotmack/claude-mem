import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkStateSource } from '../../../src/services/work-view/data-source.mjs';
import { activitySignature } from '../../../src/services/work-view/agent-view.mjs';
import { AGENT_WRITTEN_PROMPTS_FILE } from '../../../src/services/work-view/request-groups.mjs';
import { WORK_STATE_LABELS_FILE } from '../../../src/services/work-view/work-state-labels.mjs';
import { workStateRowsRevision } from '../../../src/services/work-view/shared-record-store.mjs';

const START = Date.parse('2026-10-28T00:00:00Z');
const POLL = { maxActivityAgeMs: 120_000 };
let directory, writer, source, titleCachePath;

beforeEach(() => {
  setSystemTime(START);
  directory = mkdtempSync(join(tmpdir(), 'work-view-poll-'));
  const databasePath = join(directory, 'source.db');
  titleCachePath = join(directory, 'titles.json');
  writer = new Database(databasePath);
  writer.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);
    CREATE TABLE unrelated_activity (id INTEGER PRIMARY KEY);
  `);
  source = new WorkStateSource({ databasePath, titleCachePath, ledgerDir: directory });
});

afterEach(() => {
  source.close();
  writer.close();
  Bun.gc(true);
  rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  setSystemTime();
});

test('activity heads retain row counts across ID gaps, deletions and same-size edits', () => {
  const tables = ['observations', 'session_summaries', 'tool_uses', 'user_prompts'];
  for (const table of tables) {
    writer.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, body TEXT);
      INSERT INTO ${table} VALUES (3, 'first'), (97, 'last')`);
  }
  const database = source.openDatabase();
  const initial = activitySignature(database);
  expect(initial.split('|').slice(0, 4)).toEqual(tables.map(table => `${table}:97:2`));
  expect(activitySignature(database)).toBe(initial);

  writer.exec("UPDATE observations SET body = 'edited' WHERE id = 3");
  const edited = activitySignature(database);
  expect(edited.split('|').slice(0, 4)).toEqual(initial.split('|').slice(0, 4));
  expect(edited).not.toBe(initial);

  for (const table of tables) writer.exec(`DELETE FROM ${table} WHERE id = 97`);
  expect(activitySignature(database).split('|').slice(0, 4)).toEqual(tables.map(table => `${table}:3:1`));
  for (const table of tables) writer.exec(`DELETE FROM ${table}`);
  expect(activitySignature(database).split('|').slice(0, 4)).toEqual(tables.map(table => `${table}:0:0`));
});

test('activity commits do not rebuild on every poll, but the window has a fixed deadline', () => {
  const initial = source.read(POLL).agentView.revision;
  for (let second = 1; second < 120; second++) {
    setSystemTime(START + second * 1000);
    writer.exec(`INSERT INTO unrelated_activity VALUES (${second})`);
    expect(source.read(POLL).agentView.revision).toBe(initial);
  }
  setSystemTime(START + 120_000);
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('ordinary reads still check current evidence during the polling window', () => {
  const initial = source.read(POLL).agentView.revision;
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  expect(source.read().agentView.revision).toBe(initial + 1);
});

test('a known content commit invalidates cached activity before the polling deadline', () => {
  const initial = source.read(POLL).agentView.revision;
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  expect(source.read(POLL).agentView.revision).toBe(initial);
  source.invalidateActivity();
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('work-state writes bypass the activity window', () => {
  const initial = source.read(POLL).agentView.revision;
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  const next = source.read(POLL);
  expect(next.agentView.revision).toBe(initial + 1);
  expect(next.entryCount).toBe(1);
});

test('idle reads reuse the work-state aggregate until another connection commits', () => {
  const database = source.openDatabase();
  const prepare = database.prepare.bind(database);
  let aggregateReads = 0;
  database.prepare = (sql) => {
    if (sql.includes('SELECT COUNT(*) AS count, MAX(id) AS id')) aggregateReads++;
    return prepare(sql);
  };
  const initial = source.read(POLL);
  expect(aggregateReads).toBe(1);
  for (let second = 1; second <= 5; second++) {
    setSystemTime(START + second * 1000);
    const next = source.read(POLL);
    expect(next.entryCount).toBe(initial.entryCount);
    expect(next.agentView.revision).toBe(initial.agentView.revision);
  }
  expect(aggregateReads).toBe(1);
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  expect(source.read(POLL).entryCount).toBe(1);
  expect(aggregateReads).toBe(2);
  writer.exec('DELETE FROM work_state_entries');
  expect(source.read(POLL).entryCount).toBe(0);
  expect(aggregateReads).toBe(3);
});

test('synced edits with the same row id invalidate the cached work-state aggregate', () => {
  writer.exec('ALTER TABLE work_state_entries ADD COLUMN sync_rev INTEGER DEFAULT 1');
  writer.prepare('INSERT INTO work_state_entries (id, project, list_name, fields, created_at_epoch) VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  const initial = source.read(POLL);
  writer.prepare('UPDATE work_state_entries SET fields = ?, sync_rev = sync_rev + 1 WHERE id = 1')
    .run(JSON.stringify({ task: 'Review the result', status: 'done' }));
  const edited = source.read(POLL);
  expect(edited.agentView.revision).toBe(initial.agentView.revision + 1);
  expect(edited.lists[0].tasks[0].status).toBe('done');
});

test('title-cache changes bypass the activity window', () => {
  const initial = source.read(POLL).agentView.revision;
  writeFileSync(titleCachePath, JSON.stringify({ request: 'Updated title' }));
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('ledger updates bypass the activity window', () => {
  const initial = source.read(POLL).agentView.revision;
  writeFileSync(join(directory, 'refresh.json'), JSON.stringify({ state: 'ok' }));
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('agent-written prompt exclusions refresh the cached ledger without a database write', () => {
  const initial = source.read(POLL).agentView.revision;
  const path = join(directory, AGENT_WRITTEN_PROMPTS_FILE);
  const replace = (ids) => {
    writeFileSync(path + '.tmp', JSON.stringify({ promptIds: ids }));
    renameSync(path + '.tmp', path);
  };
  replace([1]);
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
  expect([...source.ledger.agentWrittenPromptIds]).toEqual([1]);
  replace([2]);
  expect(source.read(POLL).agentView.revision).toBe(initial + 2);
  expect([...source.ledger.agentWrittenPromptIds]).toEqual([2]);
  rmSync(path);
  expect(source.read(POLL).agentView.revision).toBe(initial + 3);
  expect([...source.ledger.agentWrittenPromptIds]).toEqual([]);
  expect(source.read(POLL).agentView.revision).toBe(initial + 3);
});

test('a same-size, same-mtime atomic label replacement invalidates the live projection', () => {
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'doing' }), START);
  const path = join(directory, WORK_STATE_LABELS_FILE);
  const fixed = new Date(START);
  const replace = (state) => {
    writeFileSync(path + '.tmp', JSON.stringify({ schemaVersion: 1, labels: { 1: { state, stateP: 0.99 } }, failures: {} }) + (state === 'working' ? ' ' : ''));
    utimesSync(path + '.tmp', fixed, fixed);
    renameSync(path + '.tmp', path);
  };
  replace('finished');
  const first = source.read(POLL).agentView;
  expect(first.agents.flatMap(agent => agent.work).find(item => item.title === 'Review the result').judgedStatus).toBe('needs-review');
  const before = statSync(path);
  // The replacement has the same mtime and byte length.
  replace('working');
  const after = statSync(path);
  expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs]);
  const updated = source.read(POLL).agentView;
  expect(updated.revision).toBe(first.revision + 1);
  const task = updated.agents.flatMap(agent => agent.work).find(item => item.title === 'Review the result');
  expect(task.judgment.state).toBe('working');
  expect(task.judgedStatus).toBeNull();
  expect(source.read(POLL).agentView.revision).toBe(updated.revision);
});

test('source health is still checked while activity is cached', () => {
  source.read(POLL);
  writer.exec('DROP TABLE work_state_entries');
  const unavailable = source.read(POLL);
  expect(unavailable.source.connected).toBe(false);
});

test('reopening the source cannot reuse the old connection activity signature', () => {
  const initial = source.read(POLL).agentView.revision;
  source.close();
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('a clock rollback does not extend cached activity freshness', () => {
  const initial = source.read(POLL).agentView.revision;
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  setSystemTime(START - 1000);
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('activity freshness is not renewed by a cached database-read heartbeat', () => {
  const first = source.read(POLL).agentView.source;
  expect(first.activityCheckedAt).toBe(new Date(START).toISOString());
  setSystemTime(START + 30_000);
  const cached = source.read(POLL).agentView.source;
  expect(cached.lastCheckedAt).toBe(new Date(START + 30_000).toISOString());
  expect(cached.activityCheckedAt).toBe(first.activityCheckedAt);
  setSystemTime(START + 120_000);
  expect(source.read(POLL).agentView.source.activityCheckedAt).toBe(new Date(START + 120_000).toISOString());
});

test('the work-state revision changes when one row moves one revision higher past 2^53 or past 2^63 - 1', () => {
  writer.exec("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'");
  const insert = writer.prepare("INSERT INTO work_state_entries (project, list_name, fields, created_at_epoch, sync_rev) VALUES ('repo', 'notes', '{}', 1, ?)");
  for (const [before, after] of [['18014398509481984', '18014398509481985'], ['18446744073709551614', '18446744073709551615']]) {
    writer.exec('DELETE FROM work_state_entries');
    for (let row = 0; row < 3; row++) insert.run(before);
    const first = workStateRowsRevision(writer);
    writer.prepare('UPDATE work_state_entries SET sync_rev = ? WHERE id = (SELECT MIN(id) FROM work_state_entries)').run(after);
    expect(workStateRowsRevision(writer)).not.toBe(first);
  }
});

test('revisions summed past the integer range do not fail the read', () => {
  // sync_rev is a canonical decimal from another device; SUM past 2^63 - 1 is an SQLite "integer overflow" error.
  writer.exec("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'");
  const insert = writer.prepare("INSERT INTO work_state_entries (project, list_name, fields, created_at_epoch, sync_rev) VALUES ('repo', 'notes', '{}', 1, ?)");
  insert.run('9223372036854775807');
  insert.run('9223372036854775807');
  const snapshot = source.read();
  expect(snapshot.source.error).toBeNull();
  expect(snapshot.source.connected).toBe(true);
});

test('a ledger invalidation refreshes in-place progress edits and then reuses quiet reads', () => {
  const groupId = 'g_123456789abc';
  writeFileSync(join(directory, 'request-groups.json'), JSON.stringify({
    version: 1, groups: { [groupId]: { title: 'Test work' } }, conversations: {}, ignored: {},
  }));
  const progressDir = join(directory, 'progress');
  mkdirSync(progressDir);
  const path = join(progressDir, groupId + '.json');
  const write = percent => writeFileSync(path, JSON.stringify({ groupId, state: 'in-progress', percent }));
  write(10);
  const initial = source.read(POLL).agentView.revision;
  expect(source.ledger.progress[groupId].percent).toBe(10);
  const signature = source.ledgerSignature;
  const directoryBefore = statSync(progressDir, { bigint: true });
  write(20);
  expect(statSync(progressDir, { bigint: true }).mtimeNs).toBe(directoryBefore.mtimeNs);
  source.invalidateLedger();
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
  expect(source.ledger.progress[groupId].percent).toBe(20);
  expect(source.ledgerSignature).toBe(signature);
  expect(source.read(POLL).agentView.revision).toBe(initial + 1);
});

test('raw WAL notifications reconcile each committed version once, including in-place rows', () => {
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  const initial = source.read(POLL);
  // A native file event is not necessarily a commit.
  source.invalidateRawSource();
  expect(source.read().agentView.revision).toBe(initial.agentView.revision);
  for (const status of ['doing', 'done']) {
    writer.prepare('UPDATE work_state_entries SET fields = ? WHERE id = 1')
      .run(JSON.stringify({ task: 'Review the result', status }));
    source.invalidateRawSource();
    const changed = source.read(POLL);
    expect(changed.lists[0].tasks[0].status).toBe(status);
    // Directory and direct WAL watchers may both report this same commit.
    for (let repeat = 0; repeat < 3; repeat++) {
      source.invalidateRawSource();
      expect(source.read().agentView.revision).toBe(changed.agentView.revision);
    }
  }
  expect(source.agentRevision).toBe(initial.agentView.revision + 2);
});


test('owner precheck reuses unchanged rows without consuming a raw commit wake', () => {
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  const initial = source.read(POLL);
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  source.invalidateRawSource();
  const checked = source.read({ ...POLL, ownerStateOnly: true });
  expect(checked.agentView.revision).toBe(initial.agentView.revision);
  // A subsequent full read still reconciles the raw version even inside the
  // activity window. The precheck must not consume the event.
  expect(source.read(POLL).agentView.revision).toBe(initial.agentView.revision + 1);
});

test('owner precheck sees in-place work-state changes without needing a native wake', () => {
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', 'work', JSON.stringify({ task: 'Review the result', status: 'todo' }), START);
  const initial = source.read(POLL);
  writer.prepare('UPDATE work_state_entries SET fields = ? WHERE id = 1')
    .run(JSON.stringify({ task: 'Review the result', status: 'done' }));
  const checked = source.read({ ...POLL, ownerStateOnly: true });
  expect(checked.lists[0].tasks[0].status).toBe('done');
  expect(checked.agentView.revision).toBe(initial.agentView.revision + 1);
});


test('owner precheck does not reuse a projection with shared work-state rows', () => {
  writer.prepare('INSERT INTO work_state_entries VALUES (1, ?, ?, ?, ?)')
    .run('project', '__my_work_v1:example', '{}', START);
  const initial = source.read(POLL);
  writer.exec('INSERT INTO unrelated_activity VALUES (1)');
  source.invalidateRawSource();
  expect(source.read({ ...POLL, ownerStateOnly: true }).agentView.revision).toBe(initial.agentView.revision + 1);
});
