import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkViewSourceWatch } from '../../../src/services/work-view/WorkViewSourceWatch.js';

let directory: string;
let source: WorkViewSourceWatch | undefined;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'work-view-watch-')); });
afterEach(() => { source?.stop(); source = undefined; rmSync(directory, { recursive: true, force: true }); });
async function until(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for a source change');
    await Bun.sleep(20);
  }
}

it('ignores unrelated files, coalesces WAL notifications and stops with the last subscriber', async () => {
  let notifications = 0;
  source = new WorkViewSourceWatch(join(directory, 'source.db'), null, () => { notifications++; });
  source.start();
  // Registering a watch may be asynchronous on some Bun platforms.
  await Bun.sleep(100);
  writeFileSync(join(directory, 'source.db-shm'), 'unrelated read lock');
  writeFileSync(join(directory, 'other.db-wal'), 'unrelated database');
  await Bun.sleep(1200);
  expect(notifications).toBe(0);
  for (let i = 0; i < 5; i++) writeFileSync(join(directory, 'source.db-wal'), String(i));
  await until(() => notifications === 1);
  expect(notifications).toBe(1);
  writeFileSync(join(directory, 'source.db-wal'), 'another write');
  await Bun.sleep(100);
  source.stop();
  await Bun.sleep(1200);
  expect(notifications).toBe(1);
}, 8000);

it('detects atomic ledger replacement and newly created progress directories', async () => {
  let notifications = 0;
  const ledger = join(directory, 'ledger');
  mkdirSync(ledger);
  source = new WorkViewSourceWatch(join(directory, 'source.db'), ledger, () => { notifications++; });
  source.start();
  await Bun.sleep(100);
  writeFileSync(join(ledger, 'temp.json'), '{}');
  renameSync(join(ledger, 'temp.json'), join(ledger, 'story.json'));
  await until(() => notifications === 1);
  const progress = join(ledger, 'progress');
  mkdirSync(progress);
  await until(() => notifications === 2);
  await Bun.sleep(100);
  writeFileSync(join(progress, 'g_123456abcdef.json'), '{}');
  await until(() => notifications === 3);
}, 10000);

it('detects committed writes to an already-open SQLite WAL without a directory entry change', async () => {
  const dbPath = join(directory, 'source.db');
  const writer = new Database(dbPath);
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1)');
    const wal = dbPath + '-wal';
    const before = statSync(wal);
    let notifications = 0;
    source = new WorkViewSourceWatch(dbPath, null, () => { notifications++; });
    source.start();
    await Bun.sleep(1200);
    expect(notifications).toBe(0);
    writer.exec('INSERT INTO items VALUES (2)');
    const after = statSync(wal);
    expect(after.ino).toBe(before.ino);
    expect(after.size).toBeGreaterThan(before.size);
    await until(() => notifications === 1);
    expect(notifications).toBe(1);
  } finally {
    source?.stop();
    writer.close();
  }
}, 8000);
