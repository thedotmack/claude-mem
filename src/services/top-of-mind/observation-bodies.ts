// SPDX-License-Identifier: Apache-2.0
/**
 * The local rows behind top-of-mind links: `observation:<43>` cross-device doc
 * ids (stableDocumentId) and `top-of-mind:<node>` links. A doc id is a hash of
 * the origin device and local id, so it is found by hashing this device's
 * rows: pulled rows by their origin, native rows by this device's sync id,
 * newest first, at most `limit` rows (a bound, so a missing id costs a known
 * amount). A link the device doesn't hold is reported missing, never an error.
 */
import type { Database } from 'bun:sqlite';
import { stableDocumentId } from '../sync/CanonicalContent.js';
import {
  TOP_OF_MIND_LINK_PREFIX, isObservationDocId, isTopOfMindNodeKey, readTopOfMindItems, type TopOfMindItem,
} from './top-of-mind.js';

/** At most this many rows are hashed to find doc ids. */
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
  const limit = options.limit ?? OBSERVATION_DOC_ID_SCAN_LIMIT;
  let before = Number.MAX_SAFE_INTEGER;
  let scanned = 0;
  const page = db.prepare(`
    SELECT id, origin_device_id, origin_local_id FROM observations
    WHERE id < ? ORDER BY id DESC LIMIT ?
  `);
  while (found.size < wanted.size && scanned < limit) {
    const rows = page.all(before, Math.min(SCAN_PAGE, limit - scanned)) as Array<{
      id: number; origin_device_id: string | null; origin_local_id: string | number | null;
    }>;
    if (rows.length === 0) break;
    for (const row of rows) {
      let docId: string | null = null;
      try {
        if (row.origin_device_id && row.origin_local_id !== null && row.origin_local_id !== undefined) {
          docId = stableDocumentId('observation', row.origin_device_id, String(row.origin_local_id));
        } else if (localDeviceId) {
          docId = stableDocumentId('observation', localDeviceId, String(row.id));
        }
      } catch {
        // [ANTI-PATTERN IGNORED]: an origin the canonical form refuses has no doc id, so it matches nothing.
        docId = null;
      }
      if (docId && wanted.has(docId) && !found.has(docId)) found.set(docId, row.id);
    }
    scanned += rows.length;
    before = rows[rows.length - 1].id;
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
