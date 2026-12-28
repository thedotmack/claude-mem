import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

// #6539: with vector search, a relevance-ordered search read the keyword (FTS5)
// leg only for a category the vector leg left empty. the vector leg has no distance cutoff,
// so it fills every page, and an observation holding the exact identifier
// of the query was lost whenever the embedding ranked it below the page.
// The server's hybrid search fuses both legs by reciprocal rank; the worker
// now does the same.

const DAY = 24 * 60 * 60 * 1000;
const IDENTIFIER = 'supplementEmptyCategories';

describe('worker relevance search fuses the vector leg with keyword matches', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let decoyIds: number[];
  let targetId: number;

  function storeObservation(title: string, narrative: string, ageDays: number, prompt: number): number {
    return store.storeObservation('memory-1', 'app', {
      type: 'discovery', title, subtitle: null, facts: [], narrative,
      concepts: [], files_read: [], files_modified: [],
    }, prompt, 0, Date.now() - ageDays * DAY, undefined, { skipTitleDedup: true }).id;
  }

  function setup(targetAgeDays: number): void {
    const sessionDbId = store.createSDKSession('content-1', 'app', 'search work');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-1');
    decoyIds = Array.from({ length: 30 }, (_, index) => storeObservation(
      `Search ranking note ${index}`,
      `Notes on how the worker ranks search results, part ${index}.`,
      1 + index / 100,
      index + 1,
    ));
    targetId = storeObservation(
      'Empty categories are refilled from SQLite',
      `${IDENTIFIER} reads FTS5 only for a category the vector leg left empty.`,
      targetAgeDays,
      100,
    );
  }

  function vectors() {
    return fixedVectorSearch(rankedHits('observation', [...decoyIds, targetId], i => 0.2 + i / 100));
  }

  function manager(): SearchManager {
    return new SearchManager(search, store, vectors(), {} as any, {} as any);
  }

  function distanceLimitedManager(maxDistance: number): SearchManager {
    return new SearchManager(search, store, vectors(), {} as any, {} as any,
      undefined, null, null, maxDistance);
  }

  const args = { query: IDENTIFIER, type: 'observations', project: 'app', format: 'json', limit: 10 };

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => {
    store.close();
  });

  it('returns an exact identifier match that the vector leg ranks below the page', async () => {
    setup(2);
    const telemetry: SearchTelemetryEnvelope = {};
    const result = await manager().search(args, telemetry);

    expect(result.observations.map((row: { id: number }) => row.id)).toContain(targetId);
    expect(result.observations).toHaveLength(10);
    expect(telemetry.search_strategy).toBe('hybrid');
    expect(telemetry.fallback_reason).toBe('none');
  });

  it('filters distant semantic rows before fusion without removing exact keyword matches', async () => {
    setup(2);
    const result = await distanceLimitedManager(0.205).search(args);

    expect(new Set(result.observations.map((row: { id: number }) => row.id)))
      .toEqual(new Set([decoyIds[0], targetId]));
  });

  it('returns no memories for injection when neither the keyword nor distance-filtered leg matches', async () => {
    setup(2);
    const result = await distanceLimitedManager(0.1).search({ ...args,
      query: 'underwater basket weaving certification exam',
    }, undefined, { recencyWindow: true });

    expect(result.observations).toEqual([]);
    expect(result.sessions).toEqual([]);
    expect(result.prompts).toEqual([]);
  });

  it('includes a semantic result exactly on the configured distance boundary', async () => {
    setup(2);
    const result = await distanceLimitedManager(0.2).search({ ...args,
      query: 'underwater basket weaving certification exam',
    });

    expect(result.observations.map((row: { id: number }) => row.id)).toEqual([decoyIds[0]]);
  });

  it('does not anchor a query-based timeline on an irrelevant semantic result', async () => {
    setup(2);
    const result = await distanceLimitedManager(0.1).timeline({
      query: 'underwater basket weaving certification exam', project: 'app',
    });

    expect(result.content[0].text).toContain('No observations found matching');
  });

  it('keeps the best keyword match first while the index does not hold it yet', async () => {
    setup(2);
    // Every row matches the keywords, and the target, saved as the only one
    // about the identifier itself, is the best keyword match.
    const query = `${IDENTIFIER} worker ranks search results`;
    const keywordOnly = await new SearchManager(search, store, null, {} as any, {} as any).search({ ...args, query });
    const partial = (indexed: number[]) => new SearchManager(search, store, {
      ...fixedVectorSearch(rankedHits('observation', indexed)),
      status: () => ({ state: 'loading', model: 'm', indexed: indexed.length, total: 31 }),
      indexedIds: (_kind, ids) => new Set(ids.filter(id => indexed.includes(id))),
    }, {} as any, {} as any).search({ ...args, query });
    expect(keywordOnly.observations[0].id).toBe(targetId);

    const waiting = await partial(decoyIds);
    expect(waiting.observations[0].id).toBe(targetId);
    expect(waiting.observations).toHaveLength(10);
    expect(new Set(waiting.observations.map((row: { id: number }) => row.id)).size).toBe(10);

    // The closest match by meaning keeps a place next to the waiting keyword matches.
    const newest = decoyIds[29];
    const mixed = await partial([newest]);
    expect(mixed.observations.slice(0, 2).map((row: { id: number }) => row.id)).toEqual([targetId, newest]);
  });

  it('ranks a row both legs find above rows only the vector leg finds', async () => {
    setup(2);
    // The keyword leg finds only the target; the vector leg ranks it second.
    const ranking = [decoyIds[0], targetId, ...decoyIds.slice(1)];
    const searchManager = new SearchManager(search, store, fixedVectorSearch(rankedHits('observation', ranking)), {} as any, {} as any);

    const result = await searchManager.search(args);

    expect(result.observations[0].id).toBe(targetId);
  });

  it('lets a typed search reach a keyword match older than the recency window', async () => {
    setup(200);
    const result = await manager().search(args);

    expect(result.observations.map((row: { id: number }) => row.id)).toContain(targetId);
  });

  it('keeps the recency window on the keyword leg for per-prompt injection', async () => {
    setup(200);
    const result = await manager().search(args, undefined, { recencyWindow: true });

    expect(result.observations.map((row: { id: number }) => row.id)).not.toContain(targetId);
    expect(result.observations).toHaveLength(10);
  });

  it('keeps date-ordered search on the date union', async () => {
    // The newest row, which the vector leg ranks last: the date union finds it, as before.
    setup(0.5);
    const result = await manager().search({ ...args, orderBy: 'date_desc' });
    const epochs = result.observations.map((row: { created_at_epoch: number }) => row.created_at_epoch);

    expect(result.observations[0].id).toBe(targetId);
    expect(epochs).toEqual([...epochs].sort((a, b) => b - a));
  });

  it('pages the fused order without repeating a row', async () => {
    setup(2);
    const first = await manager().search({ ...args, limit: 5 });
    const second = await manager().search({ ...args, limit: 5, offset: 5 });
    const ids = [...first.observations, ...second.observations].map((row: { id: number }) => row.id);

    expect(new Set(ids).size).toBe(10);
  });
});
