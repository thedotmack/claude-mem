import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import type { SearchCategory, SearchResults } from '../../../src/services/worker/search/types.js';

const QUERY = 'needleword';
const PROJECT = 'relevance-pages';
let store: SessionStore;
afterEach(() => store?.close());

function fixture(category: SearchCategory, count = 200) {
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', PROJECT, 'search work');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  const firstEpoch = Date.now() - 1_000_000;
  for (let index = 0; index < count; index++) {
    const epoch = firstEpoch + index;
    if (category === 'observations') {
      store.storeObservation('memory', PROJECT, {
        type: 'discovery', title: `Ranking entry ${index}`, subtitle: null,
        narrative: `${QUERY} record ${index}`, facts: [], concepts: [], files_read: [], files_modified: [],
      }, index + 1, 0, epoch, undefined, { skipTitleDedup: true });
    } else if (category === 'sessions') {
      store.storeSummary('memory', PROJECT, {
        request: `${QUERY} record ${index}`, investigated: null, learned: null,
        completed: null, next_steps: null, notes: null,
      }, index + 1, 0, epoch);
    } else {
      store.db.prepare(`INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?)`).run(sessionId, 'content', index + 1, `${QUERY} record ${index}`,
        new Date(epoch).toISOString(), epoch);
    }
  }
  const sqlite = new SessionSearch(store.db);
  const keywordOptions = { project: PROJECT, limit: count, orderBy: 'relevance' as const };
  const keyword = category === 'observations' ? sqlite.searchObservations(QUERY, keywordOptions)
    : category === 'sessions' ? sqlite.searchSessions(QUERY, keywordOptions)
      : sqlite.searchUserPrompts(QUERY, keywordOptions);
  const keywordIds = keyword.map(row => row.id);
  const semanticIds = [...keywordIds].reverse();
  const docType = category === 'observations' ? 'observation' : category === 'sessions' ? 'session_summary' : 'user_prompt';
  // Only the vector ranking is controlled. SQLite performs the keyword ranking,
  // scope filtering, hydration and final page selection against unchanged rows.
  const chroma = {
    async queryChroma(_query: string, limit: number) {
      const ids = semanticIds.slice(0, limit);
      return { ids, distances: ids.map(() => 0.2), metadatas: ids.map(id => ({
        sqlite_id: id, doc_type: docType, project: PROJECT, platform_source: 'claude',
      })) };
    },
  };
  const manager = new SearchManager(sqlite, store, chroma as any, {} as any, {} as any);
  const orchestrator = new SearchOrchestrator(sqlite, store, chroma as any);
  const args = { query: QUERY, type: category, project: PROJECT, format: 'json', orderBy: 'relevance' };
  return {
    ids: keywordIds,
    semanticIds,
    chroma,
    manager: (page: Record<string, unknown>) => manager.search({ ...args, ...page }) as Promise<SearchResults>,
    orchestrator: async (page: Record<string, unknown>) => (await orchestrator.search({ ...args, ...page })).results,
  };
}

describe('relevance pagination across candidate-window boundaries', () => {
  for (const entryPoint of ['manager', 'orchestrator'] as const) {
    for (const category of ['observations', 'sessions', 'prompts'] as const) {
      it(`${entryPoint} visits each ${category} match once across the first 100 ranks`, async () => {
        const source = fixture(category);
        const collected: number[] = [];
        for (let offset = 0; offset < source.ids.length; offset += 20) {
          const result = await source[entryPoint]({ offset, limit: 20 });
          expect(result[category]).toHaveLength(20);
          collected.push(...result[category].map(row => row.id));
        }
        expect(new Set(collected).size).toBe(source.ids.length);
        expect([...collected].sort((a, b) => a - b)).toEqual([...source.ids].sort((a, b) => a - b));
        const exhausted = await source[entryPoint]({ offset: source.ids.length, limit: 20 });
        expect(exhausted[category]).toEqual([]);
      });
    }

    it(`${entryPoint} reads only the 100-rank voting prefix for a small first page`, async () => {
      // A 1,600-candidate first read pushes project-filtered searches off
      // ChromaSync's over-fetch fast path into Chroma's slow filtered query.
      const source = fixture('observations');
      const windows: number[] = [];
      const query = source.chroma.queryChroma;
      source.chroma.queryChroma = async (text: string, limit: number) => {
        windows.push(limit);
        return query(text, limit);
      };
      const result = await source[entryPoint]({ limit: 8 });
      expect(result.observations).toHaveLength(8);
      expect(windows).toEqual([100]);
    });

    it(`${entryPoint} preserves explicit date ordering`, async () => {
      const source = fixture('observations', 80);
      const first = await source[entryPoint]({ orderBy: 'date_asc', offset: 0, limit: 20 });
      const later = await source[entryPoint]({ orderBy: 'date_asc', offset: 40, limit: 20 });
      // Every candidate matches in both legs; the ordered SQL union remains the clock order.
      expect(first.observations.map(row => row.id)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
      expect(later.observations.map(row => row.id)).toEqual(Array.from({ length: 20 }, (_, index) => index + 41));
    });

    it(`${entryPoint} continues keyword matches beyond the semantic prefix`, async () => {
      const source = fixture('prompts', 2000);
      const collected: number[] = [];
      for (let offset = 0; offset < source.ids.length; offset += 100) {
        const result = await source[entryPoint]({ offset, limit: 100 });
        expect(result.prompts).toHaveLength(100);
        collected.push(...result.prompts.map(row => row.id));
      }
      expect(new Set(collected).size).toBe(2000);
      expect([...collected].sort((a, b) => a - b)).toEqual([...source.ids].sort((a, b) => a - b));
    });

    it(`${entryPoint} preserves explicitly large semantic-only result requests`, async () => {
      const source = fixture('prompts', 2000);
      const result = await source[entryPoint]({ query: 'semanticparaphrase', limit: 2000 });
      expect(result.prompts).toHaveLength(2000);
      expect(result.prompts.map(row => row.id)).toEqual([...source.ids].reverse());
    });

    it(`${entryPoint} continues semantic-only matches beyond the fixed prefix`, async () => {
      const source = fixture('prompts', 2000);
      const collected: number[] = [];
      for (let offset = 0; offset < source.ids.length; offset += 100) {
        const result = await source[entryPoint]({ query: 'semanticparaphrase', offset, limit: 100 });
        expect(result.prompts).toHaveLength(100);
        collected.push(...result.prompts.map(row => row.id));
      }
      expect(collected).toEqual([...source.ids].reverse());
    });

    it(`${entryPoint} pages overlapping and disjoint tails without changing earlier ranks`, async () => {
      const source = fixture('prompts', 3500);
      // Semantic IDs 1..3000 and keyword IDs 2001..3500 overlap, and each
      // has exclusive matches beyond the fixed voting prefixes.
      source.semanticIds.splice(0, source.semanticIds.length, ...Array.from({ length: 3000 }, (_, index) => index + 1));
      store.db.prepare('UPDATE user_prompts SET prompt_text = ? WHERE id <= 2000')
        .run('A related semantic paraphrase');
      const collected: number[] = [];
      for (let offset = 0; offset < 3500; offset += 100) {
        const result = await source[entryPoint]({ offset, limit: 100 });
        expect(result.prompts, `offset ${offset}`).toHaveLength(100);
        collected.push(...result.prompts.map(row => row.id));
      }
      expect(new Set(collected).size).toBe(3500);
      expect([...collected].sort((a, b) => a - b)).toEqual([...source.ids].sort((a, b) => a - b));
      const whole = await source[entryPoint]({ limit: 3500 });
      expect(whole.prompts.map(row => row.id)).toEqual(collected);
      expect((await source[entryPoint]({ offset: 3500, limit: 100 })).prompts).toEqual([]);
    });

    it(`${entryPoint} fixes voting ranks before filtering the candidate prefix`, async () => {
      const source = fixture('observations', 2000);
      source.semanticIds.splice(0, source.semanticIds.length,
        ...Array.from({ length: 1600 }, (_, index) => index + 1),
        ...source.ids.filter(id => id > 1600).reverse());
      store.db.prepare("UPDATE observations SET type = 'bugfix' WHERE id <= 1600").run();
      const first = await source[entryPoint]({ obs_type: 'discovery', limit: 20 });
      const whole = await source[entryPoint]({ obs_type: 'discovery', limit: 2000 });
      expect(first.observations).toHaveLength(20);
      expect(whole.observations).toHaveLength(400);
      expect(whole.observations.slice(0, 20).map(row => row.id)).toEqual(first.observations.map(row => row.id));
      expect(new Set(whole.observations.map(row => row.id)).size).toBe(400);
    });

    it(`${entryPoint} retains table-local IDs in every semantic continuation category`, async () => {
      const source = fixture('prompts', 1800);
      source.semanticIds.sort((a, b) => a - b);
      const epoch = Date.now();
      const observationId = store.storeObservation('memory', PROJECT, {
        type: 'discovery', title: 'Related observation', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch).id;
      const summaryId = store.storeSummary('memory', PROJECT, {
        request: 'Related summary', investigated: null, learned: null,
        completed: null, next_steps: null, notes: null,
      }, 1, 0, epoch).id;
      expect(observationId).toBe(1);
      expect(summaryId).toBe(1);
      const docs = source.semanticIds.map(id => ({ id, docType: 'user_prompt' }));
      docs.splice(1600, 0, { id: observationId, docType: 'observation' }, { id: summaryId, docType: 'session_summary' });
      const windows: number[] = [];
      source.chroma.queryChroma = async (_query: string, limit: number) => {
        windows.push(limit);
        const hits = docs.slice(0, limit);
        return { ids: hits.map(row => row.id), distances: hits.map(() => 0.2), metadatas: hits.map(row => ({
          sqlite_id: row.id, doc_type: row.docType, project: PROJECT, platform_source: 'claude',
        })) };
      };
      const result = await source[entryPoint]({ query: 'semanticparaphrase', type: 'all', limit: 1802 });
      expect(result.observations.map(row => row.id)).toEqual([observationId]);
      expect(result.sessions.map(row => row.id)).toEqual([summaryId]);
      expect(result.prompts.map(row => row.id)).toEqual(source.semanticIds);
      expect(windows).toEqual([1802]);
    });
  }

  it('keeps the existing omitted-limit ranked window', async () => {
    const source = fixture('observations');
    const result = await source.manager({});
    expect(result.observations).toHaveLength(100);
  });
});
