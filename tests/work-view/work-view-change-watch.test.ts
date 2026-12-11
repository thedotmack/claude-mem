import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkViewChangeWatch } from '../../src/services/work-view/WorkViewChangeWatch.js';

let dir: string;
let watcher: WorkViewChangeWatch;
let changes: number;
const waitForChange = async (before: number) => {
  const deadline = Date.now() + 1500;
  while (changes === before && Date.now() < deadline) await Bun.sleep(10);
  expect(changes).toBeGreaterThan(before);
  await Bun.sleep(80); // Drain the notifications from this operation.
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'work-view-watch-'));
  changes = 0;
  watcher = new WorkViewChangeWatch(join(dir, 'state.db'), join(dir, 'ledger'), join(dir, 'setup.json'), () => changes++);
  watcher.refresh();
});

afterEach(() => { watcher.close(); rmSync(dir, { recursive: true, force: true }); });

it('notifies for database WAL creation and replacement, but not reader SHM changes', async () => {
  writeFileSync(join(dir, 'state.db-shm'), 'reader lock');
  await Bun.sleep(100);
  expect(changes).toBe(0);
  writeFileSync(join(dir, 'state.db-wal'), 'commit');
  await waitForChange(0);
  const before = changes;
  rmSync(join(dir, 'state.db-wal'));
  writeFileSync(join(dir, 'state.db-wal'), 'next commit');
  await waitForChange(before);
});

it('binds newly created ledger and progress directories and sees atomic replacements', async () => {
  mkdirSync(join(dir, 'ledger', 'progress'), { recursive: true });
  await waitForChange(0);
  const before = changes;
  writeFileSync(join(dir, 'ledger', 'story.tmp'), '{}');
  renameSync(join(dir, 'ledger', 'story.tmp'), join(dir, 'ledger', 'story.json'));
  await waitForChange(before);
  const progressBefore = changes;
  writeFileSync(join(dir, 'ledger', 'progress', 'g_abcdef123456.json'), '{}');
  await waitForChange(progressBefore);
  watcher.close();
  const stopped = changes;
  writeFileSync(join(dir, 'state.db'), 'after close');
  await Bun.sleep(100);
  expect(changes).toBe(stopped);
});

it('notifies on an external SQLite commit to an existing WAL, not merely WAL creation', async () => {
  const dbPath = join(dir, 'state.db');
  const reader = new Database(dbPath);
  let writer: Database | undefined;
  try {
    reader.exec('PRAGMA journal_mode=WAL; CREATE TABLE evidence (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO evidence VALUES (1, \'before\');');
    writer = new Database(dbPath);
    writer.exec('PRAGMA wal_autocheckpoint=0;');
    await waitForChange(0);
    // Keep both connections open so the WAL stays in place. Drain creation
    // events before taking the baseline; the next UPDATE is not a rename.
    await Bun.sleep(150);
    const before = changes;
    writer.exec("UPDATE evidence SET value='after' WHERE id=1");
    await waitForChange(before);
    expect(reader.query('SELECT value FROM evidence WHERE id=1').get()).toEqual({ value: 'after' });
  } finally {
    writer?.close();
    reader.close();
  }
});

it('observes writes to a WAL already present at subscription and after atomic replacement', async () => {
  watcher.close();
  const wal = join(dir, 'state.db-wal');
  writeFileSync(wal, 'existing');
  watcher = new WorkViewChangeWatch(join(dir, 'state.db'), null, join(dir, 'setup.json'), () => changes++);
  watcher.refresh();
  const before = changes;
  appendFileSync(wal, ' first write');
  await waitForChange(before);
  const beforeReplace = changes;
  writeFileSync(wal + '.tmp', 'replacement');
  renameSync(wal + '.tmp', wal);
  await waitForChange(beforeReplace);
  const afterReplace = changes;
  appendFileSync(wal, ' second write');
  await waitForChange(afterReplace);
  watcher.close();
  const afterClose = changes;
  appendFileSync(wal, ' closed');
  await Bun.sleep(100);
  expect(changes).toBe(afterClose);
});
