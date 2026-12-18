import { statSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { SharedLedgerFileWatch } from './SharedLedgerFileWatch.js';

/** Subscribe to the paths the source projection actually consulted. Group by
 * directory, and watch the closest existing ancestor of missing directories
 * so creation of a nested product can re-arm its exact parent. No recursive
 * scan or periodic stat timer. */
export class ProductFileWatch {
  private readonly subscriptions = new Map<string, { key: string; watcher: SharedLedgerFileWatch }>();
  private readonly retiring = new Set<Promise<void>>();
  private closed = false;
  private pathsKey = '';
  private topologyDirty = true;
  private closing?: Promise<void>;
  constructor(private readonly wake: () => void) {}

  refresh(paths: readonly string[]): boolean {
    if (this.closed) return false;
    const pathsKey = JSON.stringify([...new Set(paths)].sort());
    if (!this.topologyDirty && this.pathsKey === pathsKey) return false;
    this.pathsKey = pathsKey;
    this.topologyDirty = false;
    const wanted = new Map<string, Set<string>>();
    const normalize = (name: string) => process.platform === 'win32' ? name.toLowerCase() : name;
    for (const path of paths) {
      if (!isAbsolute(path) || path.includes('\0') || path.split(/[\\/]/).includes('..')) continue;
      let child = resolve(path);
      let parent = dirname(child);
      while (parent !== child) {
        try { if (statSync(parent).isDirectory()) break; } catch { /* Find the existing ancestor. */ }
        child = parent;
        parent = dirname(child);
      }
      if (parent === child) continue;
      const names = wanted.get(parent) ?? new Set<string>();
      names.add(normalize(basename(child)));
      wanted.set(parent, names);
    }
    let changed = false;
    for (const [directory, subscription] of this.subscriptions) {
      if (wanted.has(directory)) continue;
      this.retire(subscription.watcher);
      this.subscriptions.delete(directory);
      changed = true;
    }
    for (const [directory, names] of wanted) {
      const key = JSON.stringify([...names].sort());
      const existing = this.subscriptions.get(directory);
      if (existing?.key === key) continue;
      if (existing) this.retire(existing.watcher);
      const watcher = new SharedLedgerFileWatch(directory, () => {
        this.topologyDirty = true;
        this.wake();
      }, name => names.has(normalize(name)), false);
      this.subscriptions.set(directory, { key, watcher });
      watcher.refresh();
      changed = true;
    }
    return changed;
  }

  private retire(watcher: SharedLedgerFileWatch): void {
    const completion = watcher.close();
    this.retiring.add(completion);
    void completion.then(() => this.retiring.delete(completion));
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const { watcher } of this.subscriptions.values()) this.retire(watcher);
    this.subscriptions.clear();
    return this.closing = Promise.all(this.retiring).then(() => undefined);
  }
}
