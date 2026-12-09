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
  }

  it('keeps the existing omitted-limit ranked window', async () => {
    const source = fixture('observations');
    const result = await source.manager({});
    expect(result.observations).toHaveLength(100);
  });
});
