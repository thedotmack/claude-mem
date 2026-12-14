import { watch, statSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isSharedLedgerInputFile } from './shared-ledger-adapter.mjs';

type Scope = 'parent' | 'ledger' | 'progress';
type Subscription = { watcher: FSWatcher; identity: string };

/**
 * Directory notifications (not file handles) survive atomic file replacement.
 * Watch the parent and ledger as well so a newly created/replaced ledger or
 * progress directory is subscribed before the catch-up wake. The existing
 * compatibility sweep remains the backstop for unsupported/missed OS events.
 */
export class SharedLedgerFileWatch {
  private readonly subscriptions = new Map<Scope, Subscription>();
  private readonly recovering = new Set<Scope>();
  private closed = false;

  constructor(private readonly directory: string, private readonly wake: () => void,
    private readonly acceptsFile: (name: string) => boolean = isSharedLedgerInputFile,
    private readonly watchProgress = true) {}

  refresh(): void {
    this.recovering.clear();
    this.refreshSubscriptions();
  }

  private refreshSubscriptions(): void {
    if (this.closed) return;
    this.ensure('parent', dirname(this.directory));
    this.ensure('ledger', this.directory);
    if (this.watchProgress) this.ensure('progress', join(this.directory, 'progress'));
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

  private ensure(scope: Scope, path: string): void {
    try {
      const stat = statSync(path);
      if (!stat.isDirectory()) { this.drop(scope); return; }
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      if (this.subscriptions.get(scope)?.identity === identity) return;
      this.drop(scope);
      const watcher = watch(path, { persistent: false }, (event, filename) => {
        if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
        this.recovering.delete(scope);
        const name = filename?.toString();
        if (scope === 'parent') {
          if (name && name !== basename(this.directory)) return;
          if (!name || event === 'rename') {
            this.drop('ledger');
            this.drop('progress');
          }
          this.refresh();
        } else if (scope === 'ledger') {
          if (this.watchProgress && (!name || name === 'progress')) {
            if (!name || event === 'rename') {
              this.drop('progress');
              this.refresh();
            }
          } else if (name && !this.acceptsFile(name)) return;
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
