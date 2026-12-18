import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { once, EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeDirectFileWatch } from '../../../src/services/work-view/node-direct-file-watch.js';

function next(emitter: EventEmitter, name = 'wake') {
  return once(emitter, name, { signal: AbortSignal.timeout(5000) });
}

test('direct native bridge shares one child, delivers successive WAL commits, and stays idle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'node-wal-watch-'));
  const path = join(root, 'source.db');
  const db = new Database(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE source(value INTEGER); INSERT INTO source VALUES (0)');
  const reader = new Database(path, { readonly: true });
  const other = join(root, 'other-wal');
  writeFileSync(other, '0');
  const broker = new NodeDirectFileWatch(Bun.which('node')!);
  const events = new EventEmitter();
  const secondary = new EventEmitter();
  let wakes = 0;
  const watch = broker.subscribe(path + '-wal', () => {
    wakes++;
    events.emit('wake', (reader.query('SELECT value FROM source').get() as {value: number}).value);
  });
  const firstChild = (broker as any).child;
  const second = broker.subscribe(other, () => secondary.emit('wake'));
  try {
    await Promise.all([next(events), next(secondary)]);
    expect((broker as any).child).toBe(firstChild);
    for (const value of [1, 2, 3]) {
      const changed = next(events);
      db.query('UPDATE source SET value = ?').run(value);
      expect((await changed)[0]).toBe(value);
      await Bun.sleep(120); // drain any duplicate native notification before next commit
    }
    const baseline = wakes;
    await Bun.sleep(300);
    expect(wakes).toBe(baseline);
    watch.close();
    expect((broker as any).child).toBe(firstChild);
    const changed = next(secondary);
    writeFileSync(other, '1');
    await changed;
    expect(wakes).toBe(baseline);
    const closed = next(firstChild, 'close');
    second.close();
    await closed;
    expect((broker as any).child).toBeUndefined();
  } finally {
    watch.close();
    second.close();
    reader.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
}, 20000);

test('a lost helper reports closure and the next subscription catches up', async () => {
  const root = mkdtempSync(join(tmpdir(), 'node-wal-watch-loss-'));
  const path = join(root, 'source-wal');
  writeFileSync(path, '0');
  const broker = new NodeDirectFileWatch(Bun.which('node')!);
  const events = new EventEmitter();
  const watch = broker.subscribe(path, () => events.emit('wake'));
  let replacement: ReturnType<typeof broker.subscribe> | undefined;
  try {
    await next(events);
    const old = (broker as any).child;
    const lost = next(watch, 'close');
    old.kill();
    await lost;
    watch.close();
    writeFileSync(path, '1');
    replacement = broker.subscribe(path, () => events.emit('wake'));
    await next(events);
    expect((broker as any).child).not.toBe(old);
    const changed = next(events);
    writeFileSync(path, '2');
    await changed;
  } finally {
    watch.close();
    replacement?.close();
    rmSync(root, {recursive: true, force: true});
  }
}, 15000);
