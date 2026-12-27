// SPDX-License-Identifier: Apache-2.0
/**
 * The local rows behind top-of-mind links: `observation:<43>` cross-device doc
 * ids (stableDocumentId) and `top-of-mind:<node>` links. A link the device
 * doesn't hold is reported missing, never an error.
 *
 * A doc id is a hash of its origin device and local id, so it cannot be read
 * back. It is found:
 * - through sync_entity_heads, which holds the doc id of every row this device
 *   pulled or pushed, whatever its age, and the dead letters, which hold the
 *   doc id of a row the hub refused: one indexed read per id;
 * - else by hashing this device's own rows, at most `limit` of them in all, so
 *   a missing id costs a known amount: first the rows that never left it, read
 *   from their indexes, then the rows the hub acknowledged before an account or
 *   upload-after boundary cleared their heads, newest first. Pulled rows and
 *   rows that still have a head are never hashed.
 */
import type { Database } from 'bun:sqlite';
import { stableDocumentId } from '../sync/CanonicalContent.js';
import { readEntityHeadsCleared } from '../sync/entity-heads-cleared.js';
import {
  TOP_OF_MIND_LINK_PREFIX, isObservationDocId, isTopOfMindNodeKey, readTopOfMindItems, type TopOfMindItem,
} from './top-of-mind.js';

/** At most this many of this device's own rows are hashed to find doc ids. */
export const OBSERVATION_DOC_ID_SCAN_LIMIT = 50_000;
/** At most this many native rows per hashed row are read to pick the ones with no head. */
const READS_PER_HASH = 4;
const SCAN_PAGE = 2_000;

/** True for a reference get_observations takes besides an integer id. */
export function isTopOfMindReference(value: unknown): value is string {
  return isObservationDocId(value)
    || (typeof value === 'string' && value.startsWith(TOP_OF_MIND_LINK_PREFIX) && isTopOfMindNodeKey(value.slice(TOP_OF_MIND_LINK_PREFIX.length)));
}

/**
 * Local ids for `observation:<43>` doc ids. Returns the ids found; the caller
 * treats the rest as not on this device.
 */
export function resolveObservationDocIds(
  db: Database,
  docIds: readonly string[],
  localDeviceId: string,
  options: { limit?: number } = {},
): Map<string, number> {
  const wanted = new Set(docIds.filter(isObservationDocId));
  const found = new Map<string, number>();
  if (wanted.size === 0) return found;
  // A head the hub or this device recorded: the doc id's origin device and local id.
  const heads = db.prepare(`
    SELECT entity_id, origin_device_id, origin_local_id, deleted FROM sync_entity_heads
    WHERE kind = 'observation' AND entity_id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify([...wanted])) as Array<{ entity_id: string; origin_device_id: string; origin_local_id: string; deleted: number }>;
  const native = db.prepare('SELECT id FROM observations WHERE id = ? AND origin_device_id IS NULL');
  const pulled = db.prepare('SELECT id FROM observations WHERE origin_device_id = ? AND origin_local_id = ?');
  for (const head of heads) {
    // A head names the one row its doc id hashes from: found here, or not on
    // this device (a deleted head is gone everywhere). Hashing can't find it either.
    wanted.delete(head.entity_id);
    if (head.deleted) continue;
    const localId = Number(head.origin_local_id);
    const row = (head.origin_device_id === localDeviceId && Number.isSafeInteger(localId)
      ? native.get(localId) as { id: number } | null
      : null) ?? pulled.get(head.origin_device_id, head.origin_local_id) as { id: number } | null;
    if (row) found.set(head.entity_id, row.id);
  }
  if (wanted.size === 0) return found;
  // A row the hub refused is dead-lettered under its doc id, with no head.
  const refused = db.prepare(`
    SELECT queue_key, origin_local_id FROM sync_dead_letter
    WHERE lane = 'content' AND kind = 'observation' AND queue_key IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify([...wanted])) as Array<{ queue_key: string; origin_local_id: string | null }>;
  for (const letter of refused) {
    const localId = Number(letter.origin_local_id);
    const row = Number.isSafeInteger(localId) ? native.get(localId) as { id: number } | null : null;
    if (row && wanted.delete(letter.queue_key)) found.set(letter.queue_key, row.id);
  }
  if (wanted.size === 0 || !localDeviceId) return found;
  // This device's own rows with no head are hashed, at most `limit` of them:
  // first the rows that never left it (not pushed yet, or excluded at launch or
  // at an account change, which also clears the heads), read from their
  // indexes; then, with what is left of the bound, the rows the hub
  // acknowledged before the last boundary cleared the heads, newest first.
  const limit = options.limit ?? OBSERVATION_DOC_ID_SCAN_LIMIT;
  let budget = limit;
  const hashed = new Set<number>();
  const hash = (ids: readonly number[]): boolean => {
    for (const id of ids) {
      if (budget <= 0 || wanted.size === 0) return false;
      if (hashed.has(id)) continue;
      hashed.add(id);
      budget--;
      let docId: string;
      try {
        docId = stableDocumentId('observation', localDeviceId, String(id));
      } catch {
        // [ANTI-PATTERN IGNORED]: a device id the canonical form refuses gives no doc id, so nothing matches.
        budget = 0;
        return false;
      }
      if (wanted.delete(docId)) found.set(docId, id);
    }
    return budget > 0 && wanted.size > 0;
  };
  const neverLeft = db.prepare(`
    SELECT id FROM (
      SELECT id FROM observations WHERE origin_device_id IS NULL AND synced_at IS NULL
      UNION
      SELECT o.id FROM sync_launch_exclusions e JOIN observations o ON o.id = CAST(e.origin_local_id AS INTEGER)
        WHERE e.kind = 'observation' AND o.origin_device_id IS NULL
      UNION
      SELECT o.id FROM sync_account_exclusions a JOIN observations o ON o.id = CAST(a.origin_local_id AS INTEGER)
        WHERE a.kind = 'observation' AND o.origin_device_id IS NULL
    ) ORDER BY id DESC LIMIT ?
  `).all(budget) as Array<{ id: number }>;
  if (!hash(neverLeft.map(row => row.id))) return found;
  // A pushed row gets its head in the step that stamps synced_at, and only a
  // boundary clears heads. So the headless pushed rows are the ones stamped at
  // or before the last clear, no newer than the newest row then. Rows written
  // or pushed since have a head or never left, and cost no budget.
  const cleared = readEntityHeadsCleared(db);
  // A boundary from before the clear was recorded: every pushed row may lack a head.
  const legacy = cleared === null && db.prepare("SELECT 1 FROM sync_state WHERE k = 'account_upload_after_epoch'").get() != null;
  if (!cleared && !legacy) return found;
  const stampedBy = cleared?.clearedAt ?? Number.MAX_SAFE_INTEGER;
  let before = cleared ? cleared.maxObservationId + 1 : Number.MAX_SAFE_INTEGER;
  // Reads are bounded too: rows skipped for having a head still count here.
  let reads = limit * READS_PER_HASH;
  const page = db.prepare('SELECT id, synced_at FROM observations WHERE origin_device_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?');
  while (reads > 0) {
    const rows = page.all(before, Math.min(SCAN_PAGE, reads)) as Array<{ id: number; synced_at: number | null }>;
    if (rows.length === 0) break;
    reads -= rows.length;
    before = rows[rows.length - 1].id;
    const headless = rows.filter(row => row.synced_at !== null && row.synced_at > 0 && row.synced_at <= stampedBy);
    if (!hash(headless.map(row => row.id))) break;
  }
  return found;
}

/**
 * The item a `top-of-mind:<key>` link names: the how node with that key, else
 * a rule or tool imported under that key.
 */
export function topOfMindItemForLink(items: readonly TopOfMindItem[], link: string): TopOfMindItem | null {
  if (!link.startsWith(TOP_OF_MIND_LINK_PREFIX)) return null;
  const key = link.slice(TOP_OF_MIND_LINK_PREFIX.length);
  return items.find(item => item.kind === 'how' && item.node === key)
    ?? items.find(item => item.kind !== 'how' && item.key === key)
    ?? null;
}

/**
 * Local ids for a mix of references: `observation:<43>` doc ids and
 * `top-of-mind:<key>` links (the item's current mark observation). Missing
 * references are returned apart, in the order given.
 */
export function resolveTopOfMindReferences(
  db: Database,
  references: readonly string[],
  localDeviceId: string,
): { ids: Map<string, number>; missing: string[] } {
  const ids = new Map<string, number>();
  const links = references.filter(ref => ref.startsWith(TOP_OF_MIND_LINK_PREFIX));
  if (links.length > 0) {
    const items = readTopOfMindItems(db, localDeviceId);
    for (const link of links) {
      const item = topOfMindItemForLink(items, link);
      if (item?.markObservationId) ids.set(link, item.markObservationId);
    }
  }
  const docIds = resolveObservationDocIds(db, references.filter(isObservationDocId), localDeviceId);
  for (const [docId, id] of docIds) ids.set(docId, id);
  return { ids, missing: references.filter(ref => !ids.has(ref)) };
}
