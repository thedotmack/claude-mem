import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkViewSourceWatch } from '../../../src/services/work-view/WorkViewSourceWatch.js';
import { NodeDatabaseWatch } from '../../../src/services/work-view/NodeDatabaseWatch.js';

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
  // Darwin's native subscription performs one catch-up on readiness.
  if (process.platform === 'darwin') {
    await until(() => notifications === 1);
    notifications = 0;
  }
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
}, 12000);

it('detects atomic ledger replacement and newly created progress directories', async () => {
  let notifications = 0;
  const ledger = join(directory, 'ledger');
  mkdirSync(ledger);
  source = new WorkViewSourceWatch(join(directory, 'source.db'), ledger, () => { notifications++; });
  source.start();
  await Bun.sleep(100);
  if (process.platform === 'darwin') {
    await until(() => notifications === 1);
    notifications = 0;
  }
  writeFileSync(join(ledger, 'temp.json'), '{}');
  renameSync(join(ledger, 'temp.json'), join(ledger, 'story.json'));
  await until(() => notifications === 1);
  const progress = join(ledger, 'progress');
  mkdirSync(progress);
  await until(() => notifications === 2);
  await Bun.sleep(100);
  writeFileSync(join(progress, 'g_123456abcdef.json'), '{}');
  await until(() => notifications === 3);
}, 14000);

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
    if (process.platform === 'darwin') {
      await until(() => notifications === 1);
      notifications = 0;
    }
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
}, 12000);

// Exercise the actual native helper even on Linux CI. The macOS route and
// source-watch tests above prove it is wired into the real publication path.
it.skipIf(process.platform === 'win32')('native helper observes an open WAL, reattaches on replacement and stops', async () => {
  const dbPath = join(directory, 'native.db');
  const writer = new Database(dbPath);
  let ready = false;
  let notifications = 0;
  const helper = new NodeDatabaseWatch([dbPath, dbPath + '-wal', dbPath + '-journal'],
    () => { notifications++; }, () => { ready = true; });
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1)');
    helper.start();
    await until(() => ready);
    expect(notifications).toBe(0);
    writer.exec('INSERT INTO items VALUES (2)');
    await until(() => notifications > 0);
    const journal = dbPath + '-journal';
    writeFileSync(journal, 'one');
    await Bun.sleep(150);
    const replacement = join(directory, 'replacement');
    writeFileSync(replacement, 'two');
    renameSync(replacement, journal);
    await Bun.sleep(150);
    const before = notifications;
    writeFileSync(journal, 'three');
    await until(() => notifications > before);
    helper.stop();
    const stopped = notifications;
    writer.exec('INSERT INTO items VALUES (3)');
    await Bun.sleep(200);
    expect(notifications).toBe(stopped);
  } finally {
    helper.stop();
    writer.close();
  }
}, 14000);

it.skipIf(process.platform === 'win32')('missing native helper is nonfatal and stop permits a new generation', async () => {
  const helper = new NodeDatabaseWatch([join(directory, 'db')], () => {
    throw new Error('unexpected notification');
  }, () => {}, join(directory, 'missing-node'));
  try {
    helper.start();
    await Bun.sleep(100);
    helper.start();
    helper.stop();
    helper.start();
    await Bun.sleep(100);
  } finally {
    helper.stop();
  }
});

it.skipIf(process.platform === 'win32')('native helper receives multiple commits from a separate process while WAL stays open', async () => {
  const dbPath = join(directory, 'external.db');
  const writer = new Database(dbPath);
  let ready = false;
  let notifications = 0;
  const helper = new NodeDatabaseWatch([dbPath, dbPath + '-wal', dbPath + '-journal'],
    () => { notifications++; }, () => { ready = true; });
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1)');
    const inode = statSync(dbPath + '-wal').ino;
    helper.start();
    await until(() => ready);
    for (let id = 2; id <= 4; id++) {
      const before = notifications;
      const child = Bun.spawn([process.execPath, '-e', "import { Database } from 'bun:sqlite'; const db = new Database(process.argv[1]); db.exec('PRAGMA wal_autocheckpoint=0'); db.prepare('INSERT INTO items VALUES (?)').run(Number(process.argv[2])); db.close();", dbPath, String(id)], { stdout: 'ignore', stderr: 'inherit' });
      expect(await child.exited).toBe(0);
      expect(statSync(dbPath + '-wal').ino).toBe(inode);
      await until(() => notifications > before);
      await Bun.sleep(200);
    }
    expect(writer.query('SELECT count(*) AS n FROM items').get()).toEqual({ n: 4 });
  } finally {
    helper.stop();
    writer.close();
  }
}, 18000);

it('publishes during sustained WAL writes rather than waiting for a quiet period', async () => {
  const dbPath = join(directory, 'busy.db');
  const writer = new Database(dbPath);
  let notifications = 0;
  let interval: ReturnType<typeof setInterval> | undefined;
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE items (id INTEGER PRIMARY KEY)');
    writer.exec('INSERT INTO items DEFAULT VALUES');
    source = new WorkViewSourceWatch(dbPath, null, () => { notifications++; });
    source.start();
    if (process.platform === 'darwin') await until(() => notifications > 0);
    await Bun.sleep(1200);
    const before = notifications;
    let writes = 0;
    interval = setInterval(() => {
      writer.exec('INSERT INTO items DEFAULT VALUES');
      writes++;
    }, 40);
    await Bun.sleep(3500);
    // Continuous activity must not starve publication, and it must not
    // trigger a projection for every single transaction.
    expect(writes).toBeGreaterThan(40);
    expect(notifications - before).toBeGreaterThanOrEqual(2);
    expect(notifications - before).toBeLessThanOrEqual(4);
  } finally {
    if (interval) clearInterval(interval);
    source?.stop();
    writer.close();
  }
}, 15000);

it('attaches a newly created ledger and its replacement without waiting for reconciliation', async () => {
  const ledger = join(directory, 'late-ledger');
  let notifications = 0;
  source = new WorkViewSourceWatch(join(directory, 'source.db'), ledger, () => { notifications++; });
  source.start();
  if (process.platform === 'darwin') await until(() => notifications > 0);
  await Bun.sleep(1200);
  let before = notifications;
  mkdirSync(ledger);
  await until(() => notifications > before);
  await Bun.sleep(100);
  before = notifications;
  writeFileSync(join(ledger, 'story.json'), '{}');
  await until(() => notifications > before);
  await Bun.sleep(100);
  before = notifications;
  renameSync(ledger, join(directory, 'old-ledger'));
  mkdirSync(ledger);
  await until(() => notifications > before);
  await Bun.sleep(100);
  before = notifications;
  writeFileSync(join(ledger, 'story.json'), '{"new":true}');
  await until(() => notifications > before);
}, 18000);
