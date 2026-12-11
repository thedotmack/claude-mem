import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { logger } from '../../utils/logger.js';

const CHANGE_WINDOW_MS = 1000;
type WatchedPath = { watcher: FSWatcher; identity: string };

/**
 * A watch notification is only a hint to read the committed source, not a
 * revision or proof of a commit. Watch directories for creation/replacement;
 * on macOS also watch the existing DB/WAL/journal inodes for in-place writes.
 * SQLite can recreate its WAL, and ledger writers use atomic replacement.
 * The transport's existing reconciliation heartbeat recovers missed events
 * (including platforms where Bun does not reliably report external writes).
 */
export class WorkViewSourceWatch {
  private readonly watchers = new Map<string, WatchedPath>();
  private readonly databaseFiles: string[];
  private readonly fileWatchers = new Map<string, WatchedPath>();
  private readonly targets = new Map<string, Set<string> | null>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;

  constructor(databasePath: string, ledgerDir: string | null, private readonly changed: () => void) {
    const db = basename(databasePath);
    this.databaseFiles = [databasePath, databasePath + '-wal', databasePath + '-journal'];
    this.targets.set(dirname(databasePath), new Set([db, db + '-wal', db + '-journal']));
    if (ledgerDir) {
      const names = this.targets.get(ledgerDir) ?? new Set<string>();
      for (const name of ['request-groups.json', 'progress', 'story.json', 'refresh.json', 'agent-written-prompts.json', 'work-state-labels.json', 'human-copy.json']) names.add(name);
      this.targets.set(ledgerDir, names);
      this.targets.set(join(ledgerDir, 'progress'), null);
    }
  }

  start(): void {
    this.active = true;
    this.reconcile();
  }

  /** Reattach missing or failed watches on the existing source heartbeat. */
  reconcile(): void {
    if (!this.active) return;
    for (const [directory, names] of this.targets) {
      try {
        const stat = statSync(directory);
        const identity = `${stat.dev}:${stat.ino}`;
        const previous = this.watchers.get(directory);
        if (previous?.identity === identity) continue;
        if (previous) {
          this.watchers.delete(directory);
          previous.watcher.close();
        }
        const watcher = watch(directory, { persistent: false }, (_event, filename) => {
          if (!this.active || this.watchers.get(directory)?.watcher !== watcher) return;
          if (names && filename != null && !names.has(filename.toString())) return;
          // Directory notifications discover WAL/journal creation and replacement.
          this.reconcileDatabaseFiles();
          // A ledger directory may now contain a newly created progress dir.
          if (filename?.toString() === 'progress') this.reconcile();
          this.schedule();
        });
        this.watchers.set(directory, { watcher, identity });
        const retire = () => {
          if (this.watchers.get(directory)?.watcher !== watcher) return;
          this.watchers.delete(directory);
          watcher.close();
        };
        watcher.on('error', retire);
        watcher.on('close', () => {
          if (this.watchers.get(directory)?.watcher === watcher) this.watchers.delete(directory);
        });
      } catch (error) {
        logger.debug('WORKER', 'Work view source watch unavailable; heartbeat will reconcile', {
          directory, error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.reconcileDatabaseFiles();
  }

  /**
   * Directory watches on macOS may report entry changes without reporting
   * writes to an existing child inode (notably SQLite's open WAL). Add a
   * bounded set of file watches there; keep directory watches to discover
   * replacements. Other platforms retain the existing directory strategy.
   */
  private reconcileDatabaseFiles(): void {
    if (!this.active || process.platform !== 'darwin') return;
    for (const path of this.databaseFiles) {
      const detach = () => {
        const previous = this.fileWatchers.get(path);
        if (!previous) return;
        this.fileWatchers.delete(path);
        previous.watcher.close();
      };
      try {
        const stat = statSync(path);
        const identity = `${stat.dev}:${stat.ino}`;
        if (this.fileWatchers.get(path)?.identity === identity) continue;
        detach();
        const watcher = watch(path, { persistent: false }, event => {
          if (!this.active || this.fileWatchers.get(path)?.watcher !== watcher) return;
          if (event === 'rename') {
            detach();
            this.reconcileDatabaseFiles();
          }
          this.schedule();
        });
        this.fileWatchers.set(path, { watcher, identity });
        watcher.on('error', () => {
          if (this.fileWatchers.get(path)?.watcher !== watcher) return;
          detach();
          this.schedule();
        });
        watcher.on('close', () => {
          if (this.fileWatchers.get(path)?.watcher === watcher) this.fileWatchers.delete(path);
        });
      } catch (error) {
        detach();
        // A WAL or rollback journal is often absent. The directory watch
        // will attach it when created; unexpected failures retain fallback.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.debug('WORKER', 'Work view database file watch unavailable', {
            path, error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const watchers = [...this.watchers.values(), ...this.fileWatchers.values()];
    this.watchers.clear();
    this.fileWatchers.clear();
    for (const { watcher } of watchers) watcher.close();
  }

  private schedule(): void {
    // Fixed window, not trailing debounce: continuous writes cannot starve it.
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.active) this.changed();
    }, CHANGE_WINDOW_MS);
    this.timer.unref?.();
  }
}
