import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { fixedVectorSearch, insertTestVectors, rankedHits, sqliteVectorSearch } from '../../helpers/vector-search.js';
import { DOC_KINDS } from '../../../src/services/vector/doc-kind.js';
import { MeaningSearchUnavailableError } from '../../../src/services/worker/search/errors.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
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
  // Yesterday noon, local time: results are grouped by day, so rows must not straddle midnight.
  const epoch = new Date().setHours(-12, 0, 0, 0);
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

function textRowIds(text: string): string[] {
  return [...text.matchAll(/^\| #([SP]?\d+) \|/gm)].map(match => match[1]);
}

async function fetchTextPage(url: string, params: Record<string, string>): Promise<string> {
  const response = await fetch(`${url}?${new URLSearchParams({ project: 'auth-service', ...params })}`);
  expect(response.status).toBe(200);
  return (await response.json() as { content: Array<{ text: string }> }).content[0].text;
}

function mixedIds(id: number) {
  return [String(id), `S${id}`, `P${id}`];
}

async function checkDatePages(
  url: string, query: string, orderBy: string, sizes: number[], wholeLimit: number, expected: string[],
  type?: SearchCategory,
) {
  const page = (offset: number, size: number) => fetchTextPage(url, {
    query, orderBy, ...(type && { type }), offset: String(offset), limit: String(size),
  });
  const pages: string[] = [];
  const walked: string[] = [];
  const limit = sizes[0];
  for (const size of sizes) {
    const text = await page(pages.length * limit, limit);
    const ids = textRowIds(text);
    expect(ids).toHaveLength(size);
    walked.push(...ids);
    pages.push(text);
  }
  expect(walked).toEqual(expected);
  const whole = await page(0, wholeLimit);
  expect(textRowIds(whole)).toEqual(walked);
  return [...pages, whole];
}

describe('semantic memory pagination', () => {
  it('selects date_desc candidates using the query embedding before sorting by date', async () => {
    const { manager } = fixture({ count: 256, observationsOnly: true });
    for (let id = 1; id <= 256; id++) {
      const embedding = id <= 100 ? Float32Array.of(1, 0)
        : id >= 129 && id <= 228 ? Float32Array.of(0, 1) : Float32Array.of(-1, -1);
      insertTestVectors(store.db, 'observation', id, embedding);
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

  for (const orderBy of ['date_desc', 'relevance'] as const) {
    it(`walks ${orderBy} pages that share a candidate pool without repeating or skipping a row`, async () => {
      const dateOrder = Array.from({ length: 144 }, (_, index) => index + 1);
      // Row 1 is newest but ranks last, so a date page needs the pool that holds it.
      const ranking = [...dateOrder.slice(1), 1];
      const { manager, orchestrator } = fixture({ count: dateOrder.length, ranking, observationsOnly: true });
      const search = manager();
      const args = { query: 'SemanticOnly', project: 'auth-service', orderBy, limit: 16 };
      const expected = orderBy === 'date_desc' ? dateOrder : ranking;
      const fromManager: number[] = [];
      const fromOrchestrator: number[] = [];
      // A date page past the 100th row doubles the pool, which then holds every row.
      const start = orderBy === 'date_desc' ? 112 : 0;
      for (let offset = start; offset < expected.length; offset += args.limit) {
        const unified = await search.search({ ...args, type: 'observations', format: 'json', offset });
        const pipeline = await orchestrator.search({ ...args, searchType: 'observations', offset });
        fromManager.push(...unified.observations.map((row: { id: number }) => row.id));
        fromOrchestrator.push(...pipeline.results.observations.map(row => row.id));
      }
      expect(fromManager).toEqual(expected.slice(start));
      expect(fromOrchestrator).toEqual(expected.slice(start));
    });
  }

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

  it('rechecks a same-prompt summary moved to another branch during vector search', async () => {
    const { vectors, orchestrator } = fixture({ count: 3 });
    const hidden = 'b'.repeat(40);
    const branchScope = { repoRoot: '/repo', branch: 'main', headSha: 'a'.repeat(40), hiddenCommitShas: [hidden] };
    const move = (prompt: number) => store.storeObservations('memory', 'auth-service', [], {
      request: 'Feature follow-up', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, prompt, 0, undefined, undefined, { summaryGitHead: { branch: 'feature', commitSha: hidden } });
    // The scope already excludes this commit. A later stop moves another
    // summary onto it without changing the id that the vector index ranked.
    move(3);
    const search = vectors.searchByMeaning;
    vectors.searchByMeaning = async (...args) => {
      const hits = await search(...args);
      expect(hits.map(hit => hit.id)).toEqual([1, 2]);
      expect(move(1).summaryId).toBe(1);
      return hits;
    };
    const options = { query: 'Authentication', searchType: 'sessions' as const, orderBy: 'relevance' as const };
    const scoped = await orchestrator.searchVector({ ...options, branchScope });
    expect(scoped.results.sessions.map(row => row.id)).toEqual([2]);
    vectors.searchByMeaning = search;
    const unscoped = await orchestrator.searchVector(options);
    expect(unscoped.results.sessions.map(row => row.id)).toEqual([1, 2, 3]);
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
    const args = { query: 'SemanticOnly', project: 'auth-service', orderBy: 'date_desc', offset: 130, limit: 3 };
    const page = await manager().search({ ...args, type: 'observations', format: 'json' });
    const pipeline = await orchestrator.search({ ...args, searchType: 'observations' });
    expect(page.observations.map((row: { id: number }) => row.id)).toEqual([131, 132, 133]);
    expect(pipeline.results.observations.map(row => row.id)).toEqual([131, 132, 133]);
  });

  it('asks each relevance leg for its 100 voting rows, or as far as the page reaches', async () => {
    const { vectors, orchestrator } = fixture({ count: 150, observationsOnly: true });
    const semantic = spyOn(vectors, 'searchByMeaning');
    const keyword = spyOn(SessionSearch.prototype, 'searchObservationsWithMatch');
    try {
      const args = { query: 'Authentication', project: 'auth-service', searchType: 'observations', orderBy: 'relevance' };
      expect((await orchestrator.search({ ...args, limit: 20 })).results.observations).toHaveLength(20);
      expect((await orchestrator.search({ ...args, offset: 125, limit: 5 })).results.observations).toHaveLength(5);
      expect(semantic.mock.calls.map(call => call[2])).toEqual([100, 130]);
      expect(keyword.mock.calls.map(call => call[1]?.limit)).toEqual([100, 130]);
    } finally {
      semantic.mockRestore();
      keyword.mockRestore();
    }
  });

  it('exports every row a query with a 999999 limit matches', async () => {
    const { manager, vectors } = fixture({ count: 160, observationsOnly: true });
    const semantic = spyOn(vectors, 'searchByMeaning');
    await withSearchRoute(manager(), async url => {
      const query = new URLSearchParams({
        query: 'SemanticOnly', format: 'export', limit: '999999', dateStart: '1970-01-01T00:00:00.000Z',
      });
      const response = await fetch(`${url}?${query}`);
      expect(response.status).toBe(200);
      const result = await response.json() as { observations: Array<{ id: number }>; totalResults: number };
      expect(result.observations.map(row => row.id)).toEqual(Array.from({ length: 160 }, (_, i) => i + 1));
      expect(result.totalResults).toBe(160);
      expect(semantic.mock.calls[0][2]).toBeGreaterThanOrEqual(999999);
    });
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

  it('reads a compact scope in slices and keeps matches beyond its first allocation', async () => {
    fixture({ count: 260, observationsOnly: true });
    store.db.run('UPDATE observations SET id = 20000 WHERE id = 260');
    const sqlite = new SessionSearch(store.db);
    const query = spyOn(store.db, 'query');
    try {
      const ids = await sqlite.getVectorScopeIds('observation', { project: 'auth-service' });
      expect(ids).not.toBeInstanceOf(Set);
      expect(ids?.has(1)).toBe(true);
      expect(ids?.has(259)).toBe(true);
      expect(ids?.has(20_000)).toBe(true);
      expect(ids?.has(261)).toBe(false);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('AND o.id > ? AND o.id <= ? ORDER BY o.id'));
    } finally {
      query.mockRestore();
    }
  });

  it('keeps reciprocal-rank fusion stable when a deeper page reaches semantic rank 101', async () => {
    const { manager, orchestrator } = fixture({ count: 101, observationsOnly: true });
    store.db.run("UPDATE observations SET title = 'Exactmatch' WHERE id IN (1, 101)");
    const args = { query: 'Exactmatch', project: 'auth-service', orderBy: 'relevance' };
    const pages = [{ offset: 0, limit: 2 }, { offset: 2, limit: 50 }];
    // Row 101 has a keyword vote only: the first 100 ranks of each leg vote, whatever the page.
    const expected = [1, 2, 101, ...Array.from({ length: 49 }, (_, index) => index + 3)];
    const unified = await Promise.all(pages.map(page =>
      manager().search({ ...args, ...page, type: 'observations', format: 'json' })));
    const pipeline = await Promise.all(pages.map(page =>
      orchestrator.search({ ...args, ...page, searchType: 'observations' })));
    expect(unified.flatMap(page => page.observations.map((row: { id: number }) => row.id))).toEqual(expected);
    expect(pipeline.flatMap(page => page.results.observations.map(row => row.id))).toEqual(expected);
  });

  for (const type of ['observations', 'all'] as const) {
    it(`returns the 100 nearest rows of each requested kind for ${type} when limit is omitted`, async () => {
      const { manager } = fixture({ count: 200 });
      const result = await manager().search({ query: 'SemanticOnly', project: 'auth-service', type, format: 'json' });
      const nearest = Array.from({ length: 100 }, (_, index) => index + 1);
      for (const category of SEARCH_CATEGORIES) {
        expect(result[category].map((row: { id: number }) => row.id))
          .toEqual(type === 'all' || category === type ? nearest : []);
      }
    });
  }

  it('returns only the requested deep rows when limit is omitted', async () => {
    const { manager } = fixture({ count: 2025, observationsOnly: true });
    store.db.run("UPDATE observations SET title = 'Authentication', concepts = '[]', files_read = '[]'");
    const args = { type: 'observations', project: 'auth-service', format: 'json', offset: 2000 };
    const ids = Array.from({ length: 20 }, (_, i) => 2001 + i);
    // The keyword leg can reach this offset by itself. A semantic-only result
    // needs the vector leg to read that far.
    for (const query of ['Authentication', 'SemanticOnly']) {
      const result = await manager().search({ ...args, query });
      expect(result.observations.map((row: { id: number }) => row.id)).toEqual(ids);
    }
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

  // The MCP search tool and DSH mem_search read the text index, which merges
  // every requested kind into one list. Its offset counts rows of that list:
  // consecutive pages must walk it without skipping or repeating a row.
  for (const vector of ['disabled', 'enabled'] as const) {
    for (const orderBy of ['date_desc', 'date_asc', undefined] as const) {
      for (const textQuery of vector === 'disabled' && !orderBy ? ['Authentication', ''] : ['']) {
        it(`pages the mixed-kind text index without skipping rows (${vector}, ${orderBy ?? 'default order'}, ${textQuery ? 'query' : 'filter only'})`, async () => {
          const { vectors, manager } = fixture();
          let vectorCalls = 0;
          vectors.searchByMeaning = async () => {
            vectorCalls++;
            throw new MeaningSearchUnavailableError('Controlled vector outage');
          };
          const newestFirst = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(mixedIds);
          const expected = orderBy === 'date_desc' ? newestFirst
            : orderBy === 'date_asc' ? [8, 7, 6, 5, 4, 3, 2, 1].flatMap(mixedIds)
              : undefined;
          await withSearchRoute(manager(vector === 'enabled' ? vectors : null), async url => {
            const page = async (offset: number, limit: number) => textRowIds(await fetchTextPage(url, {
              query: textQuery, limit: String(limit), offset: String(offset), ...(orderBy ? { orderBy } : {}),
            }));
            // One page holding every row is the list the smaller pages must walk.
            const whole = await page(0, 24);
            expect(whole).toHaveLength(24);
            if (expected) expect(whole).toEqual(expected);
            const walked: string[] = [];
            for (const offset of [0, 5, 10, 15, 20, 25]) walked.push(...await page(offset, 5));
            // Relevance order shows a day's rows grouped by file within each
            // page, so only date orders keep one display order across pages.
            if (expected) expect(walked).toEqual(whole);
            else expect([...walked].sort()).toEqual([...whole].sort());
          });
          expect(vectorCalls).toBe(0);
        });
      }
    }
  }

  it('reports no matches on an exhausted mixed-kind keyword page', async () => {
    const { manager } = fixture();
    await withSearchRoute(manager(null), async url => {
      const page = await fetchTextPage(url, { query: 'Authentication', orderBy: 'date_desc', limit: '5', offset: '25' });
      expect(page).toBe('Search by meaning is off.\nNo results found matching "Authentication"');
    });
  });

  it('counts only the rows displayed on a partial mixed-kind keyword page', async () => {
    const { manager } = fixture();
    await withSearchRoute(manager(null), async url => {
      const page = await fetchTextPage(url, { query: 'Authentication', orderBy: 'date_desc', limit: '5', offset: '20' });
      expect(page.split('\n')[1]).toBe('Found 4 result(s) matching "Authentication" (1 obs, 1 sessions, 2 prompts)');
      expect(textRowIds(page)).toEqual(['P7', '8', 'S8', 'P8']);
    });
  });

  it('uses the same default page size for page two of a filter-only mixed-kind search', async () => {
    const { manager } = fixture();
    await withSearchRoute(manager(), async url => {
      const params = { orderBy: 'date_desc' };
      const first = textRowIds(await fetchTextPage(url, params));
      expect(first).toHaveLength(20);
      expect(first.at(-1)).toBe('S7');
      const second = textRowIds(await fetchTextPage(url, { ...params, offset: '20' }));
      expect(second).toEqual(['P7', '8', 'S8', 'P8']);
    });
  });

  for (const query of ['', 'Authentication']) {
    it(`counts displayed rows on merged pages but preserves the first-page count (${query || 'filter only'})`, async () => {
      const { manager } = fixture();
      const searchManager = manager(null);
      const cases = [
        [0, 15, `Found 15 result(s) matching "${query}" (5 obs, 5 sessions, 5 prompts)`, ['1', 'S1', 'P1', '2', 'S2']],
        [20, 4, `Found 4 result(s) matching "${query}" (1 obs, 1 sessions, 2 prompts)`, ['P7', '8', 'S8', 'P8']],
        [25, 0, `No results found matching "${query}"`, []],
      ] as const;
      const pages = [];
      for (const [offset] of cases) {
        const telemetry: SearchTelemetryEnvelope = {};
        const page = await searchManager.search({ query, project: 'auth-service', orderBy: 'date_desc', limit: 5, offset }, telemetry);
        const text = page.content[0].text;
        pages.push({ offset, resultCount: telemetry.result_count, header: text.split('\n')[0], ids: textRowIds(text) });
      }
      expect(pages).toEqual(cases.map(([offset, resultCount, header, ids]) => ({ offset, resultCount, header, ids })));
    });
  }

  it('pages the default text search across kinds past the relevance voting window', async () => {
    const count = 104;
    const { manager } = fixture({ count });
    for (const kind of DOC_KINDS) {
      for (let id = 1; id <= count; id++) insertTestVectors(store.db, kind, id, Float32Array.of(1, 0));
    }
    await withSearchRoute(manager(sqliteVectorSearch(store.db)), async url => {
      const ids: string[] = [];
      for (let offset = 0; offset < 3 * count; offset += 20) {
        const page = await fetchTextPage(url, { query: 'Authentication', offset: String(offset) });
        const pageIds = textRowIds(page);
        expect(pageIds).toHaveLength(Math.min(20, 3 * count - offset));
        ids.push(...pageIds);
      }
      // Formatting groups each page by day and file, so compare membership with multiplicity.
      const expected = Array.from({ length: count }, (_, i) => [String(i + 1), `S${i + 1}`, `P${i + 1}`]).flat();
      expect(ids.sort()).toEqual(expected.sort());
    });
  });

  for (const mode of ['ranked', 'empty', 'unavailable'] as const) {
    it(`applies the text offset once across kinds in relevance order (${mode})`, async () => {
      const { manager, vectors } = fixture();
      if (mode === 'empty') vectors.searchByMeaning = async () => [];
      if (mode === 'unavailable') vectors.searchByMeaning = async () => {
        throw new MeaningSearchUnavailableError('Controlled vector outage');
      };
      const search = manager();
      const args = { query: 'Authentication', project: 'auth-service', orderBy: 'relevance', limit: 5 };
      const telemetry: SearchTelemetryEnvelope = {};
      const page = await search.search({ ...args, offset: 20 }, telemetry);
      expect(page.content[0].text).toContain('Found 4 result(s) matching "Authentication" (0 obs, 0 sessions, 4 prompts)');
      expect(textRowIds(page.content[0].text)).toHaveLength(4);
      expect(telemetry.result_count).toBe(4);
      expect(telemetry.fallback_reason).toBe(mode === 'empty' ? 'vector_zero_results' : mode === 'unavailable' ? 'vector_unavailable' : 'none');
      const exhausted = await search.search({ ...args, offset: 25 }, telemetry);
      expect(exhausted.content[0].text).toContain('No results found');
      expect(telemetry.result_count).toBe(0);
    });
  }

  for (const orderBy of ['date_desc', 'date_asc']) {
    for (const mode of ['ranked', 'empty', 'unavailable', 'disabled']) {
      it(`walks mixed ${orderBy} text pages through the empty page (${mode})`, async () => {
        const { vectors, manager } = fixture({ count: 8 });
        if (mode === 'empty') vectors.searchByMeaning = async () => [];
        if (mode === 'unavailable') vectors.searchByMeaning = async () => {
          throw new MeaningSearchUnavailableError('Controlled vector outage');
        };
        const ids = orderBy === 'date_desc' ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
        await withSearchRoute(manager(mode === 'disabled' ? null : vectors), async url => {
          const pages = await checkDatePages(url, 'Authentication', orderBy, [5, 5, 5, 5, 4, 0], 24, ids.flatMap(mixedIds));
          for (const text of pages) expect(text).not.toContain('100 matches per kind');
        });
      });
    }

    for (const query of ['Unrelated', 'Authentication']) {
      it(`walks mixed and single-kind ${orderBy} text pages past 100 matches per kind (${query})`, async () => {
        const { manager } = fixture({ count: 120 });
        const ranking = Array.from({ length: 120 }, (_, index) => orderBy === 'date_desc' ? 120 - index : index + 1);
        const vectors = fixedVectorSearch(DOC_KINDS.flatMap(kind => rankedHits(kind, ranking, index => index / 1000)));
        const semanticOnly = query === 'Unrelated';
        const dateOrder = Array.from({ length: 120 }, (_, index) => orderBy === 'date_desc' ? index + 1 : 120 - index);
        const ids = semanticOnly ? dateOrder.slice(20) : dateOrder;
        const sizes = [...Array(semanticOnly ? 15 : 18).fill(20), 0];
        await withSearchRoute(manager(vectors), async url => {
          const pages = await checkDatePages(url, query, orderBy, sizes, 360, ids.flatMap(mixedIds));
          for (const text of pages) {
            expect(text).toContain('100 matches per kind');
            expect(text).toContain('Keyword matches');
            expect(text).toContain('narrower date range');
            expect(text).toContain('relevance');
          }

          const singleSizes = [...Array(ids.length / 20).fill(20), 0];
          for (const [type, prefix] of [['observations', ''], ['sessions', 'S'], ['prompts', 'P']] as const) {
            const single = await checkDatePages(url, query, orderBy, singleSizes, 120, ids.map(id => prefix + id), type);
            for (const text of single) expect(text).toContain('100 matches per kind');
          }
        });
      });
    }
  }

  it('checks each kind for 100 matches by meaning before adding keywords', async () => {
    const { manager } = fixture({ count: 120 });
    const cases = [
      { observation: 0, summary: 0, prompt: 0, warn: false },
      { observation: 99, summary: 99, prompt: 99, warn: false },
      { observation: 100, summary: 0, prompt: 0, warn: true },
      { observation: 0, summary: 100, prompt: 0, warn: true },
      { observation: 0, summary: 0, prompt: 100, warn: true },
    ];
    for (const counts of cases) {
      const vectors = fixedVectorSearch(DOC_KINDS.flatMap(kind => {
        const ids = Array.from({ length: counts[kind] }, (_, index) => index + 1);
        return rankedHits(kind, ids, index => index / 1000);
      }));
      await withSearchRoute(manager(vectors), async url => {
        const text = await fetchTextPage(url, { query: 'Authentication', orderBy: 'date_desc', limit: '360' });
        expect(textRowIds(text)).toHaveLength(360);
        expect(text.includes('100 matches per kind')).toBe(counts.warn);
      });
    }
  });

  it('does not report keyword fallback for full windows while indexing a deep date page', async () => {
    const { manager, vectors } = fixture({ count: 120 });
    vectors.status = () => ({ state: 'loading', model: null, indexed: 360, total: 361 });
    const telemetry: SearchTelemetryEnvelope = {};
    const page = await manager().search({
      query: 'Authentication', project: 'auth-service', orderBy: 'date_desc', offset: 100, limit: 20,
    }, telemetry);
    expect(textRowIds(page.content[0].text)).toHaveLength(20);
    expect(telemetry.fallback_reason).toBe('none');
  });

  for (const vector of ['flapping', 'zero vectors'] as const) {
    it(`keeps the merged text offset and counts through keyword fallback (${vector})`, async () => {
      const { vectors, manager } = fixture({ count: 8 });
      const searchByMeaning = vectors.searchByMeaning;
      let calls = 0;
      vectors.searchByMeaning = async (...args) => {
        calls++;
        if (vector === 'zero vectors') return [];
        if (calls > 2) throw new MeaningSearchUnavailableError('Controlled vector outage');
        return searchByMeaning(...args);
      };
      const searchManager = manager();
      const ids = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(mixedIds);
      for (const offset of [0, 5, 10, 15, 20, 25]) {
        const telemetry: SearchTelemetryEnvelope = {};
        const page = await searchManager.search({ query: 'Authentication', project: 'auth-service', orderBy: 'date_desc', limit: 5, offset }, telemetry);
        const text = page.content[0].text;
        const expected = ids.slice(offset, offset + 5);
        const counted = offset === 0 ? ids.slice(0, 15) : expected;
        const observations = counted.filter(id => /^\d/.test(id)).length;
        const sessions = counted.filter(id => id.startsWith('S')).length;
        const prompts = counted.filter(id => id.startsWith('P')).length;
        expect(textRowIds(text)).toEqual(expected);
        expect(text.split('\n')[0]).toBe(counted.length
          ? `Found ${counted.length} result(s) matching "Authentication" (${observations} obs, ${sessions} sessions, ${prompts} prompts)`
          : 'No results found matching "Authentication"');
        expect(telemetry.result_count).toBe(counted.length);
        expect(telemetry.fallback_reason).toBe(vector === 'zero vectors' ? 'vector_zero_results' : offset >= 10 ? 'vector_unavailable' : 'none');
      }
      expect(calls).toBe(6);
    });
  }

  it('pages the fused text index when limit is omitted', async () => {
    const ranking = Array.from({ length: 80 }, (_, index) => 80 - index);
    const { manager } = fixture({ count: 80, ranking });
    await withSearchRoute(manager(), async url => {
      const params = { query: 'Authentication', orderBy: 'relevance' };
      const first = textRowIds(await fetchTextPage(url, { ...params, offset: '0' }));
      const second = textRowIds(await fetchTextPage(url, { ...params, offset: '20' }));
      // Odd IDs read src/auth.ts; their file heading must not demote them behind even IDs.
      const expected = fusedOrder('observations', ranking).map(String);
      expect(first).toEqual(expected.slice(0, 20));
      expect(second).toEqual(expected.slice(20, 40));
    });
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
