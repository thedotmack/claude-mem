import { watch, statSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isSharedLedgerInputFile } from './shared-ledger-adapter.mjs';

type Scope = 'parent' | 'ledger' | 'progress' | `file:${string}`;
type Subscription = { watcher: FSWatcher; identity: string };

/**
 * Directory notifications (not file handles) survive atomic file replacement.
 * Watch the parent and ledger as well so a newly created/replaced ledger or
 * progress directory is subscribed before the catch-up wake. The existing
 * compatibility sweep remains the backstop for the ledger's legacy consumers.
 * Optional direct file subscriptions supplement directory notifications for
 * long-lived writers on macOS (same pattern as LogFileWatch).
 */
export class SharedLedgerFileWatch {
  private readonly subscriptions = new Map<Scope, Subscription>();
  private readonly recovering = new Set<Scope>();
  private closed = false;

  constructor(private readonly directory: string, private readonly wake: () => void,
    private readonly acceptsFile: (name: string) => boolean = isSharedLedgerInputFile,
    private readonly watchProgress = true,
    private readonly directFiles: readonly string[] = []) {}

  refresh(): void {
    this.recovering.clear();
    this.refreshSubscriptions();
  }

  private refreshSubscriptions(): void {
    if (this.closed) return;
    this.ensure('parent', dirname(this.directory));
    this.ensure('ledger', this.directory);
    if (this.watchProgress) this.ensure('progress', join(this.directory, 'progress'));
    this.refreshDirectFiles();
  }

  private refreshDirectFiles(): void {
    for (const name of this.directFiles) this.ensure(`file:${name}`, join(this.directory, name));
  }

  close(): void {
    this.closed = true;
    for (const scope of this.subscriptions.keys()) this.drop(scope);
  }

  private drop(scope: Scope): void {
    const previous = this.subscriptions.get(scope);
    this.subscriptions.delete(scope);
    previous?.watcher.close();
  }

  /** The parent only tracks directory creation/replacement. A notification
   * about an unchanged directory is not evidence that a watched child changed. */
  private parentChanged(name?: string): boolean {
    const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
    if (name && normalize(name) !== normalize(basename(this.directory))) return false;
    const previous = this.subscriptions.get('ledger')?.watcher;
    this.refresh();
    return previous !== this.subscriptions.get('ledger')?.watcher;
  }

  private ensure(scope: Scope, path: string): void {
    try {
      const stat = statSync(path);
      const direct = scope.startsWith('file:');
      if (direct ? !stat.isFile() : !stat.isDirectory()) { this.drop(scope); return; }
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      if (this.subscriptions.get(scope)?.identity === identity) return;
      this.drop(scope);
      // Use the same native recursive directory event backend as LogFileWatch on
      // macOS/Windows for exact-name input watches. Nonrecursive directory
      // subscriptions can miss child writes while an SQLite WAL stays open.
      // Keep the stable parent nonrecursive: never watch the entire home tree.
      const recursive = scope === 'ledger' && this.directFiles.length > 0 &&
        (process.platform === 'darwin' || process.platform === 'win32');
      const watcher = watch(path, { persistent: false, recursive }, (event, filename) => {
        if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
        this.recovering.delete(scope);
        const name = filename?.toString();
        if (scope === 'parent') {
          if (!this.parentChanged(name)) return;
        } else if (scope === 'ledger') {
          if (this.watchProgress && (!name || name === 'progress')) {
            if (!name || event === 'rename') {
              this.drop('progress');
              this.refresh();
            }
          } else if (name && !this.acceptsFile(name)) return;
          // The directory notification supplies creation/replacement; the direct
          // handle supplies modifications to files kept open by another writer.
          if (this.directFiles.length) this.refreshDirectFiles();
        } else if (direct) {
          if (event === 'rename') {
            this.drop(scope);
            this.refreshDirectFiles();
          }
        } else if (name && !this.acceptsFile(`progress/${name}`)) return;
        this.wake();
      });
      this.subscriptions.set(scope, { watcher, identity });
      const recover = () => {
        if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
        this.drop(scope);
        // Re-arm before catching up, so edits after the catch-up snapshot
        // reach the replacement subscription. Missing directories still
        // recover via their parent; unsupported watches retain the sweep.
        // One immediate replacement per failure burst. A platform that
        // keeps closing a newly opened watch must not spin indefinitely.
        if (!this.recovering.has(scope)) {
          this.recovering.add(scope);
          this.refreshSubscriptions();
        }
        this.wake();
      };
      watcher.on('error', recover);
      watcher.on('close', recover);
    } catch {
      // Missing directories are normal before first use. Failed watches are
      // retried by parent events and the existing compatibility sweep.
      this.drop(scope);
    }
  }
}
