// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { stableDocumentId } from '../../../src/services/sync/CanonicalContent.js';
import { reconcileSyncAccountBoundary } from '../../../src/services/sync/CloudSync.js';
import { markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';
import {
  isTopOfMindReference, resolveObservationDocIds, resolveTopOfMindReferences,
} from '../../../src/services/top-of-mind/observation-bodies.js';

describe('top-of-mind references to local rows', () => {
  let store: SessionStore;
  let ids: number[];
  const head = (device: string, localId: string, deleted = 0) => store.db.prepare(`
    INSERT INTO sync_entity_heads (entity_id, kind, origin_device_id, origin_local_id, entity_rev, operation_sha256, deleted, updated_at_epoch)
    VALUES (?, 'observation', ?, ?, '1', 'sha', ?, 1)
  `).run(stableDocumentId('observation', device, localId), device, localId, deleted);

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
    const session = store.createSDKSession('content-1', 'proj', 'ask', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(session, 'memory-1');
    ids = [1, 2, 3, 4].map(n => store.storeObservation('memory-1', 'proj', {
      type: 'discovery', title: `Note ${n}`, subtitle: null, narrative: `Finding ${n}`,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }).id);
    // ids[1] was pulled from another device; ids[2] is native and already pushed; ids[0] native, unpushed.
    store.db.prepare("UPDATE observations SET origin_device_id = 'device-b', origin_local_id = '77' WHERE id = ?").run(ids[1]);
    store.db.prepare('UPDATE observations SET synced_at = 1 WHERE id = ?').run(ids[2]);
    // SyncApply records a head for every pulled row, CloudSync one for every acknowledged push.
    head('device-b', '77');
    head('device-a', String(ids[2]));
  });
  afterEach(() => store.close());

  it('takes doc ids and node links, and nothing else', () => {
    expect(isTopOfMindReference(`observation:${'a'.repeat(43)}`)).toBe(true);
    expect(isTopOfMindReference('top-of-mind:publish-a-blog-post/newsletter')).toBe(true);
    expect(isTopOfMindReference('top-of-mind:Not A Key')).toBe(false);
    expect(isTopOfMindReference('observation:short')).toBe(false);
  });

  it('finds a pulled row, an own pushed row and an own unpushed row; a deleted one is missing', () => {
    const pulled = stableDocumentId('observation', 'device-b', '77');
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    const unpushed = stableDocumentId('observation', 'device-a', String(ids[0]));
    const deleted = stableDocumentId('observation', 'device-a', String(ids[3]));
    store.db.prepare('DELETE FROM observations WHERE id = ?').run(ids[3]);
    const found = resolveObservationDocIds(store.db, [pulled, pushed, unpushed, deleted], 'device-a');
    expect(found.get(pulled)).toBe(ids[1]);
    expect(found.get(pushed)).toBe(ids[2]);
    expect(found.get(unpushed)).toBe(ids[0]);
    expect(found.has(deleted)).toBe(false);
  });

  it('hashes at most the bound, and only rows that never left this device', () => {
    const oldest = stableDocumentId('observation', 'device-a', String(ids[0]));
    // Unpushed native rows, newest first: ids[3], then ids[0]. Pushed and pulled rows are not hashed.
    expect(resolveObservationDocIds(store.db, [oldest], 'device-a', { limit: 1 }).has(oldest)).toBe(false);
    expect(resolveObservationDocIds(store.db, [oldest], 'device-a', { limit: 2 }).get(oldest)).toBe(ids[0]);
  });

  it('finds a row excluded from sync at launch, which has no head', () => {
    store.db.prepare('UPDATE observations SET synced_at = 5 WHERE id = ?').run(ids[0]);
    store.db.prepare("INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev) VALUES ('observation', ?, '1')").run(String(ids[0]));
    const excluded = stableDocumentId('observation', 'device-a', String(ids[0]));
    expect(resolveObservationDocIds(store.db, [excluded], 'device-a').get(excluded)).toBe(ids[0]);
  });

  it('finds a pushed row after an account change cleared the heads, by its account exclusion', () => {
    // The account boundary excludes every native row and clears the heads in one step (CloudSync).
    store.db.prepare("INSERT INTO sync_account_exclusions (kind, origin_local_id, through_rev) VALUES ('observation', ?, '1')").run(String(ids[2]));
    store.db.run('DELETE FROM sync_entity_heads');
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a').get(pushed)).toBe(ids[2]);
  });

  it('finds a row the hub refused by its dead letter, with no head and no hash', () => {
    store.db.prepare('UPDATE observations SET synced_at = -1 WHERE id = ?').run(ids[0]);
    const refused = stableDocumentId('observation', 'device-a', String(ids[0]));
    store.db.prepare(`INSERT INTO sync_dead_letter (lane, queue_key, kind, origin_local_id, entity_rev, reason, created_at_epoch)
      VALUES ('content', ?, 'observation', ?, '1', 'rejected', 1)`).run(refused, String(ids[0]));
    expect(resolveObservationDocIds(store.db, [refused], 'device-a', { limit: 0 }).get(refused)).toBe(ids[0]);
  });

  // An upload-after boundary whose cutoff is older than every row: it excludes
  // nothing, so pushed ids[2] (acknowledged at 1) keeps no head and no exclusion.
  const uploadBoundary = (at: number) => reconcileSyncAccountBoundary(store.db, {
    userId: 'user-a', uploadAfterEpochMs: 1, now: () => at,
  });
  const pushedAfterBoundary = (count: number, syncedAt: number) => {
    for (let n = 0; n < count; n++) {
      const id = store.storeObservation('memory-1', 'proj', {
        type: 'discovery', title: `Later ${n}`, subtitle: null, narrative: `Later finding ${n}`,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }).id;
      store.db.prepare('UPDATE observations SET synced_at = ? WHERE id = ?').run(syncedAt, id);
      head('device-a', String(id));
    }
  };

  it('finds a newer pushed row after an upload boundary cleared the heads, within the bound', () => {
    expect(uploadBoundary(10).triggered).toBe(true);
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM sync_entity_heads').get() as { n: number }).n).toBe(0);
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a').get(pushed)).toBe(ids[2]);
    // Unpushed ids[3] and ids[0] are hashed first, so a bound of 2 leaves nothing for it.
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a', { limit: 2 }).has(pushed)).toBe(false);
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a', { limit: 3 }).get(pushed)).toBe(ids[2]);
  });

  it('spends none of the bound on rows written and pushed after the boundary, which have heads', () => {
    uploadBoundary(10);
    pushedAfterBoundary(5, 20);
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    // Unpushed ids[3] and ids[0] take 2; the five newer pushed rows have heads, so the third goes to ids[2].
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a', { limit: 3 }).get(pushed)).toBe(ids[2]);
  });

  it('hashes no pushed row when no boundary ever cleared the heads', () => {
    // A pushed row whose head is gone with no boundary is not one hashing can be owed.
    store.db.run('DELETE FROM sync_entity_heads');
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a').has(pushed)).toBe(false);
  });

  it('still finds a headless pushed row after a boundary that ran before the clear was recorded', () => {
    store.db.run('DELETE FROM sync_entity_heads');
    store.db.run("INSERT INTO sync_state (k, v) VALUES ('account_upload_after_epoch', '1')");
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    expect(resolveObservationDocIds(store.db, [pushed], 'device-a', { limit: 3 }).get(pushed)).toBe(ids[2]);
  });

  it('reports a row whose head is deleted as missing', () => {
    const gone = stableDocumentId('observation', 'device-b', '78');
    head('device-b', '78', 1);
    expect(resolveObservationDocIds(store.db, [gone], 'device-a').size).toBe(0);
  });

  it('finds pulled and pushed rows older than the newest 50,000 through their heads', () => {
    // 50,001 newer native rows, all pushed (each a copy of ids[2]); none is hashed.
    store.db.run(`
      INSERT INTO observations (memory_session_id, project, type, title, subtitle, narrative, facts, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, created_at, created_at_epoch, synced_at)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50001)
      SELECT memory_session_id, project, type, title || ' ' || i, subtitle, narrative || ' ' || i, facts, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, created_at, created_at_epoch, 1
      FROM observations, n WHERE observations.id = ${ids[2]}
    `);
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE id > ?').get(ids[3]) as { n: number }).n).toBe(50_001);
    const pulled = stableDocumentId('observation', 'device-b', '77');
    const pushed = stableDocumentId('observation', 'device-a', String(ids[2]));
    const found = resolveObservationDocIds(store.db, [pulled, pushed], 'device-a');
    expect(found.get(pulled)).toBe(ids[1]);
    expect(found.get(pushed)).toBe(ids[2]);
  });

  it("opens a node link to the node's current mark observation, and reports one it doesn't hold", () => {
    const first = markTopOfMind(store, { kind: 'how', node: 'plan', text: 'Plan' });
    const second = markTopOfMind(store, { kind: 'how', node: 'plan', text: 'Plan, then do', event: 'mark' });
    if (!first.ok || !second.ok) throw new Error('mark failed');
    const resolved = resolveTopOfMindReferences(store.db, ['top-of-mind:plan', 'top-of-mind:not-here'], 'device-a');
    expect(resolved.ids.get('top-of-mind:plan')).toBe(second.observationId!);
    expect(resolved.missing).toEqual(['top-of-mind:not-here']);
  });
});
