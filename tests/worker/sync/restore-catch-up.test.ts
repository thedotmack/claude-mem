import { afterEach, expect, it, spyOn } from 'bun:test';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { swapDatabaseFromSnapshot } from '../../../src/services/backup/restore-swap.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { buildContentOperation, stableDocumentId, type ContentKind } from '../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges, SyncClient } from '../../../src/services/sync/SyncClient.js';
import {
  RESTORE_CATCH_UP_KEY,
  restoreCatchUpScope,
  stageRestoreCatchUp,
} from '../../../src/services/sync/restore-catch-up.js';
import { logger } from '../../../src/utils/logger.js';
import { observationChange, type TestHubChange } from './content-v2-helpers.js';

const hubUrl = 'https://test-hub.invalid';
const userId = 'user-fixture';
const deviceId = 'original-device';
const scope = restoreCatchUpScope(hubUrl, userId, deviceId);
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

function seedSnapshot(store: SessionStore): void {
  const session = store.createSDKSession('content-session', 'proj-remote', '');
  store.ensureMemorySessionIdRegistered(session, 'mem-remote-1');
  store.db.run(`
    INSERT INTO observations (id, memory_session_id, project, type, title, created_at, created_at_epoch)
    VALUES (1, 'mem-remote-1', 'proj-remote', 'discovery', 'in backup', '2026-01-01', 1767225600000),
           (2, 'mem-remote-1', 'proj-remote', 'discovery', 'deleted before backup', '2026-01-01', 1767225600000)
  `);
  store.db.run('DELETE FROM observations WHERE id = 2');
  store.db.run("INSERT INTO sync_state (k, v) VALUES ('cursor', '10'), ('epoch', '1')");
}

function changeRevision(change: TestHubChange, seq: number, title: string): TestHubChange {
  const { payload } = JSON.parse(change.body);
  const revised = buildContentOperation({
    kind: 'observation', originDeviceId: deviceId, originLocalId: '3', entityRev: '2',
    payload: { ...payload, title },
  });
  return { ...revised, seq: String(seq), server_ts: change.server_ts };
}

function deletedObservation(seq: number, id: string, revision: string): TestHubChange {
  const deletion = buildContentOperation({
    kind: 'observation', originDeviceId: deviceId, originLocalId: id, entityRev: revision,
    payload: null, deleted: true, deletedAt: '2026-01-02T00:00:00.000Z',
  });
  return { ...deletion, seq: String(seq), server_ts: '1767312000000' };
}

async function pullPage(store: SessionStore, since: string, headSeq: string, ops: TestHubChange[], more: boolean): Promise<void> {
  const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: scope, now: () => 100 });
  const requests: Array<string | null> = [];
  const fetchImpl = (async (input: string) => {
    requests.push(new URL(input).searchParams.get('since'));
    return Response.json({ protocol_version: 2, epoch: '1', head_seq: headSeq, ops, more });
  }) as typeof fetch;
  const client = new SyncClient(apply, { hubUrl, userId, deviceId, fetchImpl, wsEnabled: false, maxPagesPerCycle: 1 });
  try {
    await client.pullOnce({ timeoutMs: 5_000 });
    expect(requests).toEqual([since]);
    expect(apply.getCursor()).toBe(ops.at(-1)?.seq ?? since);
  } finally {
    client.stop();
  }
}

it('recovers post-snapshot observations as native rows across a restore and pull restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restore-observation-sync-'));
  const snapshotPath = join(dir, 'older.db');
  const livePath = join(dir, 'live.db');
  try {
    const snapshot = new SessionStore(snapshotPath);
    seedSnapshot(snapshot);
    snapshot.close();
    copyFileSync(snapshotPath, livePath);
    const live = new SessionStore(livePath);
    live.db.run("UPDATE sqlite_sequence SET seq = 20 WHERE name = 'observations'");
    live.close();
    await swapDatabaseFromSnapshot(livePath, snapshotPath, { preRestoreDir: dir, restoreCatchUpScope: scope });
    // Staging the marker opens the staged file in-process; it must not leave a WAL behind.
    expect(readdirSync(dir).filter(name => name.startsWith('live.db.restore-staging'))).toEqual([]);

    const recovered = observationChange(12, '3', deviceId, { files_read: ['src/recovered.ts'] });
    const firstWorker = new SessionStore(livePath);
    try {
      await pullPage(firstWorker, '10', '16', [
        observationChange(11, '2', deviceId), recovered, observationChange(13, '99'),
      ], true);
      expect(firstWorker.db.query('SELECT title, origin_device_id, origin_local_id, synced_at FROM observations WHERE id = 3').get())
        .toEqual({ title: 'obs 3', origin_device_id: null, origin_local_id: null, synced_at: 100 });
      expect(firstWorker.db.query('SELECT path FROM observation_files WHERE observation_id = 3').get())
        .toEqual({ path: 'src/recovered.ts' });
      expect(firstWorker.db.query("SELECT id FROM observations WHERE origin_device_id = 'device-a'").get()).toEqual({ id: 21 });
    } finally {
      firstWorker.close();
    }

    const secondWorker = new SessionStore(livePath);
    try {
      await pullPage(secondWorker, '13', '17', [
        changeRevision(recovered, 14, 'revision two'), observationChange(15, '4', deviceId),
        deletedObservation(16, '4', '2'), observationChange(17, '5', deviceId),
      ], false);
      expect(secondWorker.db.query('SELECT id, title FROM observations ORDER BY id').all())
        .toEqual([{ id: 1, title: 'in backup' }, { id: 3, title: 'revision two' }, { id: 21, title: 'obs 99' }]);
      expect(secondWorker.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_CATCH_UP_KEY)).toBeNull();
      await pullPage(secondWorker, '17', '18', [observationChange(18, '6', deviceId)], false);
      expect(secondWorker.db.query('SELECT 1 FROM observations WHERE id = 6').get()).toBeNull();
    } finally {
      secondWorker.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('preserves a new local row and a pending local deletion during catch-up', () => {
  const store = new SessionStore(':memory:');
  try {
    seedSnapshot(store);
    stageRestoreCatchUp(store.db, scope);
    store.db.run(`
      INSERT INTO observations (id, memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES (3, 'mem-remote-1', 'proj-remote', 'discovery', 'local write', '2026-01-01', 1767225600000)
    `);
    const deletion = deletedObservation(13, '4', '2');
    const { id, origin_local_id } = JSON.parse(deletion.body);
    store.db.run(`
      INSERT INTO sync_content_outbox
        (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
      VALUES (?, 'observation', ?, '2', ?, ?, 1, 100)
    `, [id, origin_local_id, deletion.body, deletion.operation_sha256]);
    const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: scope });
    const { skippedOwn } = apply.applyOps(decodeChanges([
      observationChange(11, '3', deviceId), observationChange(12, '4', deviceId),
    ]), { epoch: '1', headSeq: '12', requireContiguous: true });
    expect(skippedOwn).toBe(2);
    expect(store.db.query('SELECT id, title FROM observations ORDER BY id').all())
      .toEqual([{ id: 1, title: 'in backup' }, { id: 3, title: 'local write' }]);
  } finally {
    store.close();
  }
});

it('discards the restore marker when the configured sync destination changes', () => {
  const store = new SessionStore(':memory:');
  try {
    seedSnapshot(store);
    stageRestoreCatchUp(store.db, scope);
    const otherScope = restoreCatchUpScope(hubUrl, 'other-user', deviceId);
    const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: otherScope });
    const result = apply.applyOps(decodeChanges([observationChange(11, '3', deviceId)]),
      { epoch: '1', headSeq: '11', requireContiguous: true });
    expect(result.skippedOwn).toBe(1);
    expect(result.cursor).toBe('11');
    expect(store.db.query('SELECT 1 FROM observations WHERE id = 3').get()).toBeNull();
    expect(store.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_CATCH_UP_KEY)).toBeNull();
  } finally {
    store.close();
  }
});

function ownChange(kind: ContentKind, seq: number, originLocalId: string, entityRev: string, payload: Record<string, unknown>): TestHubChange {
  const operation = buildContentOperation({ kind, originDeviceId: deviceId, originLocalId, entityRev, payload });
  return { ...operation, seq: String(seq), server_ts: '1767312000000' };
}

function observationPayload(title: string): Record<string, unknown> {
  const { payload } = JSON.parse(observationChange(1, '1', deviceId).body);
  return { ...payload, title, content_hash: `hash-${title}` };
}

function summaryPayload(request: string): Record<string, unknown> {
  return {
    memory_session_id: 'mem-remote-1', project: 'proj-remote', request, investigated: null, learned: null,
    completed: null, next_steps: null, files_read: null, files_edited: null, notes: null, prompt_number: '1',
    discovery_tokens: '0', merged_into_project: null, created_at: '2026-01-02T00:00:00.000Z', created_at_epoch: '1767312000000',
  };
}

function promptPayload(promptText: string): Record<string, unknown> {
  return {
    content_session_id: 'content-session', memory_session_id: 'mem-remote-1', project: 'proj-remote', platform_source: null,
    prompt_number: '2', prompt_text: promptText, created_at: '2026-01-02T00:00:00.000Z', created_at_epoch: '1767312000000',
  };
}

/** A snapshot row whose last revision the hub acknowledged before the backup. */
function seedSyncedObservation(store: SessionStore, id: number, title: string, localRevision: string, syncedAt: number | null): void {
  store.db.run(`
    INSERT INTO observations (id, memory_session_id, project, type, title, created_at, created_at_epoch, sync_rev, synced_at)
    VALUES (?, 'mem-remote-1', 'proj-remote', 'discovery', ?, '2026-01-01', 1767225600000, ?, ?)
  `, [id, title, localRevision, syncedAt]);
  store.db.run(`
    INSERT INTO sync_entity_heads
      (entity_id, kind, origin_device_id, origin_local_id, entity_rev, operation_sha256, deleted, updated_at_epoch)
    VALUES (?, 'observation', ?, ?, '1', 'acked-before-backup', 0, 50)
  `, [stableDocumentId('observation', deviceId, String(id)), deviceId, String(id)]);
}

it('applies revisions and deletions made after the snapshot to rows the snapshot holds', () => {
  const store = new SessionStore(':memory:');
  try {
    seedSnapshot(store);
    seedSyncedObservation(store, 5, 'deleted after backup', '1', 50);
    seedSyncedObservation(store, 6, 'revised after backup', '1', 50);
    seedSyncedObservation(store, 7, 'local edit after restore', '2', null);
    stageRestoreCatchUp(store.db, scope);

    const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: scope, now: () => 100 });
    const result = apply.applyOps(decodeChanges([
      deletedObservation(11, '5', '2'),
      ownChange('observation', 12, '6', '2', observationPayload('hub revision two')),
      ownChange('observation', 13, '7', '2', observationPayload('hub revision of a locally edited row')),
    ]), { epoch: '1', headSeq: '13', requireContiguous: true });

    expect(result.applied).toBe(2);
    expect(result.skippedOwn).toBe(1);
    expect(store.db.query('SELECT id, title, origin_device_id, synced_at FROM observations ORDER BY id').all()).toEqual([
      { id: 1, title: 'in backup', origin_device_id: null, synced_at: null },
      { id: 6, title: 'hub revision two', origin_device_id: null, synced_at: 100 },
      { id: 7, title: 'local edit after restore', origin_device_id: null, synced_at: null },
    ]);
    expect(store.db.query('SELECT deleted FROM sync_entity_heads WHERE entity_id = ?')
      .get(stableDocumentId('observation', deviceId, '5'))).toEqual({ deleted: 1 });
  } finally {
    store.close();
  }
});

it('recovers summaries and prompts created after the snapshot as native rows', () => {
  const store = new SessionStore(':memory:');
  try {
    seedSnapshot(store);
    store.db.run(`
      INSERT INTO session_summaries (id, memory_session_id, project, request, created_at, created_at_epoch)
      VALUES (1, 'mem-remote-1', 'proj-remote', 'summary in backup', '2026-01-01', 1767225600000)
    `);
    store.db.run(`
      INSERT INTO user_prompts (id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (1, 'content-session', 1, 'prompt in backup', '2026-01-01', 1767225600000)
    `);
    stageRestoreCatchUp(store.db, scope);

    const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: scope, now: () => 100 });
    const result = apply.applyOps(decodeChanges([
      ownChange('summary', 11, '1', '1', summaryPayload('first revision of a backed-up summary')),
      ownChange('summary', 12, '2', '1', summaryPayload('summary after backup')),
      ownChange('prompt', 13, '1', '1', promptPayload('first revision of a backed-up prompt')),
      ownChange('prompt', 14, '2', '1', promptPayload('prompt after backup')),
    ]), { epoch: '1', headSeq: '14', requireContiguous: true });

    expect(result.applied).toBe(2);
    expect(result.skippedOwn).toBe(2);
    expect(store.db.query('SELECT id, request, origin_device_id, origin_local_id, synced_at FROM session_summaries ORDER BY id').all()).toEqual([
      { id: 1, request: 'summary in backup', origin_device_id: null, origin_local_id: null, synced_at: null },
      { id: 2, request: 'summary after backup', origin_device_id: null, origin_local_id: null, synced_at: 100 },
    ]);
    expect(store.db.query('SELECT id, prompt_text, origin_device_id, origin_local_id, synced_at FROM user_prompts ORDER BY id').all()).toEqual([
      { id: 1, prompt_text: 'prompt in backup', origin_device_id: null, origin_local_id: null, synced_at: null },
      { id: 2, prompt_text: 'prompt after backup', origin_device_id: null, origin_local_id: null, synced_at: 100 },
    ]);
    expect(store.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_CATCH_UP_KEY)).toBeNull();
  } finally {
    store.close();
  }
});

it('discards a malformed catch-up marker with a warning and keeps pulling', () => {
  const store = new SessionStore(':memory:');
  const warn = spyOn(logger, 'warn');
  spies.push(warn);
  try {
    seedSnapshot(store);
    store.db.run('INSERT INTO sync_state (k, v) VALUES (?, ?)', [RESTORE_CATCH_UP_KEY, JSON.stringify({ scope, observationIdFloor: '1' })]);
    const apply = new SyncApply(store.db, { deviceId, restoreCatchUpScope: scope });
    const result = apply.applyOps(decodeChanges([observationChange(11, '3', deviceId), observationChange(12, '50')]),
      { epoch: '1', headSeq: '12', requireContiguous: true });
    expect(result).toMatchObject({ applied: 1, skippedOwn: 1, cursor: '12' });
    expect(store.db.query("SELECT title FROM observations WHERE title LIKE 'obs %'").all()).toEqual([{ title: 'obs 50' }]);
    expect(store.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_CATCH_UP_KEY)).toBeNull();
    expect(warn).toHaveBeenCalledWith('CLOUD_SYNC', expect.stringContaining('Discarded malformed restore catch-up marker'), expect.anything());
  } finally {
    store.close();
  }
});
