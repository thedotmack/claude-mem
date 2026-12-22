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

type OpenRow = { id: number; observation_id: number; opened_at_epoch: number; read_id: string; position: number;
  content_session_id: string | null; project: string | null; platform_source: string | null; agent_id: string | null };

function opensOf(): OpenRow[] {
  return store.db.prepare('SELECT * FROM observation_opens ORDER BY id').all() as OpenRow[];
}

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
    expect(store.recordObservationAccess([ids[0]], { atEpochMs: 1000 })).toBe(1);
    expect(store.recordObservationAccess([ids[0], ids[0]], { atEpochMs: 2000 })).toBe(1);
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
      other.run('ROLLBACK');
      expect(fileStore.db.prepare('SELECT COUNT(*) AS n FROM observation_opens').get()).toEqual({ n: 0 });
      other.run('BEGIN IMMEDIATE');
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

  it('appends one row per open, in order, sharing a read id per call', () => {
    store.recordObservationAccess([ids[1], ids[0]], { atEpochMs: 1000, readId: 'read-a', project: 'proj', platformSource: 'claude' });
    store.recordObservationAccess([ids[0]], { atEpochMs: 2000, readId: 'read-b', contentSessionId: ' s-1 ', agentId: '' });
    expect(opensOf().map(({ id: _id, ...row }) => row)).toEqual([
      { observation_id: ids[1], opened_at_epoch: 1000, read_id: 'read-a', position: 0, content_session_id: null, project: 'proj', platform_source: 'claude', agent_id: null },
      { observation_id: ids[0], opened_at_epoch: 1000, read_id: 'read-a', position: 1, content_session_id: null, project: 'proj', platform_source: 'claude', agent_id: null },
      { observation_id: ids[0], opened_at_epoch: 2000, read_id: 'read-b', position: 0, content_session_id: 's-1', project: null, platform_source: null, agent_id: null },
    ]);
    const rows = opensOf();
    expect(rows[0].id).toBeLessThan(rows[1].id);
    expect(rows[1].id).toBeLessThan(rows[2].id);
    expect(accessOf(ids[0])).toEqual({ relevance_count: 2, last_accessed_at_epoch: 2000 });
  });

  it('rolls back the rows and the totals together when a write fails partway', () => {
    const before = (store.db.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
    store.db.run(`CREATE TEMP TRIGGER fail_second_open AFTER INSERT ON observation_opens
      WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    try {
      expect(() => store.recordObservationAccess([ids[0], ids[1]], { atEpochMs: 1000 })).toThrow();
    } finally {
      store.db.run('DROP TRIGGER fail_second_open');
    }
    expect(opensOf()).toEqual([]);
    expect(accessOf(ids[0])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
    expect(accessOf(ids[1])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
    expect((store.db.query('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(before);
  });

  it('writes no row for an id that does not exist', () => {
    store.recordObservationAccess([999_999, ids[0]], { readId: 'read-c' });
    expect(opensOf().map(row => [row.observation_id, row.position])).toEqual([[ids[0], 0]]);
  });

  it('forgets an observation\'s opens when the observation is deleted', () => {
    store.recordObservationAccess([ids[0], ids[1]]);
    store.db.prepare('DELETE FROM observations WHERE id = ?').run(ids[0]);
    expect(opensOf().map(row => row.observation_id)).toEqual([ids[1]]);
  });

  it('leaves reinforcement history alone', () => {
    const before = store.db.prepare('SELECT reinforcement_dates, last_reinforced FROM observations WHERE id = ?').get(ids[0]);
    store.recordObservationAccess([ids[0]], { atEpochMs: Date.parse('2026-12-20T00:00:00Z') });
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
    expect(opensOf().map(row => [row.observation_id, row.position, row.project, row.content_session_id])).toEqual([[ids[0], 0, null, null]]);
    expect(accessOf(ids[1]).relevance_count).toBe(0);
  });

  it('records who opened when the request says so, and one read id per request', async () => {
    const res = await open({ ids: [ids[0], ids[1]], projects: ['proj'], contentSessionId: 'session-9', agentId: 'agent-2' });
    expect(res.status).toBe(200);
    await res.json();
    for (let i = 0; i < 50 && opensOf().length < 2; i++) await Bun.sleep(10);
    const rows = opensOf();
    expect(rows.map(row => [row.project, row.content_session_id, row.agent_id])).toEqual([
      ['proj', 'session-9', 'agent-2'], ['proj', 'session-9', 'agent-2'],
    ]);
    expect(new Set(rows.map(row => row.read_id)).size).toBe(1);
  });

  it('leaves the count alone when the caller opts out (note export)', async () => {
    const res = await open({ ids: [ids[0]], countAccess: false });
    expect(res.status).toBe(200);
    expect((await res.json()).map((o: { id: number }) => o.id)).toEqual([ids[0]]);
    await Bun.sleep(30);
    expect(accessOf(ids[0])).toEqual({ relevance_count: 0, last_accessed_at_epoch: null });
    expect(opensOf()).toEqual([]);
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
