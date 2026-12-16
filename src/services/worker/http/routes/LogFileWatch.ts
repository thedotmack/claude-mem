import { watch, statSync, type FSWatcher } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Native notification pattern from scripts/worker-logs.cjs. Watch the stable
 * parent on macOS/Windows, and re-arm replaced directories on Linux. */
export class LogFileWatch {
  private subscriptions = new Map<string, { watcher: FSWatcher; identity: string }>();
  private closed = false;

  constructor(private directory: string, private changed: () => void, private failed: () => void) {}

  start(): void { this.refresh(); }

  close(): void {
    this.closed = true;
    for (const scope of this.subscriptions.keys()) this.drop(scope);
  }

  private drop(scope: string): void {
    const previous = this.subscriptions.get(scope);
    this.subscriptions.delete(scope);
    previous?.watcher.close();
  }

  private identity(path: string): string | null {
    try {
      const { dev, ino, birthtimeNs } = statSync(path, { bigint: true });
      return `${dev}:${ino}:${birthtimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private ensure(scope: string, path: string, matches: (name: string) => boolean, recursive = false): void {
    const identity = this.identity(path);
    if (this.subscriptions.get(scope)?.identity === identity) return;
    this.drop(scope);
    if (identity === null) {
      if (scope === 'parent') throw new Error('Log data directory unavailable');
      return;
    }
    let watcher: FSWatcher;
    try {
      watcher = watch(path, { recursive, persistent: false }, (_event, name) => {
        if (!this.closed && this.subscriptions.get(scope)?.watcher === watcher && (!name || matches(name.toString()))) {
          try { this.refresh(); } catch { this.close(); this.failed(); }
        }
      });
    } catch (error) {
      if (scope !== 'parent' && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    this.subscriptions.set(scope, { watcher, identity });
    const lost = () => {
      if (this.closed || this.subscriptions.get(scope)?.watcher !== watcher) return;
      try {
        if (scope !== 'parent' && this.identity(path) !== identity) {
          this.drop(scope);
          this.refresh();
          return;
        }
      } catch { /* failure must be visible */ }
      this.close();
      this.failed();
    };
    watcher.on('error', lost);
    watcher.on('close', lost);
  }

  private refresh(): void {
    if (this.closed) return;
    const directoryName = basename(this.directory);
    const name = `claude-mem-${new Date().toISOString().slice(0, 10)}.log`;
    const recursive = process.platform === 'win32' || process.platform === 'darwin';
    const matches = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    // Accept changes to any dated log: a new UTC day can create a new file.
    const isLog = (file: string) => /^claude-mem-\d{4}-\d{2}-\d{2}\.log$/i.test(file);
    this.ensure('parent', dirname(this.directory), file => matches(file, directoryName)
      || (recursive && matches(dirname(file), directoryName) && isLog(basename(file))), recursive);
    if (!recursive) this.ensure('directory', this.directory, isLog);
    if (process.platform === 'darwin') this.ensure('file', join(this.directory, name), () => true);
    this.changed();
  }
}
