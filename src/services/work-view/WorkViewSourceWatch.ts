import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { logger } from '../../utils/logger.js';
import { NodeDatabaseWatch } from './NodeDatabaseWatch.js';

const CHANGE_WINDOW_MS = 1000;
type WatchedPath = { watcher: FSWatcher; identity: string };

/**
 * A watch notification is only a hint to read the committed source, not a
 * revision or proof of a commit. Watch directories for creation/replacement;
 * on macOS also use an optional Node native file watcher for open WAL writes.
 * SQLite can recreate its WAL, and ledger writers use atomic replacement.
 * The transport's existing reconciliation heartbeat recovers missed events
 * (including platforms where Bun does not reliably report external writes).
 */
export class WorkViewSourceWatch {
  private readonly watchers = new Map<string, WatchedPath>();
  private readonly nativeDatabaseWatch: NodeDatabaseWatch | null;
  private readonly targets = new Map<string, Set<string> | null>();
  private readonly topology = new Map<string, Set<string>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;

  constructor(databasePath: string, ledgerDir: string | null, private readonly changed: () => void) {
    const db = basename(databasePath);
    this.nativeDatabaseWatch = process.platform === 'darwin'
      ? new NodeDatabaseWatch(
          [databasePath, databasePath + '-wal', databasePath + '-journal'],
          () => this.schedule(),
          () => this.schedule(), // One catch-up after the asynchronous native subscription starts.
        )
      : null;
    this.targets.set(dirname(databasePath), new Set([db, db + '-wal', db + '-journal']));
    if (ledgerDir) {
      const names = this.targets.get(ledgerDir) ?? new Set<string>();
      for (const name of ['request-groups.json', 'progress', 'story.json', 'refresh.json', 'agent-written-prompts.json', 'work-state-labels.json', 'human-copy.json']) names.add(name);
      this.targets.set(ledgerDir, names);
      this.targets.set(join(ledgerDir, 'progress'), null);
      // The ledger may not exist at subscription time, or may be replaced.
      // Its parent must announce creation/replacement rather than waiting for reconciliation.
      const parent = dirname(ledgerDir);
      const name = basename(ledgerDir);
      if (parent !== ledgerDir) {
        const names = this.targets.has(parent) ? this.targets.get(parent) : new Set<string>();
        names?.add(name);
        this.targets.set(parent, names ?? null);
        this.topology.set(parent, new Set([name]));
      }
      const children = this.topology.get(ledgerDir) ?? new Set<string>();
      children.add('progress');
      this.topology.set(ledgerDir, children);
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
          // Reattach immediately on directory creation/replacement; unknown
          // filenames are also topology hints. Ordinary WAL writes need no stat walk.
          if (filename == null || this.topology.get(directory)?.has(filename.toString())) this.reconcile();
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
        const previous = this.watchers.get(directory);
        if (previous) {
          this.watchers.delete(directory);
          previous.watcher.close();
        }
        logger.debug('WORKER', 'Work view source watch unavailable; heartbeat will reconcile', {
          directory, error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.nativeDatabaseWatch?.start();
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nativeDatabaseWatch?.stop();
    const watchers = [...this.watchers.values()];
    this.watchers.clear();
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
