import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { SEARCH_CONSTANTS, type SearchCategory, type StrategySearchResult } from '../../../src/services/worker/search/types.js';
import type { VectorSearchSource } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

// #7538: on a paraphrase query the keyword (FTS5) leg holds rows that share the
// query's words, not the record the meaning search ranks first. Under
// reciprocal rank fusion every such row outranks the semantic winner once its
// second vote adds up, so correct first hits dropped to the page's tail.
const QUERY = 'print bed adhesion';
const PROJECT = 'hybrid-fusion-off';
const ROWS: Array<[string, string]> = [
  // The semantic winner shares no token with the query.
  ['Antenna tuning', 'Shortening the radiator moved the standing wave minimum toward a higher frequency.'],
  ['Warped platform', 'A warped print bed made the adhesion of every print uneven.'],
  ['Stringy filament', 'Wet filament left strings between printed parts until the print bed got dried for better adhesion.'],
  ['Tape surface', 'Blue tape on the print bed raised adhesion for the first layers.'],
  ['Heated platform', 'A heated print bed fixed the adhesion problems of the first layer.'],
  ['Worn sheet', 'The print bed sheet was replaced after adhesion kept failing.'],
];

let store: SessionStore;
afterEach(() => store?.close());

function fixture(semantic: 'ranked' | 'empty' = 'ranked') {
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', PROJECT, 'hybrid fusion fixture');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  const firstEpoch = Date.now() - 100_000;
  const ids = ROWS.map(([title, narrative], index) => store.storeObservation('memory', PROJECT, {
    type: 'discovery', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
  }, index + 1, 0, firstEpoch + index, undefined, { skipTitleDedup: true }).id);
  const [target, ...decoys] = ids;
  const sqlite = new SessionSearch(store.db);
  const vectors = semantic === 'ranked'
    ? fixedVectorSearch(rankedHits('observation', ids))
    : fixedVectorSearch();
  const args = { query: QUERY, project: PROJECT, format: 'json', orderBy: 'relevance', limit: ROWS.length };
  return {
    ids, target, decoys,
    keywordIds: () => sqlite.searchObservations(QUERY, { project: PROJECT, orderBy: 'relevance', limit: ROWS.length }).map(row => row.id),
    orchestrator: async (hybridFusion: boolean, source: VectorSearchSource = vectors, page: object = {}) => (await new SearchOrchestrator(
      sqlite, store, source, SEARCH_CONSTANTS.RECENCY_WINDOW_MS, Infinity, null, hybridFusion,
    ).search({ ...args, ...page })) as StrategySearchResult,
    manager: async (hybridFusion: boolean) => (await new SearchManager(
      sqlite, store, vectors, {} as any, {} as any, SEARCH_CONSTANTS.RECENCY_WINDOW_MS, null, null, Infinity, hybridFusion,
    ).search(args)) as unknown as Record<SearchCategory, Array<{ id: number }>>,
    keywordOnly: async () => (await new SearchOrchestrator(
      sqlite, store, null,
    ).search(args)) as StrategySearchResult,
  };
}

describe('hybrid fusion off (CLAUDE_MEM_SEARCH_HYBRID_FUSION=false)', () => {
  it('fusion lets rows with only weak lexical matches outrank the semantic winner', async () => {
    const source = fixture();
    const keywordIds = source.keywordIds();
    // The keyword leg misses the semantic winner but ranks every decoy.
    expect(keywordIds).not.toContain(source.target);
    expect(keywordIds.length).toBe(source.decoys.length);
    const fused = await source.orchestrator(true);
    expect(fused.strategy).toBe('hybrid');
    expect(fused.results.observations[0].id).not.toBe(source.target);
    expect(fused.results.observations.at(-1)?.id).toBe(source.target);
  });

  it('relevance order keeps the semantic winner first when the keyword vote is off', async () => {
    const source = fixture();
    const result = await source.orchestrator(false);
    expect(result.usedVector).toBe(true);
    expect(result.strategy).toBe('vector');
    expect(result.results.observations.map(row => row.id)).toEqual(source.ids);
  });

  it('the SearchManager (MCP) relevance result follows the switch', async () => {
    const source = fixture();
    const off = await source.manager(false);
    expect(off.observations.map(row => row.id)).toEqual(source.ids);
    const on = await source.manager(true);
    expect(on.observations[0].id).not.toBe(source.target);
  });

  it('a meaning search that matched nothing still refills from keywords', async () => {
    const source = fixture('empty');
    for (const hybridFusion of [true, false]) {
      const result = await source.orchestrator(hybridFusion);
      expect(result.strategy).toBe('sqlite');
      expect(result.results.observations.length).toBe(source.decoys.length);
      expect(result.results.observations.every(row => source.ids.includes(row.id))).toBe(true);
    }
  });

  it('a category search by meaning left empty still answers from keywords', async () => {
    const source = fixture();
    store.createSDKSession('prompts', PROJECT, 'prompt fixture');
    store.saveUserPrompt('prompts', 1, 'Why does print bed adhesion fail?');
    const result = await source.orchestrator(false);
    // Only observations have a match by meaning.
    expect(result.results.observations.map(row => row.id)).toEqual(source.ids);
    expect(result.results.prompts.map(row => row.prompt_text)).toEqual(['Why does print bed adhesion fail?']);
  });

  it('a record the index does not hold yet is still found by its keywords while the index is built', async () => {
    const source = fixture();
    const [target, decoy, waiting] = source.ids;
    const building = {
      ...fixedVectorSearch(rankedHits('observation', [target, decoy])),
      status: () => ({ state: 'indexing' as const, model: 'fixture', indexed: 2, total: source.ids.length }),
      indexedIds: (_kind: unknown, ids: number[]) => new Set(ids.filter(id => id !== waiting)),
    };
    const result = await source.orchestrator(false, building);
    // The waiting record takes turns with the matches by meaning, behind the best one.
    expect(result.results.observations.map(row => row.id)).toEqual([target, waiting, decoy]);
  });

  it('pages neither repeat nor skip a result when a late keyword match is not indexed yet', async () => {
    const source = fixture();
    const more = Array.from({ length: 130 }, (_, index) => store.storeObservation('memory', PROJECT, {
      type: 'discovery', title: `Print bed adhesion ${index}`, subtitle: null, narrative: `Print bed adhesion note ${index}.`,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, index + 10, 0, Date.now() - 50_000 + index, undefined, { skipTitleDedup: true }).id);
    const keywordOrder = new SessionSearch(store.db)
      .searchObservations(QUERY, { project: PROJECT, orderBy: 'relevance', limit: 200 }).map(row => row.id);
    const waiting = keywordOrder[SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES];
    const semanticOrder = [...source.ids, ...more].filter(id => id !== waiting);
    const building = {
      ...fixedVectorSearch(rankedHits('observation', semanticOrder, i => i / 1000)),
      status: () => ({ state: 'indexing' as const, model: 'fixture', indexed: semanticOrder.length, total: semanticOrder.length + 1 }),
      indexedIds: (_kind: unknown, ids: number[]) => new Set(ids.filter(id => id !== waiting)),
    };
    const seen: number[] = [];
    for (let offset = 0; offset < 120; offset += 20) {
      const page = await source.orchestrator(false, building, { limit: 20, offset });
      seen.push(...page.results.observations.map(row => row.id));
    }
    expect(seen).toEqual(semanticOrder.slice(0, 120));
  });

  it('keyword-only search ignores the switch', async () => {
    const source = fixture();
    const result = await source.keywordOnly();
    expect(result.usedVector).toBe(false);
    expect(result.results.observations.length).toBe(source.decoys.length);
  });
});
