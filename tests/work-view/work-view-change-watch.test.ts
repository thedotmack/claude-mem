import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
