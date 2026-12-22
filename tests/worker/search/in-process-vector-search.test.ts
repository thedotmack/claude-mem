import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { formatWorkerMcpResponse } from '../../../src/servers/mcp-text-format.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { quarantineSearchDocument, writeDocumentVectors } from '../../../src/services/sqlite/search-vectors.js';
import { VectorCache } from '../../../src/services/vector/VectorCache.js';
import type { MeaningSearchState } from '../../../src/ui/meaning-search-state.js';
import { textHash } from '../../../src/services/vector/search-documents.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';
import { VectorSearchStrategy } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { VectorIndexer } from '../../../src/services/vector/VectorIndexer.js';

const model = 'multilingual-e5-small';
const aligned = Float32Array.of(1, 0);
const orthogonal = Float32Array.of(0, 1);
let store: SessionStore;
let sqlite: SessionSearch;
let cache: VectorCache;
let time: number;

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  sqlite = new SessionSearch(store.db);
  cache = new VectorCache(store.db, model);
  time = Date.now() - 1000;
});
afterEach(() => store.close());

function save(title: string, vectors: Float32Array[], options: {
  project?: string; type?: string; files?: string[]; concepts?: string[];
} = {}): number {
  const project = options.project ?? 'project';
  const content = `content-${++time}`;
  const session = store.createSDKSession(content, project, 'prompt');
  store.ensureMemorySessionIdRegistered(session, content);
  const id = store.storeObservation(content, project, {
    title, type: options.type ?? 'discovery', narrative: null, subtitle: null,
    facts: [], concepts: options.concepts ?? [], files_read: [], files_modified: options.files ?? [],
  }, 1, 0, time).id;
  writeDocumentVectors(store.db, 'observation', id, model, textHash(title), vectors);
  return id;
}

function search({
  embedQuery = async (_query: string) => aligned,
  state = 'ready',
  maxDistance,
  timeoutMs,
  indexed = 0,
  total = 0,
}: {
  embedQuery?: (query: string) => Promise<Float32Array>;
  state?: MeaningSearchState;
  maxDistance?: number;
  timeoutMs?: number;
  indexed?: number;
  total?: number;
} = {}) {
  const vector = new VectorSearchStrategy({
    cache, model, timeoutMs,
    embeddings: { embedQuery, state: () => state, onStateChange: () => () => {}, unavailableReason: () => undefined },
    indexer: { observeChanges: () => {}, progress: () => ({ indexed, total, running: indexed < total }), unavailableReason: () => undefined },
  });
  const manager = new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService(),
    undefined, null, null, maxDistance);
  return { vector, manager };
}

it('exposes only ready replay embeddings without warming, counting or starting the vector index', () => {
  const off = new SearchManager(sqlite, store, null, new FormattingService(), new TimelineService());
  expect(off.getReplayEmbeddings()).toBeUndefined();
  expect(search().manager.getReplayEmbeddings()).toBeUndefined();

  let state: MeaningSearchState = 'standby';
  let reason: string | undefined;
  const replay = { embedQuery: async () => aligned, embedDocuments: async () => [[aligned]] };
  const unexpected = () => { throw new Error('Replay triggered index work'); };
  const vector = new VectorSearchStrategy({
    cache, model,
    embeddings: {
      state: () => state, onStateChange: () => () => {}, unavailableReason: () => undefined,
      embedQuery: unexpected, getReplayEmbeddings: () => replay,
    },
    indexer: {
      observeChanges: unexpected, progress: unexpected, start: unexpected, warm: unexpected,
      unavailableReason: () => reason,
    },
  });
  const manager = new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService());
  expect(manager.getReplayEmbeddings()).toBeUndefined();
  state = 'ready';
  expect(manager.getReplayEmbeddings()).toBe(replay);
  reason = 'unavailable';
  expect(manager.getReplayEmbeddings()).toBeUndefined();
});

it('finds an English observation by a Japanese query and preserves an exact keyword match', async () => {
  const matching = save('Connection pool settings', [aligned]);
  const literal = save('接続プールの設定', [orthogonal]);
  const { manager } = search({
    embedQuery: async query => query === '接続プールの設定' ? aligned : orthogonal,
  });
  const result = await manager.search({ query: '接続プールの設定', type: 'observations', format: 'json', limit: 2 });
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([literal, matching]);
});

it('uses the best chunk per document and computes cosine distance', async () => {
  const best = save('A multi-chunk record', [orthogonal, aligned, aligned]);
  const second = save('A different record', [orthogonal]);
  const { vector } = search();
  const hits = await vector.searchByMeaning('semantic', { kinds: ['observation'] }, 100);
  expect(hits.map(hit => hit.id)).toEqual([best, second]);
  expect(hits[0].distance).toBeCloseTo(0, 6);
  expect(hits[1].distance).toBeCloseTo(1, 6);
});

it('hydrates safe integer document IDs above the signed 32-bit range', async () => {
  const small = save('First record', [orthogonal]);
  store.db.run("UPDATE sqlite_sequence SET seq = ? WHERE name = 'observations'", [2 ** 31 - 1]);
  const large = save('Second record', [aligned]);
  expect(large).toBe(2 ** 31);
  const { manager } = search();
  const result = await manager.search({ query: 'semantic', type: 'observations', format: 'json', limit: 2 });
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([large, small]);
});

it('returns keyword matches when refreshing the vector matrix fails', async () => {
  const id = save('literalneedle', [aligned]);
  const { manager } = search();
  // The matrix loader rejects this persisted mismatch before scoring.
  store.db.run('UPDATE search_vectors SET dims = 3 WHERE doc_id = ?', [id]);
  const telemetry: import('../../../src/services/worker/SearchManager.js').SearchTelemetryEnvelope = {};
  const result = await manager.search({ query: 'literalneedle', type: 'observations', format: 'json' }, telemetry);
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([id]);
  expect(telemetry.fallback_reason).toBe('vector_unavailable');
});

it('returns keyword matches while the vector index is still warming past the deadline', async () => {
  const literal = save('deadlinefixture', [orthogonal]);
  save('Only a semantic match', [aligned]);
  const warming = Promise.withResolvers<void>();
  const warm = spyOn(cache, 'warm').mockReturnValue(warming.promise);
  const snapshot = spyOn(cache, 'snapshot');
  const { manager } = search();
  const telemetry: import('../../../src/services/worker/SearchManager.js').SearchTelemetryEnvelope = {};
  // Release the fixture even if the request waits for warming instead of falling back.
  const release = setTimeout(warming.resolve, 500);
  try {
    const result = await manager.search({ query: 'deadlinefixture', type: 'observations', format: 'json' },
      telemetry, { vectorDeadlineMs: Date.now() + 100 });
    expect(warm).toHaveBeenCalled();
    expect(result.observations.map((row: { id: number }) => row.id)).toEqual([literal]);
    expect(telemetry.fallback_reason).toBe('vector_timeout');
    warming.resolve();
    await warming.promise;
    expect(snapshot).not.toHaveBeenCalled();
  } finally {
    clearTimeout(release);
    warming.resolve();
    snapshot.mockRestore();
    warm.mockRestore();
  }
});

it('discards partial vector rankings when the deadline passes during scoring', async () => {
  save('First vector page', [aligned]);
  store.db.run("UPDATE sqlite_sequence SET seq = 511 WHERE name = 'observations'");
  save('Second vector page', [aligned]);
  const { vector } = search();
  const deadline = Date.now() + 1000;
  const clock = spyOn(Date, 'now').mockReturnValue(deadline - 100);
  const allowed = spyOn({ has: (_id: number) => {
    clock.mockReturnValue(deadline);
    return true;
  } }, 'has');
  try {
    await expect(vector.searchByMeaning('query', {
      kinds: ['observation'], allowedIds: new Map([['observation', { has: allowed }]]),
    }, 10, deadline)).rejects.toMatchObject({ timedOut: true });
    expect(allowed).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it('keeps the exact top candidates and ID tie order across the whole matrix', async () => {
  const scores = [0.5, 1, 0.75, 1, 0.25, 0.5, 1, 0.75, 1, 0.5, 0.75, 1];
  const rows = scores.map((score, i) => ({ id: save(`record ${i}`, [Float32Array.of(score, 0)]), score }));
  const expected = rows.sort((a, b) => b.score - a.score || b.id - a.id).slice(0, 3);
  const { vector } = search();
  const hits = await vector.searchByMeaning('related', { kinds: ['observation'] }, 3);
  expect(hits.map(hit => hit.id)).toEqual(expected.map(row => row.id));
});

it('pages each document kind even when prompts would take the entire global window', async () => {
  save('Closer observation', [Float32Array.of(0.5, 0)]);
  const observation = save('Next observation', [orthogonal]);
  const session = store.createSDKSession('prompt-session', 'project', 'prompt');
  store.ensureMemorySessionIdRegistered(session, 'prompt-memory');
  store.db.transaction(() => {
    for (let i = 1; i <= 102; i++) {
      const id = store.saveUserPrompt('prompt-session', i, `Question ${i}`, session);
      writeDocumentVectors(store.db, 'prompt', id, model, textHash(`Question ${i}`), [aligned]);
    }
  })();
  function saveSummary(prompt: number, embedding: Float32Array): number {
    const request = `Task ${prompt}`;
    const { id } = store.storeSummary('prompt-memory', 'project', {
      request, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, prompt, 0, time);
    writeDocumentVectors(store.db, 'summary', id, model, textHash(request), [embedding]);
    return id;
  }
  saveSummary(1, Float32Array.of(0.5, 0));
  const summary = saveSummary(2, orthogonal);
  const { manager } = search();

  const result = await manager.search({ query: 'paraphrase', project: 'project', type: 'all', format: 'json', offset: 1, limit: 1 });
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([observation]);
  expect(result.sessions.map((row: { id: number }) => row.id)).toEqual([summary]);
  expect(result.prompts.map((row: { prompt_number: number }) => row.prompt_number)).toEqual([101]);
});

it('drops distances above the cutoff before fusing keyword rows', async () => {
  const best = save('aligned record', [aligned]);
  save('unrelated record', [orthogonal]);
  const literal = save('literal needle', [orthogonal]);
  const { manager } = search({ maxDistance: 0.25 });
  const result = await manager.search({ query: 'needle', type: 'observations', format: 'json' });
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([literal, best]);
});

it('restricts candidates before ranking independently of page size', async () => {
  const remote = save('Closer but out of scope', [aligned], { project: 'other', type: 'bugfix', files: ['a.ts'], concepts: ['cache'] });
  const wrongType = save('Wrong type', [aligned], { files: ['a.ts'], concepts: ['cache'] });
  const allowed = save('In scope', [orthogonal], { type: 'bugfix', files: ['a.ts'], concepts: ['cache'] });
  const { vector, manager } = search();
  const score = spyOn(vector, 'searchByMeaning');
  const args = { query: 'semantic', project: 'project', type: 'observations', obs_type: 'bugfix', files: 'a.ts', concepts: 'cache', format: 'json' };
  const result = await manager.search({ ...args, limit: 5 });
  await manager.search({ ...args, offset: '75', limit: '25' });
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([allowed]);
  expect(score.mock.calls.map(call => call[2])).toEqual([100, 100]);
  const scope = score.mock.calls[0][1].allowedIds?.get('observation');
  expect(scope?.has(allowed)).toBe(true);
  expect(scope?.has(remote) || scope?.has(wrongType)).toBe(false);
});

it('updates a warm cache after edits and deletes, including edits that remove every chunk', async () => {
  const changed = save('Old words', [aligned]);
  const deleted = save('To be deleted', [aligned]);
  const { vector } = search();
  const scope = { kinds: ['observation'] as const };
  expect(await vector.searchByMeaning('semantic', scope, 100)).toHaveLength(2);

  store.db.run("UPDATE observations SET narrative = 'New words' WHERE id = ?", [changed]);
  store.db.run('DELETE FROM observations WHERE id = ?', [deleted]);
  expect(await vector.searchByMeaning('semantic', scope, 100)).toEqual([]);
});

it('reuses the untouched matrix page when a committed vector edit replaces and removes chunks', async () => {
  const id = save('Several chunks', [aligned, orthogonal]);
  store.db.run("UPDATE sqlite_sequence SET seq = 511 WHERE name = 'observations'");
  const other = save('Untouched page', [aligned]);
  const { vector } = search();
  const scope = { kinds: ['observation'] as const };
  const untouched = cache.snapshot().find(page => page.ids[0] === other);
  expect(untouched).toBeDefined();
  writeDocumentVectors(store.db, 'observation', id, model, 'edited', [orthogonal]);
  const hits = await vector.searchByMeaning('semantic', scope, 100);
  expect(hits.find(hit => hit.id === id)?.distance).toBeCloseTo(1, 6);
  expect(cache.snapshot().find(page => page.ids[0] === other)).toBe(untouched);
  store.db.run('DELETE FROM observations WHERE id = ?', [id]);
  expect((await vector.searchByMeaning('semantic', scope, 100)).map(hit => hit.id)).toEqual([other]);
  expect(cache.snapshot().find(page => page.ids[0] === other)).toBe(untouched);
});

it('uses a stable relevance order across file lookup pages', async () => {
  const relevant = save('Most related', [aligned], { files: ['lib/a.ts'] });
  const recent = save('More recent', [orthogonal], { files: ['lib/a.ts'] });
  const { manager } = search();
  const orchestrator = manager.getOrchestrator();
  const args = { limit: 1, orderBy: 'relevance' };
  const first = await orchestrator.findByFile('lib/a.ts', args);
  const second = await orchestrator.findByFile('lib/a.ts', { ...args, offset: 1 });
  expect(first.observations.map(row => row.id)).toEqual([relevant]);
  expect(second.observations.map(row => row.id)).toEqual([recent]);
});

it('announces keyword matching when the vector index has failed', async () => {
  const id = save('Needle', [orthogonal]);
  save('Semantic distraction', [aligned]);
  const embed = spyOn({ run: async () => aligned }, 'run');
  const indexer = new VectorIndexer(store.db, { embedDocuments: async () => [] }, model);
  const failed = spyOn(indexer, 'unavailableReason').mockReturnValue('The index write failed');
  const vector = new VectorSearchStrategy({
    indexer, cache, model,
    embeddings: { embedQuery: embed, state: () => 'ready', onStateChange: () => () => {}, unavailableReason: () => undefined },
  });
  const manager = new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService());
  try {
    const result = await manager.search({ query: 'Needle', type: 'observations', format: 'json' });
    expect(result.keywordFallback).toBe(true);
    expect(result.observations.map((row: { id: number }) => row.id)).toEqual([id]);
    const observations = await manager.searchObservations({ query: 'Needle' });
    expect(observations.keywordFallback).toBe(true);
    expect(observations.content[0].text).toContain('This search used keyword matching');
    const timeline = await manager.getTimelineByQuery({ query: 'Needle', mode: 'interactive' });
    expect(timeline.keywordFallback).toBe(true);
    expect(timeline.content[0].text).toContain('This search used keyword matching');
    expect(embed).not.toHaveBeenCalled();
    expect(await manager.getMeaningSearchStatus()).toMatchObject({ state: 'unavailable', reason: 'The index write failed' });
  } finally {
    failed.mockRestore();
    await indexer.stop();
  }
});

it('returns typed unavailability and keyword matches when the vector revision row is missing', async () => {
  const id = save('Needle', []);
  store.db.run('DELETE FROM search_index_revisions');
  const indexer = new VectorIndexer(store.db, { embedDocuments: async () => [] }, model);
  const vector = new VectorSearchStrategy({
    indexer, cache, model,
    embeddings: { embedQuery: async () => aligned, state: () => 'ready', onStateChange: () => () => {}, unavailableReason: () => undefined },
  });
  const manager = new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService());
  await expect(vector.searchByMeaning('Needle', { kinds: ['observation'] }, 10))
    .rejects.toMatchObject({ code: 'MEANING_SEARCH_UNAVAILABLE' });
  const result = await manager.search({ query: 'Needle', type: 'observations', format: 'json' });
  expect(result.keywordFallback).toBe(true);
  expect(result.observations.map((row: { id: number }) => row.id)).toEqual([id]);
  expect(await manager.getMeaningSearchStatus()).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('revision row is missing') });
});

it('reorders only the matching file rows by meaning and preserves explicit date order', async () => {
  const relevant = save('Most related', [aligned], { files: ['lib/a.ts'] });
  const recent = save('More recent', [orthogonal], { files: ['lib/a.ts'] });
  save('Unrelated file', [aligned], { files: ['lib/b.ts'] });
  const { manager, vector } = search();
  const score = spyOn(vector, 'searchByMeaning');
  const byMeaning = await manager.getOrchestrator().findByFile('lib/a.ts', { orderBy: 'relevance' });
  const byDate = await manager.getOrchestrator().findByFile('lib/a.ts', { orderBy: 'date_desc' });
  expect(byMeaning.observations.map(row => row.id)).toEqual([relevant, recent]);
  expect(byDate.observations.map(row => row.id)).toEqual([recent, relevant]);
  expect(score).toHaveBeenCalledTimes(1);
});

it('serves keyword results and index progress while the model is loading', async () => {
  const id = save('needle', []);
  const { manager } = search({ state: 'loading', embedQuery: () => new Promise(() => {}), timeoutMs: 20, total: 4, indexed: 1 });
  const app = express();
  new SearchRoutes(manager).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    const base = `http://127.0.0.1:${address.port}`;
    const result = await fetch(`${base}/api/search?query=needle&format=json`).then(response => response.json());
    expect(result.observations.map((row: { id: number }) => row.id)).toEqual([id]);
    expect(result.meaningSearch).toEqual({ state: 'loading', indexed: 1, total: 4 });
    expect(formatWorkerMcpResponse('search', result).content[0].text.split('\n')[0]).toContain('1 of 4');
    const status = await fetch(`${base}/api/search/status`).then(response => response.json());
    expect(status).toEqual({ state: 'loading', indexed: 1, total: 4, model });
    const text = await fetch(`${base}/api/search?query=needle`).then(response => response.json());
    expect(text.content[0].text.split('\n')[0]).toContain('1 of 4');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('announces a request timeout in HTTP and MCP while the model remains ready', async () => {
  const id = save('literalneedle', [aligned]);
  const { manager } = search({ embedQuery: () => new Promise(() => {}), timeoutMs: 5, total: 1, indexed: 1 });
  const app = express();
  new SearchRoutes(manager).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    const url = `http://127.0.0.1:${address.port}/api/search?query=literalneedle`;
    const text = await fetch(url).then(response => response.json());
    expect(text.meaningSearch.state).toBe('ready');
    expect(text.content[0].text).toContain('This search used keyword matching.');
    const json = await fetch(`${url}&format=json`).then(response => response.json());
    expect(json.observations.map((row: { id: number }) => row.id)).toEqual([id]);
    expect(formatWorkerMcpResponse('search', json).content[0].text).toContain('This search used keyword matching.');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('reports ready with quarantined count instead of endless loading when only quarantined records remain', () => {
  save('indexed observation', [aligned]);
  const content = `content-${++time}`;
  const session = store.createSDKSession(content, 'project', 'prompt');
  store.ensureMemorySessionIdRegistered(session, content);
  const poisonId = store.storeObservation(content, 'project', {
    title: 'poison observation', type: 'discovery', narrative: null, subtitle: null,
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1, 0, time).id;
  quarantineSearchDocument(store.db, 'observation', poisonId, model, textHash('poison observation'), 'embed failed');

  const indexer = new VectorIndexer(store.db, { embedDocuments: async () => [] }, model);
  const strategy = new VectorSearchStrategy({
    cache,
    model,
    embeddings: {
      embedQuery: async () => aligned,
      state: () => 'ready',
      onStateChange: () => () => {},
      unavailableReason: () => undefined,
    },
    indexer,
  });

  expect(indexer.progress()).toEqual({ indexed: 1, quarantined: 1, total: 2, running: false });
  expect(strategy.status()).toEqual({
    state: 'ready',
    indexed: 1,
    total: 2,
    model,
    quarantined: 1,
    reason: '1 record could not be indexed',
  });
});

it('lets other requests run while it scores a large index', async () => {
  const pages = Array.from({ length: 6 }, (_, page) => ({
    kinds: Uint8Array.of(0), ids: Int32Array.of(page + 1), dims: 2,
    values: Int8Array.of(127, 0), scales: Float32Array.of(1 / 127),
  }));
  const strategy = new VectorSearchStrategy({
    model,
    cache: { warm: async () => {}, snapshot: () => pages, indexedIds: () => new Set<number>() } as unknown as VectorCache,
    embeddings: { embedQuery: async () => aligned, state: () => 'ready', onStateChange: () => () => {}, unavailableReason: () => undefined },
    indexer: { observeChanges: () => {}, unavailableReason: () => undefined, progress: () => ({ indexed: 6, total: 6, running: false }) },
  });
  let clock = 0;
  const now = spyOn(performance, 'now').mockImplementation(() => clock += 10);
  let turns = 0;
  let done = false;
  const count = () => { if (!done) { turns++; setImmediate(count); } };
  setImmediate(count);
  try {
    const hits = await strategy.searchByMeaning('query', { kinds: ['observation'] }, 10);
    expect(hits.map(hit => hit.id)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(turns).toBeGreaterThanOrEqual(pages.length - 1);
  } finally {
    done = true;
    now.mockRestore();
  }
});

it('loads the vectors in slices after the model has started, not in one go', async () => {
  save('Needle', [aligned]);
  const steps: string[] = [];
  const warm = cache.warm.bind(cache);
  const load = spyOn(cache, 'warm').mockImplementation(async () => { steps.push('load'); await warm(); });
  const listeners: Array<(state: MeaningSearchState) => void> = [];
  const strategy = new VectorSearchStrategy({
    model, cache,
    indexer: { observeChanges: () => {}, unavailableReason: () => undefined, progress: () => ({ indexed: 1, total: 1, running: false }) },
    embeddings: {
      state: () => 'standby', unavailableReason: () => undefined,
      onStateChange: listener => { listeners.push(listener); return () => {}; },
      async embedQuery() {
        await Bun.sleep(1);
        for (const state of ['loading', 'ready'] as const) listeners.forEach(listener => listener(state));
        steps.push('embedded');
        return aligned;
      },
    },
  });
  try {
    const read = spyOn(store.db, 'query');
    expect(await strategy.searchByMeaning('query', { kinds: ['observation'] }, 1)).toHaveLength(1);
    // The whole-index read after the slices finds every page loaded.
    expect(read.mock.calls.filter(([sql]) => /COALESCE\(MAX\(dims\)/.test(sql))).toHaveLength(1);
    read.mockRestore();
    expect(steps).toEqual(['embedded', 'load']);
  } finally {
    load.mockRestore();
  }
});

it('counts a large index in slices before it reports the state', async () => {
  const steps: string[] = [];
  const strategy = new VectorSearchStrategy({
    model, cache,
    indexer: {
      observeChanges: () => {}, unavailableReason: () => undefined,
      warm: async () => { await Bun.sleep(1); steps.push('slices'); },
      progress: () => { steps.push('total'); return { indexed: 1, total: 1, running: false }; },
    },
    embeddings: { embedQuery: async () => aligned, state: () => 'ready', onStateChange: () => () => {}, unavailableReason: () => undefined },
  });
  const manager = new SearchManager(sqlite, store, strategy, new FormattingService(), new TimelineService());
  expect(await manager.getMeaningSearchStatus()).toMatchObject({ state: 'ready', indexed: 1 });
  expect(steps).toEqual(['slices', 'total']);
});
