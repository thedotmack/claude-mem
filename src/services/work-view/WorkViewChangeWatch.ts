import { watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';

/**
 * Directory watches survive SQLite WAL recreation and the ledger's atomic
 * renames. Watch only source files, not SQLite's reader-touched SHM file or
 * generated usage logs. The caller owns the existing health reconciliation
 * for missing directories, OS watch errors and inputs outside this scope.
 */
export class WorkViewChangeWatch {
  private readonly watches = new Map<string, FSWatcher>();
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
  }

  close(): void {
    this.closed = true;
    for (const watcher of this.watches.values()) watcher.close();
    this.watches.clear();
  }
}
