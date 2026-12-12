import { watch, type FSWatcher } from 'node:fs';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { basename, dirname, join, sep } from 'node:path';

/**
 * Bun's macOS fs.watch misses actual SQLite WAL appends even when synthetic
 * file appends work. Node/libuv's file watcher sees the same committed write.
 * Keep this helper inline so the packaged worker needs no additional asset.
 * Only paths supplied by the parent are watched; stdout is an invalidation
 * signal, not database contents. Parent EOF shuts down all subscriptions.
 */
const MACOS_SQLITE_WATCH = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const database = process.argv[1];
const files = [database, database + '-wal', database + '-journal'];
const names = new Set(files.map(file => path.basename(file)));
const watches = new Map();
let directory;
let closed = false;
function notify() {
  if (!closed) process.stdout.write('change\n');
}
function refresh() {
  if (closed) return;
  if (!directory) {
    try {
      const watcher = fs.watch(path.dirname(database), (event, name) => {
        if (closed || directory !== watcher || (name && !names.has(name.toString()))) return;
        refresh();
        notify();
      });
      directory = watcher;
      watcher.on('error', () => {
        if (directory !== watcher) return;
        directory = undefined;
        watcher.close();
        notify();
      });
    } catch {}
  }
  for (const file of files) {
    const current = watches.get(file);
    let stat;
    try { const value = fs.statSync(file); if (value.isFile()) stat = value; } catch {}
    if (current && stat && current.dev === stat.dev && current.ino === stat.ino) continue;
    if (current) { watches.delete(file); current.watcher.close(); }
    if (!stat) continue;
    try {
      const watcher = fs.watch(file, event => {
        if (closed || watches.get(file)?.watcher !== watcher) return;
        if (event === 'rename') {
          watches.delete(file);
          watcher.close();
          refresh();
        }
        notify();
      });
      watches.set(file, { watcher, dev: stat.dev, ino: stat.ino });
      watcher.on('error', () => {
        if (watches.get(file)?.watcher !== watcher) return;
        watches.delete(file);
        watcher.close();
        notify();
      });
    } catch {}
  }
}
function close() {
  if (closed) return;
  closed = true;
  directory?.close();
  for (const { watcher } of watches.values()) watcher.close();
  watches.clear();
  process.stdin.pause();
}
process.stdout.on('error', close);
process.stdin.on('data', refresh);
process.stdin.on('end', close);
process.stdin.on('error', close);
refresh();
notify(); // Reconcile any commit between parent bootstrap and subscription.
process.stdin.resume();
`;


/**
 * Directory watches survive SQLite WAL recreation and the ledger's atomic
 * renames. Watch only source files, not SQLite's reader-touched SHM file or
 * generated usage logs. The caller owns the existing health reconciliation
 * for missing directories, OS watch errors and inputs outside this scope.
 */
export class WorkViewChangeWatch {
  private readonly watches = new Map<string, FSWatcher>();
  private macWatcher: ChildProcessWithoutNullStreams | null = null;
  private macRetryAt = 0;
  private closed = false;

  constructor(
    private readonly databasePath: string,
    private readonly ledgerDir: string | null,
    private readonly setupStatePath: string,
    private readonly changed: () => void,
    private readonly extraFiles: readonly string[] = [],
  ) {}

  refresh(): void {
    if (this.closed) return;
    const filters = new Map<string, Set<string> | null>();
    const add = (dir: string, names: string[] | null) => {
      if (filters.has(dir) && filters.get(dir) === null) return;
      if (!names) filters.set(dir, null);
      else filters.set(dir, new Set([...(filters.get(dir) ?? []), ...names]));
    };
    const db = basename(this.databasePath);
    add(dirname(this.databasePath), [db, db + '-wal', db + '-journal']);
    add(dirname(this.setupStatePath), [basename(this.setupStatePath)]);
    for (const file of this.extraFiles) add(dirname(file), [basename(file)]);
    if (this.ledgerDir) {
      add(dirname(this.ledgerDir), [basename(this.ledgerDir)]);
      add(this.ledgerDir, ['request-groups.json', 'story.json', 'refresh.json', 'progress',
        'human-copy.json', 'work-state-labels.json', 'agent-written-prompts.json']);
      add(join(this.ledgerDir, 'progress'), null);
    }
    for (const [dir, names] of filters) {
      if (this.watches.has(dir)) continue;
      try {
        const watcher = watch(dir, { persistent: false }, (event, filename) => {
          if (this.closed || this.watches.get(dir) !== watcher) return;
          if (filename && names && !names.has(filename.toString())) return;
          if (event === 'rename') {
            // A directory can be replaced while its old inode is still watched.
            // Rebind children before notifying, including newly created paths.
            for (const [path, child] of this.watches) {
              if (path === dir) continue;
              if (!filename || path === join(dir, filename.toString()) || path.startsWith(join(dir, filename.toString()) + sep)) {
                child.close();
                this.watches.delete(path);
              }
            }
            this.refresh();
          }
          this.changed();
        });
        this.watches.set(dir, watcher);
        watcher.on('error', () => {
          if (this.watches.get(dir) !== watcher) return;
          this.watches.delete(dir);
          watcher.close();
          if (!this.closed) this.changed();
        });
      } catch {
        // Missing/unwatchable directories are retried at the existing heartbeat.
      }
    }
    this.refreshMacWatcher();
  }

  private refreshMacWatcher(): void {
    if (this.closed || process.platform !== 'darwin') return;
    if (this.macWatcher) {
      // Also rebind after a missed rename or a transient watch error.
      this.macWatcher.stdin.write('refresh\n');
      return;
    }
    if (Date.now() < this.macRetryAt) return;
    const child = spawn('node', ['-e', MACOS_SQLITE_WATCH, '--', this.databasePath], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.macWatcher = child;
    const failed = () => {
      if (this.macWatcher !== child) return;
      this.macWatcher = null;
      this.macRetryAt = Date.now() + 15_000;
      if (!this.closed) this.changed();
    };
    child.on('error', failed);
    child.on('close', failed);
    child.stdin.on('error', () => { child.kill(); failed(); });
    child.stderr.resume();
    child.stdout.on('data', () => {
      if (!this.closed && this.macWatcher === child) this.changed();
    });
  }

  close(): void {
    this.closed = true;
    for (const watcher of this.watches.values()) watcher.close();
    this.watches.clear();
    const child = this.macWatcher;
    this.macWatcher = null;
    child?.stdin.end();
    child?.kill();
  }
}
