import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, writeFileSync, renameSync, readFileSync, existsSync, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTempDir } from '../../helpers/temp-dir.js';
import { externalWorkCommitSignalPath } from '../../../src/services/work-view/external-commit-signal.js';
import { LocalReviewStore } from '../../../src/services/work-view/review-store.js';
import { SharedLedgerFileWatch } from '../../../src/services/work-view/SharedLedgerFileWatch.js';
import { RuleEvidenceFileWatch } from '../../../src/services/work-view/RuleEvidenceFileWatch.js';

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

test('a repeated native watch loss recovers without another filesystem event or sweep', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  let wakes = 0;
  const watch = new SharedLedgerFileWatch(directory, () => { wakes++; });
  disposals.push(() => watch.close());
  watch.refresh();
  const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  subscriptions.get('ledger')!.watcher.emit('error', new Error('first loss'));
  subscriptions.get('ledger')!.watcher.emit('error', new Error('repeated loss'));
  expect(subscriptions.has('ledger')).toBe(false); // no immediate spin
  const deadline = Date.now() + 2500;
  while (!subscriptions.has('ledger') && Date.now() < deadline) await Bun.sleep(20);
  expect(subscriptions.has('ledger')).toBe(true);
  const baseline = wakes;
  await Bun.sleep(750);
  expect(wakes).toBe(baseline); // no idle sweep after recovery
  writeFileSync(join(directory, 'story.json'), '{}');
  const changed = Date.now() + 3000;
  while (wakes === baseline && Date.now() < changed) await Bun.sleep(20);
  expect(wakes).toBeGreaterThan(baseline);
}, 8000);

test('an initial native watch refusal recovers without an external change or idle sweep', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  const nativeWatch = fs.watch;
  let refused = false;
  const spy = spyOn(fs, 'watch').mockImplementation(((path: Parameters<typeof nativeWatch>[0], ...args: unknown[]) => {
    if (path === directory && !refused) {
      refused = true;
      throw Object.assign(new Error('simulated exhausted watch capacity'), { code: 'ENOSPC' });
    }
    return Reflect.apply(nativeWatch, fs, [path, ...args]);
  }) as typeof nativeWatch);
  disposals.push(() => spy.mockRestore());
  let wakes = 0;
  const watcher = new SharedLedgerFileWatch(directory, () => { wakes++; });
  disposals.push(() => watcher.close());
  watcher.refresh();
  const subscriptions = (watcher as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  expect(refused).toBe(true);
  expect(subscriptions.has('ledger')).toBe(false);
  const deadline = Date.now() + 2000;
  while (!subscriptions.has('ledger') && Date.now() < deadline) await Bun.sleep(20);
  expect(subscriptions.has('ledger')).toBe(true);
  expect(wakes).toBeGreaterThan(0);
  const baseline = wakes;
  await Bun.sleep(750);
  expect(wakes).toBe(baseline);
  writeFileSync(join(directory, 'story.json'), '{}');
  const changed = Date.now() + 3000;
  while (wakes === baseline && Date.now() < changed) await Bun.sleep(20);
  expect(wakes).toBeGreaterThan(baseline);
}, 8000);

test('an early refresh consumes an owed recovery before its timer can wake a healthy watcher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  let wakes = 0;
  const watcher = new SharedLedgerFileWatch(directory, () => { wakes++; });
  disposals.push(() => watcher.close());
  watcher.refresh();
  const subscriptions = (watcher as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  subscriptions.get('ledger')!.watcher.emit('error', new Error('first loss'));
  subscriptions.get('ledger')!.watcher.emit('error', new Error('repeated loss'));
  expect(subscriptions.has('ledger')).toBe(false);
  const before = wakes;
  watcher.refresh();
  expect(subscriptions.has('ledger')).toBe(true);
  expect(wakes).toBe(before + 1); // catch up immediately, not on the old timer
  const timers = (watcher as unknown as { recoveryTimers: Map<string, unknown> }).recoveryTimers;
  expect(timers.has('ledger')).toBe(false);
  const baseline = wakes;
  await Bun.sleep(750);
  expect(wakes).toBe(baseline);
}, 5000);

test('closing a watcher cancels an owed recovery without another wake', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-watch-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  let wakes = 0;
  const watch = new SharedLedgerFileWatch(directory, () => { wakes++; });
  disposals.push(() => watch.close());
  watch.refresh();
  const subscriptions = (watch as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  subscriptions.get('ledger')!.watcher.emit('error', new Error('first loss'));
  subscriptions.get('ledger')!.watcher.emit('error', new Error('repeated loss'));
  watch.close();
  const baseline = wakes;
  await Bun.sleep(500);
  expect(subscriptions.size).toBe(0);
  expect(wakes).toBe(baseline);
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

test('a direct rename keeps recovery owed when reopening the existing file is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-direct-retry-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  const name = 'source.db-wal';
  const file = join(directory, name);
  writeFileSync(file, 'before');
  const nativeWatch = fs.watch;
  let notify!: (event: string, filename: string) => void;
  let refuse = false;
  const spy = spyOn(fs, 'watch').mockImplementation(((path: Parameters<typeof nativeWatch>[0], ...args: unknown[]) => {
    if (path === file) {
      if (refuse) {
        refuse = false;
        throw Object.assign(new Error('simulated watch refusal after rename'), { code: 'ENOSPC' });
      }
      notify = args.at(-1) as typeof notify;
    }
    return Reflect.apply(nativeWatch, fs, [path, ...args]);
  }) as typeof nativeWatch);
  disposals.push(() => spy.mockRestore());
  let wakes = 0;
  const watcher = new SharedLedgerFileWatch(directory, () => { wakes++; },
    filename => filename === name, false, [name], () => undefined);
  disposals.push(() => watcher.close());
  watcher.refresh();
  const state = watcher as unknown as {
    subscriptions: Map<string, { watcher: FSWatcher }>;
    recoveryTimers: Map<string, unknown>;
  };
  const key = 'file:' + name;
  const original = state.subscriptions.get(key)!.watcher;
  // Deliver the native rename callback without a concurrent directory event
  // masking the recovery loss. The replacement already exists.
  refuse = true;
  notify('rename', name);
  expect(state.subscriptions.has(key)).toBe(false);
  expect(state.recoveryTimers.has(key)).toBe(true);
  const deadline = Date.now() + 2500;
  while (!state.subscriptions.has(key) && Date.now() < deadline) await Bun.sleep(20);
  expect(state.subscriptions.get(key)?.watcher).toBeDefined();
  expect(state.subscriptions.get(key)?.watcher).not.toBe(original);
  expect(state.recoveryTimers.has(key)).toBe(false);
  const baseline = wakes;
  await Bun.sleep(750);
  expect(wakes).toBe(baseline);
  writeFileSync(file, 'after recovery');
  const changed = Date.now() + 3000;
  while (wakes === baseline && Date.now() < changed) await Bun.sleep(20);
  expect(wakes).toBeGreaterThan(baseline);
}, 8000);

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


test('receives two external commit signals while the writer keeps SQLite open, independently of WAL events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-commit-watch-'));
  disposals.push(() => removeTempDir(root));
  const dbPath = join(root, 'source.db');
  const markerName = 'source.db.work-view-commit';
  expect(externalWorkCommitSignalPath(dbPath)).toBe(join(root, markerName));
  let wake: (() => void) | undefined;
  const markerPath = join(root, markerName);
  let lastMarker: string | undefined;
  const watcher = new SharedLedgerFileWatch(root, () => {
    if (!existsSync(markerPath)) return;
    const current = readFileSync(markerPath, 'utf8');
    if (current === lastMarker) return;
    lastMarker = current;
    wake?.();
  }, name => name === markerName, false, [markerName]);
  disposals.push(() => watcher.close());
  watcher.refresh();
  const child = Bun.spawn([process.execPath, '-e', `
    import { Database } from 'bun:sqlite';
    import { signalExternalWorkCommit } from './src/services/work-view/external-commit-signal.ts';
    import { createInterface } from 'node:readline';
    const db = new Database(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE work (value INTEGER)');
    for await (const line of createInterface({input: process.stdin})) {
      db.query('INSERT INTO work VALUES (?)').run(Number(line));
      signalExternalWorkCommit(db);
      console.log('committed');
    }
    db.close();
  `, dbPath], { stdin: 'pipe', stdout: 'ignore', stderr: 'inherit' });
  try {
    // The watcher accepts the marker only; writes to DB, WAL, or SHM cannot
    // satisfy these promises. Both commits occur before the child exits.
    for (const value of [1, 2]) {
      let timeout: ReturnType<typeof setTimeout>;
      const seen = new Promise<void>(resolve => { wake = resolve; });
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Missing explicit commit wake: ' + value)), 6500);
      });
      try {
        child.stdin.write(String(value) + '\n');
        child.stdin.flush();
        await Promise.race([seen, deadline]);
      } finally { clearTimeout(timeout!); wake = undefined; }
      expect(lastMarker).toMatch(/^[0-9a-f-]{36}$/);
      await Bun.sleep(250);
    }
  } finally { child.stdin.end(); await child.exited; }
}, 20000);

test('owned review sidecar commits emit an opaque wake; no-op mutations do not', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-commit-signal-'));
  disposals.push(() => removeTempDir(root));
  const path = join(root, 'reviews.db');
  const marker = externalWorkCommitSignalPath(path);
  const store = new LocalReviewStore(path);
  disposals.push(() => store.close());
  store.set('request', 'old', false);
  expect(existsSync(marker)).toBe(false);
  store.set('request', 'old', true);
  const first = readFileSync(marker, 'utf8');
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  store.setOverride('request', 'old', true);
  const second = readFileSync(marker, 'utf8');
  expect(second).not.toBe(first);
  store.adoptFingerprint('request', 'old', 'new');
  const third = readFileSync(marker, 'utf8');
  expect(third).not.toBe(second);
  expect(store.read('request', 'new').checked).toBe(true);
  expect(store.readOverride('request', 'new')?.checked).toBe(true);
  store.adoptFingerprint('request', 'old', 'new');
  store.set('request', 'old', false);
  expect(readFileSync(marker, 'utf8')).toBe(third);
  store.set('request', 'new', false);
  expect(readFileSync(marker, 'utf8')).not.toBe(third);
  expect(store.read('request', 'new').checked).toBe(false);
});


test('awaits native close events for retired and current handles without waking', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ledger-close-'));
  disposals.push(() => removeTempDir(root));
  const directory = join(root, 'work-view');
  mkdirSync(directory);
  let wakes = 0;
  const watcher = new SharedLedgerFileWatch(directory, () => { wakes++; });
  disposals.push(() => watcher.close());
  watcher.refresh();
  const subscriptions = (watcher as unknown as { subscriptions: Map<string, { watcher: FSWatcher }> }).subscriptions;
  const original = subscriptions.get('ledger')!.watcher;
  // Simulate the retirement path without requiring Windows to rename an
  // actively watched directory. The handles and close events are real.
  let observed = 0;
  original.on('close', () => { observed++; });
  (watcher as any).drop('ledger');
  watcher.refresh();
  const replacement = subscriptions.get('ledger')!.watcher;
  expect(replacement).not.toBe(original);
  const remaining = Array.from(subscriptions.values(), sub => sub.watcher);
  for (const handle of remaining) handle.on('close', () => { observed++; });
  const baseline = wakes;
  const closing = watcher.close();
  expect(watcher.close()).toBe(closing);
  await closing;
  expect(observed).toBe(remaining.length + 1);
  expect(wakes).toBe(baseline);
});

// Isolate the native Windows fixture lock without a route, SQLite, HTTP, or
// the retrying temp-dir helper masking the first deletion attempt.
for (const mode of ['native-pair', 'shared-ledger', 'rule-evidence', 'combined', 'recursive-root', 'combined-inputs'] as const) {
  test(`releases the fixture root immediately after ${mode} watcher closure`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'watch-close-isolation-'));
    disposals.push(() => removeTempDir(root));
    const ledger = join(root, 'ledger');
    mkdirSync(ledger);
    const closures: Array<() => Promise<void>> = [];
    try {
      if (mode === 'native-pair') {
        for (const directory of [root, ledger, ledger]) {
          const watcher = fs.watch(directory, { persistent: false }, () => {});
          const closed = new Promise<void>(resolve => watcher.on('close', resolve));
          closures.push(() => { watcher.close(); return closed; });
        }
      }
      if (mode === 'recursive-root' || mode === 'combined-inputs') {
        // Routes watch the data directory recursively on Windows when exact
        // source/review inputs are configured. The previous bare and combined
        // cases did not cover that native path or its nested ledger handles.
        const inputs = ['source.db', 'source.db-wal', 'private-review.db'];
        for (const name of inputs) writeFileSync(join(root, name), 'synthetic');
        mkdirSync(join(ledger, 'owner-goals', '2026-12-11'), { recursive: true });
        writeFileSync(join(ledger, 'owner-goals', '2026-12-11', 'owner-prompts.md'), 'synthetic');
        if (mode === 'recursive-root') {
          for (const path of [root, root]) {
            const watcher = fs.watch(path, { persistent: false, recursive: true }, () => {});
            const closed = new Promise<void>(resolve => watcher.on('close', resolve));
            closures.push(() => { watcher.close(); return closed; });
          }
        } else {
          for (const names of [inputs.slice(0, 2), inputs.slice(2), [externalWorkCommitSignalPath('source.db')]]) {
            const watcher = new SharedLedgerFileWatch(root, () => {}, name => names.includes(name), false, names);
            closures.push(() => watcher.close());
            watcher.refresh();
          }
        }
      }
      if (mode === 'shared-ledger' || mode === 'combined' || mode === 'combined-inputs') {
        const watcher = new SharedLedgerFileWatch(ledger, () => {});
        closures.push(() => watcher.close());
        watcher.refresh();
      }
      if (mode === 'rule-evidence' || mode === 'combined' || mode === 'combined-inputs') {
        const watcher = new RuleEvidenceFileWatch(ledger, () => {});
        closures.push(() => watcher.close());
        watcher.refresh(); // owner-goals absent except in the combined-inputs case
      }
    } finally {
      await Promise.all(closures.map(close => close()));
    }
    // No delay, no retries, no changed delivery assertions. If this fails,
    // afterEach still attempts cleanup without masking the failed assertion.
    fs.rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  });
}
