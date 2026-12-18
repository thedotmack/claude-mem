import { join } from 'node:path';
import { SharedLedgerFileWatch } from './SharedLedgerFileWatch.js';
import { evidenceCandidateDirectories } from './rule-evidence.mjs';

const INPUTS = ['owner-prompts.md', 'owner-prompt-origins.json'] as const;

/** Local rule provenance depends on at most three dated exports. Subscribe to
 * just those files, reusing the native watcher and its replacement recovery.
 * Directory events reselect candidates before waking the reader. */
export class RuleEvidenceFileWatch {
  private readonly root: SharedLedgerFileWatch;
  private readonly days = new Map<string, SharedLedgerFileWatch>();
  private closed = false;
  private closing?: Promise<void>;
  private readonly retiring = new Set<Promise<void>>();

  constructor(private readonly ledgerDir: string, private readonly wake: () => void) {
    this.root = new SharedLedgerFileWatch(join(ledgerDir, 'owner-goals'), () => {
      this.refreshDays();
      this.wake();
    }, name => /^\d{4}-\d{2}-\d{2}$/.test(name), false);
  }

  refresh(): void {
    if (this.closed) return;
    this.root.refresh();
    this.refreshDays();
  }

  private refreshDays(): void {
    if (this.closed) return;
    const wanted = new Set(evidenceCandidateDirectories(this.ledgerDir));
    for (const [path, watcher] of this.days) {
      if (!wanted.has(path)) {
        this.retire(watcher);
        this.days.delete(path);
      }
    }
    for (const path of wanted) {
      let watcher = this.days.get(path);
      if (!watcher) {
        watcher = new SharedLedgerFileWatch(path, this.wake,
          name => INPUTS.some(input => input === name), false, INPUTS);
        this.days.set(path, watcher);
      }
      watcher.refresh();
    }
  }

  private retire(watcher: SharedLedgerFileWatch): void {
    const completion = watcher.close();
    this.retiring.add(completion);
    void completion.then(() => this.retiring.delete(completion));
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.retire(this.root);
    for (const watcher of this.days.values()) this.retire(watcher);
    this.days.clear();
    return this.closing = Promise.all(this.retiring).then(() => undefined);
  }
}
