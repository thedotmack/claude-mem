import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from '../../helpers/temp-dir.js';
import { SharedLedgerFileWatch } from '../../../src/services/work-view/SharedLedgerFileWatch.js';

const disposals: Array<() => void> = [];
afterEach(() => { for (const dispose of disposals.splice(0).reverse()) dispose(); });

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
