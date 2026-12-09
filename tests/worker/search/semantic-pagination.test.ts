import { afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { ChromaSearchStrategy } from '../../../src/services/worker/search/strategies/ChromaSearchStrategy.js';
import { SEARCH_CATEGORIES, type SearchCategory } from '../../../src/services/worker/search/types.js';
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
  const chroma = Object.create(ChromaSync.prototype) as ChromaSync;
  const categories = observationsOnly ? ['observation'] : ['observation', 'session_summary', 'user_prompt'];
  chroma.queryChroma = async () => ({
    ids: ranking.flatMap(id => categories.map(() => id)),
    distances: ranking.flatMap((_, index) => categories.map(() => index / 10)),
    metadatas: ranking.flatMap(id => categories.map(doc_type => ({
      sqlite_id: id, doc_type, project: 'auth-service', platform_source: 'claude',
      created_at_epoch: ties ? epoch : epoch - id * 1000,
    }))),
  });
  const sqlite = new SessionSearch(store.db);
  const manager = (vector: ChromaSync | null = chroma) => new SearchManager(sqlite, store, vector, new FormattingService(), new TimelineService());
  return { chroma, manager, orchestrator: new SearchOrchestrator(sqlite, store, chroma) };
}

// Relevance order fuses Chroma's ranking with the keyword (FTS5) ranking of the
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

describe('semantic memory pagination', () => {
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
    const { chroma, manager } = fixture();
    chroma.queryChroma = async () => { throw new Error('Controlled vector outage'); };
    for (const vector of [null, chroma]) {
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
    const { chroma, manager } = fixture({ count: 30, observationsOnly: true });
    for (const textQuery of ['Authentication', '']) {
      await withSearchRoute(manager(textQuery ? chroma : null), async url => {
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
        const { chroma, manager, orchestrator } = fixture({ count: 4, ties: true });
        const ordered = orderBy === 'date_asc' ? [1, 2, 3, 4] : [4, 3, 2, 1];
        const args = { query: 'SemanticOnly', project: 'auth-service', orderBy, limit: 2 };
        for (const offset of [0, 2, 4]) {
          const expected = ordered.slice(offset, offset + 2);
          const unified = await manager().search({ ...args, type: category, format: 'json', offset });
          expect(unified[category].map((row: { id: number }) => row.id)).toEqual(expected);
          const pipeline = await orchestrator.search({ ...args, searchType: category, offset });
          expect(pipeline.results[category].map(row => row.id)).toEqual(expected);
          const direct = await new ChromaSearchStrategy(chroma, store).search({ ...args, searchType: category, offset });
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
      const { chroma, manager } = fixture({ count: 30 });
      const queryChroma = chroma.queryChroma;
      const docType = { observations: 'observation', sessions: 'session_summary', prompts: 'user_prompt' }[category];
      chroma.queryChroma = async (...args) => {
        const result = await queryChroma(...args);
        const indexes = result.metadatas.flatMap((metadata, index) => metadata?.doc_type === docType ? [index] : []);
        return {
          ids: indexes.map(index => result.ids[index]),
          distances: indexes.map(index => result.distances[index]),
          metadatas: indexes.map(index => result.metadatas[index]),
        };
      };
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

  it("continues relevance pages with keyword hits after Chroma's candidates run out", async () => {
    const ranking = [5, 1, 7, 3];
    const { manager, orchestrator } = fixture({ ranking });
    const args = { query: 'Authentication', project: 'auth-service', limit: 2, offset: 2, orderBy: 'relevance' };
    const unified = await manager().search({ ...args, type: 'observations', format: 'json' });
    expect(unified.observations.map((row: { id: number }) => row.id)).toEqual(fusedOrder('observations', ranking).slice(2, 4));
    // Before #6539 a page past Chroma's four candidates came back empty,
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

  it('supports the standalone Chroma strategy and retains category supplementation', async () => {
    const { chroma, orchestrator } = fixture();
    const args = { query: 'Authentication', project: 'auth-service', limit: 2, offset: 2 };
    const direct = await new ChromaSearchStrategy(chroma, store).search(args);
    for (const category of SEARCH_CATEGORIES) expect(direct.results[category].map(row => row.id)).toEqual([3, 4]);
    chroma.queryChroma = async () => ({ ids: [1, 2, 3, 4], distances: [0.1, 0.2, 0.3, 0.4], metadatas: [1, 2, 3, 4].map(id => ({
      sqlite_id: id, doc_type: 'observation', created_at_epoch: Date.now(),
    })) });
    const supplemented = await orchestrator.search(args);
    expect(supplemented.strategy).toBe('hybrid');
    for (const category of SEARCH_CATEGORIES) expect(supplemented.results[category].map(row => row.id)).toEqual([3, 4]);
  });

  it('retains SQLite-only and Chroma-error pagination', async () => {
    const { chroma, manager } = fixture();
    const args = { query: 'Authentication', project: 'auth-service', format: 'json', limit: 2, offset: 2, orderBy: 'date_desc' };
    for (const category of SEARCH_CATEGORIES) {
      const result = await manager(null).search({ ...args, type: category });
      expect(result[category].map((row: { id: number }) => row.id)).toEqual([3, 4]);
    }
    chroma.queryChroma = async () => { throw new Error('Controlled vector outage'); };
    const result = await manager().search(args);
    for (const category of SEARCH_CATEGORIES) expect(result[category].map((row: { id: number }) => row.id)).toEqual([3, 4]);
  });

  // The MCP search tool and DSH mem_search read the text index, which merges
  // every requested kind into one list. Its offset counts rows of that list:
  // consecutive pages must walk it without skipping or repeating a row.
  for (const vector of ['disabled', 'enabled'] as const) {
    for (const orderBy of ['date_desc', 'date_asc', undefined] as const) {
      for (const textQuery of vector === 'disabled' ? ['Authentication', ''] : ['']) {
        it(`pages the mixed-kind text index without skipping rows (${vector}, ${orderBy ?? 'default order'}, ${textQuery ? 'query' : 'filter only'})`, async () => {
          const { chroma, manager } = fixture();
          let vectorCalls = 0;
          chroma.queryChroma = async () => {
            vectorCalls++;
            throw new Error('Controlled vector outage');
          };
          const kinds = (n: number) => [`${n}`, `S${n}`, `P${n}`];
          const newestFirst = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(kinds);
          const expected = orderBy === 'date_desc' ? newestFirst
            : orderBy === 'date_asc' ? [8, 7, 6, 5, 4, 3, 2, 1].flatMap(kinds)
              : undefined;
          await withSearchRoute(manager(vector === 'enabled' ? chroma : null), async url => {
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
      expect(page).toBe('No results found matching "Authentication"');
    });
  });

  it('counts only the rows displayed on a partial mixed-kind keyword page', async () => {
    const { manager } = fixture();
    await withSearchRoute(manager(null), async url => {
      const page = await fetchTextPage(url, { query: 'Authentication', orderBy: 'date_desc', limit: '5', offset: '20' });
      expect(page.split('\n')[0]).toBe('Found 4 result(s) matching "Authentication" (1 obs, 1 sessions, 2 prompts)');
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

  for (const vector of ['flapping', 'zero vectors'] as const) {
    it(`preserves per-kind text pages with Chroma enabled (${vector})`, async () => {
      const { chroma, manager } = fixture({ count: 24 });
      const queryChroma = chroma.queryChroma;
      let calls = 0;
      chroma.queryChroma = async (...args) => {
        calls++;
        if (vector === 'zero vectors') return { ids: [], distances: [], metadatas: [] };
        if (calls > 2) throw new Error('Controlled vector outage');
        return queryChroma(...args);
      };
      const searchManager = manager();
      const pages = [];
      const expected = [];
      for (const offset of [0, 5, 10, 15, 20]) {
        const telemetry: SearchTelemetryEnvelope = {};
        const page = await searchManager.search({ query: 'Authentication', project: 'auth-service', orderBy: 'date_desc', limit: 5, offset }, telemetry);
        const text = page.content[0].text;
        pages.push({ offset, ids: textRowIds(text), header: text.split('\n')[0], count: telemetry.result_count, fallback: telemetry.fallback_reason });
        const id = offset + 1;
        const count = Math.min(5, 24 - offset);
        expected.push({
          offset,
          ids: [`${id}`, `S${id}`, `P${id}`, `${id + 1}`, `S${id + 1}`],
          header: `Found ${count * 3} result(s) matching "Authentication" (${count} obs, ${count} sessions, ${count} prompts)`,
          count: count * 3,
          fallback: vector === 'zero vectors' ? 'chroma_zero_results' : offset >= 10 ? 'chroma_error' : 'none',
        });
      }
      expect(pages).toEqual(expected);
      expect(calls).toBe(5);
    });
  }

  it('preserves the omitted-limit Chroma window and fused text pages', async () => {
    const ranking = Array.from({ length: 80 }, (_, index) => 80 - index);
    const { chroma, manager } = fixture({ count: 80, ranking });
    const queryChroma = chroma.queryChroma;
    const windows: number[] = [];
    chroma.queryChroma = async (...args) => {
      const [, limit, , progress] = args;
      windows.push(limit);
      const result = await queryChroma(...args);
      if (progress) progress.exhausted = limit >= result.ids.length;
      return { ids: result.ids.slice(0, limit), distances: result.distances.slice(0, limit), metadatas: result.metadatas.slice(0, limit) };
    };
    await withSearchRoute(manager(), async url => {
      const params = { query: 'Authentication', orderBy: 'relevance' };
      const first = textRowIds(await fetchTextPage(url, { ...params, offset: '0' }));
      expect({ ids: first, windows }).toEqual({
        ids: '80 78 76 74 72 70 68 66 64 62 2 60 4 58 6 8 56 10 54 79'.split(' '),
        windows: [100, 200, 400],
      });
      windows.length = 0;
      const second = textRowIds(await fetchTextPage(url, { ...params, offset: '20' }));
      // Observation #12 needs a vote from below the 200-candidate prefix.
      expect({ ids: second, windows }).toEqual({
        ids: '12 52 14 50 16 48 18 46 20 44 22 42 24 40 26 38 28 36 77 75'.split(' '),
        windows: [100, 200, 400],
      });
    });
  });

  it('preserves the non-overlapping main pages when a semantic-only date search widens', async () => {
    const { chroma, manager } = fixture({ count: 39 });
    // Sort the first prefix's summaries ahead of its observations and prompts.
    for (const table of ['observations', 'user_prompts']) {
      store.db.run(`UPDATE ${table} SET created_at_epoch = created_at_epoch - 60000,
        created_at = strftime('%Y-%m-%dT%H:%M:%fZ', (created_at_epoch - 60000) / 1000.0, 'unixepoch') WHERE id >= 20`);
    }
    // The first 100 candidates hydrate 20 rows per kind; the other 40 IDs
    // are stale. The wider prefix adds 19 observations newer than the summaries.
    // Re-slicing that merged prefix would repeat 19 first-page summaries.
    const candidates = [
      ...Array.from({ length: 20 }, (_, index) => ['observation', 'session_summary', 'user_prompt']
        .map(doc_type => ({ sqlite_id: index + 20, doc_type }))).flat(),
      ...Array.from({ length: 40 }, (_, index) => ({ sqlite_id: index + 100, doc_type: 'observation' })),
      ...Array.from({ length: 19 }, (_, index) => ({ sqlite_id: index + 1, doc_type: 'observation' })),
    ];
    const windows: number[] = [];
    chroma.queryChroma = async (_query, limit, _where, progress) => {
      windows.push(limit);
      if (progress) progress.exhausted = limit >= candidates.length;
      const metadatas = candidates.slice(0, limit);
      return { ids: metadatas.map(row => row.sqlite_id), distances: metadatas.map(() => 0.1), metadatas };
    };
    await withSearchRoute(manager(), async url => {
      const params = { query: 'SemanticOnly', orderBy: 'date_desc', limit: '20' };
      const first = textRowIds(await fetchTextPage(url, { ...params, offset: '0' }));
      const second = textRowIds(await fetchTextPage(url, { ...params, offset: '20' }));
      expect(first).toEqual(Array.from({ length: 20 }, (_, index) => `S${index + 20}`));
      expect(second.filter(id => first.includes(id))).toHaveLength(0);
      expect(second).toEqual(Array.from({ length: 19 }, (_, index) => String(index + 21)));
      expect(windows).toEqual([100, 100, 200]);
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
