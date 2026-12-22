// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../src/services/worker/http/routes/DataRoutes.js';

let store: SessionStore;
let ids: number[];

function accessOf(id: number): { relevance_count: number | null; last_accessed_at_epoch: number | null } {
  return store.db
    .prepare('SELECT relevance_count, last_accessed_at_epoch FROM observations WHERE id = ?')
    .get(id) as { relevance_count: number | null; last_accessed_at_epoch: number | null };
}

beforeEach(() => {
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  const session = store.createSDKSession('content-1', 'proj', 'ask', undefined, 'claude');
  store.ensureMemorySessionIdRegistered(session, 'memory-1');
  ids = [1, 2].map(n => store.storeObservation('memory-1', 'proj', {
    type: 'discovery', title: `Note ${n}`, subtitle: null, narrative: `Finding ${n}`,
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0, Date.parse('2026-12-01T00:00:00Z') + n).id);
});
afterEach(() => store.close());

describe('recordObservationAccess', () => {
  it('starts every observation unopened', () => {
    expect(accessOf(ids[0])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
  });

  it('adds one per open and keeps the time of the latest open', () => {
    expect(store.recordObservationAccess([ids[0]], 1000)).toBe(1);
    expect(store.recordObservationAccess([ids[0], ids[0]], 2000)).toBe(1);
    expect(accessOf(ids[0])).toEqual({ relevance_count: 2, last_accessed_at_epoch: 2000 });
    expect(accessOf(ids[1])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
  });

  it('ignores empty, invalid and missing ids', () => {
    expect(store.recordObservationAccess([])).toBe(0);
    expect(store.recordObservationAccess([0, -1, 1.5, 999_999])).toBe(0);
  });

  it('never waits for a busy database, and restores the busy timeout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-access-'));
    const fileStore = new SessionStore(join(dir, 'db.sqlite'), { syncOpsEnabled: false });
    const other = new Database(join(dir, 'db.sqlite'));
    try {
      const session = fileStore.createSDKSession('content-f', 'proj', 'ask', undefined, 'claude');
      fileStore.ensureMemorySessionIdRegistered(session, 'memory-f');
      const { id } = fileStore.storeObservation('memory-f', 'proj', {
        type: 'discovery', title: 'Busy', subtitle: null, narrative: 'Busy note',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, Date.parse('2026-12-01T00:00:00Z'));
      const before = (fileStore.db.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
      other.run('BEGIN IMMEDIATE');
      const started = Date.now();
      expect(() => fileStore.recordObservationAccess([id])).toThrow();
      expect(Date.now() - started).toBeLessThan(1000);
      expect((fileStore.db.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(before);
      other.run('ROLLBACK');
      expect(fileStore.recordObservationAccess([id])).toBe(1);
    } finally {
      other.close();
      fileStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves reinforcement history alone', () => {
    const before = store.db.prepare('SELECT reinforcement_dates, last_reinforced FROM observations WHERE id = ?').get(ids[0]);
    store.recordObservationAccess([ids[0]], Date.parse('2026-12-20T00:00:00Z'));
    expect(store.db.prepare('SELECT reinforcement_dates, last_reinforced FROM observations WHERE id = ?').get(ids[0])).toEqual(before);
  });
});

describe('POST /api/observations/batch', () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    const app = express();
    app.use(express.json());
    new DataRoutes({} as any, { getSessionStore: () => store } as any,
      {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
    server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const open = (body: unknown) => fetch(`${base}/api/observations/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  it('counts each observation the answer returns', async () => {
    const res = await open({ ids: [ids[0], 999_999] });
    expect(res.status).toBe(200);
    expect((await res.json()).map((o: { id: number }) => o.id)).toEqual([ids[0]]);
    // The count runs after the answer is sent.
    for (let i = 0; i < 50 && accessOf(ids[0]).relevance_count === 0; i++) await Bun.sleep(10);
    expect(accessOf(ids[0]).relevance_count).toBe(1);
    expect(accessOf(ids[0]).last_accessed_at_epoch).toBeGreaterThan(0);
    expect(accessOf(ids[1]).relevance_count).toBe(0);
  });

  it('leaves the count alone when the caller opts out (note export)', async () => {
    const res = await open({ ids: [ids[0]], countAccess: false });
    expect(res.status).toBe(200);
    expect((await res.json()).map((o: { id: number }) => o.id)).toEqual([ids[0]]);
    await Bun.sleep(30);
    expect(accessOf(ids[0])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
  });

  it('still answers when the count cannot be written', async () => {
    const original = store.recordObservationAccess.bind(store);
    store.recordObservationAccess = () => { throw new Error('database is locked'); };
    try {
      const res = await open({ ids: [ids[1]] });
      expect(res.status).toBe(200);
      expect((await res.json()).map((o: { id: number }) => o.id)).toEqual([ids[1]]);
      await Bun.sleep(20);
    } finally {
      store.recordObservationAccess = original;
    }
  });
});
