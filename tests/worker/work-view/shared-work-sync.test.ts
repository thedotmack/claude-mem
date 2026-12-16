import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SharedLedgerAdapter } from '../../../src/services/work-view/shared-ledger-adapter.mjs';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { removeTempDir } from '../../helpers/temp-dir.js';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SharedWorkSync } from '../../../src/services/work-view/SharedWorkSync.js';
import { readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { groupIdFor, writeJsonAtomic } from '../../../src/services/work-view/request-groups.mjs';
import { getSharedReviews, sharedSuggestionDescriptor } from '../../../src/services/work-view/shared-reviews.mjs';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { WorkViewRoutes } from '../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { signalExternalWorkCommit } from '../../../src/services/work-view/external-commit-signal.js';
import { emitContextInvalidation } from '../../../src/shared/context-invalidation.js';

const disposals: Array<() => void> = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'shared-work-runtime-'));
  disposals.push(() => removeTempDir(directory));
  const databasePath = join(directory, 'claude-mem.db'), ledger = join(directory, 'work-view');
  const store = new SessionStore(databasePath); mkdirSync(ledger);
  disposals.push(() => store.close());
  const conversation = JSON.stringify(['conversation', 'claude', 'source-session']);
  const group = { version: 1, updatedAt: null, groups: { [groupIdFor(conversation)]: { title: 'Shared runtime', anchor: conversation } },
    conversations: { [conversation]: groupIdFor(conversation) }, ignored: {}, suggestions: {} };
  const options = { databasePath, directory: ledger, deviceId: 'runtime-device', notify() {}, intervalMs: 60_000, enabled: true };
  return { directory, databasePath, ledger, store, group, options };
}
function createSync(f: ReturnType<typeof fixture>) {
  const sync = new SharedWorkSync(f.store.db, f.options); disposals.push(() => sync.close()); return sync;
}

for (const ownerAction of [false, true]) {
  test(`a caller after the current snapshot waits for fresh session provenance (ownerAction=${ownerAction})`, async () => {
    const f = fixture(), sync = createSync(f);
    const first = sync.reconcile();
    let fresh: Promise<void> | undefined;
    // The real worker has already captured its snapshot when it sends this
    // reply. Insert the new activity before SharedWorkSync handles that reply,
    // so the new caller overlaps a pass that cannot contain its writes.
    const worker = (sync as unknown as { worker: import('node:worker_threads').Worker }).worker;
    worker.prependOnceListener('message', () => {
      const session = f.store.createSDKSession('new-live-session', 'org/repo', 'Keep the latest work');
      f.store.saveUserPrompt('new-live-session', 1, 'Keep the latest work', session);
      fresh = ownerAction ? sync.prepareOwnerAction() : sync.reconcile();
    });
    await first;
    expect(fresh).toBeDefined();
    await fresh;

    const records = readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records;
    const provenance = [...records.values()].find(record => record.kind === 'provenance');
    expect(provenance?.value).toMatchObject({ session: { content_session_id: 'new-live-session', project: 'org/repo' } });
    expect(sync.status()).toMatchObject({ invalid: 0, files: [] });
  }, 15_000);
}

// The compatibility interval is deliberately one minute. These tests never
// request another reconcile after committing the change being observed.
async function waitForCommit(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= until) throw new Error('Committed Work View change did not reconcile');
    await Bun.sleep(20);
  }
}

test('a native prompt commit wakes shared capture without a viewer or compatibility tick', async () => {
  const f = fixture(), sync = createSync(f);
  sync.start();
  await sync.reconcile();
  const id = f.store.createSDKSession('commit-wake-session', 'org/repo', 'Keep the latest work');
  f.store.saveUserPrompt('commit-wake-session', 1, 'Keep the latest work', id);
  await waitForCommit(() => [...readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.values()]
    .some(record => record.kind === 'provenance'
      && (record.value as any)?.session?.content_session_id === 'commit-wake-session'));
}, 15_000);

// Legacy processes bypass registerSharedFileWriter and atomically replace the
// compatibility file. A real filesystem event must wake the background worker.
function externalReplace(path: string, value: unknown) {
  const temp = path + '.external.tmp';
  writeFileSync(temp, JSON.stringify(value));
  renameSync(temp, path);
}

test('external atomic ledger writes wake shared capture before the compatibility tick', async () => {
  const f = fixture(), sync = createSync(f);
  sync.start(); await sync.reconcile();
  const path = join(f.ledger, 'story.json');
  for (const narrative of ['External story', 'Replacement story']) {
    externalReplace(path, { narrative, preferences: [] });
    await waitForCommit(() => [...readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.values()]
      .some(record => record.kind === 'story' && (record.value as any)?.narrative === narrative));
  }
}, 15_000);

test('new and replaced progress directories wake external writes before the compatibility tick', async () => {
  const f = fixture(), sync = createSync(f);
  sync.start(); await sync.reconcile();
  const id = Object.keys(f.group.groups)[0];
  const progress = join(f.ledger, 'progress');
  const path = join(progress, id + '.json');
  externalReplace(join(f.ledger, 'request-groups.json'), f.group);
  await waitForCommit(() => [...readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.values()]
    .some(record => record.kind === 'group' && record.key === id));
  mkdirSync(progress);
  const check = (percent: number) => waitForCommit(() => [...readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.values()]
    .some(record => record.kind === 'progress' && record.key === id && (record.value as any)?.percent === percent));
  externalReplace(path, { groupId: id, state: 'in-progress', percent: 20 });
  await check(20);
  // Replace the directory inode, not just the file. A second write after
  // catch-up must still reach the new directory's watcher.
  renameSync(progress, join(f.ledger, 'old-progress'));
  mkdirSync(progress);
  externalReplace(path, { groupId: id, state: 'in-progress', percent: 40 });
  await check(40);
  externalReplace(path, { groupId: id, state: 'in-progress', percent: 60 });
  await check(60);
}, 20_000);

test('a committed remote batch wakes local file materialization without a viewer or compatibility tick', async () => {
  const local = fixture(), remote = fixture();
  const sync = createSync(local);
  sync.start();
  await sync.reconcile();
  const remoteDevice = 'remote-runtime-device';
  remote.store.setLocalSyncDeviceId(remoteDevice);
  const remoteSync = new SharedWorkSync(remote.store.db, { ...remote.options, deviceId: remoteDevice });
  disposals.push(() => remoteSync.close());
  remoteSync.saveFile('story.json', { narrative: 'A remote edit', preferences: [] });
  const rows = remote.store.db.query('SELECT * FROM work_state_entries WHERE origin_device_id IS NULL ORDER BY id').all() as Array<Record<string, any>>;
  const wires = rows.map((row, i) => ({
    ...buildContentOperation({ kind: 'work_state', originDeviceId: remoteDevice, originLocalId: String(row.id),
      entityRev: String(row.sync_rev), payload: { project: row.project, list_name: row.list_name,
        fields: JSON.parse(row.fields), created_at: row.created_at, created_at_epoch: String(row.created_at_epoch) } }),
    seq: String(i + 1),
  }));
  const applied = new SyncApply(local.store.db, { deviceId: local.options.deviceId }).applyOps(decodeChanges(wires));
  expect(applied.applied).toBeGreaterThan(0);
  const story = join(local.ledger, 'story.json');
  await waitForCommit(() => {
    try { return readFileSync(story, 'utf8').includes('A remote edit'); } catch { return false; }
  });
}, 15_000);

for (const direct of ['registered writer', 'staged materialization'] as const) {
  test(`a pending ${direct} wakes recovery before the compatibility tick`, async () => {
    const f = fixture();
    const holder = new Database(f.databasePath);
    disposals.push(() => holder.close());
    let lockOnNotify = false;
    f.options.notify = () => {
      if (lockOnNotify) { lockOnNotify = false; holder.exec('BEGIN IMMEDIATE'); }
    };
    const sync = createSync(f);
    sync.start(); await sync.reconcile();
    f.store.db.exec('PRAGMA busy_timeout = 30');
    const path = join(f.ledger, 'story.json');
    const value = { narrative: 'Durable direct decision', preferences: [] };
    lockOnNotify = true;
    try {
      if (direct === 'registered writer') writeJsonAtomic(path, value);
      else {
        const adapter = (sync as unknown as { adapter: SharedLedgerAdapter }).adapter;
        const stage = adapter.stageFile('story.json', value);
        expect(adapter.materializeFile(stage)).toMatchObject({ materialization: 'pending' });
      }
      expect(sync.status()).toMatchObject({ pendingLocalMaterialization: true });
    } finally { holder.exec('ROLLBACK'); }
    const count = () => (f.store.db.query('SELECT COUNT(*) AS count FROM work_state_entries').get() as { count: number }).count;
    const committed = count();
    await waitForCommit(() => !sync.status().pendingLocalMaterialization);
    expect(readFileSync(path, 'utf8')).toContain('Durable direct decision');
    expect(count()).toBe(committed);
    const runtime = sync as unknown as { retryWake: ReturnType<typeof setTimeout> | null };
    expect(runtime.retryWake).toBeNull();
    sync.saveFile('story.json', { narrative: 'Successful direct decision', preferences: [] });
    expect(runtime.retryWake).toBeNull();
  }, 15_000);
}

test('shared work ignores its own notification and cancels a queued commit wake on close', async () => {
  const f = fixture(), sync = createSync(f);
  sync.start();
  await sync.reconcile();
  const runtime = sync as unknown as { commitWake: ReturnType<typeof setTimeout> | null; fileWatch: { close(): void } | null };
  // macOS can report the fixture's own mkdir after the watch starts, which
  // queues a wake. This test covers commit events only, so stop the file watch
  // and let any wake it queued run first.
  runtime.fileWatch?.close();
  await waitForCommit(() => runtime.commitWake === null);
  emitContextInvalidation('all', 'SharedWorkSync.changed', 'additive', { kinds: ['work_state'] });
  expect(runtime.commitWake).toBeNull();
  emitContextInvalidation('all', 'SyncApply.applyOps', 'additive', { kinds: ['work_state'] });
  const wake = runtime.commitWake;
  expect(wake).not.toBeNull();
  emitContextInvalidation('all', 'SyncApply.applyOps', 'additive', { kinds: ['work_state'] });
  expect(runtime.commitWake).toBe(wake);
  sync.close();
  expect(runtime.commitWake).toBeNull();
  emitContextInvalidation('all', 'SyncApply.applyOps', 'additive', { kinds: ['work_state'] });
  expect(runtime.commitWake).toBeNull();
});

test('disabled runtime leaves legacy file writers active and does not capture shared rows', async () => {
  const f = fixture();
  const sync = new SharedWorkSync(f.store.db, { ...f.options, enabled: false });
  disposals.push(() => sync.close());
  sync.start();
  writeJsonAtomic(join(f.ledger, 'request-groups.json'), f.group);
  await sync.reconcile();
  expect(readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.size).toBe(0);
  expect((f.store.db.query('SELECT COUNT(*) AS count FROM work_state_entries').get() as any).count).toBe(0);
  expect(f.store.db.query("SELECT name FROM sqlite_master WHERE name='my_work_file_state'").all()).toEqual([]);
});

test('suggestion decisions settle delayed materialization and reject stale canonical group bases', async () => {
  const f = fixture(), sync = createSync(f);
  const a = Object.keys(f.group.groups)[0], c = JSON.stringify(['conversation', 'claude', 'candidate']), own = groupIdFor(c);
  const groups: any = structuredClone(f.group);
  groups.groups[own] = { title: 'Candidate', anchor: c };
  groups.conversations[c] = own;
  groups.suggestions[c] = { requestId: a, confidence: .7, evidence: 'Earlier evidence', status: 'open' };
  sync.saveFile('request-groups.json', groups);
  const oldHash = sharedSuggestionDescriptor(getSharedReviews(f.store.db, f.options.deviceId), c).hash;
  const record = [...getSharedReviews(f.store.db, f.options.deviceId).records.values()].find(record => record.kind === 'group' && record.key === a)!;
  const newer: any = structuredClone(record.value); newer.suggestions[c].evidence = 'New canonical evidence';
  publishSharedRecords(f.store.db, { deviceId: f.options.deviceId, project: '__my_work__', validateValue: isSharedProjectionValue,
    updates: [{ kind: 'group', key: a, value: newer, expectedHash: record.hash }] });
  expect(readFileSync(join(f.ledger, 'request-groups.json'), 'utf8')).toContain('Earlier evidence');
  await sync.prepareOwnerAction();
  expect(readFileSync(join(f.ledger, 'request-groups.json'), 'utf8')).toContain('New canonical evidence');
  expect(() => sync.answerSuggestion(c, 'not-this', oldHash)).toThrow('changed since read');
  const fresh = sharedSuggestionDescriptor(getSharedReviews(f.store.db, f.options.deviceId), c).hash;
  expect(sync.answerSuggestion(c, 'not-this', fresh)).toMatchObject({ status: 'declined' });
  expect(() => sync.answerSuggestion(c, 'join', fresh)).toThrow('changed since read');
});

test('runtime imports through the actual background worker and unregisters the direct writer at close', async () => {
  const f = fixture(), sync = createSync(f);
  writeFileSync(join(f.ledger, 'request-groups.json'), JSON.stringify(f.group));
  sync.start(); await sync.reconcile();
  expect(readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.size).toBe(1);
  expect(sync.status()).toMatchObject({ invalid: 0, files: [] });
  const before = (f.store.db.query('SELECT COUNT(*) AS count FROM work_state_entries').get() as any).count;
  await sync.reconcile();
  expect((f.store.db.query('SELECT COUNT(*) AS count FROM work_state_entries').get() as any).count).toBe(before);
  sync.close();
  writeJsonAtomic(join(f.ledger, 'story.json'), { narrative: 'After close', preferences: [] });
  expect((f.store.db.query('SELECT COUNT(*) AS count FROM work_state_entries').get() as any).count).toBe(before);
  const restarted = createSync(f); restarted.start(); await restarted.reconcile();
  expect(readSharedRecords(f.store.db, { deviceId: f.options.deviceId }).records.size).toBe(2);
}, 15_000);

test('close settles an in-flight locked pass, releases registration, and rejects no pending callers', async () => {
  const f = fixture(), sync = createSync(f); sync.start(); await sync.reconcile();
  f.store.db.exec('BEGIN IMMEDIATE');
  try {
    writeFileSync(join(f.ledger, 'request-groups.json'), JSON.stringify(f.group));
    const first = sync.reconcile(), duplicate = sync.reconcile(), another = sync.reconcile();
    expect(duplicate).toBe(another);
    await Bun.sleep(40);
    sync.close();
    await Promise.race([Promise.all([first, duplicate]), Bun.sleep(500).then(() => { throw new Error('close did not settle pending reconciliation'); })]);
  } finally { f.store.db.exec('ROLLBACK'); }
  expect(() => createSync(f).start()).not.toThrow();
}, 15_000);

const banner = 'var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__filename).href;';
const bundle = (entry: string, outfile: string) => build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', target: 'node18', format: 'cjs',
  external: ['bun:sqlite'], define: { 'import.meta.url': '__IMPORT_META_URL__' }, banner: { js: banner }, logLevel: 'silent' });
function writeRuntimeEntry(f: ReturnType<typeof fixture>) {
  const entry = join(f.directory, 'fixture.ts');
  writeFileSync(entry, `import { Database } from 'bun:sqlite';
import { SharedWorkSync } from ${JSON.stringify(resolve('src/services/work-view/SharedWorkSync.ts'))};
import { readSharedRecords } from ${JSON.stringify(resolve('src/services/work-view/shared-record-store.mjs'))};
const db = new Database(process.argv[2]);
const sync = new SharedWorkSync(db, { databasePath: process.argv[2], directory: process.argv[3], deviceId: 'runtime-device', notify() {}, enabled: true });
sync.reconcile().then(() => { console.log(JSON.stringify({ size: readSharedRecords(db, { deviceId: 'runtime-device' }).records.size, status: sync.status() })); sync.close(); db.close(); });
`);
  return entry;
}
async function assertPackagedRun(f: ReturnType<typeof fixture>, command: string[]) {
  const child = Bun.spawn([...command, f.databasePath, f.ledger], { cwd: f.directory, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`Shared runtime exited ${code}: ${stderr}\n${stdout}`);
  expect(code, stderr).toBe(0);
  expect(JSON.parse(stdout)).toMatchObject({ size: 1, status: { invalid: 0, files: [] } });
}

test('the packaged runtime uses the packaged shared worker from an empty working directory', async () => {
  const f = fixture();
  writeFileSync(join(f.ledger, 'request-groups.json'), JSON.stringify(f.group));
  const entry = writeRuntimeEntry(f), outfile = join(f.directory, 'fixture.cjs');
  await bundle(entry, outfile);
  await bundle(resolve('src/services/work-view/work-view-read-worker.ts'), join(f.directory, 'work-view-read-worker.cjs'));
  await assertPackagedRun(f, [process.execPath, outfile]);
  expect(readFileSync(join(f.ledger, 'request-groups.json'), 'utf8')).toContain('Shared runtime');
}, 30_000);

test('the standalone runtime finds its embedded shared worker with no adjacent source files', async () => {
  const f = fixture();
  writeFileSync(join(f.ledger, 'request-groups.json'), JSON.stringify(f.group));
  const entry = writeRuntimeEntry(f), outfile = join(f.directory, 'shared-runtime');
  const compiled = Bun.spawnSync([process.execPath, 'build', '--compile', '--entry-naming', '[name].js', entry,
    resolve('src/services/work-view/work-view-read-worker.ts'), '--outfile', outfile], { cwd: process.cwd(), env: process.env });
  expect(compiled.exitCode, new TextDecoder().decode(compiled.stderr)).toBe(0);
  // Bun 1.4 currently leaves invalid signatures on generated macOS arm64 fixtures.
  // Sign only this disposable test executable so Gatekeeper can launch it.
  if (process.platform === 'darwin') {
    const signed = Bun.spawnSync(['codesign', '--force', '--sign', '-', outfile]);
    expect(signed.exitCode, new TextDecoder().decode(signed.stderr)).toBe(0);
  }
  rmSync(entry);
  await assertPackagedRun(f, [outfile]);
}, 60_000);

for (const mode of ['commit', 'rollback', 'silent'] as const) {
  test(`one explicit external writer wake settles only durable SQLite intent (${mode})`, async () => {
    const f = fixture();
    let notifications = 0;
    f.options.notify = () => { notifications++; };
    const sync = createSync(f);
    const baseline = { narrative: 'Previously acknowledged decision', preferences: [] };
    sync.saveFile('story.json', baseline);
    // Isolate the explicit wake from startup, the filesystem and any
    // in-process writer traffic. Never request a second reconciliation.
    const runtime = sync as unknown as {
      pending: Promise<void> | null;
      commitWake: ReturnType<typeof setTimeout> | null;
      fileWatch: { close(): Promise<void> } | null;
      worker: import('node:worker_threads').Worker;
    };
    sync.start();
    const startup = runtime.pending;
    expect(startup).not.toBeNull();
    await runtime.fileWatch?.close();
    await startup;
    expect(runtime.pending).toBeNull();
    expect(runtime.commitWake).toBeNull();
    const before = notifications;
    const external = new Database(f.databasePath);
    disposals.push(() => external.close());
    const reader = new Database(f.databasePath, { readonly: true });
    disposals.push(() => reader.close());
    const receipt = () => {
      const stmt = reader.query("SELECT pending_json, observed_hash, bases FROM my_work_file_state WHERE name = 'story.json'");
      try { return stmt.get() as { pending_json: string | null; observed_hash: string | null; bases: string } | null; }
      finally { stmt.finalize(); }
    };
    const story = { narrative: 'External SQLite decision', preferences: [] };
    const path = join(f.ledger, 'story.json');
    const adapter = new SharedLedgerAdapter(external, { directory: f.ledger, deviceId: f.options.deviceId });
    const initial = receipt();
    expect(initial).toMatchObject({ pending_json: null, observed_hash: expect.any(String) });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(baseline);
    const sharedStory = () => [...readSharedRecords(reader, { deviceId: f.options.deviceId }).records.values()].find(item => item.kind === 'story');
    expect(sharedStory()?.value).toEqual(baseline);
    if (mode === 'rollback') {
      external.exec('BEGIN IMMEDIATE');
      try { expect(adapter.stageFile('story.json', story)).not.toBeNull(); }
      finally { external.exec('ROLLBACK'); }
    } else {
      expect(adapter.beforeWrite('story.json', story)).toBeDefined();
      expect(receipt()?.pending_json).toBe(JSON.stringify(story));
    }
    if (mode === 'rollback') expect(receipt()).toEqual(initial);
    const worker = runtime.worker;
    // Capture one actual worker reply, not the earlier immediate notification
    // or an intermediate file rename before its SQL receipt is acknowledged.
    let timer: ReturnType<typeof setTimeout>;
    let listener: (reply: unknown) => void;
    const reply = new Promise<unknown>(resolve => {
      listener = value => resolve(value);
      worker.once('message', listener);
      timer = setTimeout(() => resolve(null), mode === 'silent' ? 800 : 5_000);
    });
    try {
      if (mode !== 'silent') sync.wakeExternalWriter(mode === 'commit', mode === 'commit');
      expect(notifications).toBe(mode === 'commit' ? before + 1 : before);
      const result = await reply;
      if (mode === 'silent') {
        expect(result).toBeNull();
        expect(receipt()?.pending_json).toBe(JSON.stringify(story));
        expect(notifications).toBe(before);
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(baseline);
        expect(sharedStory()?.value).toEqual(story);
        return;
      }
      expect(result).toMatchObject({ diagnostic: { invalid: 0, files: [] } });
      expect(sync.status()).toMatchObject({ invalid: 0, files: [] });
      expect(sync.status().retryNeeded).not.toBe(true);
      if (mode === 'rollback') {
        expect(receipt()).toEqual(initial);
        expect(notifications).toBe(before);
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(baseline);
        expect(sharedStory()?.value).toEqual(baseline);
      } else {
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(story);
        const acknowledged = receipt();
        expect(acknowledged).toMatchObject({ pending_json: null, observed_hash: expect.any(String) });
        const saved = sharedStory();
        expect(saved?.value).toEqual(story);
        expect(Object.values(JSON.parse(acknowledged!.bases))).toContain(saved?.hash);
      }
    } finally {
      clearTimeout(timer!);
      worker.off('message', listener!);
    }
  }, 15_000);
}

test('one explicit external writer wake via commit marker settles unattended materialization', async () => {
  const f = fixture(), sync = createSync(f);
  const baseline = { narrative: 'Previously acknowledged decision', preferences: [] };
  const updated = { narrative: 'Committed by standalone writer', preferences: [] };
  sync.saveFile('story.json', baseline);
  const runtime = sync as unknown as {
    pending: Promise<void> | null;
    fileWatch: { close(): Promise<void> } | null;
  };
  sync.start();
  const startup = runtime.pending;
  await runtime.fileWatch?.close();
  await startup;
  const routes = new WorkViewRoutes({
    databasePath: f.databasePath, reviewPath: join(f.directory, 'review.db'),
    ledgerDir: null, humanCopy: null, autoRefresh: null, focusShares: null,
    settingsPath: join(f.directory, 'settings.json'),
    setupStatePath: join(f.directory, 'setup-state.json'),
    rulesFilePath: join(f.directory, 'MY-RULES.md'),
    claudeInstructionsPath: join(f.directory, 'CLAUDE.md'),
    pollIntervalMs: 60_000,
    wakeSharedLedger: (committed, rulesChanged) => sync.wakeExternalWriter(committed, rulesChanged),
  });
  disposals.push(() => routes.close());
  expect(routes.getClientCount()).toBe(0);
  const external = new Database(f.databasePath);
  disposals.push(() => external.close(true));
  const adapter = new SharedLedgerAdapter(external, { directory: f.ledger, deviceId: f.options.deviceId });
  const path = join(f.ledger, 'story.json');
  const pending = () => {
    const stmt = external.query("SELECT pending_json FROM my_work_file_state WHERE name = 'story.json'");
    try { return (stmt.get() as { pending_json: string | null }).pending_json; }
    finally { stmt.finalize(); }
  };
  expect(adapter.beforeWrite('story.json', updated)).toBeDefined();
  expect(pending()).toBe(JSON.stringify(updated));
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(baseline);
  // No HTTP wake, SSE client, direct reconcile or compatibility tick.
  signalExternalWorkCommit(external);
  await waitForCommit(() => pending() === null);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(updated);
  expect(sync.status()).toMatchObject({ invalid: 0, files: [] });
}, 15_000);
