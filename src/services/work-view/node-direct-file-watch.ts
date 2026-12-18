import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { logger } from '../../utils/logger.js';

type Change = (event: 'change' | 'rename') => void;
type Watch = EventEmitter & { close(): void };
type Subscription = { watch: Watch; change: Change; timer: ReturnType<typeof setTimeout> };

// The bridge exchanges only subscription IDs, local paths, and native event
// types. No SQLite content, timers for file reads, or network connections.
// A direct Node fs.watch sees macOS vnode writes Bun 1.4.4 missed in CI.
const helper = `
const fs = require('node:fs');
const lines = require('node:readline').createInterface({input: process.stdin});
const watches = new Map();
const emit = (id, event) => process.stdout.write(JSON.stringify({id,event}) + '\\n');
function drop(id) {
  const old = watches.get(id);
  watches.delete(id);
  old?.close();
}
lines.on('line', line => {
  const {id,path} = JSON.parse(line);
  drop(id);
  if (typeof path !== 'string') return;
  try {
    const handle = fs.watch(path, event => emit(id,event));
    watches.set(id,handle);
    handle.on('error', () => { if (watches.get(id) === handle) {drop(id); emit(id,'lost');} });
    handle.on('close', () => { if (watches.get(id) === handle) {watches.delete(id); emit(id,'lost');} });
    emit(id,'ready');
  } catch { emit(id,'lost'); }
});
lines.on('close', () => { for (const id of watches.keys()) drop(id); });
`;

/** One helper per worker, only while direct-file subscriptions exist. */
export class NodeDirectFileWatch {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private readonly subscriptions = new Map<number, Subscription>();

  constructor(private readonly executable: string) {}

  subscribe(path: string, change: Change): Watch {
    const child = this.child ?? this.start();
    const id = ++this.nextId;
    const watcher = Object.assign(new EventEmitter(), { close: () => {
      if (!this.subscriptions.delete(id)) return;
      clearTimeout(timer);
      if (this.child !== child) return;
      if (this.subscriptions.size === 0) this.stop(child);
      else this.send(child, {id});
    } });
    // This deadline is owed by an unacknowledged subscription, not a sweep.
    const timer = setTimeout(() => this.fail(child), 5000);
    timer.unref?.();
    this.subscriptions.set(id, {watch: watcher, change, timer});
    this.send(child, {id, path});
    return watcher;
  }

  private start(): ChildProcessWithoutNullStreams {
    // Never inherit Node's executable options or resolve relative commands
    // inside the user's project. The helper does not require project modules.
    const env = {...process.env};
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const child = spawn(this.executable, ['-e', helper], {
      cwd: homedir(), env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stderr.resume();
    const lines = createInterface({input: child.stdout});
    lines.on('line', line => {
      if (this.child !== child) return;
      let record: {id: number; event: string};
      try { record = JSON.parse(line); } catch { this.fail(child); return; }
      const sub = this.subscriptions.get(record.id);
      if (!sub) return; // retired subscription
      if (record.event === 'ready') {
        clearTimeout(sub.timer);
        // Reconcile once after the child is listening, including commits
        // between the caller's initial snapshot and native registration.
        sub.change('change');
      } else if (record.event === 'change' || record.event === 'rename') {
        sub.change(record.event);
      } else if (record.event === 'lost') {
        clearTimeout(sub.timer);
        sub.watch.emit('close'); // use the existing watch recovery/backoff
      } else this.fail(child);
    });
    child.once('error', () => this.fail(child));
    child.once('close', () => this.fail(child));
    child.stdin.on('error', () => this.fail(child));
    return child;
  }

  private send(child: ChildProcessWithoutNullStreams, record: {id: number; path?: string}): void {
    child.stdin.write(JSON.stringify(record) + '\n', error => { if (error) this.fail(child); });
  }

  private stop(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = undefined;
    child.stdin.end(); // child also exits when parent dies and closes stdin
    child.kill();
  }

  private fail(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    const lost = [...this.subscriptions.values()];
    this.subscriptions.clear();
    this.stop(child);
    for (const sub of lost) {
      clearTimeout(sub.timer);
      sub.watch.emit('close');
    }
  }
}

let broker: NodeDirectFileWatch | undefined;
let warned = false;
export function macNativeWalWatch(path: string, change: Change): Watch | undefined {
  if (process.platform !== 'darwin' || !path.endsWith('-wal')) return;
  if (!broker) {
    const safePath = (process.env.PATH ?? '').split(delimiter)
      .filter(entry => isAbsolute(entry) && resolve(entry) !== process.cwd()).join(delimiter);
    const node = safePath && Bun.which('node', { PATH: safePath });
    if (!node || !isAbsolute(node)) {
      if (!warned) logger.warn('WORKER', 'Node runtime unavailable for native WAL notifications; raw external writes may not wake on macOS');
      warned = true;
      return;
    }
    broker = new NodeDirectFileWatch(node);
  }
  return broker.subscribe(path, change);
}
