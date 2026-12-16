// Run through installed.py. It supplies a new test home and two isolated data folders.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.HOME;
const primary = join(home, 'first');
const second = join(home, 'second');
assert.equal(process.env.CLAUDE_MEM_DATA_DIR, primary);
assert.equal(readFileSync(join(home, '.review-test'), 'utf8'), 'disposable');
const path = (root) => join(root, 'claude-mem.db');
const configPath = (root) => join(root, 'settings.json');
const save = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });

// No application module may resolve paths before the isolated environment is checked.
globalThis.fetch = () => {
  throw Error('Unexpected external request');
};
const { SessionStore } = await import('../../../src/services/sqlite/SessionStore.ts');
const { SessionSearch } = await import('../../../src/services/sqlite/SessionSearch.ts');
const { CloudSync } = await import('../../../src/services/sync/CloudSync.ts');
const { SyncApply } = await import('../../../src/services/sync/SyncApply.ts');
const { decodeChanges, SyncClient } = await import('../../../src/services/sync/SyncClient.ts');
const { ownMemorySynced } = await import('../../../src/services/sync/own-memory-synced.ts');
const { ensureLocalDeviceIdentity } = await import('../../../src/services/sync/local-device-identity.ts');

const account = '11454817-4321-4972-b3dd-1f2ab0b6cc11';
const title = 'Use plum for the fictional observatory';
const settings = (id) => ({
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: account,
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'CANARY-fake-credential',
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://fixture.invalid',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: id,
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'CANARY-device',
});

function add(db, i, latest = false) {
  const at = +new Date(2026, 0, 1 + Math.floor(i / 4), 12, i % 4);
  const stamp = new Date(at).toISOString();
  const sid = 'CANARY-session-' + i,
    mid = 'CANARY-memory-' + i;
  const type = latest
    ? 'decision'
    : ['feature', 'feature', 'feature', 'feature', 'discovery', 'decision', 'bugfix', 'change', 'refactor'][i % 9];
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO sdk_sessions
    (content_session_id,memory_session_id,project,cwd,started_at,started_at_epoch,status,platform_source)
    VALUES (?,?,'CANARY-project','/projects/CANARY-directory',?,?,'active',?)`,
    )
    .run(sid, mid, stamp, at, i % 5 < 3 ? 'codex' : 'grok-build');
  db.prepare(
    `INSERT INTO user_prompts
    (session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch)
    VALUES (?,?,1,'CANARY-prompt',?,?)`,
  ).run(lastInsertRowid, sid, stamp, at);
  db.prepare(
    `INSERT INTO observations
    (memory_session_id,project,type,title,facts,narrative,concepts,files_read,files_modified,
     prompt_number,discovery_tokens,created_at,created_at_epoch)
    VALUES (?,'CANARY-project',?,?,'[]','CANARY-narrative','[]','[]','[]',1,0,?,?)`,
  ).run(mid, type, latest ? title : 'CANARY-title-' + i, stamp, at + 1);
}

function seed() {
  mkdirSync(primary);
  mkdirSync(second);
  const old = new SessionStore(path(primary), { syncOpsEnabled: false });
  try {
    old.db.transaction(() => {
      for (let i = 0; i < 239; i++) add(old.db, i);
      // Reproduce an upgrade over local history. Run the actual v47 launch migration on reopen.
      old.db.run('DELETE FROM schema_versions WHERE version IN (47,48)');
    })();
  } finally {
    old.close();
  }
  const store = new SessionStore(path(primary));
  try {
    const id = ensureLocalDeviceIdentity(store.db, configPath(primary));
    save(configPath(primary), { CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: id });
    save(join(primary, 'setup-state.json'), {
      status: 'complete',
      choice: { branch: 'home', memoryBilling: 'existing', chosenAt: '2026-01-01T00:00:00Z' },
      installer: { stage: 'home-ready' },
      checkout: null,
    });
    assert.equal(store.db.query('SELECT count(*) AS n FROM sync_launch_exclusions').get().n, 478);
    assert.equal(ownMemorySynced(store.db), false);
    add(store.db, 239, true);
    save(join(home, 'configured.json'), settings(id));
  } finally {
    store.close();
  }
}

function inMemoryHub() {
  const ops = [];
  return {
    async push({ batch }) {
      const acked = batch.ops.map((op) => {
        const { id, kind, origin_local_id, entity_rev } = JSON.parse(op.body);
        const seq = String(ops.length + 1);
        ops.push({ ...op, seq });
        return { id, kind, origin_local_id, entity_rev, operation_sha256: op.operation_sha256, seq };
      });
      return { acked, head_seq: String(ops.length), projected_seq: String(ops.length) };
    },
    async pull() {
      return { ops, epoch: '1', protocol_version: 2, head_seq: String(ops.length), more: false };
    },
  };
}

// A transport can be injected for an integration run against a local protocol implementation.
export async function transfer(hub = inMemoryHub()) {
  assert(!existsSync(path(second)));
  const source = new SessionStore(path(primary));
  const replica = new SessionStore(path(second));
  const config = JSON.parse(readFileSync(configPath(primary), 'utf8'));
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://fixture.invalid/v1/sync/ops');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer ' + config.CLAUDE_MEM_CLOUD_SYNC_TOKEN);
    assert.equal(init.headers['X-User-Id'], account);
    const batch = JSON.parse(init.body);
    assert.equal(batch.protocol_version, 2);
    return Response.json(await hub.push({ account, device: init.headers['X-Device-Id'], batch }));
  };
  let client, receiver;
  try {
    assert.equal(ownMemorySynced(source.db), false);
    client = new CloudSync(source.db, config, { settingsPath: configPath(primary), fetchImpl });
    await client.flush();
    assert.equal(ownMemorySynced(source.db), true);
    // The standalone fixture supplies the second account locally. An injected
    // transport can prepare this device's own credentials before the pull.
    if (!existsSync(configPath(second))) save(configPath(second), settings(''));
    const secondId = ensureLocalDeviceIdentity(replica.db, configPath(second));
    const replicaConfig = JSON.parse(readFileSync(configPath(second), 'utf8'));
    assert.notEqual(secondId, config.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID);
    assert.equal(replicaConfig.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID, secondId);
    assert.equal(replicaConfig.CLAUDE_MEM_CLOUD_SYNC_USER_ID, account);
    assert(replicaConfig.CLAUDE_MEM_CLOUD_SYNC_TOKEN);
    const apply = new SyncApply(replica.db, { deviceId: secondId });
    let page;
    receiver = new SyncClient(apply, {
      userId: replicaConfig.CLAUDE_MEM_CLOUD_SYNC_USER_ID,
      deviceId: secondId,
      hubUrl: replicaConfig.CLAUDE_MEM_CLOUD_SYNC_HUB_URL,
      token: replicaConfig.CLAUDE_MEM_CLOUD_SYNC_TOKEN,
      wsEnabled: false,
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://fixture.invalid/v1/sync/changes?since=0&limit=500');
        assert.equal(init.method, 'GET');
        assert.equal(init.headers['X-Device-Id'], secondId);
        assert.equal(init.headers['X-User-Id'], account);
        assert.equal(init.headers.Authorization, 'Bearer ' + replicaConfig.CLAUDE_MEM_CLOUD_SYNC_TOKEN);
        page = await hub.pull({ account, device: secondId });
        return Response.json(page);
      },
    });
    await receiver.pullOnce({ force: true });
    const status = receiver.status();
    assert.equal(status.lastError, null);
    assert.equal(status.caughtUp, true);
    assert.equal(status.cursor, '2');
    const { ops, epoch } = page;
    const changes = decodeChanges(ops);
    assert.deepEqual(changes.map((x) => x.kind).sort(), ['observation', 'prompt']);
    assert(
      changes.every((op) => op.origin_id === '240'),
      'History sent without import',
    );
    // A cursor advances past quarantined rows too. Inspect the stored content
    // before replay so a second attempt cannot conceal a failed first pull.
    function checkReplica() {
      const sourceId = config.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID;
      assert.equal(replica.db.query('SELECT count(*) AS n FROM sync_pull_quarantine').get().n, 0);
      for (const [table, field, expected] of [
        ['user_prompts', 'prompt_text', 'CANARY-prompt'],
        ['observations', 'title', title],
      ]) {
        const rows = replica.db
          .query(`SELECT origin_device_id, origin_local_id, ${field} AS value FROM ${table}`)
          .all();
        assert.deepEqual(rows, [{ origin_device_id: sourceId, origin_local_id: '240', value: expected }]);
      }
    }
    checkReplica();
    const replay = apply.applyOps(changes, { epoch });
    assert.equal(replay.quarantined, 0);
    assert.equal(replay.skippedCursor, 2);
    assert.equal(replay.applied, 0);
    checkReplica();
    assert.equal(ownMemorySynced(replica.db), false);
    const hits = new SessionSearch(replica.db).searchObservations('observatory');
    assert.deepEqual(
      hits.map((hit) => hit.title),
      [title],
    );
    save(
      join(home, 'receipts.json'),
      changes.map(({ kind, seq }) => ({ kind, seq })),
    );
    save(
      join(home, 'search.json'),
      hits.map((hit) => hit.title),
    );
  } finally {
    receiver?.stop();
    client?.stop();
    replica.close();
    source.close();
  }
}
if (import.meta.main) {
  if (process.argv[2] === 'seed') seed();
  else if (process.argv[2] === 'sync') await transfer();
  else throw Error('Use installed.py to run the test');
}
