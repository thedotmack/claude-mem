import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { parse } from 'node:querystring';
import { createLoopbackRequestMock } from './loopback-request-mock.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { PaginationHelper } from '../../../../src/services/worker/PaginationHelper.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { onContextInvalidation, type ContextInvalidation } from '../../../../src/shared/context-invalidation.js';
import { MAX_LISTING_OFFSET } from '../../../../src/shared/listing-offset-cap.js';

describe('superseded observations', () => {
  let store: SessionStore;
  let router: express.Router;
  let older: number;
  let newer: number;

  function seed(project: string, titles: string[]): number[] {
    const session = store.createSDKSession(project, project, 'fixture');
    store.ensureMemorySessionIdRegistered(session, project);
    const ids = titles.map((title, i) => store.storeObservation(project, project, {
      type: 'decision', title, subtitle: null, narrative: title,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, 1700000000000 + i).id);
    for (const id of ids.slice(0, -1)) {
      expect(store.markObservationSuperseded(id, ids[ids.length - 1])).toBe(true);
    }
    return ids;
  }

  beforeEach(() => {
    store = new SessionStore(':memory:');
    [older, newer] = seed('frontend', ['Original theme', 'Revised colors', 'Current design']);
    seed('backend', ['Old database', 'New storage']);
    const db = { getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0];
    router = express.Router();
    new DataRoutes(new PaginationHelper(db), db, {} as any, {} as any, {} as any, Date.now())
      .setupRoutes(router as express.Application);
  });

  afterEach(() => store.close());

  function request(method: string, url: string, headers = {}, remoteAddress = '127.0.0.1'): Promise<Response> {
    const req = createLoopbackRequestMock({ method, headers, remoteAddress });
    req.url = url;
    req.query = parse(url.split('?')[1] ?? '');
    return new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code: number) { this.statusCode = code; return this; },
        json(body: unknown) { resolve(Response.json(body, { status: this.statusCode })); },
      };
      router(req, res as express.Response, err => reject(err ?? new Error(`No route for ${url}`)));
    });
  }

  const list = (query = '') => request('GET', `/api/observations/superseded${query}`);
  const restore = (id: number | string, headers = {}) =>
    request('POST', `/api/observation/${id}/restore`, headers);

  it('lists only replaced rows and counts matching rows before pagination', async () => {
    expect(await (await list()).json()).toMatchObject({ total: 3, limit: 20, offset: 0 });
    const page = await list('?project=frontend&limit=1&offset=1');
    expect(page.status).toBe(200);
    expect(await page.json()).toEqual({
      items: [expect.objectContaining({ id: older, superseded_by_title: 'Current design' })],
      total: 2, limit: 1, offset: 1,
    });
  });

  it('bounds offset pages and rejects unsupported cursors and multiple projects', async () => {
    expect(await (await list('?limit=999')).json()).toMatchObject({ limit: 100 });
    expect((await list(`?offset=${MAX_LISTING_OFFSET + 1}`)).status).toBe(400);
    expect((await list('?cursor=')).status).toBe(400);
    expect((await list('?project=a&project=b')).status).toBe(400);
  });

  it('restores once and invalidates only the affected project', async () => {
    const events: ContextInvalidation[] = [];
    const unsubscribe = onContextInvalidation(event => events.push(event));
    try {
      for (const restored of [true, false]) {
        const response = await restore(older);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: older, restored, alreadyActive: !restored });
      }
      expect(events).toEqual([{ scope: { projects: ['frontend'] }, reason: 'restoreObservation', kind: 'removal' }]);
      expect(await (await list('?project=frontend')).json()).toMatchObject({ total: 1, items: [{ id: newer }] });
    } finally {
      unsubscribe();
    }
  });

  it('rejects invalid IDs and foreign origins and distinguishes missing rows', async () => {
    expect((await restore(`${older}bad`)).status).toBe(400);
    expect((await request('POST', `/api/observation/${older}/restore`, {}, '192.0.2.1')).status).toBe(403);
    expect((await restore(9999)).status).toBe(404);
    expect((await restore(older, { Origin: 'https://example.org' })).status).toBe(403);
    expect(await (await list()).json()).toMatchObject({ total: 3 });
  });
});
