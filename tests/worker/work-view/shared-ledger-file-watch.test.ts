import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, renameSync, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from '../../helpers/temp-dir.js';
import { SharedLedgerFileWatch } from '../../../src/services/work-view/SharedLedgerFileWatch.js';

const disposals: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });

for (const event of ['error', 'close'] as const) {
  test(`a watcher ${event} re-arms before the next external edit without a sweep`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
    disposals.push(() => removeTempDir(root));
    const directory = join(root, 'work-view');
    mkdirSync(directory);
    let wakes = 0;
    const watch = new SharedLedgerFileWatch(directory, () => { wakes++; });
    disposals.push(() => watch.close());
    watch.refresh();
    const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
    const original = subscriptions.get('ledger')!.watcher;
    if (event === 'error') original.emit('error', new Error('simulated watch loss'));
    else original.emit('close');
    expect(subscriptions.get('ledger')?.watcher).toBeDefined();
    expect(subscriptions.get('ledger')?.watcher).not.toBe(original);
    expect(wakes).toBeGreaterThan(0);
    await Bun.sleep(100);
    const baseline = wakes;
    writeFileSync(join(directory, 'story.json'), JSON.stringify({ narrative: 'external edit' }));
    const deadline = Date.now() + 3000;
    while (wakes === baseline && Date.now() < deadline) await Bun.sleep(20);
    expect(wakes).toBeGreaterThan(baseline);
    watch.close();
    expect(subscriptions.size).toBe(0);
  });
}

test('repeated watch loss does not spin; a later refresh can recover it', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  const watch = new SharedLedgerFileWatch(directory, () => {});
  disposals.push(() => watch.close());
  watch.refresh();
  const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  subscriptions.get('ledger')!.watcher.emit('error', new Error('first loss'));
  subscriptions.get('ledger')!.watcher.emit('error', new Error('repeated loss'));
  expect(subscriptions.has('ledger')).toBe(false);
  watch.refresh();
  expect(subscriptions.has('ledger')).toBe(true);
});

test('direct file subscriptions re-arm after replacement and close with the directory watcher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-direct-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  const file = join(directory, 'source.db-wal');
  writeFileSync(file, 'before');
  let wakes = 0;
  const watch = new SharedLedgerFileWatch(directory, () => { wakes++; },
    name => name === 'source.db-wal', false, ['source.db-wal']);
  disposals.push(() => watch.close());
  watch.refresh();
  const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  const key = 'file:source.db-wal';
  const original = subscriptions.get(key)?.watcher;
  expect(original).toBeDefined();
  // Exercise a native modification rather than emitting a synthetic Bun event.
  const baseline = wakes;
  writeFileSync(file, 'modified');
  const changed = Date.now() + 3000;
  while (wakes === baseline && Date.now() < changed) await Bun.sleep(20);
  expect(wakes).toBeGreaterThan(baseline);
  writeFileSync(join(directory, 'replacement'), 'after');
  renameSync(join(directory, 'replacement'), file);
  const deadline = Date.now() + 3000;
  while (subscriptions.get(key)?.watcher === original && Date.now() < deadline) await Bun.sleep(20);
  expect(subscriptions.get(key)?.watcher).toBeDefined();
  expect(subscriptions.get(key)?.watcher).not.toBe(original);
  const replacement = subscriptions.get(key)!.watcher;
  replacement.emit('error', new Error('simulated direct watch loss'));
  expect(subscriptions.get(key)?.watcher).toBeDefined();
  expect(subscriptions.get(key)?.watcher).not.toBe(replacement);
  watch.close();
  expect(subscriptions.size).toBe(0);
});

test('a parent directory metadata change does not wake unchanged ledger inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-parent-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  let wakes = 0;
  const watch = new SharedLedgerFileWatch(directory, () => { wakes++; }, name => name === 'source.db', false);
  disposals.push(() => watch.close());
  watch.refresh();
  const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  const original = subscriptions.get('ledger')!.watcher;
  const parentChanged = (name?: string) => (watch as unknown as { parentChanged(name?: string): boolean }).parentChanged(name);
  // Windows may notify the parent that the directory itself changed when a child
  // (including the excluded share registry) is written.
  expect(parentChanged('work-view')).toBe(false);
  expect(parentChanged()).toBe(false);
  expect(subscriptions.get('ledger')!.watcher).toBe(original);
  // A genuinely replaced directory must still wake and bind its new inode.
  renameSync(directory, join(root, 'old'));
  mkdirSync(directory);
  expect(parentChanged('work-view')).toBe(true);
  expect(subscriptions.get('ledger')!.watcher).not.toBe(original);
});
