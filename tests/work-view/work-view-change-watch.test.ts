import { Database } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import { appendFileSync, statSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'work-view-watch-'));
  changes = 0;
  watcher = new WorkViewChangeWatch(join(dir, 'state.db'), join(dir, 'ledger'), join(dir, 'setup.json'), () => changes++);
  watcher.refresh();
  if (process.platform === 'darwin') {
    await waitForChange(0); // The helper's subscription-ready invalidation.
    changes = 0;
  }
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
  if (process.platform === 'darwin') await waitForChange(changes);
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

/**
 * Compare the actual SQLite commit against an independent Node/libuv watcher.
 * Diagnostic only: a Node event does not by itself prove the shipped worker is
 * fixed. Keep this separate from the unchanged Bun and SSE assertions.
 */
it.skipIf(process.platform !== 'darwin')('diagnoses macOS existing WAL notifications across runtimes', async () => {
  const path = join(dir, 'diagnostic.db');
  const reader = new Database(path);
  let writer: Database | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let output = '';
  try {
    reader.exec("PRAGMA journal_mode=WAL; CREATE TABLE sample (id INTEGER PRIMARY KEY, value TEXT); INSERT INTO sample VALUES (1, 'before');");
    writer = new Database(path);
    writer.exec('PRAGMA wal_autocheckpoint=0;');
    const wal = path + '-wal';
    const source = `
      const fs = require('node:fs');
      const path = require('node:path');
      const wal = process.argv[1];
      const watches = [
        fs.watch(wal, (event, name) => console.log('file', event, name)),
        fs.watch(path.dirname(wal), (event, name) => {
          if (name === path.basename(wal)) console.log('directory', event, name);
        }),
      ];
      console.log('ready');
      process.stdin.resume();
      process.stdin.on('end', () => watches.forEach(w => w.close()));
    `;
    child = spawn('node', ['-e', source, wal], { stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = new Promise<void>(resolve => child!.once('close', () => resolve()));
    child.stdout!.on('data', chunk => { output += chunk.toString(); });
    child.stderr!.on('data', chunk => { output += chunk.toString(); });
    child.on('error', err => { output += String(err); });
    const deadline = Date.now() + 2000;
    while (!output.includes('ready') && Date.now() < deadline) await Bun.sleep(20);
    expect(output).toContain('ready');
    const before = statSync(wal);
    const marker = output.length;
    writer.exec("UPDATE sample SET value='after' WHERE id=1");
    const after = statSync(wal);
    expect(reader.query('SELECT value FROM sample WHERE id=1').get()).toEqual({ value: 'after' });
    await Bun.sleep(1800);
    console.log('macOS WAL diagnostic', JSON.stringify({
      before: { size: before.size, mtimeMs: before.mtimeMs },
      after: { size: after.size, mtimeMs: after.mtimeMs },
      nodeEvents: output.slice(marker),
    }));
    child.stdin!.end();
    await exit;
  } finally {
    child?.kill();
    writer?.close();
    reader.close();
  }
}, 8000);
