import { afterEach, beforeEach, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CANONICAL_CLOUD_SYNC_HUB_URL } from '../../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../../src/services/sync/CloudSync.js';
import { PaginationHelper, hydrateViewerSearchRows } from '../../../../src/services/worker/PaginationHelper.js';
import { CloudSyncRoutes } from '../../../../src/services/worker/http/routes/CloudSyncRoutes.js';

const settings = {
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'test-secret',
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: '00000000-0000-4000-8000-000000000001',
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: CANONICAL_CLOUD_SYNC_HUB_URL,
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'here',
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'Test',
  CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
};
const acknowledge = mock(async () => true);
const send = mock(async (_url: string, _init: RequestInit) => Response.json({ recorded: true }));
let store: SessionStore;
let dir: string, origin: string;
let server: Server;
let sync: CloudSync | null;
let page: PaginationHelper;
const settingsPath = () => join(dir, 'settings.json');
const writeSettings = (patch = {}) => writeFileSync(settingsPath(), JSON.stringify({ ...settings, ...patch }), { mode: 0o600 });
const makeSync = (patch = {}) => new CloudSync(store.db, { ...settings, ...patch }, { settingsPath: settingsPath(), fetchImpl: send as any });

beforeEach(async () => {
  send.mockClear();
  acknowledge.mockClear();
  dir = mkdtempSync(join(tmpdir(), 'cmem-trial-review-'));
  writeSettings();
  store = new SessionStore(':memory:');
  store.ensureMemorySessionIdRegistered(store.createSDKSession('content', 'secret-project', 'prompt'), 'memory');
  store.db.exec(`
    INSERT INTO sync_state(k, v) VALUES ('epoch','4'), ('cursor','99');
    INSERT INTO observations(id, memory_session_id, project, type, title, created_at, created_at_epoch,
      origin_device_id, origin_local_id, sync_rev, synced_at) VALUES
      (1, 'memory', 'secret-project', 'discovery', 'private words', '2026-11-06', 1793923200000,
        'other', '9007199254740993', '9007199254740995', 1793923210000),
      (2, 'memory', 'secret-project', 'discovery', 'local', '2026-11-06', 1793923200000,
        NULL, NULL, '1', 1793923210000);
    UPDATE observations SET branch = 'feature/recap' WHERE id = 1;`);
  sync = makeSync();
  const manager = { getSessionStore: () => store, getCloudSync: () => sync } as any;
  page = new PaginationHelper(manager);
  const app = express();
  app.use(express.json());
  new CloudSyncRoutes(manager, undefined, acknowledge).setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
});

afterEach(async () => {
  sync?.stop();
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function request(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(origin + '/api/sync/trial-review' + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}
function opened() {
  return { id: 1, version: page.getObservations(0, 10).items.find(row => row.id === 1)!.reviewVersion };
}
async function prepare(input = opened()) {
  const response = await request('/prepare', input);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const { confirmation } = await response.json();
  return { ...input, confirmation, consent: true };
}

it('exposes the same opaque replica version in timeline and search, and records exactly one consented click', async () => {
  const feed = page.getObservations(0, 10).items;
  const search = hydrateViewerSearchRows(store.db, { observations: [{ id: 1 }], sessions: [], prompts: [] });
  expect(search.observations[0]).toEqual(feed.find(row => row.id === 1));
  expect(search.observations[0].branch).toBe('feature/recap');
  expect(search.observations[0].reviewVersion).toMatch(/^[a-f0-9]{64}$/);
  expect(feed.find(row => row.id === 2)).not.toHaveProperty('reviewVersion');
  for (const key of ['origin_device_id', 'origin_local_id', 'sync_rev', 'synced_at', 'review_epoch']) {
    expect(search.observations[0]).not.toHaveProperty(key);
  }
  const body = await prepare();
  expect(send).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
  const results = await Promise.all([request('', body), request('', body)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 412]);
  expect(await results.find(r => r.ok)!.json()).toEqual({ recorded: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(acknowledge).toHaveBeenCalledTimes(1);
  const [[url, init]] = send.mock.calls;
  expect(url).toBe('https://cmem.ai/api/cloud-sync/trial-review');
  expect(init.method).toBe('POST');
  expect(init.credentials).toBe('omit');
  expect(init.redirect).toBe('error');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(init.headers).toEqual({
    'Content-Type': 'application/json', Authorization: 'Bearer test-secret', 'X-User-Id': settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID,
  });
  expect(JSON.parse(String(init.body))).toEqual({
    consent: true, kind: 'observation', sourceDeviceId: 'other', destinationDeviceId: 'here',
    originLocalId: '9007199254740993', revision: '9007199254740995', epoch: '4',
  });
});

it('lets a legacy connection without a plan marker confirm, subject to the same hosted access check', async () => {
  writeSettings({ CLAUDE_MEM_PRO_PLAN: '' });
  send.mockImplementationOnce(async () => new Response(null, { status: 403 }));
  expect((await request('', await prepare())).status).toBe(403);
  expect((await request('', await prepare())).status).toBe(200);
  expect(acknowledge).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
});

it('waits for one acknowledgement, serializes clicks and never posts a stale reading', async () => {
  for (const change of ['account', 'restart', 'revision']) {
    const body = await prepare();
    const extra = await prepare();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<boolean>();
    acknowledge.mockImplementationOnce(() => {
      entered.resolve();
      return resume.promise;
    });
    const pending = request('', body);
    await entered.promise;
    expect(send).not.toHaveBeenCalled();
    expect((await request('', body)).status).toBe(412);
    expect((await request('', extra)).status).toBe(409);
    if (change === 'account') writeSettings({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'changed' });
    if (change === 'restart') sync = makeSync();
    if (change === 'revision') store.db.exec("UPDATE observations SET sync_rev='42' WHERE id=1");
    resume.resolve(true);
    expect((await pending).status).toBe(412);
    writeSettings();
  }
  expect(acknowledge).toHaveBeenCalledTimes(3);
  expect(send).not.toHaveBeenCalled();
});

it('an unavailable pull requires a fresh confirmation and never silently posts a receipt', async () => {
  acknowledge.mockResolvedValueOnce(false);
  const first = await prepare();
  expect((await request('', first)).status).toBe(409);
  expect((await request('', first)).status).toBe(412);
  const next = await prepare();
  expect(next.confirmation).not.toBe(first.confirmation);
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect((await request('', next)).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
});

it('requires the local viewer origin, JSON, a fresh confirmation and affirmative consent', async () => {
  const body = await prepare();
  for (const [path, data] of [['/prepare', opened()], ['', body]] as const) {
    for (const headers of [{ Origin: '' }, { Origin: 'https://other.example' }, { Origin: origin.replace('127.0.0.1', 'localhost') },
      { 'Sec-Fetch-Site': 'cross-site' }, { 'X-Forwarded-For': '10.0.0.1' }, { 'Content-Type': 'text/plain' }]) {
      expect((await request(path, data, headers)).status).toBe(403);
    }
    for (const extra of [{ id: 0 }, { version: 'bad' }, { title: 'do not send' }, { sourceDeviceId: 'forged' }, { consent: false }]) {
      expect((await request(path, { ...data, ...extra })).status).toBe(400);
    }
  }
  expect((await request('', { ...body, consent: undefined })).status).toBe(400);
  expect((await request('', { ...body, id: 2 })).status).toBe(412);
  expect((await request('', body)).status).toBe(412);
  const expiring = await prepare();
  const clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 360_000);
  try {
    expect((await request('', expiring)).status).toBe(412);
  } finally {
    clock.mockRestore();
  }
  expect(send).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
});

it('refuses stale tabs after edits, deletion, hub reset, credential changes or a worker restart', async () => {
  const original = opened();
  for (const patch of [{ CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'changed' }, { CLAUDE_MEM_PRO_PLAN: 'none' }, { CLAUDE_MEM_PRO_PLAN: 'invalid' },
    { CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'elsewhere' }, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'changed' },
    { CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://other.example' }]) {
    const body = await prepare(original);
    writeSettings(patch);
    expect((await request('', body)).status).toBe(412);
    expect((await prepare(original)).confirmation).toBeNull();
    writeSettings();
  }
  const beforeRestart = await prepare(original);
  sync?.stop();
  sync = makeSync();
  expect((await request('', beforeRestart)).status).toBe(412);
  for (const change of ["UPDATE observations SET sync_rev='42' WHERE id=1", "UPDATE sync_state SET v='5' WHERE k='epoch'",
    'DELETE FROM observations WHERE id=1']) {
    const before = opened();
    const body = await prepare(before);
    store.db.exec(change);
    expect((await request('', body)).status).toBe(412);
    expect((await prepare(before)).confirmation).toBeNull();
  }
  expect(send).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
});

it('ignores unconfigured, custom hub, local, self-origin and corrupt replicas', async () => {
  const selected = opened();
  sync?.stop();
  sync = null;
  expect((await prepare(selected)).confirmation).toBeNull();
  sync = makeSync({ CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://other.example' });
  expect((await prepare(selected)).confirmation).toBeNull();
  sync.stop();
  sync = makeSync();
  expect((await prepare({ ...selected, id: 2 })).confirmation).toBeNull();
  for (const cursor of ['0', '-1', 'bad']) {
    store.db.run("UPDATE sync_state SET v=? WHERE k='cursor'", [cursor]);
    expect((await prepare(selected)).confirmation).toBeNull();
  }
  store.db.run("UPDATE sync_state SET v='99' WHERE k='cursor'");
  for (const update of ["origin_device_id='here'", "origin_device_id='other', sync_rev='01'", "sync_rev='1', origin_local_id='0'",
    "origin_local_id='5', synced_at=NULL"]) {
    store.db.exec('UPDATE observations SET ' + update + ' WHERE id=1');
    if (opened().version) expect((await prepare()).confirmation).toBeNull();
    else expect((await prepare(selected)).confirmation).toBeNull();
  }
  expect(send).not.toHaveBeenCalled();
  expect(acknowledge).not.toHaveBeenCalled();
});

it('does not echo errors, retry in the background or mistake a 200 for a receipt', async () => {
  for (const status of [401, 403, 409, 429, 500, 200, 302]) {
    send.mockImplementationOnce(async () => new Response('not a receipt', { status }));
    const result = await request('', await prepare());
    expect(result.status).toBe([500, 200, 302].includes(status) ? 503 : status);
    expect(await result.json()).toEqual({ recorded: false });
  }
  send.mockImplementationOnce(async () => Response.json({ recorded: false }));
  expect((await request('', await prepare())).status).toBe(503);
  send.mockRejectedValueOnce(new Error('offline'));
  expect((await request('', await prepare())).status).toBe(503);
  expect(send).toHaveBeenCalledTimes(9);
});
