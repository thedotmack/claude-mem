import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';

// A typed relevance search fuses Chroma with the keyword leg (#6539), and the
// keyword leg reads matches of any age. The Chroma leg still dropped rows older
// than the default 90-day window, so a note that shares no word with the query
// and is older than 90 days was lost, though Chroma ranked it first. The
// server's hybrid search applies no window. Per-prompt injection keeps it.

const DAY = 24 * 60 * 60 * 1000;
const QUERY = 'authentication outage';

describe('typed relevance search reads Chroma matches of any age', () => {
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

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    const sessionDbId = store.createSDKSession('content-1', 'app', 'search work');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-1');
    decoyIds = Array.from({ length: 30 }, (_, index) => storeObservation(
      `Ranking helper ${index}`,
      `Refactored a ranking helper, part ${index}.`,
      1 + index / 100,
      index + 1,
    ));
    // No word in common with QUERY: only the embedding can find it.
    targetId = storeObservation(
      'OAuth callback returned 500',
      'The SameSite cookie was dropped, so every sign-in failed.',
      200,
      100,
    );
  });

  afterEach(() => {
    store.close();
  });

  // search_observations prints one line per row; the title is enough here.
  const formatter = {
    formatTableHeader: () => '',
    formatObservationIndex: (row: { title: string }) => row.title,
  } as any;

  // Chroma's order for the query: the old note first, then every decoy.
  function manager(): SearchManager {
    const ranking = [targetId, ...decoyIds];
    const chromaSync = {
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
    return new SearchManager(search, store, chromaSync as any, formatter, {} as any);
  }

  const args = { query: QUERY, type: 'observations', project: 'app', format: 'json', limit: 10 };
  const ids = (result: any) => result.observations.map((row: { id: number }) => row.id);

  it('returns a semantic match older than the recency window first', async () => {
    const result = await manager().search(args);

    expect(ids(result)[0]).toBe(targetId);
    expect(result.observations).toHaveLength(10);
  });

  it('applies the same rule to search_observations', async () => {
    const result = await manager().searchObservations({ query: QUERY, project: 'app', limit: 10 });

    expect(result.content[0].text).toContain('OAuth callback returned 500');
  });

  it('keeps the recency window on the Chroma leg for per-prompt injection', async () => {
    const result = await manager().search(args, undefined, { recencyWindow: true });

    expect(ids(result)).not.toContain(targetId);
    expect(result.observations).toHaveLength(10);
  });

  it('still applies an explicit date range', async () => {
    const dateStart = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
    const result = await manager().search({ ...args, dateStart });

    expect(ids(result)).not.toContain(targetId);
  });
});
