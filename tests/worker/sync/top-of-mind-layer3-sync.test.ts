// SPDX-License-Identifier: Apache-2.0
// Layer 3's learned how nodes and run records are ordinary top-of-mind
// observations: they sync like every other row of the hidden project, with no
// clause of their own (the owner's "full Cloud Sync parity", Dec 22). Two
// devices that learn the same job write one item, and the latest write wins.
// Harness as top-of-mind-push-gate.test.ts: in-memory SessionStore, injected fetch.

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CONTENT_KIND_SPECS, CloudSync, nativeContentSpec, type CloudSyncSettingKeys } from '../../../src/services/sync/CloudSync.js';
import { HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY } from '../../../src/services/sync/sync-capabilities.js';
import {
  TOP_OF_MIND_PROJECT, markTopOfMind, readTopOfMindItems, writeTopOfMindObservation,
} from '../../../src/services/top-of-mind/top-of-mind.js';
import { learnedNodeKey } from '../../../src/services/top-of-mind/layer3-store.js';

const SELF = 'device-fixture';
const EVERY_KIND = ['observation', 'summary', 'prompt', 'work_state'];
const NOW = 1_800_000_000_000;

function settings(): CloudSyncSettingKeys {
  return {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'test-token-1234',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-42',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.test',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: SELF,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'test-host',
  };
}

/** A hub that holds top-of-mind rows back from older clients and acks every op. */
function makeHub() {
  const pushes: Array<Record<string, unknown>> = [];
  let seq = 0;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/v1/sync/status')) {
      return Response.json({
        protocol_version: 2, epoch: '1', head_seq: String(seq), projected_seq: String(seq), content_kinds: EVERY_KIND,
        capabilities: ['top-of-mind-observations'],
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { ops: Array<{ body: string; operation_sha256: string }> };
    const envelopes = body.ops.map(op => JSON.parse(op.body) as Record<string, unknown>);
    pushes.push(...envelopes);
    const acked = body.ops.map((op, index) => ({
      id: envelopes[index].id, kind: envelopes[index].kind, origin_local_id: envelopes[index].origin_local_id,
      entity_rev: envelopes[index].entity_rev, operation_sha256: op.operation_sha256, seq: String(++seq),
    }));
    return Response.json({ acked, head_seq: String(seq), projected_seq: String(seq) });
  }) as typeof fetch;
  return { impl, pushedIds: () => pushes.filter(e => e.kind === 'observation').map(e => e.origin_local_id) };
}

const node = learnedNodeKey('rotate the signing key');
const learn = (store: SessionStore, steps: string, at: number) => markTopOfMind(store, {
  kind: 'how', node, parent: null, text: 'rotate the signing key', title: 'rotate the signing key',
  narrative: steps, setBy: 'layer3', event: 'mark',
  layer3: { miss_event_ids: ['miss-1'], source_event_ids: [1], tool_use_id: 'top-of-mind-layer3:k:miss-1' },
}, at);
const runRecord = (store: SessionStore, at: number) => writeTopOfMindObservation(store, {
  v: 1, event: 'layer3', event_id: `run-${at}`, at_epoch: at,
  layer3: { job: 'rotate the signing key', key: 'k', outcome: 'learned', tool_use_id: 'top-of-mind-layer3:k:miss-1', miss_event_ids: ['miss-1'] },
}, { title: 'Top of mind: layer 3 learned rotate the signing key', narrative: 'Learned' });

describe('layer 3 rows sync like every top-of-mind row', () => {
  let tempDir: string;
  let db: Database;
  let store: SessionStore;
  const syncs: CloudSync[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-tom-layer3-sync-'));
    db = new Database(':memory:');
    store = new SessionStore(db);
    store.setLocalSyncDeviceId(SELF);
  });
  afterEach(() => {
    for (const sync of syncs.splice(0)) sync.stop();
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('pushes a learned node and a run record with no owner step, and every upload reader returns them', async () => {
    const learned = learn(store, '1. Run the rotate script.', NOW);
    if (!learned.ok || learned.observationId === null) throw new Error('mark failed');
    const record = runRecord(store, NOW);
    if (record === null) throw new Error('record failed');
    db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?)').run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, '1');

    const recovery = nativeContentSpec(db, 'observation');
    const repair = CONTENT_KIND_SPECS.find(spec => spec.kind === 'observation')!;
    for (const id of [learned.observationId, record]) {
      expect(db.prepare(recovery.selectOneSql).get(String(id))).not.toBeNull();
      expect(db.prepare(repair.selectOneSql).get(String(id))).not.toBeNull();
    }

    const hub = makeHub();
    const sync = new CloudSync(db, settings(), {
      fetchImpl: hub.impl, settingsPath: join(tempDir, 'settings.json'), debounceMs: 25, backoffInitialMs: 20, backoffMaxMs: 200,
    });
    syncs.push(sync);
    await sync.flush();
    expect(hub.pushedIds()).toEqual(expect.arrayContaining([String(learned.observationId), String(record)]));
    const synced = (id: number) => (db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(id) as { synced_at: number | null }).synced_at;
    expect(synced(learned.observationId)).toBeNumber();
    expect(synced(record)).toBeNumber();
    expect(sync.status().pending.observations).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT)).toEqual({ n: 2 });
  });
});

describe('two devices that learn the same job', () => {
  const stores: SessionStore[] = [];
  const device = (id: string) => {
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId(id);
    stores.push(store);
    return store;
  };
  afterEach(() => { for (const store of stores.splice(0)) store.close(); });

  /** Copy one device's top-of-mind rows into another as pulled rows (origin device set), as a pull does. */
  function pull(from: SessionStore, fromDevice: string, into: SessionStore): void {
    const rows = from.db.prepare('SELECT id, title, narrative, metadata, created_at_epoch FROM observations WHERE project = ?')
      .all(TOP_OF_MIND_PROJECT) as Array<{ id: number; title: string; narrative: string; metadata: string; created_at_epoch: number }>;
    for (const row of rows) {
      const session = into.getOrCreateManualSession(TOP_OF_MIND_PROJECT);
      const { observationIds } = into.storeObservations(session, TOP_OF_MIND_PROJECT, [{
        type: 'top_of_mind', title: row.title, subtitle: null, facts: [], narrative: row.narrative,
        concepts: [], files_read: [], files_modified: [], metadata: row.metadata,
      }], null, undefined, 0, row.created_at_epoch, undefined, { skipTitleDedup: true, sourceEventKey: `pulled-${fromDevice}-${row.id}` });
      into.db.prepare('UPDATE observations SET origin_device_id = ?, origin_local_id = ? WHERE id = ?').run(fromDevice, String(row.id), observationIds[0]);
    }
  }

  it('write one item, and after both pulls each shows the latest steps', () => {
    const a = device('device-a');
    const b = device('device-b');
    const first = learn(a, '1. Older steps.', NOW - 60_000);
    const second = learn(b, '1. Newer steps.', NOW);
    expect(first.ok && second.ok && first.item.itemId === second.item.itemId).toBe(true);
    pull(a, 'device-a', b);
    pull(b, 'device-b', a);
    for (const store of [a, b]) {
      const items = readTopOfMindItems(store.db, 'x');
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ node, narrative: '1. Newer steps.', setBy: 'layer3' });
    }
  });

  it('take a node out on the other device once the learning device turns it off', () => {
    const a = device('device-a');
    const b = device('device-b');
    learn(a, '1. Steps.', NOW - 60_000);
    pull(a, 'device-a', b);
    expect(readTopOfMindItems(b.db, 'x')[0].status).toBe('on');
    const before = a.db.prepare('SELECT MAX(id) AS id FROM observations').get() as { id: number };
    markTopOfMind(a, { kind: 'how', node, text: 'rotate the signing key', status: 'off', setBy: 'layer3', event: 'mark' }, NOW);
    const offRows = a.db.prepare('SELECT id, title, narrative, metadata, created_at_epoch FROM observations WHERE id > ?').all(before.id);
    expect(offRows).toHaveLength(1);
    const fresh = device('device-c');
    pull(a, 'device-a', fresh);
    expect(readTopOfMindItems(fresh.db, 'x')[0]).toMatchObject({ status: 'off', setBy: 'layer3' });
  });
});
