import { Database } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, symlinkSync, watch, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Diagnostic only: distinguish a missing kernel/runtime notification from a
// rejected filename or a premature read. No product fallback or release waiver.
const root = mkdtempSync(join(tmpdir(), 'work-view-wal-probe-'));
const directory = join(root, 'source');
mkdirSync(directory);
const alias = join(root, 'alias');
symlinkSync(directory, alias, 'dir');
const dbPath = join(alias, 'source.db');
const writer = spawn(process.execPath, ['-e', `
  import { Database } from 'bun:sqlite';
  import { createInterface } from 'node:readline';
  const db = new Database(process.argv[1]);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (0)");
  console.log('ready');
  for await (const line of createInterface({input: process.stdin})) {
    db.query('UPDATE probe SET value = ?').run(Number(line));
    console.log('committed');
  }
  db.close();
`, dbPath], {stdio: ['pipe', 'pipe', 'inherit']});
const writerExit = new Promise<void>((resolve, reject) => {
  writer.once('error', reject);
  writer.once('close', code => code === 0 ? resolve() : reject(new Error('writer exited: ' + code)));
});
void writerExit.catch(() => {});
const acknowledgments = createInterface({input: writer.stdout})[Symbol.asyncIterator]();
async function ack(expected: string) {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const result = await Promise.race([acknowledgments.next(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('writer acknowledgment timed out')), 5000);
    })]);
    if (result.done || result.value !== expected) throw new Error('Unexpected writer acknowledgment: ' + result.value);
  } finally { clearTimeout(timer!); }
}
let reader: Database | undefined;
const watchers: FSWatcher[] = [];
let child: ReturnType<typeof spawn> | undefined;
try {
  await ack('ready');
  reader = new Database(dbPath, { readonly: true });
  const wal = dbPath + '-wal';
  const canonical = realpathSync(directory);
  const targets = [
    { label: 'alias-dir', path: alias, recursive: false },
    { label: 'alias-recursive', path: alias, recursive: true },
    { label: 'alias-wal', path: wal, recursive: false },
    { label: 'real-dir', path: canonical, recursive: false },
    { label: 'real-recursive', path: canonical, recursive: true },
    { label: 'real-wal', path: realpathSync(wal), recursive: false },
  ];
  const start = performance.now();
  const events: Array<{runtime: string; label: string; event: string; value: number}> = [];
  const value = () => (reader!.query('SELECT value FROM probe').get() as {value: number}).value;
  function report(runtime: string, label: string, event: string, name: unknown) {
    const observed = value();
    events.push({runtime, label, event, value: observed});
    console.log(JSON.stringify({ ms: Math.round(performance.now() - start), runtime, label, event, name: name == null ? null : String(name), value: observed }));
  }
  for (const target of targets) {
    try {
      const handle = watch(target.path, {recursive: target.recursive}, (event, name) => report('bun', target.label, event, name));
      handle.on('error', error => console.log(JSON.stringify({runtime: 'bun', label: target.label, error: error.message})));
      watchers.push(handle);
    } catch (error) { console.log(JSON.stringify({runtime: 'bun', label: target.label, error: String(error)})); }
  }
  const nodeSource = `
    const fs = require('node:fs');
    const targets = JSON.parse(process.argv[1]);
    const emit = (record) => console.log(JSON.stringify(record));
    for (const target of targets) {
      try {
        const handle = fs.watch(target.path, {recursive: target.recursive},
          (event, name) => emit({label: target.label, event, name}));
        handle.on('error', error => emit({label: target.label, error: error.message}));
      } catch (error) { emit({label: target.label, error: String(error)}); }
    }
    emit({ready: true});
    process.stdin.resume();
  `;
  child = spawn('node', ['-e', nodeSource, JSON.stringify(targets)], {stdio: ['pipe', 'pipe', 'inherit']});
  const lines = createInterface({input: child.stdout!});
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Node watcher did not become ready')), 5000);
    child!.once('error', error => { clearTimeout(deadline); reject(error); });
    child!.once('exit', code => { clearTimeout(deadline); reject(new Error('Node watcher exited: ' + code)); });
    lines.on('line', line => {
      const record = JSON.parse(line);
      if (record.ready) { clearTimeout(deadline); resolve(); }
      else if (record.error) console.log(JSON.stringify({runtime: 'node', ...record}));
      else report('node', record.label, record.event, record.name);
    });
  });
  console.log(JSON.stringify({platform: process.platform, bun: Bun.version, node: 'separate process', phase: 'ready'}));
  await Bun.sleep(1100);
  for (const next of [1, 2, 3]) {
    writer.stdin.write(String(next) + '\n');
    await ack('committed');
    const metadata = statSync(wal, {bigint: true});
    const observed = value();
    if (observed !== next) throw new Error('Committed value not visible: ' + observed);
    console.log(JSON.stringify({phase: 'commit', value: next, ms: Math.round(performance.now() - start), walSize: String(metadata.size), mtimeNs: String(metadata.mtimeNs)}));
    await Bun.sleep(2200);
  }
  for (const runtime of ['bun', 'node']) {
    for (const target of targets) {
      const observed = [...new Set(events.filter(e => e.runtime === runtime && e.label === target.label).map(e => e.value))];
      console.log(JSON.stringify({phase: 'summary', runtime, label: target.label, observed}));
    }
  }
} finally {
  for (const handle of watchers) handle.close();
  if (child) {
    const exited = new Promise<void>(resolve => {
      if (child!.exitCode !== null || child!.signalCode !== null) resolve();
      else child!.once('exit', () => resolve());
    });
    child.kill();
    await exited;
  }
  reader?.close();
  writer.stdin.end();
  try { await writerExit; } finally { rmSync(root, {recursive: true, force: true}); }
}
