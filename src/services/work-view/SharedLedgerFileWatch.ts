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
  private closed = false;

  constructor(private readonly directory: string, private readonly wake: () => void) {}

  refresh(): void {
    if (this.closed) return;
    this.ensure('parent', dirname(this.directory));
    this.ensure('ledger', this.directory);
    this.ensure('progress', join(this.directory, 'progress'));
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
        const name = filename?.toString();
        if (scope === 'parent') {
          if (name && name !== basename(this.directory)) return;
          if (!name || event === 'rename') {
            this.drop('ledger');
            this.drop('progress');
          }
          this.refresh();
        } else if (scope === 'ledger') {
          if (!name || name === 'progress') {
            if (!name || event === 'rename') {
              this.drop('progress');
              this.refresh();
            }
          } else if (!isSharedLedgerInputFile(name)) return;
        } else if (name && !isSharedLedgerInputFile(`progress/${name}`)) return;
        this.wake();
      });
      this.subscriptions.set(scope, { watcher, identity });
      watcher.on('error', () => {
        if (this.subscriptions.get(scope)?.watcher !== watcher) return;
        this.drop(scope);
        // Catch up immediately; the existing compatibility sweep re-arms.
        if (!this.closed) this.wake();
      });
    } catch {
      // Missing directories are normal before first use. Failed watches are
      // retried by parent events and the existing compatibility sweep.
      this.drop(scope);
    }
  }
}
