import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

// #6539: with Chroma on, a relevance-ordered search read the keyword (FTS5)
// leg only for a category Chroma left empty. Chroma has no distance cutoff,
// so it fills every page, and an observation holding the exact identifier
// of the query was lost whenever the embedding ranked it below the page.
// The server's hybrid search fuses both legs by reciprocal rank; the worker
// now does the same.

const DAY = 24 * 60 * 60 * 1000;
const IDENTIFIER = 'supplementEmptyCategories';

describe('worker relevance search fuses Chroma with keyword matches', () => {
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
      `${IDENTIFIER} reads FTS5 only for a category Chroma left empty.`,
      targetAgeDays,
      100,
    );
  }

  // Chroma's order for the query: every decoy first, the identifier's own
  // observation last, as an embedding that splits the identifier ranks it.
  function chroma() {
    const ranking = [...decoyIds, targetId];
    return {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map((_, index) => 0.2 + index / 100),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
  }

  function manager(): SearchManager {
    return new SearchManager(search, store, chroma() as any, {} as any, {} as any);
  }

  function distanceLimitedManager(maxDistance: number): SearchManager {
    return new SearchManager(search, store, chroma() as any, {} as any, {} as any,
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

  it('returns an exact identifier match that Chroma ranks below the page', async () => {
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
    }, undefined, { keywordRecencyWindow: true });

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

  it('does not turn a missing Chroma distance into an exact semantic match', async () => {
    setup(2);
    const sync = Object.create(ChromaSync.prototype) as ChromaSync;
    const normalized = (sync as any).deduplicateQueryResults({
      ids: [[`obs_${decoyIds[0]}_narrative`]],
      metadatas: [[{ doc_type: 'observation', project: 'app', created_at_epoch: Date.now() }]],
    });
    sync.queryChroma = async () => normalized;
    const searchManager = new SearchManager(search, store, sync, {} as any, {} as any,
      undefined, null, null, 0.2);
    const result = await searchManager.search(args);

    expect(result.observations.map((row: { id: number }) => row.id)).toEqual([targetId]);
  });

  it('does not anchor a query-based timeline on an irrelevant semantic result', async () => {
    setup(2);
    const result = await distanceLimitedManager(0.1).timeline({
      query: 'underwater basket weaving certification exam', project: 'app',
    });

    expect(result.content[0].text).toContain('No observations found matching');
  });

  it('ranks a row both legs find above rows only Chroma finds', async () => {
    setup(2);
    // The keyword leg finds only the target; Chroma ranks it second.
    const ranking = [decoyIds[0], targetId, ...decoyIds.slice(1)];
    const chromaSync = {
      async queryChroma(_query: string, limit: number) {
        const ids = ranking.slice(0, limit);
        const rows = store.getObservationsByIds(ids, {});
        const epochById = new Map(rows.map(row => [row.id, row.created_at_epoch]));
        return {
          ids,
          distances: ids.map(() => 0.2),
          metadatas: ids.map(id => ({
            sqlite_id: id, doc_type: 'observation', project: 'app', created_at_epoch: epochById.get(id),
          })),
        };
      },
    };
    const searchManager = new SearchManager(search, store, chromaSync as any, {} as any, {} as any);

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
    const result = await manager().search(args, undefined, { keywordRecencyWindow: true });

    expect(result.observations.map((row: { id: number }) => row.id)).not.toContain(targetId);
    expect(result.observations).toHaveLength(10);
  });

  it('keeps date-ordered search on the date union', async () => {
    // The newest row, which Chroma ranks last: the date union finds it, as before.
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
