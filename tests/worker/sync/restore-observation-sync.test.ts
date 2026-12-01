import { expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { swapDatabaseFromSnapshot } from '../../../src/services/backup/restore-swap.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges, SyncClient } from '../../../src/services/sync/SyncClient.js';
import {
  RESTORE_OBSERVATION_SYNC_KEY,
  restoreObservationSyncScope,
  stageRestoreObservationSync,
} from '../../../src/services/sync/restore-observation-sync.js';
import { observationChange, type TestHubChange } from './content-v2-helpers.js';

const hubUrl = 'https://test-hub.invalid';
const userId = 'user-fixture';
const deviceId = 'original-device';
const scope = restoreObservationSyncScope(hubUrl, userId, deviceId);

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
  const apply = new SyncApply(store.db, { deviceId, observationSyncScope: scope, now: () => 100 });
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
    await swapDatabaseFromSnapshot(livePath, snapshotPath, { preRestoreDir: dir, observationSyncScope: scope });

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
      expect(secondWorker.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_OBSERVATION_SYNC_KEY)).toBeNull();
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
    stageRestoreObservationSync(store.db, scope);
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
    const apply = new SyncApply(store.db, { deviceId, observationSyncScope: scope });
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
    stageRestoreObservationSync(store.db, scope);
    const otherScope = restoreObservationSyncScope(hubUrl, 'other-user', deviceId);
    const apply = new SyncApply(store.db, { deviceId, observationSyncScope: otherScope });
    const result = apply.applyOps(decodeChanges([observationChange(11, '3', deviceId)]),
      { epoch: '1', headSeq: '11', requireContiguous: true });
    expect(result.skippedOwn).toBe(1);
    expect(result.cursor).toBe('11');
    expect(store.db.query('SELECT 1 FROM observations WHERE id = 3').get()).toBeNull();
    expect(store.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_OBSERVATION_SYNC_KEY)).toBeNull();
  } finally {
    store.close();
  }
});
