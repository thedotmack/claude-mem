import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { PaginationHelper, decodeFeedCursor, encodeFeedCursor } from '../../../../src/services/worker/PaginationHelper.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { MAX_LISTING_OFFSET } from '../../../../src/shared/listing-offset-cap.js';

// Keyset (?cursor=) paging for the three worker feeds. The feeds sort by
// (asMs(created_at_epoch) DESC, id DESC): legacy rows store seconds, newer ones
// milliseconds, and instants tie. A cursor walk must return exactly the order
// the offset listing returns, with no repeats and no skips at those seams.

// Mixed units on purpose: seconds rows sit at page boundaries and two rows tie.
const EPOCHS = [1752969605000, 1752969604, 1752969603000, 1752969603000, 1752969602, 1752969601000, 1752969600];

const store = new SessionStore(':memory:');
const facade = { getSessionStore: () => store } as any;
const helper = new PaginationHelper(facade);
const sessionDbId = store.createSDKSession('cursor-content', 'cursor-app', 'fixture');
store.ensureMemorySessionIdRegistered(sessionDbId, 'cursor-memory');
for (const [index, epoch] of EPOCHS.entries()) {
  store.db.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
    VALUES ('cursor-memory', 'cursor-app', 'discovery', ?, '2025-07-20T00:00:00.000Z', ?)`).run(`obs ${index}`, epoch);
  store.db.prepare(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
    VALUES ('cursor-memory', 'cursor-app', ?, '2025-07-20T00:00:00.000Z', ?)`).run(`summary ${index}`, epoch);
  const promptId = store.saveUserPrompt('cursor-content', index + 2, `prompt ${index}`);
  store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?').run(epoch, promptId);
}

// Deeper than the offset cap, so a cursor walk reaches rows OFFSET cannot.
const DEEP_ROWS = MAX_LISTING_OFFSET + 50;
const deepStore = new SessionStore(':memory:');
const deepFacade = { getSessionStore: () => deepStore } as any;
const deepSid = deepStore.createSDKSession('deep-cursor', 'deep-cursor', 'fixture');
deepStore.ensureMemorySessionIdRegistered(deepSid, 'deep-cursor-memory');
deepStore.db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${DEEP_ROWS})
  INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
  SELECT 'deep-cursor-memory', 'deep-cursor', 'discovery', 'deep-' || i, '2026-01-01T00:00:00.000Z', 1752969600000 + i FROM n`);

type Feed = 'getObservations' | 'getSummaries' | 'getPrompts';
const FEEDS: Feed[] = ['getObservations', 'getSummaries', 'getPrompts'];

function walk(feed: Feed, pageSize: number): { ids: number[]; last: { hasMore: boolean; nextCursor?: string | null } } {
  const ids: number[] = [];
  let cursor = null as ReturnType<typeof decodeFeedCursor>;
  for (let guard = 0; guard < 100; guard++) {
    const page = helper[feed](0, pageSize, 'cursor-app', undefined, undefined, cursor);
    ids.push(...page.items.map(row => (row as { id: number }).id));
    if (!page.nextCursor) return { ids, last: page };
    expect(page.hasMore).toBe(true);
    cursor = decodeFeedCursor(page.nextCursor);
  }
  throw new Error('cursor walk did not terminate');
}

async function listen(routes: DataRoutes): Promise<{ server: Server; endpoint: string }> {
  const app = express();
  routes.setupRoutes(app);
  const server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  return { server, endpoint: `http://127.0.0.1:${address.port}` };
}

let servers: Server[] = [];
let endpoint: string;
let deepEndpoint: string;
beforeAll(async () => {
  const small = await listen(new DataRoutes(helper, facade, {} as any, {} as any, {} as any, Date.now()));
  const deep = await listen(new DataRoutes(new PaginationHelper(deepFacade), deepFacade, {} as any, {} as any, {} as any, Date.now()));
  servers = [small.server, deep.server];
  endpoint = small.endpoint;
  deepEndpoint = deep.endpoint;
});
afterAll(async () => {
  for (const server of servers) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store.close();
  deepStore.close();
});

describe('feed keyset cursor paging', () => {
  for (const feed of FEEDS) {
    for (const pageSize of [1, 2, 3]) {
      it(`${feed} walks the offset order exactly with pages of ${pageSize}`, () => {
        const expected = helper[feed](0, 100, 'cursor-app').items.map(row => (row as { id: number }).id);
        expect(expected.length).toBeGreaterThanOrEqual(EPOCHS.length);
        const { ids, last } = walk(feed, pageSize);
        expect(ids).toEqual(expected);
        expect(last.hasMore).toBe(false);
        expect(last.nextCursor).toBeNull();
      });
    }
  }

  it('keeps offset responses free of nextCursor', () => {
    expect('nextCursor' in helper.getObservations(0, 2, 'cursor-app')).toBe(false);
  });

  it('seeks into the date index instead of scanning it', () => {
    const recorded: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = ((sql: string) => { recorded.push(sql); return prepare(sql); }) as typeof store.db.prepare;
    try {
      helper.getObservations(0, 5, undefined, undefined, undefined, { t: 1752969603000, id: 3 });
    } finally {
      store.db.prepare = prepare as typeof store.db.prepare;
    }
    const plan = (store.db.query(`EXPLAIN QUERY PLAN ${recorded.at(-1)}`).all() as { detail: string }[]).map(row => row.detail);
    expect(plan.some(detail => detail.startsWith('SEARCH o USING INDEX idx_observations_created_ms'))).toBe(true);
    expect(plan.some(detail => detail.startsWith('SCAN o'))).toBe(false);
  });
});

describe('feed cursor over HTTP', () => {
  for (const path of ['observations', 'summaries', 'prompts']) {
    it(`/api/${path} rejects a cursor that does not decode`, async () => {
      for (const cursor of ['not-a-cursor', encodeURIComponent(Buffer.from('{"t":"x","id":1}').toString('base64url'))]) {
        const response = await fetch(`${endpoint}/api/${path}?project=cursor-app&cursor=${cursor}`);
        expect(response.status).toBe(400);
      }
    });

    it(`/api/${path} starts at the newest row for an empty cursor`, async () => {
      const response = await fetch(`${endpoint}/api/${path}?project=cursor-app&limit=2&cursor=`);
      expect(response.status).toBe(200);
      const page = await response.json() as { items: { id: number }[]; nextCursor: string | null };
      expect(page.items).toHaveLength(2);
      expect(decodeFeedCursor(page.nextCursor!)).not.toBeNull();
    });
  }

  it('pages past the offset cap with a cursor', async () => {
    const offsetRefused = await fetch(`${deepEndpoint}/api/observations?project=deep-cursor&offset=${MAX_LISTING_OFFSET + 1}`);
    expect(offsetRefused.status).toBe(400);

    let cursor = '';
    let total = 0;
    let previous = Number.POSITIVE_INFINITY;
    for (let guard = 0; guard < 200; guard++) {
      const response = await fetch(`${deepEndpoint}/api/observations?project=deep-cursor&limit=100&cursor=${cursor}`);
      expect(response.status).toBe(200);
      const page = await response.json() as { items: { id: number }[]; nextCursor: string | null };
      for (const row of page.items) {
        expect(row.id).toBeLessThan(previous);
        previous = row.id;
      }
      total += page.items.length;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(total).toBe(DEEP_ROWS);
  });

  it('round-trips an encoded cursor', () => {
    expect(decodeFeedCursor(encodeFeedCursor({ t: 1752969604000, id: 2 }))).toEqual({ t: 1752969604000, id: 2 });
  });
});
