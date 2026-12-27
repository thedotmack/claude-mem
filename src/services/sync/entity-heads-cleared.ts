// SPDX-License-Identifier: Apache-2.0
/**
 * When an account or upload-after boundary last cleared sync_entity_heads.
 *
 * Every row this device pushes gets a head when the hub acknowledges it, in
 * the same step that stamps its synced_at. The boundary clears every head, so
 * the only own rows that were pushed and have no head are the ones the hub
 * acknowledged before the boundary ran: synced_at > 0 and at or before
 * `clearedAt`, with an id at or below `maxObservationId`. Kept in sync_state
 * (no schema change); the boundary rewrites it each time it clears the heads.
 */
import type { Database } from 'bun:sqlite';

export const ENTITY_HEADS_CLEARED_AT_KEY = 'entity_heads_cleared_at';
export const ENTITY_HEADS_CLEARED_MAX_OBSERVATION_ID_KEY = 'entity_heads_cleared_max_observation_id';

export interface EntityHeadsCleared {
  /** Epoch ms at which the heads were cleared. */
  clearedAt: number;
  /** The newest native observation id at that moment (0 when there was none). */
  maxObservationId: number;
}

/** Records that the heads were cleared now. Call in the transaction that clears them. */
export function recordEntityHeadsCleared(db: Database, clearedAt: number): void {
  const hasObservations = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get() != null;
  const row = hasObservations
    ? db.prepare('SELECT MAX(id) AS max_id FROM observations WHERE origin_device_id IS NULL').get() as { max_id: number | null }
    : { max_id: null };
  const upsert = db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  upsert.run(ENTITY_HEADS_CLEARED_AT_KEY, String(Math.trunc(clearedAt)));
  upsert.run(ENTITY_HEADS_CLEARED_MAX_OBSERVATION_ID_KEY, String(row.max_id ?? 0));
}

function readNonNegativeInteger(db: Database, key: string): number | null {
  const row = db.prepare('SELECT v FROM sync_state WHERE k = ?').get(key) as { v: string } | null;
  const text = typeof row?.v === 'string' ? row.v.trim() : '';
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/** The last recorded clear, or null when none was recorded. */
export function readEntityHeadsCleared(db: Database): EntityHeadsCleared | null {
  const clearedAt = readNonNegativeInteger(db, ENTITY_HEADS_CLEARED_AT_KEY);
  const maxObservationId = readNonNegativeInteger(db, ENTITY_HEADS_CLEARED_MAX_OBSERVATION_ID_KEY);
  return clearedAt === null || maxObservationId === null ? null : { clearedAt, maxObservationId };
}
