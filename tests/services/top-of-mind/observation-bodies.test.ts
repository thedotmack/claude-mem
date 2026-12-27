// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { stableDocumentId } from '../../../src/services/sync/CanonicalContent.js';
import { markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';
import {
  isTopOfMindReference, resolveObservationDocIds, resolveTopOfMindReferences,
} from '../../../src/services/top-of-mind/observation-bodies.js';

describe('top-of-mind references to local rows', () => {
  let store: SessionStore;
  let ids: number[];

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

  it('hashes at most the bound', () => {
    const oldest = stableDocumentId('observation', 'device-a', String(ids[0]));
    expect(resolveObservationDocIds(store.db, [oldest], 'device-a', { limit: 2 }).has(oldest)).toBe(false);
    expect(resolveObservationDocIds(store.db, [oldest], 'device-a', { limit: 10 }).get(oldest)).toBe(ids[0]);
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
