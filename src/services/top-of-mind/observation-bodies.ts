// SPDX-License-Identifier: Apache-2.0
/**
 * The local rows behind top-of-mind links: `observation:<43>` cross-device doc
 * ids (stableDocumentId) and `top-of-mind:<node>` links. A link the device
 * doesn't hold is reported missing, never an error.
 *
 * A doc id is a hash of its origin device and local id, so it cannot be read
 * back. Two lookups find it:
 * - sync_entity_heads, which holds the doc id of every row this device pulled
 *   or pushed, whatever its age: one indexed read per id.
 * - for this device's own rows with no head (not yet pushed, held back, or
 *   excluded from sync), hashing those rows, newest first, at most `limit` of
 *   them, so a missing id costs a known amount. Rows with a head and pulled
 *   rows are never hashed.
 */
import type { Database } from 'bun:sqlite';
import { stableDocumentId } from '../sync/CanonicalContent.js';
import {
  TOP_OF_MIND_LINK_PREFIX, isObservationDocId, isTopOfMindNodeKey, readTopOfMindItems, type TopOfMindItem,
} from './top-of-mind.js';

/** At most this many of this device's own rows with no head are hashed to find doc ids. */
export const OBSERVATION_DOC_ID_SCAN_LIMIT = 50_000;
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
    // A deleted head is gone everywhere: no scan will find it either.
    if (head.deleted) {
      wanted.delete(head.entity_id);
      continue;
    }
    const localId = Number(head.origin_local_id);
    const row = (head.origin_device_id === localDeviceId && Number.isSafeInteger(localId)
      ? native.get(localId) as { id: number } | null
      : null) ?? pulled.get(head.origin_device_id, head.origin_local_id) as { id: number } | null;
    if (row) {
      found.set(head.entity_id, row.id);
      wanted.delete(head.entity_id);
    }
  }
  if (wanted.size === 0 || !localDeviceId) return found;
  // This device's own rows with no head: not pushed yet, held back, excluded
  // from sync, or pushed before the heads were last cleared. A row with a head
  // was looked up above by its doc id, so it is never hashed.
  const withHead = new Set((db.prepare(`
    SELECT origin_local_id FROM sync_entity_heads WHERE kind = 'observation' AND origin_device_id = ?
  `).all(localDeviceId) as Array<{ origin_local_id: string }>).map(row => row.origin_local_id));
  const limit = options.limit ?? OBSERVATION_DOC_ID_SCAN_LIMIT;
  let before = Number.MAX_SAFE_INTEGER;
  let scanned = 0;
  const page = db.prepare(`
    SELECT id FROM observations WHERE origin_device_id IS NULL AND id < ? ORDER BY id DESC LIMIT ?
  `);
  const resolved = new Set<string>();
  while (resolved.size < wanted.size && scanned < limit) {
    const rows = page.all(before, SCAN_PAGE) as Array<{ id: number }>;
    if (rows.length === 0) break;
    before = rows[rows.length - 1].id;
    for (const row of rows) {
      if (withHead.has(String(row.id))) continue;
      if (scanned >= limit) break;
      scanned++;
      let docId: string;
      try {
        docId = stableDocumentId('observation', localDeviceId, String(row.id));
      } catch {
        // [ANTI-PATTERN IGNORED]: a device id the canonical form refuses gives no doc id, so nothing matches.
        return found;
      }
      if (wanted.has(docId) && !resolved.has(docId)) {
        found.set(docId, row.id);
        resolved.add(docId);
      }
    }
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
