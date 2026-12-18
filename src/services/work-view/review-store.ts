import { Database, type Statement } from 'bun:sqlite';
export { contentFingerprint, priorContentFingerprint } from './review-fingerprint.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { signalExternalWorkCommit } from './external-commit-signal.js';
import { logger } from '../../utils/logger.js';

// This sidecar is deliberately separate from the synced memory database.
// Human review acknowledges one version; it never changes agent completion.
export interface LocalReview {
  checked: boolean;
  checkedAtEpoch: number | null;
  actor: 'local-user' | null;
  available: boolean;
}

// Older supported Bun versions refuse strict close while even one prepared
// statement is outstanding. Scope every statement to its synchronous use,
// including failed schema checks and transaction branches.
function withStatement<T>(db: Database, sql: string, fn: (statement: Statement) => T): T {
  const statement = db.prepare(sql);
  try { return fn(statement); } finally { statement.finalize(); }
}

export class LocalReviewStore {
  private db: Database | null = null;

  constructor(path: string) {
    // A damaged optional review sidecar must never stop the memory worker.
    try {
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
      this.db = new Database(path, { create: true });
      this.db.exec('PRAGMA busy_timeout = 1500');
      this.db.exec(`CREATE TABLE IF NOT EXISTS work_view_reviews (
      request_id TEXT PRIMARY KEY,
      content_fingerprint TEXT NOT NULL,
      checked_at_epoch INTEGER NOT NULL,
      actor TEXT NOT NULL CHECK (actor = 'local-user')
      )`);
      // Explicit unchecked overrides must be distinguishable from an absent
      // device-local decision when a shared review exists.
      this.db.exec(`CREATE TABLE IF NOT EXISTS work_view_review_overrides (
        request_id TEXT PRIMARY KEY,
        content_fingerprint TEXT NOT NULL,
        checked INTEGER NOT NULL CHECK (checked IN (0, 1)),
        changed_at_epoch INTEGER NOT NULL,
        shared_review_hash TEXT
      )`);
      if (!withStatement(this.db, 'PRAGMA table_info(work_view_review_overrides)', statement => statement.all().some((row: any) => row.name === 'shared_review_hash'))) {
        this.db.exec('ALTER TABLE work_view_review_overrides ADD COLUMN shared_review_hash TEXT');
      }
    } catch {
      try { this.close(); } catch { /* failed optional database */ }
      this.db = null;
    }
  }

  read(requestId: string, fingerprint: string): LocalReview {
    try {
      if (!this.db) throw new Error('Review storage unavailable');
      const row = withStatement(this.db, 'SELECT checked_at_epoch FROM work_view_reviews WHERE request_id = ? AND content_fingerprint = ?', statement => statement.get(requestId, fingerprint)) as { checked_at_epoch: number } | null;
      return row
        ? { checked: true, checkedAtEpoch: row.checked_at_epoch, actor: 'local-user', available: true }
        : { checked: false, checkedAtEpoch: null, actor: null, available: true };
    } catch {
      return { checked: false, checkedAtEpoch: null, actor: null, available: false };
    }
  }

  adoptFingerprint(requestId: string, fromFingerprint: string, toFingerprint: string): void {
    if (!this.db || fromFingerprint === toFingerprint) return;
    const db = this.db;
    try {
      // Bun 1.2's transaction helper retains its internal BEGIN/COMMIT
      // statements even after clearQueryCache(). This private connection is
      // never nested, so use the same immediate transaction via exec.
      db.exec('BEGIN IMMEDIATE');
      let changed: number;
      try {
        let changes = 0;
        const tables = ['work_view_reviews', 'work_view_review_overrides'];
        const hasCurrent = tables.some(table => withStatement(db, `SELECT 1 FROM ${table} WHERE request_id = ? AND content_fingerprint = ?`,
          statement => statement.get(requestId, toFingerprint)));
        for (const table of tables) {
          if (hasCurrent) {
            // A newer decision wins. Retire its superseded rows so a later
            // product revision cannot adopt an old check again.
            changes += withStatement(db, `DELETE FROM ${table} WHERE request_id = ? AND content_fingerprint = ?`,
              statement => statement.run(requestId, fromFingerprint).changes);
          } else {
            changes += withStatement(db, `UPDATE ${table} SET content_fingerprint = ? WHERE request_id = ? AND content_fingerprint = ?`,
              statement => statement.run(toFingerprint, requestId, fromFingerprint).changes);
          }
        }
        db.exec('COMMIT');
        changed = changes;
      } catch (error) {
        if (db.inTransaction) db.exec('ROLLBACK');
        throw error;
      }
      if (changed) signalExternalWorkCommit(db);
    } catch { /* An optional sidecar failure must not stop source reads. */ }
  }

  set(requestId: string, fingerprint: string, checked: boolean): void {
    if (!this.db) throw new Error('Local review storage is unavailable. Your source work is unchanged.');
    const result = checked
      ? withStatement(this.db, `INSERT INTO work_view_reviews (request_id, content_fingerprint, checked_at_epoch, actor)
        VALUES (?, ?, ?, 'local-user') ON CONFLICT(request_id) DO UPDATE SET
        content_fingerprint = excluded.content_fingerprint, checked_at_epoch = excluded.checked_at_epoch, actor = excluded.actor`,
        statement => statement.run(requestId, fingerprint, Date.now()))
      : withStatement(this.db, 'DELETE FROM work_view_reviews WHERE request_id = ? AND content_fingerprint = ?',
        statement => statement.run(requestId, fingerprint));
    if (result.changes) signalExternalWorkCommit(this.db);
  }

  readOverride(requestId: string, fingerprint: string, sharedHash?: string | null): LocalReview | null {
    if (!this.db) return null;
    try {
      const row = withStatement(this.db, 'SELECT checked, changed_at_epoch, shared_review_hash FROM work_view_review_overrides WHERE request_id = ? AND content_fingerprint = ?',
        statement => statement.get(requestId, fingerprint)) as { checked: number; changed_at_epoch: number; shared_review_hash: string | null } | null;
      if (row && sharedHash !== undefined && row.shared_review_hash !== sharedHash) return null;
      return row ? { checked: row.checked === 1, checkedAtEpoch: row.checked === 1 ? row.changed_at_epoch : null,
        actor: row.checked === 1 ? 'local-user' : null, available: true } : null;
    } catch { return null; }
  }

  setOverride(requestId: string, fingerprint: string, checked: boolean, sharedHash: string | null = null): void {
    if (!this.db) throw new Error('Local review storage is unavailable. Your source work is unchanged.');
    const result = withStatement(this.db, `INSERT INTO work_view_review_overrides (request_id, content_fingerprint, checked, changed_at_epoch, shared_review_hash)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET
      content_fingerprint = excluded.content_fingerprint, checked = excluded.checked, changed_at_epoch = excluded.changed_at_epoch, shared_review_hash = excluded.shared_review_hash`,
      statement => statement.run(requestId, fingerprint, checked ? 1 : 0, Date.now(), sharedHash));
    if (result.changes) signalExternalWorkCommit(this.db);
  }

  close(): void {
    const db = this.db;
    if (!db) return;
    // Statements are finalized at their point of use. Keep the same defensive
    // fallback as SessionStore for unexpected older-runtime close refusals.
    try {
      db.close(true);
    } catch (error) {
      logger.warn('DB', 'Strict review-store close refused; falling back to lazy close', {}, error as Error);
      db.close(false);
    }
    this.db = null;
  }
}
