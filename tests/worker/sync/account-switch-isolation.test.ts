import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeProjectInto } from '../../../src/services/infrastructure/ProjectMerge.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  CloudSync,
  getNativeContentOperation,
  reconcileSyncAccountBoundary,
  type CloudSyncSettingKeys,
} from '../../../src/services/sync/CloudSync.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { readSyncQueueInventory } from '../../../src/services/sync/SyncQueueEvidence.js';
import { buildContentOperation, stableDocumentId } from '../../../src/services/sync/CanonicalContent.js';
import { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { DB_PATH, USER_SETTINGS_PATH } from '../../../src/shared/paths.js';

const DEVICE_ID = 'device-account-switch-fixture';
const PRE_SWITCH_MS = 1_750_000_000_000;
const SWITCH_MS = 1_750_000_010_000;
const POST_SWITCH_MS = 1_750_000_020_000;
const PRE_SWITCH_ISO = new Date(PRE_SWITCH_MS).toISOString();
const POST_SWITCH_ISO = new Date(POST_SWITCH_MS).toISOString();

function makeMockHub(initialEpoch = '1') {
  let epoch = initialEpoch;
  let seq = 0;
  const pushedEnvelopes: Array<Record<string, unknown>> = [];
  const pushedRawOps: Array<{ body: string; operation_sha256: string }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/v1/sync/status')) {
      return Response.json({
        protocol_version: 2,
        epoch,
        head_seq: String(seq),
        projected_seq: String(seq),
        content_kinds: ['observation', 'summary', 'prompt', 'work_state'],
      });
    }
    const parsed = JSON.parse(String(init?.body ?? '{}')) as { ops: Array<{ body: string; operation_sha256: string }> };
    const acked = parsed.ops.map(op => {
      const env = JSON.parse(op.body) as Record<string, unknown>;
      pushedRawOps.push(op);
      pushedEnvelopes.push(env);
      return {
        id: env.id,
        kind: env.kind,
        origin_local_id: env.origin_local_id,
        entity_rev: env.entity_rev,
        operation_sha256: op.operation_sha256,
        seq: String(++seq),
      };
    });
    return Response.json({ acked, head_seq: String(seq), projected_seq: String(seq) });
  }) as typeof fetch;
  return {
    impl,
    pushedEnvelopes,
    pushedRawOps,
    setEpoch: (next: string) => { epoch = next; },
    clearRecorded: () => {
      pushedEnvelopes.length = 0;
      pushedRawOps.length = 0;
    },
  };
}

describe('Cross-account switch isolation', () => {
  let tempDir: string;
  let settingsPath: string;
  let db: Database;
  let store: SessionStore;
  const activeSyncs: CloudSync[] = [];

  function makeSettings(overrides: Partial<CloudSyncSettingKeys> = {}): CloudSyncSettingKeys {
    return {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-account',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-A',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.test',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: DEVICE_ID,
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'test-host',
      CLAUDE_MEM_WORK_VIEW_SHARED_STATE: 'true',
      ...overrides,
    };
  }

  function makeSync(fetchImpl: typeof fetch, overrides: Partial<CloudSyncSettingKeys> = {}): CloudSync {
    const sync = new CloudSync(db, makeSettings(overrides), {
      fetchImpl,
      settingsPath,
      debounceMs: 10,
      backoffInitialMs: 10,
      backoffMaxMs: 50,
    });
    activeSyncs.push(sync);
    return sync;
  }

  function seedSession(contentId: string, memoryId: string, project = 'proj-a'): number {
    const sessionDbId = store.createSDKSession(contentId, project, 'seed prompt');
    store.updateMemorySessionId(sessionDbId, memoryId);
    return sessionDbId;
  }

  function seedAllNativeTables(
    prefix: string,
    createdAtEpoch: number,
    options: { sessionDbId: number; memoryId: string; contentId: string; promptNumber: number } ,
  ) {
    const iso = new Date(createdAtEpoch < 1_000_000_000_000 ? createdAtEpoch * 1000 : createdAtEpoch).toISOString();
    const obsId = db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, type, title, subtitle, facts, narrative,
        concepts, files_read, files_modified, prompt_number, discovery_tokens,
        created_at, created_at_epoch
      ) VALUES (?, 'proj-a', 'discovery', ?, 'Sub', '["fact"]', 'Narrative',
        '["concept"]', '["/a.ts"]', '[]', ?, 10, ?, ?)
    `).run(options.memoryId, `${prefix}-obs`, options.promptNumber, iso, createdAtEpoch).lastInsertRowid as number;

    const sumId = db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned, completed,
        next_steps, notes, prompt_number, discovery_tokens, created_at, created_at_epoch
      ) VALUES (?, 'proj-a', ?, 'Inv', 'Lrn', 'Done', 'Next', NULL, ?, 0, ?, ?)
    `).run(options.memoryId, `${prefix}-sum`, options.promptNumber, iso, createdAtEpoch).lastInsertRowid as number;

    const promptId = db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(options.sessionDbId, options.contentId, options.promptNumber, `${prefix}-prompt`, iso, createdAtEpoch).lastInsertRowid as number;

    const workId = db.prepare(`
      INSERT INTO work_state_entries (
        project, list_name, fields, created_at, created_at_epoch
      ) VALUES ('proj-a', 'tasks', ?, ?, ?)
    `).run(JSON.stringify({ title: `${prefix}-work` }), iso, createdAtEpoch).lastInsertRowid as number;

    return { obsId, sumId, promptId, workId };
  }

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cmem-acct-switch-'));
    settingsPath = join(tempDir, 'settings.json');
    db = new Database(':memory:');
    store = new SessionStore(db);
  });

  afterEach(() => {
    for (const s of activeSyncs.splice(0)) s.stop();
    if (db.inTransaction) db.exec('ROLLBACK');
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('never uploads pre-switch unsynced OR previously synced rows across all 4 tables after switching accounts (even across hub epoch resets), while new post-switch rows sync cleanly', async () => {
    const hubA = makeMockHub('1');
    const sessSynced = seedSession('sess-a-synced', 'mem-a-synced');
    const syncedIds = seedAllNativeTables('A-synced', PRE_SWITCH_MS, {
      sessionDbId: sessSynced,
      memoryId: 'mem-a-synced',
      contentId: 'sess-a-synced',
      promptNumber: 1,
    });

    const applyA = new SyncApply(db, { deviceId: DEVICE_ID, now: () => PRE_SWITCH_MS });
    expect(applyA.handleEpoch('1')).toBe(false);

    const syncA = makeSync(hubA.impl, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-A' });
    await syncA.statusWithHubProbe();
    await syncA.flush();
    expect(hubA.pushedEnvelopes).toHaveLength(4);
    syncA.stop();

    // Seed pre-switch UNSYNCED rows across all 4 tables + pending mutation + frozen snapshot
    const sessUnsynced = seedSession('sess-a-unsynced', 'mem-a-unsynced');
    const unsyncedIds = seedAllNativeTables('A-unsynced', PRE_SWITCH_MS + 100, {
      sessionDbId: sessUnsynced,
      memoryId: 'mem-a-unsynced',
      contentId: 'sess-a-unsynced',
      promptNumber: 2,
    });
    db.prepare(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES ('mut-pre-switch', '1', ?, ?)
    `).run(
      JSON.stringify({ op: 'set_title', target: { memory_session_id: 'mem-a-unsynced' }, fields: { custom_title: 'A title' } }),
      PRE_SWITCH_MS + 200,
    );
    const frozenOp = buildContentOperation({
      kind: 'observation',
      originDeviceId: DEVICE_ID,
      originLocalId: String(unsyncedIds.obsId),
      entityRev: '1',
      payload: {
        memory_session_id: 'mem-a-unsynced',
        project: 'proj-a',
        text: null,
        type: 'discovery',
        title: 'A-unsynced-obs',
        subtitle: 'Sub',
        facts: ['fact'],
        narrative: 'Narrative',
        concepts: ['concept'],
        files_read: ['/a.ts'],
        files_modified: [],
        prompt_number: '2',
        discovery_tokens: '10',
        content_hash: null,
        generated_by_model: null,
        agent_type: null,
        agent_id: null,
        metadata: null,
        merged_into_project: null,
        created_at: PRE_SWITCH_ISO,
        created_at_epoch: String(PRE_SWITCH_MS + 100),
      },
    });
    db.prepare(`
      INSERT INTO sync_content_outbox (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
      VALUES (?, 'observation', ?, '1', ?, ?, 0, ?)
    `).run(
      stableDocumentId('observation', DEVICE_ID, String(unsyncedIds.obsId)),
      String(unsyncedIds.obsId),
      frozenOp.body,
      frozenOp.operation_sha256,
      PRE_SWITCH_MS + 150,
    );

    // Also add launch-excluded pre-switch row to verify SyncRecovery does not expose Account A's history to Account B
    db.prepare("INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev) VALUES ('observation', ?, '1')")
      .run(String(syncedIds.obsId));

    // Switch to Account B with CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH
    const hubB = makeMockHub('2');
    const syncB = makeSync(hubB.impl, {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-account-B',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-B',
      CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(SWITCH_MS),
    });

    // Simulate Hub B having a different epoch ('2') and later epoch reset ('3')
    const applyB = new SyncApply(db, { deviceId: DEVICE_ID, now: () => SWITCH_MS + 500 });
    expect(applyB.handleEpoch('2')).toBe(false); // initial adoption after switch cleared epoch
    expect(applyB.handleEpoch('3')).toBe(true);  // epoch reset on Hub B must NOT requeue Account A rows!

    await syncB.statusWithHubProbe();
    await syncB.flush();

    expect(hubB.pushedEnvelopes).toHaveLength(0);
    expect(syncB.status().pending).toEqual({
      observations: 0,
      summaries: 0,
      prompts: 0,
      workState: 0,
      mutations: 0,
      tombstones: 0,
    });
    const inv = readSyncQueueInventory(db, syncB.recoveryFlags());
    for (const kind of ['observation', 'summary', 'prompt', 'work_state'] as const) {
      expect(inv.kinds[kind].eligiblePending).toBe(0);
    }
    expect(inv.mutations.pending).toBe(0);
    expect(syncB.recovery.inventory().excludedCurrent.observation).toBe(0);
    expect(syncB.recovery.preview({
      project: 'proj-a',
      from: '2020-01-01T00:00:00Z',
      to: '2030-01-01T00:00:00Z',
      kinds: ['observation'],
    }).count).toBe(0);

    // Pre-switch local rows remain intact on disk
    expect((db.prepare('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM session_summaries').get() as { n: number }).n).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM user_prompts').get() as { n: number }).n).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM work_state_entries').get() as { n: number }).n).toBe(2);

    // Post-switch memories across all 4 tables DO sync cleanly to Account B
    const sessB = seedSession('sess-b-new', 'mem-b-new');
    seedAllNativeTables('B-new', POST_SWITCH_MS, {
      sessionDbId: sessB,
      memoryId: 'mem-b-new',
      contentId: 'sess-b-new',
      promptNumber: 1,
    });
    await syncB.flush();

    expect(hubB.pushedEnvelopes).toHaveLength(4);
    expect(hubB.pushedEnvelopes.map(e => e.kind)).toEqual(['observation', 'summary', 'prompt', 'work_state']);
    expect(JSON.stringify(hubB.pushedEnvelopes)).not.toContain('A-synced');
    expect(JSON.stringify(hubB.pushedEnvelopes)).not.toContain('A-unsynced');
    expect(JSON.stringify(hubB.pushedEnvelopes)).not.toContain('A title');
    expect(JSON.stringify(hubB.pushedEnvelopes)).toContain('B-new-obs');
    expect(JSON.stringify(hubB.pushedEnvelopes)).toContain('B-new-sum');
    expect(JSON.stringify(hubB.pushedEnvelopes)).toContain('B-new-prompt');
    expect(JSON.stringify(hubB.pushedEnvelopes)).toContain('B-new-work');
  });

  it('keeps memories one account had not sent yet, and sends them only when that account is active again', async () => {
    const switchTo = (userId: string, uploadAfterEpochMs: number | null) =>
      reconcileSyncAccountBoundary(db, { userId, uploadAfterEpochMs, detectUserChange: true });
    switchTo('user-A', null);
    const sess = seedSession('sess-a-pending', 'mem-a-pending');
    seedAllNativeTables('A-pending', PRE_SWITCH_MS, {
      sessionDbId: sess, memoryId: 'mem-a-pending', contentId: 'sess-a-pending', promptNumber: 1,
    });

    const boundaryB = { CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-B', CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(SWITCH_MS) };
    switchTo('user-B', SWITCH_MS);
    // Stamped while held, so an older worker opened by a rollback cannot send them to user-B.
    expect(db.query('SELECT COUNT(*) AS n FROM observations WHERE synced_at IS NULL').get()).toEqual({ n: 0 });
    const hubB = makeMockHub('2');
    const syncB = makeSync(hubB.impl, boundaryB);
    const sessB = seedSession('sess-b', 'mem-b');
    seedAllNativeTables('B-sent', POST_SWITCH_MS, { sessionDbId: sessB, memoryId: 'mem-b', contentId: 'sess-b', promptNumber: 1 });
    await syncB.statusWithHubProbe();
    await syncB.flush();
    syncB.stop();
    expect(hubB.pushedEnvelopes).toHaveLength(4);
    expect(JSON.stringify(hubB.pushedEnvelopes)).not.toContain('A-pending');
    seedAllNativeTables('B-pending', POST_SWITCH_MS + 1, { sessionDbId: sessB, memoryId: 'mem-b', contentId: 'sess-b', promptNumber: 2 });

    const switchBackMs = POST_SWITCH_MS + 10_000;
    switchTo('user-A', switchBackMs);
    const hubA = makeMockHub('3');
    const syncA = makeSync(hubA.impl, {
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-A', CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(switchBackMs),
    });
    await syncA.statusWithHubProbe();
    expect(syncA.status().pending).toMatchObject({ observations: 1, summaries: 1, prompts: 1, workState: 1 });
    await syncA.flush();
    syncA.stop();
    expect(hubA.pushedEnvelopes).toHaveLength(4);
    expect(JSON.stringify(hubA.pushedEnvelopes)).toContain('A-pending-obs');
    expect(JSON.stringify(hubA.pushedEnvelopes)).not.toMatch(/B-(sent|pending)/);

    // The second account's unsent memories are held the same way.
    switchTo('user-B', switchBackMs + 1);
    const hubB2 = makeMockHub('4');
    const syncB2 = makeSync(hubB2.impl, { ...boundaryB, CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(switchBackMs + 1) });
    await syncB2.statusWithHubProbe();
    await syncB2.flush();
    expect(hubB2.pushedEnvelopes).toHaveLength(4);
    expect(JSON.stringify(hubB2.pushedEnvelopes)).toContain('B-pending-obs');
    expect(JSON.stringify(hubB2.pushedEnvelopes)).not.toContain('A-pending');
  });

  it('still sends an account its own memories when it was switched away and back before the worker ran', async () => {
    reconcileSyncAccountBoundary(db, { userId: 'user-A', uploadAfterEpochMs: null, detectUserChange: true });
    const sess = seedSession('sess-a-same', 'mem-a-same');
    seedAllNativeTables('A-same', PRE_SWITCH_MS, { sessionDbId: sess, memoryId: 'mem-a-same', contentId: 'sess-a-same', promptNumber: 1 });
    reconcileSyncAccountBoundary(db, { userId: 'user-A', uploadAfterEpochMs: SWITCH_MS, detectUserChange: true });
    const hubA = makeMockHub('1');
    const syncA = makeSync(hubA.impl, { CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(SWITCH_MS) });
    await syncA.statusWithHubProbe();
    await syncA.flush();
    expect(hubA.pushedEnvelopes).toHaveLength(4);
  });

  it('never gives one account the held memories of an account it cannot name', async () => {
    const sess = seedSession('sess-unknown', 'mem-unknown');
    seedAllNativeTables('unknown', PRE_SWITCH_MS, { sessionDbId: sess, memoryId: 'mem-unknown', contentId: 'sess-unknown', promptNumber: 1 });
    // No account was recorded before this boundary, so nobody owns the rows.
    for (const [index, userId] of ['user-B', 'user-A', 'user-B'].entries()) {
      const boundary = SWITCH_MS + index;
      reconcileSyncAccountBoundary(db, { userId, uploadAfterEpochMs: boundary, detectUserChange: true });
      const hub = makeMockHub(String(index + 1));
      const sync = makeSync(hub.impl, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: userId, CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(boundary) });
      await sync.statusWithHubProbe();
      await sync.flush();
      sync.stop();
      expect(hub.pushedEnvelopes).toHaveLength(0);
    }
  });

  it('never sends an account a memory with no recorded owner that was queued again between switches', async () => {
    const switchTo = (userId: string) =>
      reconcileSyncAccountBoundary(db, { userId, uploadAfterEpochMs: null, detectUserChange: true });
    switchTo('user-A');
    const sess = seedSession('sess-requeue', 'mem-requeue');
    seedAllNativeTables('requeue', PRE_SWITCH_MS, { sessionDbId: sess, memoryId: 'mem-requeue', contentId: 'sess-requeue', promptNumber: 1 });
    const syncA = makeSync(makeMockHub('1').impl);
    await syncA.statusWithHubProbe();
    await syncA.flush();
    syncA.stop();
    // Already sent, so excluding these rows records no owner for them.
    switchTo('user-B');
    for (const table of ['observations', 'session_summaries', 'user_prompts', 'work_state_entries']) {
      db.run(`UPDATE ${table} SET sync_rev = '2', synced_at = NULL`);
    }

    for (const [index, userId] of ['user-A', 'user-B', 'user-C'].entries()) {
      switchTo(userId);
      const hub = makeMockHub(String(index + 2));
      const sync = makeSync(hub.impl, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: userId });
      await sync.statusWithHubProbe();
      await sync.flush();
      sync.stop();
      expect(hub.pushedEnvelopes).toHaveLength(0);
    }
    expect(db.query('SELECT kind, through_rev, owner_user_id, held FROM sync_account_exclusions ORDER BY kind').all()).toEqual(
      ['observation', 'prompt', 'summary', 'work_state'].map(kind => ({ kind, through_rev: '2', owner_user_id: null, held: 0 })),
    );
  });

  it('gives an install that is already past v44 the account table when it opens', () => {
    db.run('DROP TABLE sync_account_exclusions');
    new SessionStore(db);
    const columns = (db.query('PRAGMA table_info(sync_account_exclusions)').all() as Array<{ name: string }>).map(column => column.name);
    expect(columns).toEqual(['kind', 'origin_local_id', 'through_rev', 'owner_user_id', 'held']);
  });

  it('handles CloudSync.queueDelete locally without pushing tombstones for pre-switch excluded rows, while post-switch deletes push tombstones', async () => {
    const sess = seedSession('sess-del', 'mem-del');
    const preIds = seedAllNativeTables('pre-del', PRE_SWITCH_MS, {
      sessionDbId: sess,
      memoryId: 'mem-del',
      contentId: 'sess-del',
      promptNumber: 1,
    });

    const hubB = makeMockHub('1');
    const syncB = makeSync(hubB.impl, {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-B',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-B',
      CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(SWITCH_MS),
    });

    // Delete pre-switch observation -> local-only delete, zero tombstones queued/pushed
    syncB.queueDelete('observation', String(preIds.obsId));
    expect(db.prepare('SELECT id FROM observations WHERE id = ?').get(preIds.obsId)).toBeNull();
    expect((db.prepare('SELECT COUNT(*) AS n FROM sync_content_outbox').get() as { n: number }).n).toBe(0);
    expect(db.prepare("SELECT * FROM sync_account_exclusions WHERE kind = 'observation' AND origin_local_id = ?").get(String(preIds.obsId))).toBeNull();
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(0);

    // Post-switch row deleted -> DOES queue and push a tombstone to Hub B
    const postIds = seedAllNativeTables('post-del', POST_SWITCH_MS, {
      sessionDbId: sess,
      memoryId: 'mem-del',
      contentId: 'sess-del',
      promptNumber: 2,
    });
    await syncB.statusWithHubProbe();
    await syncB.flush();
    hubB.clearRecorded();

    syncB.queueDelete('observation', String(postIds.obsId), POST_SWITCH_ISO);
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(1);
    expect(hubB.pushedEnvelopes[0]).toMatchObject({
      kind: 'observation',
      origin_local_id: String(postIds.obsId),
      deleted: true,
    });
  });

  it('normalizes legacy seconds-epoch rows with asMs and cancels pending & retryable-failed media_attachments and media_cloud_deletions', async () => {
    const sess = seedSession('sess-legacy', 'mem-legacy');
    const preSec = Math.floor(PRE_SWITCH_MS / 1000);
    const postSec = Math.floor(POST_SWITCH_MS / 1000);
    const preIds = seedAllNativeTables('legacy-pre', preSec, {
      sessionDbId: sess,
      memoryId: 'mem-legacy',
      contentId: 'sess-legacy',
      promptNumber: 1,
    });

    // Seed pre-switch media attachments (pending + retryable failed + non-retryable failed + uploaded) + post-switch pending
    db.prepare(`
      INSERT INTO media_attachments (id, replay_key, provenance, recipe, state, upload_state, created_at, origin, upload_error)
      VALUES
        ('att-pre-pending', 'rk-1', '{}', 'screenshot-v1', 'ready', 'pending', ?, 'native', NULL),
        ('att-pre-retry-limit', 'rk-2', '{}', 'screenshot-v1', 'ready', 'failed', ?, 'native', 'retry_limit'),
        ('att-pre-frozen', 'rk-3', '{}', 'screenshot-v1', 'ready', 'failed', ?, 'native', 'account_frozen'),
        ('att-pre-final-fail', 'rk-4', '{}', 'screenshot-v1', 'ready', 'failed', ?, 'native', 'invalid_manifest'),
        ('att-pre-uploaded', 'rk-5', '{}', 'screenshot-v1', 'ready', 'uploaded', ?, 'native', NULL),
        ('att-post-pending', 'rk-6', '{}', 'screenshot-v1', 'ready', 'pending', ?, 'native', NULL)
    `).run(PRE_SWITCH_MS, PRE_SWITCH_MS, PRE_SWITCH_MS, PRE_SWITCH_MS, PRE_SWITCH_MS, POST_SWITCH_MS);

    db.prepare(`
      INSERT INTO media_cloud_deletions (attachment_id, queued_at)
      VALUES ('del-pre', ?), ('del-post', ?)
    `).run(PRE_SWITCH_MS, POST_SWITCH_MS);

    const hubB = makeMockHub('1');
    const syncB = makeSync(hubB.impl, {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-B',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-B',
      CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: String(SWITCH_MS),
    });

    expect(getNativeContentOperation(db, 'observation', String(preIds.obsId), DEVICE_ID)).toBeNull();
    await syncB.statusWithHubProbe();
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(0);

    // Post-switch legacy seconds-epoch row (postSec * 1000 > SWITCH_MS) DOES sync
    const postIds = seedAllNativeTables('legacy-post', postSec, {
      sessionDbId: sess,
      memoryId: 'mem-legacy',
      contentId: 'sess-legacy',
      promptNumber: 2,
    });
    expect(getNativeContentOperation(db, 'observation', String(postIds.obsId), DEVICE_ID)).not.toBeNull();
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(4);

    const mediaStates = db.prepare('SELECT id, upload_state, upload_error FROM media_attachments ORDER BY id').all() as Array<{
      id: string; upload_state: string; upload_error: string | null;
    }>;
    expect(mediaStates).toEqual([
      { id: 'att-post-pending', upload_state: 'pending', upload_error: null },
      { id: 'att-pre-final-fail', upload_state: 'failed', upload_error: 'invalid_manifest' },
      { id: 'att-pre-frozen', upload_state: 'cancelled', upload_error: 'account_switched' },
      { id: 'att-pre-pending', upload_state: 'cancelled', upload_error: 'account_switched' },
      { id: 'att-pre-retry-limit', upload_state: 'cancelled', upload_error: 'account_switched' },
      { id: 'att-pre-uploaded', upload_state: 'uploaded', upload_error: null },
    ]);
    const remainingDeletions = db.prepare('SELECT attachment_id FROM media_cloud_deletions ORDER BY attachment_id').all();
    expect(remainingDeletions).toEqual([{ attachment_id: 'del-post' }]);
  });

  it('isolates pre-switch rows via DatabaseManager-style user change (without UPLOAD_AFTER_EPOCH) even after a post-switch sync_rev bump and epoch reset', async () => {
    const sess = seedSession('sess-leave-join', 'mem-leave-join');
    const preIds = seedAllNativeTables('leave-A', PRE_SWITCH_MS, {
      sessionDbId: sess,
      memoryId: 'mem-leave-join',
      contentId: 'sess-leave-join',
      promptNumber: 1,
    });

    // Initial boot as user-A records account_user_id = 'user-A' without clearing queues
    const initA = reconcileSyncAccountBoundary(db, {
      userId: 'user-A',
      uploadAfterEpochMs: null,
      detectUserChange: true,
    });
    expect(initA.triggered).toBe(false);
    expect(db.prepare("SELECT v FROM sync_state WHERE k = 'account_user_id'").get()).toEqual({ v: 'user-A' });

    const hubA = makeMockHub('1');
    const syncA = makeSync(hubA.impl, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-A' });
    await syncA.statusWithHubProbe();
    await syncA.flush();
    expect(hubA.pushedEnvelopes).toHaveLength(4);
    syncA.stop();

    // User leaves and joins as user-B (or edits settings.json) without UPLOAD_AFTER_EPOCH
    const switched = reconcileSyncAccountBoundary(db, {
      userId: 'user-B',
      uploadAfterEpochMs: null,
      detectUserChange: true,
    });
    expect(switched).toEqual({
      triggered: true,
      userChanged: true,
      epochTriggered: false,
      excludedRows: 4,
    });
    expect(db.prepare("SELECT v FROM sync_state WHERE k = 'account_upload_after_epoch'").get()).toEqual({
      v: String(PRE_SWITCH_MS),
    });

    // Even if a local repair/edit bumps sync_rev on Account A's pre-switch rows AND Hub B resets epoch:
    db.prepare("UPDATE observations SET sync_rev = '2', synced_at = 999 WHERE id = ?").run(preIds.obsId);
    db.prepare("UPDATE session_summaries SET sync_rev = '2', synced_at = 999 WHERE id = ?").run(preIds.sumId);
    db.prepare("UPDATE user_prompts SET sync_rev = '2', synced_at = 999 WHERE id = ?").run(preIds.promptId);
    db.prepare("UPDATE work_state_entries SET sync_rev = '2', synced_at = 999 WHERE id = ?").run(preIds.workId);

    const applyB = new SyncApply(db, { deviceId: DEVICE_ID });
    expect(applyB.handleEpoch('2')).toBe(false);
    expect(applyB.handleEpoch('3')).toBe(true);

    const hubB = makeMockHub('3');
    const syncB = makeSync(hubB.impl, {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-B',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-B',
    });
    await syncB.statusWithHubProbe();
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(0);

    // New post-switch rows for Account B DO upload
    const sessB = seedSession('sess-b-after-leave', 'mem-b-after-leave');
    seedAllNativeTables('join-B', POST_SWITCH_MS, {
      sessionDbId: sessB,
      memoryId: 'mem-b-after-leave',
      contentId: 'sess-b-after-leave',
      promptNumber: 1,
    });
    await syncB.flush();
    expect(hubB.pushedEnvelopes).toHaveLength(4);
    expect(JSON.stringify(hubB.pushedEnvelopes)).not.toContain('leave-A');
    expect(JSON.stringify(hubB.pushedEnvelopes)).toContain('join-B');
  });

  it('reconciles via DatabaseManager.initialize() before sync services start on account change', async () => {
    const savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true });
    let manager: DatabaseManager | null = null;
    try {
      const settingsA = {
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-A',
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'dm-user-A',
        CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.invalid',
        CLAUDE_MEM_SEARCH_BY_MEANING: 'false',
      };
      writeFileSync(USER_SETTINGS_PATH, JSON.stringify(settingsA), 'utf-8');
      manager = new DatabaseManager();
      await manager.initialize();
      const s = manager.getSessionStore();
      const sid = s.createSDKSession('dm-sess-a', 'proj-dm', 'prompt-a');
      s.updateMemorySessionId(sid, 'dm-mem-a');
      s.storeObservation('dm-mem-a', 'proj-dm', {
        type: 'discovery', title: 'DM secret A', subtitle: null, narrative: 'body A',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      await manager.close();
      manager = null;

      // Switch settings.json to dm-user-B (simulating teambrain join --switch-account or manual edit)
      writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
        ...settingsA,
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token-B',
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'dm-user-B',
      }), 'utf-8');
      manager = new DatabaseManager();
      await manager.initialize();
      const cloudSync = manager.getCloudSync()!;
      expect(cloudSync.status().pending).toEqual({
        observations: 0,
        summaries: 0,
        prompts: 0,
        workState: 0,
        mutations: 0,
        tombstones: 0,
      });
      await manager.close();
      manager = null;

      const verifyDb = new Database(DB_PATH, { readonly: true });
      try {
        expect(verifyDb.prepare("SELECT v FROM sync_state WHERE k = 'account_user_id'").get()).toEqual({ v: 'dm-user-B' });
        expect((verifyDb.prepare('SELECT COUNT(*) AS n FROM sync_account_exclusions').get() as { n: number }).n).toBeGreaterThanOrEqual(1);
      } finally {
        verifyDb.close();
      }
    } finally {
      await manager?.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true });
      if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
      else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
    }
  });

  it('starts through DatabaseManager.initialize() after a second switch when a sent memory was merged in between', async () => {
    const savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
    const removeDb = () => { for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true }); };
    const started: DatabaseManager[] = [];
    const startAs = async (userId: string): Promise<DatabaseManager> => {
      await started.at(-1)?.close();
      writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: `token-${userId}`,
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: userId,
        CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.invalid',
        CLAUDE_MEM_SEARCH_BY_MEANING: 'false',
      }), 'utf-8');
      const manager = new DatabaseManager();
      started.push(manager);
      await manager.initialize();
      return manager;
    };
    removeDb();
    try {
      const store = (await startAs('dm-user-A')).getSessionStore();
      const sid = store.createSDKSession('dm-sess-merge', 'old-name', 'prompt-a');
      store.updateMemorySessionId(sid, 'dm-mem-merge');
      store.storeObservation('dm-mem-merge', 'old-name', {
        type: 'discovery', title: 'sent by A', subtitle: null, narrative: 'body A',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      // The hub acknowledged it while dm-user-A was signed in.
      store.db.run('UPDATE observations SET synced_at = 1');

      await startAs('dm-user-B');
      const merged = await mergeProjectInto({ from: 'old-name', into: 'new-name', dataDirectory: join(DB_PATH, '..') });
      expect(merged.mergedObservations).toBe(1);

      expect((await startAs('dm-user-A')).getCloudSync()).not.toBeNull();
    } finally {
      await started.at(-1)?.close();
      removeDb();
      if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
      else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
    }
  });

  it('SyncApply.handleEpoch stays resilient on a minimal database without sync_account_exclusions', () => {
    const minDb = new Database(':memory:');
    try {
      minDb.exec(`
        CREATE TABLE sync_state (k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE sync_launch_exclusions (kind TEXT, origin_local_id TEXT, through_rev TEXT);
        CREATE TABLE observations (id INTEGER PRIMARY KEY, synced_at INTEGER, origin_device_id TEXT, sync_rev TEXT DEFAULT '1', created_at_epoch INTEGER DEFAULT 0);
        CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, synced_at INTEGER, origin_device_id TEXT, sync_rev TEXT DEFAULT '1', created_at_epoch INTEGER DEFAULT 0);
        CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, synced_at INTEGER, origin_device_id TEXT, sync_rev TEXT DEFAULT '1', created_at_epoch INTEGER DEFAULT 0);
        CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, synced_at INTEGER, origin_device_id TEXT, sync_rev TEXT DEFAULT '1', created_at_epoch INTEGER DEFAULT 0);
        INSERT INTO sync_state (k, v) VALUES ('epoch', '1');
        INSERT INTO observations (id, synced_at, origin_device_id, sync_rev, created_at_epoch) VALUES (1, 100, NULL, '1', 500);
      `);
      const apply = new SyncApply(minDb, { deviceId: 'min-device' });
      expect(apply.handleEpoch('2')).toBe(true);
      expect(minDb.prepare('SELECT synced_at FROM observations WHERE id = 1').get()).toEqual({ synced_at: null });
    } finally {
      minDb.close();
    }
  });
});
