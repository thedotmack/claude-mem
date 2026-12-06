import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { fixedVectorSearch, insertTestVectors, rankedHits, sqliteVectorSearch } from '../../helpers/vector-search.js';
import { DOC_KINDS } from '../../../src/services/vector/doc-kind.js';
import { MeaningSearchUnavailableError } from '../../../src/services/worker/search/errors.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { CorpusBuilder } from '../../../src/services/worker/knowledge/CorpusBuilder.js';
import type { CorpusStore } from '../../../src/services/worker/knowledge/CorpusStore.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { SEARCH_CATEGORIES, SEARCH_CATEGORY_KIND, type SearchCategory } from '../../../src/services/worker/search/types.js';
import { fuseByReciprocalRank } from '../../../src/shared/reciprocal-rank-fusion.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

let store: SessionStore;
afterEach(() => store?.close());

function fixture({ count = 8, ranking = Array.from({ length: count }, (_, index) => index + 1), ties = false, observationsOnly = false } = {}) {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', 'auth-service', 'Authentication');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  const epoch = Date.now();
  for (let n = 1; n <= count; n++) {
    const timestamp = ties ? epoch : epoch - n * 1000;
    store.storeObservation('memory', 'auth-service', {
      type: n % 2 ? 'bugfix' : 'discovery', title: `Authentication fix ${n}`, subtitle: null,
      narrative: 'Token renewal preserves active sessions', facts: [],
      concepts: n % 2 ? ['problem-solution'] : [], files_read: n % 2 ? ['src/auth.ts'] : [], files_modified: [],
    }, n, 0, timestamp);
    store.storeSummary('memory', 'auth-service', {
      request: `Authentication task ${n}`, investigated: null, learned: null,
      completed: null, next_steps: null, notes: null,
    }, n, 0, timestamp);
    store.db.prepare(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?)`).run(sessionId, 'content', n, `Authentication question ${n}`, new Date(timestamp).toISOString(), timestamp);
  }
  // Only vector ranking is controlled; filtering, hydration, union and paging use real SQLite.
  const kinds = observationsOnly ? ['observation'] as const : DOC_KINDS;
  const vectors = fixedVectorSearch(ranking.flatMap((id, i) => kinds.flatMap(kind => rankedHits(kind, [id], () => i / 100))));
  const sqlite = new SessionSearch(store.db);
  const manager = (vector: typeof vectors | null = vectors) => new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService());
  return { vectors, manager, orchestrator: new SearchOrchestrator(sqlite, store, vectors) };
}

// Relevance order fuses the vector leg's ranking with the keyword (FTS5) ranking of the
// same rows (#6539). Every fixture row matches the query, so the expected page
// is the fusion of the controlled vector ranking with the real keyword order.
function fusedOrder(category: SearchCategory, ranking: number[], filters: Record<string, unknown> = {}): number[] {
  const sqlite = new SessionSearch(store.db);
  const options = { project: 'auth-service', limit: 100, orderBy: 'relevance' as const, ...filters };
  const keyword: Array<{ id: number; created_at_epoch: number }> = category === 'observations'
    ? sqlite.searchObservations('Authentication', options)
    : category === 'sessions' ? sqlite.searchSessions('Authentication', options)
      : sqlite.searchUserPrompts('Authentication', options);
  const byId = new Map(keyword.map(row => [row.id, row]));
  const semantic = ranking.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
  return fuseByReciprocalRank([semantic, keyword]).map(row => row.id);
}

async function withSearchRoute(manager: SearchManager, check: (url: string) => Promise<void>) {
  const app = express();
  new SearchRoutes(manager).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No owned HTTP address');
  try {
    await check(`http://127.0.0.1:${address.port}/api/search`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('semantic memory pagination', () => {
  it('selects date_desc candidates using the query embedding before sorting by date', async () => {
    const { manager } = fixture({ count: 256, observationsOnly: true });
    for (let id = 1; id <= 256; id++) {
      insertTestVectors(store.db, 'observation', id, id <= 128 ? Float32Array.of(1, 0) : Float32Array.of(0, 1));
    }
    const vectors = sqliteVectorSearch(store.db, async query =>
      query === 'OAuth refresh' ? Float32Array.of(1, 0) : Float32Array.of(0, 1));
    const search = manager(vectors);
    const args = { type: 'observations', format: 'json', orderBy: 'date_desc', limit: 3 };
    const oauth = await search.search({ ...args, query: 'OAuth refresh' });
    const css = await search.search({ ...args, query: 'CSS grid' });
    expect(oauth.observations.map((row: { id: number }) => row.id)).toEqual([1, 2, 3]);
    expect(css.observations.map((row: { id: number }) => row.id)).toEqual([129, 130, 131]);
  });

  it('date-orders the same semantic candidates across adjacent pages', async () => {
    const ranking = [...Array.from({ length: 100 }, (_, index) => index + 2), 1];
    const { manager, orchestrator } = fixture({ count: 101, ranking, observationsOnly: true });
    const args = { query: 'SemanticOnly', project: 'auth-service', orderBy: 'date_desc', limit: 50 };
    const expected = Array.from({ length: 101 }, (_, index) => index + 1);
    const offsets = [0, 50, 100];
    const unified = await Promise.all(offsets.map(offset =>
      manager().search({ ...args, type: 'observations', format: 'json', offset })));
    const pipeline = await Promise.all(offsets.map(offset =>
      orchestrator.search({ ...args, searchType: 'observations', offset })));
    expect(unified.flatMap(page => page.observations.map((row: { id: number }) => row.id))).toEqual(expected);
    expect(pipeline.flatMap(page => page.results.observations.map(row => row.id))).toEqual(expected);
  });

  it('retains the requested semantic budget for a single corpus build', async () => {
    const { orchestrator } = fixture({ count: 110, observationsOnly: true });
    const builder = new CorpusBuilder(store, orchestrator, {} as CorpusStore);
    const corpus = await builder.build('fixture', '', { query: 'SemanticOnly', limit: 105 }, { writeFile: false });
    expect(corpus.observations).toHaveLength(105);
  });

  it('rejects a corpus build on semantic failure and labels a corpus filled from keywords', async () => {
    const { vectors, orchestrator } = fixture({ ranking: [] });
    const builder = new CorpusBuilder(store, orchestrator, {} as CorpusStore);
    const filter = { query: 'Authentication' };
    const options = { writeFile: false };
    expect(await builder.build('fixture', '', filter, options)).toMatchObject({ keywordFallback: true });
    vectors.searchByMeaning = async () => { throw new MeaningSearchUnavailableError('fixture model outage'); };
    await expect(builder.build('fixture', '', filter, options))
      .rejects.toMatchObject({ code: 'MEANING_SEARCH_UNAVAILABLE', statusCode: 503 });
  });

  it('rechecks the summary file predicate after the asynchronous vector read', async () => {
    const { vectors, orchestrator } = fixture({ count: 2 });
    store.db.run(`UPDATE session_summaries SET files_read = '["src/auth.ts"]'`);
    const search = vectors.searchByMeaning;
    vectors.searchByMeaning = async (...args) => {
      const hits = await search(...args);
      store.db.run(`UPDATE session_summaries SET files_read = '["src/other.ts"]' WHERE id = 1`);
      return hits;
    };
    const result = await orchestrator.searchVector({
      query: 'Authentication', searchType: 'sessions', files: ['src/auth.ts'],
    });
    expect(result.results.sessions.map(row => row.id)).toEqual([2]);
  });

  it('returns semantic-only hits on date-ordered pages beyond the initial shortlist', async () => {
    const { manager, orchestrator } = fixture({ count: 150, observationsOnly: true });
    const hydrate = spyOn(store, 'getObservationsByIds');
    const args = { query: 'SemanticOnly', project: 'auth-service', orderBy: 'date_desc', offset: 130, limit: 3 };
    try {
      const page = await manager().search({ ...args, type: 'observations', format: 'json' });
      const pipeline = await orchestrator.search({ ...args, searchType: 'observations' });
      expect(page.observations.map((row: { id: number }) => row.id)).toEqual([131, 132, 133]);
      expect(pipeline.results.observations.map(row => row.id)).toEqual([131, 132, 133]);
      expect(hydrate.mock.calls.map(([ids, options]) => [ids.length, options?.limit])).toEqual([[133, 133], [133, 133]]);
    } finally {
      hydrate.mockRestore();
    }
  });

  it('passes bounded budgets to both relevance legs before loading result rows', async () => {
    const { vectors, orchestrator } = fixture({ count: 150, observationsOnly: true });
    const semantic = spyOn(vectors, 'searchByMeaning');
    const keyword = spyOn(SessionSearch.prototype, 'searchObservations');
    try {
      const page = await orchestrator.search({
        query: 'Authentication', project: 'auth-service', searchType: 'observations', orderBy: 'relevance', limit: 20,
      });
      expect(page.results.observations).toHaveLength(20);
      expect(semantic).toHaveBeenCalledWith('Authentication', expect.anything(), 128);
      expect(keyword).toHaveBeenCalledWith('Authentication', expect.objectContaining({ limit: 128 }));
      const beyond = await orchestrator.search({
        query: 'Authentication', searchType: 'observations', orderBy: 'relevance', offset: 125, limit: 5,
      });
      expect(beyond.results.observations).toHaveLength(5);
      expect(semantic.mock.calls.map(call => call[2])).toEqual([128, 130]);
    } finally {
      semantic.mockRestore();
      keyword.mockRestore();
    }
  });

  it('returns a deep relevance page through the HTTP route when meaning search is active', async () => {
    const { manager } = fixture({ count: 150, observationsOnly: true });
    await withSearchRoute(manager(), async url => {
      const query = new URLSearchParams({
        query: 'SemanticOnly', orderBy: 'relevance', type: 'observations', format: 'json', offset: '128', limit: '3',
      });
      const response = await fetch(`${url}?${query}`);
      expect(response.status).toBe(200);
      const result = await response.json() as { observations: Array<{ id: number }> };
      expect(result.observations.map(row => row.id)).toEqual([129, 130, 131]);
    });
  });

  it('streams a compact scope and keeps matches beyond its first allocation', () => {
    fixture({ count: 260, observationsOnly: true });
    const sqlite = new SessionSearch(store.db);
    const query = spyOn(store.db, 'query');
    try {
      const ids = sqlite.getVectorScopeIds('observation', { project: 'auth-service' });
      expect(ids).not.toBeInstanceOf(Set);
      expect(ids?.has(1)).toBe(true);
      expect(ids?.has(260)).toBe(true);
      expect(ids?.has(261)).toBe(false);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('ORDER BY o.id'));
    } finally {
      query.mockRestore();
    }
  });

  it('keeps reciprocal-rank fusion stable when a deeper page reaches semantic rank 101', async () => {
    const { manager, orchestrator } = fixture({ count: 101, observationsOnly: true });
    store.db.run("UPDATE observations SET title = 'Exactmatch' WHERE id IN (1, 101)");
    const args = { query: 'Exactmatch', project: 'auth-service', orderBy: 'relevance' };
    const pages = [{ offset: 0, limit: 2 }, { offset: 2, limit: 50 }];
    const expected = [1, 101, ...Array.from({ length: 50 }, (_, index) => index + 2)];
    const unified = await Promise.all(pages.map(page =>
      manager().search({ ...args, ...page, type: 'observations', format: 'json' })));
    const pipeline = await Promise.all(pages.map(page =>
      orchestrator.search({ ...args, ...page, searchType: 'observations' })));
    expect(unified.flatMap(page => page.observations.map((row: { id: number }) => row.id))).toEqual(expected);
    expect(pipeline.flatMap(page => page.results.observations.map(row => row.id))).toEqual(expected);
  });

  for (const orderBy of ['relevance', 'date_asc', 'date_desc'] as const) {
    for (const ties of [false, true]) {
      it(`pages the observation-only HTTP endpoint in ${orderBy}, timestamp ties=${ties}`, async () => {
        const ranking = [5, 1, 7, 3];
        const { manager } = fixture({ ranking, ties, observationsOnly: true });
        const ascending = ties ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
        const ordered = orderBy === 'relevance' ? fusedOrder('observations', ranking)
          : orderBy === 'date_asc' ? ascending : [...ascending].reverse();
        await withSearchRoute(manager(), async url => {
          for (const offset of [0, 2, 6, 8]) {
            const query = new URLSearchParams({ query: 'Authentication', project: 'auth-service', orderBy,
              limit: '2', offset: String(offset), type: 'bugfix,discovery' });
            const response = await fetch(`${url}/observations?${query}`);
            expect(response.status).toBe(200);
            const body = await response.json() as { content: Array<{ text: string }> };
            const ids = [...body.content[0].text.matchAll(/^\| #(\d+) \|/gm)].map(match => Number(match[1]));
            expect(ids).toEqual(ordered.slice(offset, offset + 2));
          }
        });
      });
    }
  }

  it('retains observation-only HTTP pages when semantic search is absent or fails', async () => {
    const { vectors, manager } = fixture();
    vectors.searchByMeaning = async () => { throw new MeaningSearchUnavailableError('Controlled vector outage'); };
    for (const vector of [null, vectors]) {
      await withSearchRoute(manager(vector), async url => {
        const query = new URLSearchParams({ query: 'Authentication', project: 'auth-service',
          orderBy: 'date_desc', type: 'bugfix', limit: '2', offset: '1' });
        const response = await fetch(`${url}/observations?${query}`);
        expect(response.status).toBe(200);
        const body = await response.json() as { content: Array<{ text: string }> };
        expect([...body.content[0].text.matchAll(/^\| #(\d+) \|/gm)].map(match => Number(match[1]))).toEqual([3, 5]);
      });
    }
  });

  it('applies observation-only row filters before slicing the semantic page', async () => {
    const ranking = [2, 5, 4, 1, 8, 7, 6, 3];
    const { manager } = fixture({ ranking, observationsOnly: true });
    // Each filter keeps the odd rows, so every filter expects the same page.
    const expected = fusedOrder('observations', ranking, { type: 'bugfix' }).slice(1, 3);
    await withSearchRoute(manager(), async url => {
      for (const filter of [{ type: 'bugfix' }, { concepts: 'problem-solution' }, { files: 'src/auth.ts' }]) {
        const query = new URLSearchParams({ query: 'Authentication', project: 'auth-service',
          limit: '2', offset: '1', ...filter });
        const response = await fetch(`${url}/observations?${query}`);
        expect(response.status).toBe(200);
        const body = await response.json() as { content: Array<{ text: string }> };
        expect([...body.content[0].text.matchAll(/^\| #(\d+) \|/gm)].map(match => Number(match[1]))).toEqual(expected);
      }
    });
  });

  it('retains the observation-only default limit and filter-only requests', async () => {
    const { vectors, manager } = fixture({ count: 30, observationsOnly: true });
    for (const textQuery of ['Authentication', '']) {
      await withSearchRoute(manager(textQuery ? vectors : null), async url => {
        const offset = textQuery ? 0 : 5;
        const query = new URLSearchParams({ query: textQuery, project: 'auth-service', orderBy: 'date_desc', offset: String(offset) });
        const response = await fetch(`${url}/observations?${query}`);
        expect(response.status).toBe(200);
        const body = await response.json() as { content: Array<{ text: string }> };
        expect([...body.content[0].text.matchAll(/^\| #(\d+) \|/gm)].map(match => Number(match[1])))
          .toEqual(Array.from({ length: 20 }, (_, index) => index + offset + 1));
      });
    }
  });

  for (const category of SEARCH_CATEGORIES) {
    it(`pages ${category} through SearchManager without repeating the first page`, async () => {
      const { manager } = fixture();
      const ordered = fusedOrder(category, [1, 2, 3, 4, 5, 6, 7, 8]);
      for (const offset of [0, 2, 6, 8]) {
        const result = await manager().search({ query: 'Authentication', type: category, project: 'auth-service', format: 'json', limit: 2, offset });
        expect(result[category].map((row: { id: number }) => row.id)).toEqual(ordered.slice(offset, offset + 2));
      }
    });

    it(`pages ${category} through the orchestrator after empty-category supplementation`, async () => {
      const { orchestrator } = fixture();
      for (const offset of [0, 2, 6, 8]) {
        const result = await orchestrator.search({ query: 'Authentication', searchType: category, project: 'auth-service', limit: 2, offset });
        expect(result.results[category].map(row => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].slice(offset, offset + 2));
      }
    });
  }

  for (const orderBy of ['date_asc', 'date_desc'] as const) {
    for (const category of ['sessions', 'prompts'] as const) {
      it(`pages semantic-only ${category} with tied timestamps in ${orderBy}`, async () => {
        const { vectors, manager, orchestrator } = fixture({ count: 4, ties: true });
        const ordered = orderBy === 'date_asc' ? [1, 2, 3, 4] : [4, 3, 2, 1];
        const args = { query: 'SemanticOnly', project: 'auth-service', orderBy, limit: 2 };
        for (const offset of [0, 2, 4]) {
          const expected = ordered.slice(offset, offset + 2);
          const unified = await manager().search({ ...args, type: category, format: 'json', offset });
          expect(unified[category].map((row: { id: number }) => row.id)).toEqual(expected);
          const pipeline = await orchestrator.search({ ...args, searchType: category, offset });
          expect(pipeline.results[category].map(row => row.id)).toEqual(expected);
          const direct = await orchestrator.searchVector({ ...args, searchType: category, offset });
          expect(direct.results[category].map(row => row.id)).toEqual(expected);
        }
      });
    }

    for (const ties of [false, true]) {
      it(`pages the deduplicated semantic/keyword union in ${orderBy}, timestamp ties=${ties}`, async () => {
        const { manager } = fixture({ ranking: [1, 3], ties });
        const ascending = ties ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
        const ordered = orderBy === 'date_asc' ? ascending : [...ascending].reverse();
        for (const offset of [0, 2, 6, 8]) {
          const result = await manager().search({ query: 'Authentication', project: 'auth-service', format: 'json', orderBy, limit: 2, offset });
          for (const category of SEARCH_CATEGORIES) expect(result[category].map((row: { id: number }) => row.id)).toEqual(ordered.slice(offset, offset + 2));
        }
      });
    }
  }

  for (const category of SEARCH_CATEGORIES) {
    it(`pages keyword-only ${category} through HTTP when limit is omitted`, async () => {
      const { manager } = fixture({ count: 30, ranking: [] });
      const keyword = await manager(null).search({ query: 'Authentication', project: 'auth-service', type: category, format: 'json', orderBy: 'relevance', limit: 30 });
      const ordered = keyword[category].map((row: { id: number }) => row.id);
      expect(ordered).toHaveLength(30);
      await withSearchRoute(manager(), async url => {
        for (const offset of [0, 20, 30]) {
          const query = new URLSearchParams({ query: 'Authentication', project: 'auth-service', type: category, format: 'json', orderBy: 'relevance', offset: String(offset) });
          const response = await fetch(`${url}?${query}`);
          expect(response.status).toBe(200);
          const result = await response.json() as Record<string, Array<{ id: number }>>;
          expect(result[category].map(row => row.id)).toEqual(ordered.slice(offset, offset + 20));
        }
      });
    });

    it(`pages keyword-filled categories beside semantic ${category} when limit is omitted`, async () => {
      const { vectors, manager } = fixture({ count: 30 });
      const originalSearch = vectors.searchByMeaning;
      vectors.searchByMeaning = async (...args) => (await originalSearch(...args))
        .filter(hit => hit.kind === SEARCH_CATEGORY_KIND[category]);
      const ordered = fusedOrder(category, Array.from({ length: 30 }, (_, index) => index + 1));
      const keyword = await manager(null).search({ query: 'Authentication', project: 'auth-service', format: 'json', orderBy: 'relevance', limit: 30 });
      for (const requested of SEARCH_CATEGORIES) expect(keyword[requested]).toHaveLength(30);
      for (const offset of [0, 20, 30]) {
        const result = await manager().search({ query: 'Authentication', project: 'auth-service', format: 'json', orderBy: 'relevance', offset });
        for (const requested of SEARCH_CATEGORIES) {
          // Omitted-limit semantic results keep their existing candidate budget,
          // now in fused order.
          const expected = requested === category ? ordered.slice(offset) : keyword[requested].map((row: { id: number }) => row.id).slice(offset, offset + 20);
          expect(result[requested].map((row: { id: number }) => row.id)).toEqual(expected);
        }
      }
    });
  }

  it('applies observation filters before the page boundary', async () => {
    const { manager, orchestrator } = fixture();
    const args = { query: 'Authentication', project: 'auth-service', obs_type: 'bugfix', concepts: 'problem-solution', files: 'src/auth.ts', limit: 2, offset: 2 };
    const unified = await manager().search({ ...args, type: 'observations', format: 'json' });
    expect(unified.observations.map((row: { id: number }) => row.id)).toEqual([5, 7]);
    const pipeline = await orchestrator.search({ ...args, searchType: 'observations' });
    expect(pipeline.results.observations.map(row => row.id)).toEqual([5, 7]);
  });

  it("continues relevance pages with keyword hits after the vector leg's candidates run out", async () => {
    const ranking = [5, 1, 7, 3];
    const { manager, orchestrator } = fixture({ ranking });
    const args = { query: 'Authentication', project: 'auth-service', limit: 2, offset: 2, orderBy: 'relevance' };
    const unified = await manager().search({ ...args, type: 'observations', format: 'json' });
    expect(unified.observations.map((row: { id: number }) => row.id)).toEqual(fusedOrder('observations', ranking).slice(2, 4));
    // Before #6539 a page past the vector leg's four candidates came back empty,
    // although the keyword index matched all eight rows.
    const pipeline = await orchestrator.search({ ...args, offset: 4 });
    const beyond = await manager().search({ ...args, offset: 4, format: 'json' });
    for (const category of SEARCH_CATEGORIES) {
      const expected = fusedOrder(category, ranking).slice(4, 6);
      expect(expected).toHaveLength(2);
      expect(pipeline.results[category].map(row => row.id)).toEqual(expected);
      expect(beyond[category].map((row: { id: number }) => row.id)).toEqual(expected);
    }
  });

  it('supports the standalone vector search and retains category supplementation', async () => {
    const { vectors, orchestrator } = fixture();
    const args = { query: 'Authentication', project: 'auth-service', limit: 2, offset: 2 };
    const direct = await orchestrator.searchVector(args);
    for (const category of SEARCH_CATEGORIES) expect(direct.results[category].map(row => row.id)).toEqual([3, 4]);
    vectors.searchByMeaning = fixedVectorSearch(rankedHits('observation', [1, 2, 3, 4])).searchByMeaning;
    const supplemented = await orchestrator.search(args);
    expect(supplemented.strategy).toBe('hybrid');
    for (const category of SEARCH_CATEGORIES) expect(supplemented.results[category].map(row => row.id)).toEqual([3, 4]);
  });

  it('retains SQLite-only and model-error pagination', async () => {
    const { vectors, manager } = fixture();
    const args = { query: 'Authentication', project: 'auth-service', format: 'json', limit: 2, offset: 2, orderBy: 'date_desc' };
    for (const category of SEARCH_CATEGORIES) {
      const result = await manager(null).search({ ...args, type: category });
      expect(result[category].map((row: { id: number }) => row.id)).toEqual([3, 4]);
    }
    vectors.searchByMeaning = async () => { throw new MeaningSearchUnavailableError('Controlled vector outage'); };
    const result = await manager().search(args);
    for (const category of SEARCH_CATEGORIES) expect(result[category].map((row: { id: number }) => row.id)).toEqual([3, 4]);
  });

  it('honors string limit/offset through the real HTTP search route', async () => {
    const { manager } = fixture();
    await withSearchRoute(manager(), async url => {
      for (const offset of [0, 2, 8]) {
        const query = new URLSearchParams({ query: 'Authentication', project: 'auth-service', type: 'observations', format: 'json', limit: '2', offset: String(offset) });
        const response = await fetch(`${url}?${query}`);
        expect(response.status).toBe(200);
        const result = await response.json() as { observations: Array<{ id: number }> };
        expect(result.observations.map(row => row.id)).toEqual(fusedOrder('observations', [1, 2, 3, 4, 5, 6, 7, 8]).slice(offset, offset + 2));
      }
    });
  });
});
