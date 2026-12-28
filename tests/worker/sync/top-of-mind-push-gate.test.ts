// SPDX-License-Identifier: Apache-2.0
// Top of mind version 2 (docs/architecture/top-of-mind.md): a top-of-mind
// observation is pushed only to a hub whose GET /v1/sync/status lists
// `top-of-mind-observations` in `capabilities`, because only such a hub holds
// it back from older clients. Until then it waits in the local outbox, is not
// counted as pending, and every other observation still goes. Harness as
// work-state-sync.test.ts: in-memory SessionStore, injected fetch.

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CONTENT_KIND_SPECS, CloudSync, nativeContentSpec, type CloudSyncSettingKeys } from '../../../src/services/sync/CloudSync.js';
import { frozenAccountAllowedSql } from '../../../src/services/sync/SyncQueueEvidence.js';
import { HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY } from '../../../src/services/sync/sync-capabilities.js';
import { TOP_OF_MIND_PROJECT, markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';

const SELF = 'device-fixture';
const EVERY_KIND = ['observation', 'summary', 'prompt', 'work_state'];

function settings(): CloudSyncSettingKeys {
  return {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'test-token-1234',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-42',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.test',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: SELF,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'test-host',
  };
}

/** A hub that acks every op; `capabilities` is what its status record says (undefined: a hub without the field). */
function makeHub(initialCapabilities?: string[]) {
  let capabilities = initialCapabilities;
  const pushes: Array<Array<Record<string, unknown>>> = [];
  let statusProbes = 0;
  let seq = 0;
  let duringPush: (() => Promise<void>) | null = null;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/v1/sync/status')) {
      statusProbes++;
      return Response.json({
        protocol_version: 2, epoch: '1', head_seq: String(seq), projected_seq: String(seq), content_kinds: EVERY_KIND,
        ...(capabilities ? { capabilities } : {}),
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { ops: Array<{ body: string; operation_sha256: string }> };
    const envelopes = body.ops.map(op => JSON.parse(op.body) as Record<string, unknown>);
    pushes.push(envelopes);
    await duringPush?.();
    const acked = body.ops.map((op, index) => ({
      id: envelopes[index].id, kind: envelopes[index].kind, origin_local_id: envelopes[index].origin_local_id,
      entity_rev: envelopes[index].entity_rev, operation_sha256: op.operation_sha256, seq: String(++seq),
    }));
    return Response.json({ acked, head_seq: String(seq), projected_seq: String(seq) });
  }) as typeof fetch;
  return {
    impl,
    probes: () => statusProbes,
    pushedProjects: () => pushes.flat().map(envelope => (envelope.payload as { project?: string } | null)?.project),
    pushedFor: (localId: number) => pushes.flat()
      .filter(envelope => envelope.kind === 'observation' && envelope.origin_local_id === String(localId))
      .map(envelope => ({ rev: envelope.entity_rev, deleted: envelope.deleted })),
    onPush: (next: (() => Promise<void>) | null) => { duringPush = next; },
    setCapabilities: (next: string[] | undefined) => { capabilities = next; },
  };
}

describe('top-of-mind observation push gate', () => {
  let tempDir: string;
  let db: Database;
  let store: SessionStore;
  let settingsPath: string;
  let ordinaryId: number;
  let markId: number;
  const syncs: CloudSync[] = [];

  function makeCloudSync(fetchImpl: typeof fetch): CloudSync {
    const sync = new CloudSync(db, settings(), { fetchImpl, settingsPath, debounceMs: 25, backoffInitialMs: 20, backoffMaxMs: 200 });
    syncs.push(sync);
    return sync;
  }

  const synced = (id: number) => (db.prepare('SELECT synced_at FROM observations WHERE id = ?').get(id) as { synced_at: number | null }).synced_at;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-tom-push-gate-'));
    settingsPath = join(tempDir, 'settings.json');
    db = new Database(':memory:');
    store = new SessionStore(db);
    store.setLocalSyncDeviceId(SELF);
    const session = store.createSDKSession('content-1', 'proj-x', 'ask', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(session, 'memory-1');
    ordinaryId = store.storeObservation('memory-1', 'proj-x', {
      type: 'discovery', title: 'Ordinary', subtitle: null, narrative: 'An ordinary note',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }).id;
    const marked = markTopOfMind(store, { observation: ordinaryId, kind: 'rule', text: 'A rule' });
    if (!marked.ok || marked.observationId === null) throw new Error('mark failed');
    markId = marked.observationId;
  });

  afterEach(() => {
    for (const sync of syncs.splice(0)) sync.stop();
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps a top-of-mind observation local for a hub without the capability, and sends the rest', async () => {
    const hub = makeHub();
    const sync = makeCloudSync(hub.impl);
    await sync.flush();
    expect(hub.probes()).toBe(1);
    expect(hub.pushedProjects()).toContain('proj-x');
    expect(hub.pushedProjects()).not.toContain(TOP_OF_MIND_PROJECT);
    expect(synced(ordinaryId)).toBeNumber();
    expect(synced(markId)).toBeNull();
    // Held rows are not reported as stuck.
    expect(sync.status().pending.observations).toBe(0);
  });

  it('sends it once the hub says it holds them back, on the next probe', async () => {
    const hub = makeHub();
    const sync = makeCloudSync(hub.impl);
    await sync.flush();
    expect(synced(markId)).toBeNull();
    sync.stop();

    hub.setCapabilities(['top-of-mind-observations']);
    const next = makeCloudSync(hub.impl);
    await next.flush();
    expect(hub.pushedProjects()).toContain(TOP_OF_MIND_PROJECT);
    expect(synced(markId)).toBeNumber();
    expect(db.prepare('SELECT v FROM sync_state WHERE k = ?').get(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY)).toEqual({ v: '1' });
  });

  it('does not delete a mark elsewhere when the hub stops saying so while its push is in flight', async () => {
    const hub = makeHub(['top-of-mind-observations']);
    const sync = makeCloudSync(hub.impl);
    hub.onPush(async () => {
      hub.setCapabilities(undefined);
      await sync.statusWithHubProbe();
    });
    await sync.flush();
    // The probe closed the gate before the ack was applied.
    expect(db.prepare('SELECT v FROM sync_state WHERE k = ?').get(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY)).toBeNull();
    expect(hub.pushedFor(markId)).toEqual([{ rev: '1', deleted: false }]);
    expect(synced(markId)).toBeNumber();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sync_content_outbox WHERE deleted = 1').get()).toEqual({ n: 0 });
  });

  it('asks an idle device\'s hub again, so a waiting mark goes once the hub is upgraded', async () => {
    const hub = makeHub();
    const sync = new CloudSync(db, settings(), {
      fetchImpl: hub.impl, settingsPath, debounceMs: 25, backoffInitialMs: 20, backoffMaxMs: 200, contentKindsReprobeMs: 50,
    });
    syncs.push(sync);
    await sync.flush();
    expect(synced(markId)).toBeNull();
    hub.setCapabilities(['top-of-mind-observations']);
    // No write and no flush of ours: only the re-check timer can send it.
    const deadline = Date.now() + 3_000;
    while (synced(markId) === null && Date.now() < deadline) await Bun.sleep(20);
    expect(synced(markId)).toBeNumber();
  });

  it('gates the recovery and repair readers and saved snapshots the same way', () => {
    const recovery = nativeContentSpec(db, 'observation');
    const repair = CONTENT_KIND_SPECS.find(spec => spec.kind === 'observation')!;
    expect(db.prepare(recovery.selectOneSql).get(String(markId))).toBeNull();
    expect(db.prepare(repair.selectOneSql).get(String(markId))).toBeNull();
    expect(db.prepare(recovery.selectOneSql).get(String(ordinaryId))).not.toBeNull();
    const frozen = frozenAccountAllowedSql(db, 'observation', 'observations', 'o', null);
    const allowed = (project: string, deleted = 0) => (db.prepare(`SELECT ${frozen} AS ok FROM (SELECT ? AS body, ? AS deleted,
      '1' AS origin_local_id, '1' AS entity_rev, 0 AS created_at_epoch) o`).get(JSON.stringify({ payload: { project } }), deleted) as { ok: number }).ok;
    expect(allowed(TOP_OF_MIND_PROJECT)).toBe(0);
    expect(allowed('proj-x')).toBe(1);
    // A tombstone carries no project or content.
    expect(allowed(TOP_OF_MIND_PROJECT, 1)).toBe(1);

    db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?)').run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, '1');
    expect(db.prepare(recovery.selectOneSql).get(String(markId))).not.toBeNull();
    expect(db.prepare(repair.selectOneSql).get(String(markId))).not.toBeNull();
    expect(allowed(TOP_OF_MIND_PROJECT)).toBe(1);
  });
});
