import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { assertCanonicalDecimal } from './CanonicalContent.js';

export const RESTORE_OBSERVATION_SYNC_KEY = 'restore_observation_sync';

export interface RestoreObservationSync {
  scope: string;
  observationIdFloor: string;
  through?: { epoch: string; headSeq: string };
}

export function restoreObservationSyncScope(hubUrl: string, userId: string, deviceId: string): string | undefined {
  const hub = hubUrl.trim().replace(/\/+$/, '');
  if (hub && userId && deviceId) {
    return createHash('sha256').update(JSON.stringify([hub, userId, deviceId])).digest('hex');
  }
}

/** Record the snapshot's original ID floor before carrying the live counters. */
export function stageRestoreObservationSync(db: Database, scope: string | undefined): void {
  // Legacy databases predating Cloud Sync have no pull state to resume.
  if (!db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sync_state'").get()) return;
  if (!scope) {
    db.run('DELETE FROM sync_state WHERE k = ?', [RESTORE_OBSERVATION_SYNC_KEY]);
    return;
  }
  const seq = db.query("SELECT CAST(seq AS TEXT) AS id FROM sqlite_sequence WHERE name = 'observations'")
    .get() as { id: string } | null;
  const state: RestoreObservationSync = { scope, observationIdFloor: assertCanonicalDecimal(seq?.id ?? '0') };
  db.run('INSERT OR REPLACE INTO sync_state (k, v) VALUES (?, ?)', [RESTORE_OBSERVATION_SYNC_KEY, JSON.stringify(state)]);
}
