import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';

/**
 * Directory watches survive SQLite WAL recreation and the ledger's atomic
 * renames. Watch only source files, not SQLite's reader-touched SHM file or
 * generated usage logs. The caller owns the existing health reconciliation
 * for missing directories, OS watch errors and inputs outside this scope.
 */
export class WorkViewChangeWatch {
  private readonly watches = new Map<string, FSWatcher>();
  // macOS directory notifications can omit writes to an existing WAL. Keep
  // inode-scoped file subscriptions as well, without relying on SHM activity.
  private readonly databaseFiles = new Map<string, { watcher: FSWatcher; dev: number; ino: number }>();
  private closed = false;

  constructor(
    private readonly databasePath: string,
    private readonly ledgerDir: string | null,
    private readonly setupStatePath: string,
    private readonly changed: () => void,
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
          } else if (process.platform === 'darwin' && dir === dirname(this.databasePath)) {
            // Creation is not guaranteed to be reported as a rename.
            this.refreshDatabaseFiles();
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
    this.refreshDatabaseFiles();
  }

  private refreshDatabaseFiles(): void {
    if (this.closed || process.platform !== 'darwin') return;
    for (const path of [this.databasePath, this.databasePath + '-wal', this.databasePath + '-journal']) {
      const current = this.databaseFiles.get(path);
      let identity: { dev: number; ino: number } | undefined;
      try {
        const stat = statSync(path);
        if (stat.isFile()) identity = { dev: stat.dev, ino: stat.ino };
      } catch {
        // SQLite creates and removes sidecars; the directory watch discovers them.
      }
      if (current && identity && current.dev === identity.dev && current.ino === identity.ino) continue;
      if (current) {
        this.databaseFiles.delete(path);
        current.watcher.close();
      }
      if (!identity) continue;
      try {
        const watcher = watch(path, { persistent: false }, event => {
          if (this.closed || this.databaseFiles.get(path)?.watcher !== watcher) return;
          if (event === 'rename') {
            this.databaseFiles.delete(path);
            watcher.close();
            this.refreshDatabaseFiles();
          }
          this.changed();
        });
        this.databaseFiles.set(path, { watcher, ...identity });
        watcher.on('error', () => {
          if (this.databaseFiles.get(path)?.watcher !== watcher) return;
          this.databaseFiles.delete(path);
          watcher.close();
          if (!this.closed) this.changed();
        });
      } catch {
        // A concurrent removal can race with watch(); the directory watcher
        // or existing recovery heartbeat will retry on the next notification.
      }
    }
  }

  close(): void {
    this.closed = true;
    for (const watcher of this.watches.values()) watcher.close();
    this.watches.clear();
    for (const { watcher } of this.databaseFiles.values()) watcher.close();
    this.databaseFiles.clear();
  }
}
