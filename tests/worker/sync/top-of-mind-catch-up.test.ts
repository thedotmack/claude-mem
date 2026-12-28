// Top of mind over Cloud Sync (docs: the shared top-of-mind contract, "Older
// computers never see these rows"). Every sync request says
// `top-of-mind-lists`; a hub holds top-of-mind rows back from requests that
// don't, so a database that pulled under an older build has its cursor past
// rows it never got. Once per database the client pages
// `only=top-of-mind` from 0 and applies those ops without moving the cursor.
// Harness as sync-client.test.ts: in-memory SessionStore, injected fetch.

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply, TOP_OF_MIND_CATCH_UP_MARKER } from '../../../src/services/sync/SyncApply.js';
import { TOP_OF_MIND_OBSERVATIONS_HELD_BACK } from '../../../src/services/sync/sync-capabilities.js';
import { SyncClient, decodeChanges, type SyncClientOptions } from '../../../src/services/sync/SyncClient.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { TOP_OF_MIND_HELD_BACK } from '../../../src/services/sync/sync-capabilities.js';
import { TOP_OF_MIND_PROJECT } from '../../../src/services/work-view/top-of-mind-lists.mjs';
import { observationChange, type TestHubChange } from './content-v2-helpers.js';

const SELF = 'device-fixture';
const REMOTE = 'device-a';
const EPOCH = '1';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await sleep(5);
  }
}

function workStateChange(seq: number, originLocalId: string, project: string, listName: string): TestHubChange {
  const createdAtEpoch = 1_798_000_000_000 + seq;
  const operation = buildContentOperation({
    kind: 'work_state',
    originDeviceId: REMOTE,
    originLocalId,
    entityRev: '1',
    payload: {
      project,
      list_name: listName,
      fields: { task: `item ${originLocalId}` },
      created_at: new Date(createdAtEpoch).toISOString(),
      created_at_epoch: String(createdAtEpoch),
    },
  });
  return { ...operation, seq: String(seq), server_ts: String(createdAtEpoch) };
}

/** What a hub sends a request without `top-of-mind-lists` in place of a held-back op. */
function heldBack(seq: number) {
  return { seq: String(seq), body: '', operation_sha256: '', server_ts: '1', held_back: TOP_OF_MIND_HELD_BACK };
}

type HubMode = 'supports-only' | 'unknown-only-404' | 'unknown-only-400' | 'ignores-only';

/**
 * Log: 1 observation, 2 top-of-mind marker, 3 observation, 4 top-of-mind
 * event, 5 observation. Ordinary pulls are served as a hub with the
 * capability sees them; `only=top-of-mind` per `mode`.
 */
function makeHub(mode: HubMode = 'supports-only') {
  const log: TestHubChange[] = [
    observationChange(1, '11', REMOTE),
    workStateChange(2, '21', TOP_OF_MIND_PROJECT, 'top-of-mind:items'),
    observationChange(3, '13', REMOTE),
    workStateChange(4, '22', TOP_OF_MIND_PROJECT, 'top-of-mind:events'),
    observationChange(5, '15', REMOTE),
  ];
  const requests: Array<{ since: number; limit: number; only: string | null; headers: Record<string, string> }> = [];
  const impl = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    const url = new URL(String(input));
    const since = Number(url.searchParams.get('since') ?? '0');
    const limit = Number(url.searchParams.get('limit') ?? '500');
    const only = url.searchParams.get('only');
    requests.push({ since, limit, only, headers: { ...(init?.headers ?? {}) } });
    if (only !== null && mode === 'unknown-only-404') return new Response('not found', { status: 404 });
    if (only !== null && mode === 'unknown-only-400') return Response.json({ error: 'unknown parameter' }, { status: 400 });
    const source = only !== null && mode === 'supports-only'
      ? log.filter(change => (JSON.parse(change.body) as { kind: string }).kind === 'work_state')
      : log;
    const matching = source.filter(change => Number(change.seq) > since);
    const page = matching.slice(0, limit);
    return Response.json({
      protocol_version: 2,
      epoch: EPOCH,
      ops: page,
      head_seq: '5',
      more: matching.length > limit,
    });
  }) as typeof fetch;
  return { requests, impl };
}

describe('top-of-mind catch-up', () => {
  let db: Database;
  let apply: SyncApply;
  let clients: SyncClient[];

  function makeClient(fetchImpl: typeof fetch, options: Partial<SyncClientOptions> = {}): SyncClient {
    const client = new SyncClient(apply, {
      hubUrl: 'https://hub.test',
      token: 'test-token-1234',
      userId: 'user-42',
      deviceId: SELF,
      fetchImpl,
      wsEnabled: false,
      idlePollMs: 60_000,
      minPullGapMs: 0,
      topOfMindCatchUpDelayMs: 0,
      ...options,
    });
    clients.push(client);
    return client;
  }

  /** As a database left by a build without the capability: cursor 5, held-back stand-ins set aside. */
  function seedOlderBuildDatabase(): void {
    db.prepare("INSERT INTO sync_state (k, v) VALUES ('cursor', '5'), ('epoch', ?)").run(EPOCH);
    for (const seq of [2, 4]) {
      db.prepare(`
        INSERT INTO sync_pull_quarantine (epoch, seq, reason, raw_body, retryable, created_at_epoch)
        VALUES (?, ?, 'undecodable', ?, 0, 1)
      `).run(EPOCH, String(seq), JSON.stringify(heldBack(seq)));
    }
  }

  const topOfMindRows = () => (db.prepare(
    'SELECT list_name FROM work_state_entries WHERE project = ? ORDER BY list_name',
  ).all(TOP_OF_MIND_PROJECT) as Array<{ list_name: string }>).map(row => row.list_name);
  const marked = () => apply.hasTopOfMindCatchUp();
  const onlyRequests = (requests: Array<{ only: string | null }>) => requests.filter(request => request.only === 'top-of-mind');

  beforeEach(() => {
    db = new Database(':memory:');
    new SessionStore(db);
    apply = new SyncApply(db, { deviceId: SELF });
    clients = [];
  });

  afterEach(() => {
    for (const client of clients) client.stop();
    db.close();
  });

  it('says top-of-mind-lists and top-of-mind-observations alongside quarantine-unknown-kinds on every pull', async () => {
    const hub = makeHub();
    await makeClient(hub.impl).pullOnce({ timeoutMs: 5_000 });
    expect(hub.requests[0].headers['X-Sync-Capabilities']).toBe('quarantine-unknown-kinds,top-of-mind-lists,top-of-mind-observations');
  });

  it('applies the held-back rows after the first pull and leaves the main cursor where it was', async () => {
    seedOlderBuildDatabase();
    const hub = makeHub();
    const client = makeClient(hub.impl, { pageLimit: 1 });

    await client.pullOnce({ timeoutMs: 5_000 });
    await waitFor(marked);

    expect(topOfMindRows()).toEqual(['top-of-mind:events', 'top-of-mind:items']);
    expect(apply.getCursor()).toBe('5');
    // Paged from 0 one op at a time until `more` was false.
    expect(onlyRequests(hub.requests).map(request => [request.since, request.only])).toEqual([
      [0, 'top-of-mind'], [2, 'top-of-mind'],
    ]);
    for (const request of onlyRequests(hub.requests)) {
      expect(request.headers['X-Sync-Capabilities']).toBe('quarantine-unknown-kinds,top-of-mind-lists,top-of-mind-observations');
    }
    // The stand-ins an older build set aside are gone with the marker.
    expect(db.prepare('SELECT COUNT(*) AS n FROM sync_pull_quarantine').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT 1 AS present FROM sync_state WHERE k = ?').get(TOP_OF_MIND_CATCH_UP_MARKER)).toEqual({ present: 1 });
  });

  it('runs once per database', async () => {
    seedOlderBuildDatabase();
    const hub = makeHub();
    const first = makeClient(hub.impl);
    await first.pullOnce({ timeoutMs: 5_000 });
    await waitFor(marked);
    await first.pullOnce({ timeoutMs: 5_000, force: true });
    first.stop();

    // The next start pulls as usual and asks for nothing more.
    const second = makeClient(hub.impl);
    await second.pullOnce({ timeoutMs: 5_000, force: true });
    await sleep(50);
    expect(onlyRequests(hub.requests)).toHaveLength(1);
    expect(topOfMindRows()).toEqual(['top-of-mind:events', 'top-of-mind:items']);
  });

  it('needs no catch-up on a database that never pulled: the main pull brings every row', async () => {
    const hub = makeHub();
    await makeClient(hub.impl).pullOnce({ timeoutMs: 5_000 });
    await sleep(50);

    expect(marked()).toBe(true);
    expect(onlyRequests(hub.requests)).toHaveLength(0);
    expect(topOfMindRows()).toEqual(['top-of-mind:events', 'top-of-mind:items']);
    expect(apply.getCursor()).toBe('5');
  });

  for (const mode of ['unknown-only-404', 'unknown-only-400'] as const) {
    it(`skips on an older hub (${mode.slice(-3)}) and asks again at the next start`, async () => {
      seedOlderBuildDatabase();
      const hub = makeHub(mode);
      const first = makeClient(hub.impl);
      await first.pullOnce({ timeoutMs: 5_000 });
      await waitFor(() => onlyRequests(hub.requests).length === 1);
      await sleep(20);
      // Not again in this process, even after more pulls.
      await first.pullOnce({ timeoutMs: 5_000, force: true });
      await sleep(20);
      expect(onlyRequests(hub.requests)).toHaveLength(1);
      expect(marked()).toBe(false);
      expect(topOfMindRows()).toEqual([]);
      expect(apply.getCursor()).toBe('5');
      first.stop();

      const second = makeClient(hub.impl);
      await second.pullOnce({ timeoutMs: 5_000, force: true });
      await waitFor(() => onlyRequests(hub.requests).length === 2);
      expect(marked()).toBe(false);
    });
  }

  it('applies nothing from a hub that ignores only= and answers with the whole log', async () => {
    seedOlderBuildDatabase();
    const hub = makeHub('ignores-only');
    await makeClient(hub.impl).pullOnce({ timeoutMs: 5_000 });
    await waitFor(() => onlyRequests(hub.requests).length === 1);
    await sleep(20);

    expect(marked()).toBe(false);
    expect(topOfMindRows()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 0 });
    expect(apply.getCursor()).toBe('5');
  });

  it("a hub's stand-in for a held-back op keeps a strict page contiguous and is set aside", () => {
    const page = decodeChanges([observationChange(1, '11', REMOTE), heldBack(2), observationChange(3, '13', REMOTE)]);
    const result = apply.applyOps(page, { epoch: EPOCH, headSeq: '3', requireContiguous: true });
    expect(result).toMatchObject({ applied: 2, quarantined: 1, cursor: '3' });
    expect(db.prepare('SELECT seq, kind FROM sync_pull_quarantine').all()).toEqual([{ seq: '2', kind: null }]);
  });

  it('keepCursor refuses a page from another epoch and applies nothing', () => {
    seedOlderBuildDatabase();
    const change = workStateChange(2, '21', TOP_OF_MIND_PROJECT, 'top-of-mind:items');
    expect(() => apply.applyOps([{
      seq: change.seq, kind: 'work_state', origin_device: REMOTE, origin_id: '21', rev: '1',
      body: '{}', server_ts: 0,
    }], { epoch: '2', keepCursor: true })).toThrow(/stored epoch/);
    expect(apply.getEpoch()).toBe(EPOCH);
    expect(apply.getCursor()).toBe('5');
    expect(topOfMindRows()).toEqual([]);
  });
});

// Top of mind version 2 (docs/architecture/top-of-mind.md): top-of-mind observations are held back
// from a pull without `top-of-mind-observations`. A database whose older build set aside such a
// stand-in pages `only=top-of-mind-observations` once; each catch-up clears only its own stand-ins.
describe('top-of-mind observation catch-up', () => {
  let db: Database;
  let apply: SyncApply;
  let clients: SyncClient[];

  /** Log: 1 observation, 2 top-of-mind marker, 3 top-of-mind observation, 4 observation. */
  function makeHub(mode: 'supports-only' | 'unknown-only-404' = 'supports-only') {
    const log: TestHubChange[] = [
      observationChange(1, '11', REMOTE),
      workStateChange(2, '21', TOP_OF_MIND_PROJECT, 'top-of-mind:items'),
      observationChange(3, '13', REMOTE, { project: TOP_OF_MIND_PROJECT, type: 'top_of_mind', title: 'Top of mind: mark how plan' }),
      observationChange(4, '14', REMOTE),
    ];
    const requests: Array<{ since: number; only: string | null }> = [];
    const impl = (async (input: unknown) => {
      const url = new URL(String(input));
      const since = Number(url.searchParams.get('since') ?? '0');
      const only = url.searchParams.get('only');
      requests.push({ since, only });
      if (only !== null && mode === 'unknown-only-404') return new Response('not found', { status: 404 });
      const source = only === 'top-of-mind'
        ? log.filter(change => (JSON.parse(change.body) as { kind: string }).kind === 'work_state')
        : only === 'top-of-mind-observations'
          ? [log[2]]
          : log;
      const matching = source.filter(change => Number(change.seq) > since);
      return Response.json({ protocol_version: 2, epoch: EPOCH, ops: matching, head_seq: '4', more: false });
    }) as typeof fetch;
    return { requests, impl };
  }

  function makeClient(fetchImpl: typeof fetch): SyncClient {
    const client = new SyncClient(apply, {
      hubUrl: 'https://hub.test', token: 'test-token-1234', userId: 'user-42', deviceId: SELF, fetchImpl,
      wsEnabled: false, idlePollMs: 60_000, minPullGapMs: 0, topOfMindCatchUpDelayMs: 0,
    });
    clients.push(client);
    return client;
  }

  /** A 17.20.x database: cursor 4, the lists caught up, the observation's stand-in set aside. */
  function seed1720Database(): void {
    db.prepare("INSERT INTO sync_state (k, v) VALUES ('cursor', '4'), ('epoch', ?)").run(EPOCH);
    apply.markTopOfMindCatchUp();
    db.prepare(`
      INSERT INTO sync_pull_quarantine (epoch, seq, reason, raw_body, retryable, created_at_epoch)
      VALUES (?, '3', 'undecodable', ?, 0, 1), (?, '9', 'undecodable', ?, 0, 1)
    `).run(
      EPOCH, JSON.stringify({ seq: '3', body: '', operation_sha256: '', server_ts: '1', held_back: TOP_OF_MIND_OBSERVATIONS_HELD_BACK }),
      EPOCH, JSON.stringify({ seq: '9', body: '', operation_sha256: '', server_ts: '1', held_back: TOP_OF_MIND_HELD_BACK }),
    );
  }

  const topOfMindObservations = () => (db.prepare('SELECT type FROM observations WHERE project = ?').all(TOP_OF_MIND_PROJECT) as Array<{ type: string }>).map(row => row.type);
  const observationRequests = (requests: Array<{ only: string | null }>) => requests.filter(request => request.only === 'top-of-mind-observations');

  beforeEach(() => {
    db = new Database(':memory:');
    new SessionStore(db);
    apply = new SyncApply(db, { deviceId: SELF });
    clients = [];
  });

  afterEach(() => {
    for (const client of clients) client.stop();
    db.close();
  });

  it('applies the held observation once, leaves the cursor, and clears only its own stand-in', async () => {
    seed1720Database();
    const hub = makeHub();
    const first = makeClient(hub.impl);
    await first.pullOnce({ timeoutMs: 5_000 });
    await waitFor(() => apply.hasTopOfMindObservationsCatchUp());
    expect(topOfMindObservations()).toEqual(['top_of_mind']);
    expect(apply.getCursor()).toBe('4');
    const left = (db.prepare('SELECT raw_body FROM sync_pull_quarantine').all() as Array<{ raw_body: string }>)
      .map(row => (JSON.parse(row.raw_body) as { held_back: string }).held_back);
    expect(left).toEqual([TOP_OF_MIND_HELD_BACK]);
    first.stop();

    const second = makeClient(hub.impl);
    await second.pullOnce({ timeoutMs: 5_000, force: true });
    await sleep(50);
    expect(observationRequests(hub.requests)).toHaveLength(1);
  });

  it('needs no catch-up on a database that holds no observation stand-in', async () => {
    db.prepare("INSERT INTO sync_state (k, v) VALUES ('cursor', '4'), ('epoch', ?)").run(EPOCH);
    apply.markTopOfMindCatchUp();
    const hub = makeHub();
    await makeClient(hub.impl).pullOnce({ timeoutMs: 5_000 });
    await sleep(50);
    expect(apply.hasTopOfMindObservationsCatchUp()).toBe(true);
    expect(observationRequests(hub.requests)).toHaveLength(0);
  });

  it('asks again at the next start when the hub has no observation catch-up', async () => {
    seed1720Database();
    const hub = makeHub('unknown-only-404');
    await makeClient(hub.impl).pullOnce({ timeoutMs: 5_000 });
    await waitFor(() => observationRequests(hub.requests).length === 1);
    await sleep(20);
    expect(apply.hasTopOfMindObservationsCatchUp()).toBe(false);
    expect(topOfMindObservations()).toEqual([]);
  });
});
