import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { CorpusRoutes } from '../../../../src/services/worker/http/routes/CorpusRoutes.js';
import { CorpusStore } from '../../../../src/services/worker/knowledge/CorpusStore.js';
import { CorpusBuilder } from '../../../../src/services/worker/knowledge/CorpusBuilder.js';
import { SearchOrchestrator } from '../../../../src/services/worker/search/SearchOrchestrator.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function corpus(name: string, count = 1) {
  return {
    version: 1 as const, name, description: '', created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z', filter: {}, session_id: null,
    system_prompt: '', observations: [],
    stats: { observation_count: count, token_estimate: 0, date_range: { earliest: '', latest: '' }, type_breakdown: {} },
  };
}

function storeFixture(caseInsensitive = false) {
  const rows = new Map<string, any>([['alpha', corpus('alpha')], ['beta', corpus('beta')]]);
  const key = (name: string) => caseInsensitive ? name.trim().toLowerCase() : name.trim();
  return {
    exists: (name: string) => rows.has(key(name)),
    read: (name: string) => structuredClone(rows.get(key(name)) ?? null),
    write: (value: any) => { rows.set(key(value.name), structuredClone(value)); },
    delete: (name: string) => rows.delete(key(name)),
    list: () => [...rows.values()],
  };
}

async function serve(routes: CorpusRoutes): Promise<{ server: Server; url: string }> {
  const app = express(); app.use(express.json()); routes.setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const close = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
const post = (url: string, body = {}, signal?: AbortSignal) => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
});

describe('corpus operations preserve one another', () => {
  it('refuses a second create and preserves the primed corpus and its original filter', async () => {
    const store = new CorpusStore();
    const name = 'create-conflict-' + randomUUID();
    const sessions = new SessionStore(':memory:');
    const session = sessions.createSDKSession('create-conflict', 'first', 'seed');
    sessions.ensureMemorySessionIdRegistered(session, 'memory-create-conflict');
    const { id } = sessions.storeObservation('memory-create-conflict', 'first', {
      type: 'discovery', title: 'Saved evidence', subtitle: null, narrative: 'A finding',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1);
    const search = new SearchOrchestrator(new SessionSearch(sessions.db), sessions, null);
    const builder = new CorpusBuilder(sessions, search, store);
    const { server, url } = await serve(new CorpusRoutes(store, builder, {} as any));
    try {
      const create = (project: string) => post(url + '/api/corpus', { name, project });
      assert.equal((await create('first')).status, 200);
      const primed = { ...store.read(name)!, session_id: 'saved-session' };
      assert.deepEqual(primed.observations.map(row => row.id), [id]);
      store.write(primed);
      const duplicate = await create('second');
      assert.equal(duplicate.status, 409);
      assert.equal((await duplicate.json() as any).code, 'CORPUS_ALREADY_EXISTS');
      assert.deepEqual(store.read(name), primed);
    } finally {
      store.delete(name);
      await close(server);
      sessions.close();
    }
  });

  it('keeps differently cased aliases in the same operation on case-insensitive volumes', async () => {
    // Filesystem case sensitivity is a volume property, not an OS property:
    // this models the default macOS volume even when the test runs on Linux.
    const store = storeFixture(true);
    const entered = deferred(); const release = deferred();
    const agent = { prime: async (value: any) => {
      entered.resolve(); await release.promise;
      store.write({ ...value, session_id: 'primed' }); return 'primed';
    } };
    const { server, url } = await serve(new CorpusRoutes(store as any, {} as any, agent as any));
    const prime = post(url + '/api/corpus/Alpha/prime');
    try {
      await entered.promise;
      const deletion = await fetch(url + '/api/corpus/alpha', { method: 'DELETE' });
      assert.equal(deletion.status, 409, 'a case alias must not delete the file under the active prime');
      assert.equal((await deletion.json() as any).code, 'CORPUS_BUSY');
      assert.notEqual(store.read('ALPHA'), null);
      release.resolve();
      assert.equal((await prime).status, 200);
      assert.equal((await fetch(url + '/api/corpus/ALPHA', { method: 'DELETE' })).status, 200);
      assert.equal(store.read('alpha'), null);
    } finally {
      release.resolve(); await prime; await close(server);
    }
  });

  it('refuses conflicting work and deletion before dispatch, across route instances, then permits a fresh rebuild', async () => {
    const store = storeFixture();
    const entered = deferred(); const release = deferred();
    let builds = 0;
    const builder = { build: async (name: string) => { builds++; return corpus(name, 2); } };
    const agent = { prime: async (value: any) => {
      entered.resolve(); await release.promise;
      store.write({ ...value, session_id: 'primed' }); return 'primed';
    } };
    const a = await serve(new CorpusRoutes(store as any, builder as any, agent as any));
    const b = await serve(new CorpusRoutes(store as any, builder as any, agent as any));
    const prime = post(a.url + '/api/corpus/alpha/prime');
    try {
      await entered.promise;
      const rebuild = await post(b.url + '/api/corpus/alpha/rebuild');
      assert.equal(rebuild.status, 409);
      assert.equal((await rebuild.json() as any).code, 'CORPUS_BUSY');
      assert.equal((await fetch(b.url + '/api/corpus/alpha', { method: 'DELETE' })).status, 409);
      assert.equal(builds, 0);
      assert.equal(store.read('alpha').stats.observation_count, 1);
      assert.equal((await post(b.url + '/api/corpus/beta/rebuild')).status, 200);
      assert.equal(builds, 1);
      release.resolve();
      assert.equal((await prime).status, 200);
      assert.equal((await post(b.url + '/api/corpus/alpha/rebuild')).status, 200);
      assert.equal(store.read('alpha').stats.observation_count, 2);
      assert.equal((await fetch(b.url + '/api/corpus/alpha', { method: 'DELETE' })).status, 200);
      assert.equal(store.read('alpha'), null);
    } finally {
      release.resolve(); await prime;
      await Promise.all([close(a.server), close(b.server)]);
    }
  });

  it('releases a failed operation so the owner can try again', async () => {
    const store = storeFixture(); let calls = 0;
    const agent = { prime: async () => { if (++calls === 1) throw new Error('fixture failure'); return 'ok'; } };
    const { server, url } = await serve(new CorpusRoutes(store as any, {} as any, agent as any));
    try {
      assert.equal((await post(url + '/api/corpus/alpha/prime')).status, 500);
      assert.equal((await post(url + '/api/corpus/alpha/prime')).status, 200);
      assert.equal(calls, 2);
    } finally { await close(server); }
  });

  it('caps concurrent corpus agent calls across names at the agent limit, and leaves builds out of it', async () => {
    const store = storeFixture();
    ['gamma', 'delta'].forEach(name => store.write(corpus(name)));
    const enteredAll = deferred(); const release = deferred();
    let entered = 0;
    const agent = { prime: async (value: any) => {
      if (++entered === 2) enteredAll.resolve();
      await release.promise;
      store.write({ ...value, session_id: 'primed' }); return 'primed';
    } };
    const builder = { build: async (name: string) => corpus(name) };
    const routes = new CorpusRoutes(store as any, builder as any, agent as any, { maxConcurrentAgentCalls: 2 });
    const { server, url } = await serve(routes);
    const first = post(url + '/api/corpus/alpha/prime');
    const second = post(url + '/api/corpus/beta/prime');
    try {
      await enteredAll.promise;
      const third = await post(url + '/api/corpus/gamma/prime');
      assert.equal(third.status, 429);
      const refusal = await third.json() as any;
      assert.equal(refusal.code, 'CORPUS_CAPACITY');
      assert.match(refusal.error, /CLAUDE_MEM_MAX_CONCURRENT_AGENTS \(2\)/);
      assert.equal(third.headers.get('retry-after'), null);
      // A rebuild only filters saved observations, so it is not an agent call.
      assert.equal((await post(url + '/api/corpus/delta/rebuild')).status, 200);
      release.resolve();
      assert.equal((await first).status, 200);
      assert.equal((await second).status, 200);
      assert.equal((await post(url + '/api/corpus/gamma/prime')).status, 200);
      assert.equal((await post(url + '/api/corpus/delta/prime')).status, 200);
    } finally {
      release.resolve(); await Promise.allSettled([first, second]); await close(server);
    }
  });

  it('keeps a disconnected build admitted until its actual work settles', async () => {
    const store = storeFixture(); const entered = deferred(); const release = deferred();
    store.delete('alpha');
    const builder = { build: async () => {
      entered.resolve(); await release.promise;
      const saved = corpus('alpha', 2);
      store.write(saved);
      return saved;
    } };
    const agent = { prime: async () => 'ok' };
    const routes = new CorpusRoutes(store as any, builder as any, agent as any);
    const { server, url } = await serve(routes);
    const abort = new AbortController();
    const build = post(url + '/api/corpus', { name: 'alpha' }, abort.signal).catch(error => error);
    try {
      await entered.promise; abort.abort(); await build;
      assert.equal((await post(url + '/api/corpus/alpha/prime')).status, 409);
      assert.equal(routes.corpusBuildsRunning(), 1);
      release.resolve();
      const deadline = Date.now() + 2_000;
      while (routes.corpusBuildsRunning() > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal((await post(url + '/api/corpus/alpha/prime')).status, 200);
    } finally { release.resolve(); await build; await close(server); }
  });
});
