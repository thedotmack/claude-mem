import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';

/** A database-scoped wake, not a record or revision; it contains no work data. */
export function externalWorkCommitSignalPath(databasePath: string): string {
  return databasePath + '.work-view-commit';
}

/**
 * Standalone writers cannot reach the worker's in-process context event bus.
 * Native macOS file events can miss in-place SQLite WAL writes, so announce a
 * successful outer commit by atomically replacing an exact-name marker. The
 * worker reads authoritative SQLite state on wake, not this marker's contents.
 * Never report the durable save as failed just because the wake failed.
 */
export function signalExternalWorkCommit(db: Database): void {
  if (db.inTransaction || !db.filename || db.filename === ':memory:') return;
  signalExternalWorkCommitPath(db.filename);
}

/** For an already committed writer that has closed its SQLite connection. */
export function signalExternalWorkCommitPath(databasePath: string): void {
  if (!databasePath || databasePath === ':memory:') return;
  try {
    writeTextFileAtomic(externalWorkCommitSignalPath(databasePath), randomUUID(), { mode: 0o600 });
  } catch (error) {
    logger.warn('WORKER', 'Could not signal a committed external work write', {}, error instanceof Error ? error : undefined);
  }
}
