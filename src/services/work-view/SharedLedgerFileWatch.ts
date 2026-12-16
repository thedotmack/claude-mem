import { watch, statSync } from 'node:fs';
import { macNativeWalWatch } from './node-direct-file-watch.js';
import { basename, dirname, join } from 'node:path';
import { isSharedLedgerInputFile } from './shared-ledger-adapter.mjs';

type Scope = 'parent' | 'ledger' | 'progress' | `file:${string}`;
type Watch = { on(event: 'error' | 'close', listener: () => void): unknown; close(): void };
type Subscription = { watcher: Watch; identity: string; nativeClosed?: Promise<void> };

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
  private readonly recoveryTimers = new Map<Scope, ReturnType<typeof setTimeout>>();
  private readonly recoveryDelays = new Map<Scope, number>();
  private closed = false;
  private closing?: Promise<void>;
  private readonly retiredNative = new Set<Promise<void>>();

  constructor(private readonly directory: string, private readonly wake: () => void,
    private readonly acceptsFile: (name: string) => boolean = isSharedLedgerInputFile,
    private readonly watchProgress = true,
    private readonly directFiles: readonly string[] = [],
    private readonly directWatch: typeof macNativeWalWatch = macNativeWalWatch) {}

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

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const timer of this.recoveryTimers.values()) clearTimeout(timer);
    this.recoveryTimers.clear();
    this.recoveryDelays.clear();
    for (const scope of this.subscriptions.keys()) this.drop(scope);
    // Native close() initiates teardown; the close event arrives later. A
    // replaced handle can still be closing when the final subscriber stops.
    return this.closing = Promise.all(this.retiredNative).then(() => undefined);
  }

  private drop(scope: Scope): void {
    const previous = this.subscriptions.get(scope);
    this.subscriptions.delete(scope);
    if (previous?.nativeClosed) {
      const completion = previous.nativeClosed;
      this.retiredNative.add(completion);
      void completion.then(() => this.retiredNative.delete(completion));
    }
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

  /** A retry is owed only after a known lost subscription, never while a
   * healthy watcher is idle. Re-arm before the catch-up wake. Back off if the
   * platform repeatedly closes replacements or temporarily refuses to open one. */
  private retryLost(scope: Scope, path: string): void {
    if (this.closed || this.recoveryTimers.has(scope)) return;
    const delay = this.recoveryDelays.get(scope) ?? 250;
    const timer = setTimeout(() => {
      this.recoveryTimers.delete(scope);
      if (this.closed || this.subscriptions.has(scope)) return;
      this.recovering.add(scope);
      this.ensure(scope, path);
      if (this.subscriptions.has(scope)) this.wake();
    }, delay);
    timer.unref?.();
    this.recoveryTimers.set(scope, timer);
    this.recoveryDelays.set(scope, Math.min(delay * 2, 30_000));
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
      const changed = (event: 'change' | 'rename', filename?: string | Buffer | null) => {
        if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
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
        // A rename can retire this handle and fail to subscribe to its
        // replacement. The old handle's event is not proof of recovery.
        // Keep the replacement retry owed until a subscription is live.
        if (this.subscriptions.has(scope)) {
          this.recovering.delete(scope);
          this.recoveryDelays.delete(scope);
          const pendingRecovery = this.recoveryTimers.get(scope);
          if (pendingRecovery) clearTimeout(pendingRecovery);
          this.recoveryTimers.delete(scope);
        }
        this.wake();
      };
      const bridge = direct ? this.directWatch(path, changed) : undefined;
      const watcher: Watch = bridge ?? watch(path, { persistent: false, recursive }, changed);
      // The macOS subprocess bridge has its own retirement protocol, not
      // the native FSWatcher's explicit close-event contract.
      const nativeClosed = bridge ? undefined : new Promise<void>(resolve => watcher.on('close', resolve));
      this.subscriptions.set(scope, { watcher, identity, nativeClosed });
      const recover = () => {
        if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
        this.drop(scope);
        // Re-arm before catching up, so edits after the catch-up snapshot
        // reach the replacement subscription. Missing directories still
        // recover via their parent. A second explicit failure must not leave
        // push-only consumers deaf until an unrelated filesystem event.
        if (!this.recovering.has(scope)) {
          this.recovering.add(scope);
          this.refreshSubscriptions();
        } else this.retryLost(scope, path);
        this.wake();
      };
      watcher.on('error', recover);
      watcher.on('close', recover);
      // A parent notification or explicit refresh can re-arm this scope before
      // its owed retry fires. Consume that retry now, and catch up while the
      // replacement is listening, rather than waking a healthy watcher later.
      const pendingRecovery = this.recoveryTimers.get(scope);
      if (pendingRecovery) {
        clearTimeout(pendingRecovery);
        this.recoveryTimers.delete(scope);
        this.wake();
      }
    } catch (error) {
      this.drop(scope);
      // Missing inputs are normal and their parent can announce creation.
      // A refused initial subscription also leaves the consumer deaf. Retry
      // the failed subscription, not the input contents or optional absent files.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') this.retryLost(scope, path);
    }
  }
}
