import { spawn, type ChildProcess } from 'node:child_process';
import { logger } from '../../utils/logger.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';

// Bun on macOS can miss writes to open files (see transcripts/watcher.ts).
// Node's native file watcher is an optional event source for those inodes.
// The script is fixed, paths are arguments, and no credentials are inherited.
// A closed parent stdin also stops the child, including after a parent crash.
const WATCH_SCRIPT = String.raw`
const { watch, statSync } = require('node:fs');
const { basename, dirname } = require('node:path');
const files = process.argv.slice(1);
const parent = dirname(files[0]);
const names = new Set(files.map(p => basename(p)));
const watches = new Map();
let blocked = false;
let dirty = false;
function notify() {
  if (blocked) { dirty = true; return; }
  blocked = !process.stdout.write('change\n');
}
process.stdout.on('drain', () => {
  blocked = false;
  if (dirty) { dirty = false; notify(); }
});
function detach(path) {
  const previous = watches.get(path);
  if (!previous) return;
  watches.delete(path);
  previous.watcher.close();
}
function reconcile() {
  for (const path of files) {
    try {
      const stat = statSync(path);
      const identity = stat.dev + ':' + stat.ino;
      if (watches.get(path)?.identity === identity) continue;
      detach(path);
      const watcher = watch(path, event => {
        if (watches.get(path)?.watcher !== watcher) return;
        if (event === 'rename') { detach(path); reconcile(); }
        notify();
      });
      watches.set(path, { identity, watcher });
      watcher.on('error', () => {
        if (watches.get(path)?.watcher !== watcher) return;
        detach(path);
        notify();
      });
    } catch (error) {
      detach(path);
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
// macOS directory watches use FSEvents; file watches use kqueue.
// Request recursive FSEvents explicitly (only direct target names are accepted).
const directory = watch(parent, { recursive: process.platform === 'darwin' }, (_event, name) => {
  if (name != null && !names.has(name.toString())) return;
  reconcile();
  notify();
});
directory.on('error', () => process.exit(1));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
reconcile();
// fs.watch has no OS-registration-ready event. On Darwin allow FSEvents
// to settle before declaring readiness, then the parent catches up once.
// This is a subscription-start barrier, never a recurring data check.
if (process.platform === 'darwin') setTimeout(() => process.stdout.write('ready\n'), 1000);
else process.stdout.write('ready\n');
`;

export class NodeDatabaseWatch {
  private child: ChildProcess | null = null;
  private unavailable = false;

  constructor(
    private readonly files: string[],
    private readonly changed: () => void,
    private readonly ready: () => void = () => {},
    private readonly command = 'node',
  ) {}

  /** Called on connect and the existing reconciliation heartbeat, not a new timer. */
  start(): void {
    if (this.child || this.unavailable) return;
    const child = spawn(this.command, ['--input-type=commonjs', '-e', WATCH_SCRIPT, '--', ...this.files], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: sanitizeEnv({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }),
    });
    this.child = child;
    let pending = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (this.child !== child) return;
      pending += chunk;
      // Only the fixed helper protocol is accepted, including split pipe frames.
      if (pending.length > 65536) { child.kill(); return; }
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (line === 'change') this.changed();
        else if (line === 'ready') this.ready();
      }
    });
    child.stdin?.on('error', () => {}); // A child that exits early can close its pipe.
    child.on('error', error => {
      if (this.child !== child) return;
      this.child = null;
      this.unavailable = (error as NodeJS.ErrnoException).code === 'ENOENT';
      logger.debug('WORKER', 'Native database watch unavailable; heartbeat will reconcile', {
        error: error.message,
      });
    });
    child.on('exit', code => {
      if (this.child !== child) return;
      this.child = null;
      logger.debug('WORKER', 'Native database watch exited; heartbeat will reconcile', { code });
    });
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.unavailable = false;
    if (child) {
      child.stdin?.end();
      child.kill();
    }
  }
}
