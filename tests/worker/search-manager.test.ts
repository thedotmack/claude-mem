import { describe, it, expect, mock, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { fixedVectorSearch, rankedHits } from '../helpers/vector-search.js';
import { MeaningSearchUnavailableError } from '../../src/services/worker/search/errors.js';
import type { DateRange } from '../../src/services/sqlite/types.js';

function makeSearchManager({
  search = {}, store = {}, vectors = null, formatter = {}, timeline = {}, recencyWindowMs,
}: {
  search?: object; store?: object; vectors?: object | null; formatter?: object; timeline?: object;
  recencyWindowMs?: number;
} = {}): SearchManager {
  return new SearchManager(
    { getVectorScopeIds: () => undefined, searchObservations: mock(() => []), searchSessions: mock(() => []), searchUserPrompts: mock(() => []), ...search } as any,
    {
      getObservationsByIds: mock(() => []), getSessionSummariesByIds: mock(() => []), getUserPromptsByIds: mock(() => []),
      getProjectReadKeys: (projects: string[]) => projects, ...store,
    } as any,
    vectors && { ...fixedVectorSearch(), ...vectors } as any, formatter as any, timeline as any, recencyWindowMs,
  );
}

function observationRow(id: number, overrides: object = {}) {
  return {
    id, memory_session_id: `session-${id}`, project: 'search-project', text: null, type: 'discovery',
    title: '', subtitle: null, facts: '[]', narrative: null, concepts: '[]', files_read: '[]', files_modified: '[]',
    prompt_number: 1, discovery_tokens: 0, created_at: new Date().toISOString(), created_at_epoch: Date.now(),
    ...overrides,
  };
}

describe('SearchManager limit seam cap', () => {
  // The route layer caps viewer/meta requests, but the manager seam itself
  // accepted an unbounded limit and bound it straight into SQLite LIMIT -
  // one request could materialize the whole table. The seam clamps now,
  // regardless of caller.
  it('clamps an excessive limit to MAX_LISTING_OFFSET before reaching SQLite search', async () => {
    const searchObservations = mock(() => []);
    const manager = makeSearchManager({ search: { searchObservations } });

    await manager.search({ type: 'observations', project: 'search-project', limit: 1_000_000_000, format: 'json' });

    const options = searchObservations.mock.calls[0][1] as { limit?: number };
    expect(options.limit).toBe(10_000);
  });

  it('keeps a reasonable limit untouched', async () => {
    const searchObservations = mock(() => []);
    const manager = makeSearchManager({ search: { searchObservations } });

    await manager.search({ type: 'observations', project: 'search-project', limit: 25, format: 'json' });

    const options = searchObservations.mock.calls[0][1] as { limit?: number };
    expect(options.limit).toBe(25);
  });
});

describe('SearchManager platform-scoped vector search hydration', () => {
  it('normalizes date_from/date_to filters into dateRange for worker search', async () => {
    const searchObservations = mock(() => []);
    const manager = makeSearchManager({
      search: { searchObservations },
    });

    await manager.search({
      type: 'observations',
      date_from: '2025-01-01',
      date_to: '2025-01-31',
      format: 'json',
    });

    expect(searchObservations).toHaveBeenCalledWith(undefined, expect.objectContaining({
      dateRange: {
        start: '2025-01-01',
        end: '2025-01-31',
      },
    }));
  });

  it('passes platformSource into vector search observation where filter and SQLite hydration', async () => {
    const observation = observationRow(5, {
      memory_session_id: 'cursor-memory-id',
      title: 'cursor overlap observation',
      narrative: 'cursor overlap narrative',
    });
    const getObservationsByIds = mock(() => [observation]);
    const searchByMeaning = mock(async () => rankedHits('observation', [observation.id], i => [0.1][i]));

    const manager = makeSearchManager({
      store: { getObservationsByIds },
      vectors: { searchByMeaning },
    });

    const result = await manager.search({
      query: 'overlap',
      type: 'observations',
      project: 'search-project',
      platformSource: 'cursor',
      format: 'json',
      limit: 10,
    });

    expect(searchByMeaning).toHaveBeenCalledWith('overlap', expect.objectContaining({ kinds: ['observation'] }), expect.any(Number), undefined);
    expect(getObservationsByIds).toHaveBeenCalledWith([observation.id], expect.objectContaining({
      platformSource: 'cursor',
      project: 'search-project',
    }));
    expect(result.observations).toEqual([observation]);
  });

  it('renders date_desc search results newest day first', async () => {
    const jan4 = observationRow(4, {
      memory_session_id: 'session-4',
      title: 'Older observation',
      narrative: 'older',
      created_at: '2025-01-04T10:00:00.000Z',
      created_at_epoch: Date.parse('2025-01-04T10:00:00.000Z'),
    });
    const jan6 = {
      ...jan4,
      id: 6,
      title: 'Newer observation',
      created_at: '2025-01-06T10:00:00.000Z',
      created_at_epoch: Date.parse('2025-01-06T10:00:00.000Z'),
    };

    const manager = makeSearchManager({
      search: { searchObservations: mock(() => [jan4, jan6]) },
      formatter: {
        formatSearchTableHeader: mock(() => '| h |'),
        formatObservationSearchRow: mock((obs: any) => ({ row: obs.title, time: '' })),
      },
    });

    const result = await manager.search({
      project: 'search-project',
      orderBy: 'date_desc',
      format: 'text',
      limit: 5,
    });

    const text = result.content[0].text as string;
    expect(text.indexOf('### Jan 6')).toBeLessThan(text.indexOf('### Jan 4'));
  });

  it('keeps chronological text search in date order when the same file recurs', async () => {
    const { FormattingService } = await import('../../src/services/worker/FormattingService.js');
    const { ModeManager } = await import('../../src/services/domain/ModeManager.js');
    ModeManager.getInstance().loadMode('code');
    const store = new SessionStore(':memory:');
    try {
      const manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), {} as any);
      const insert = store.db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, files_modified, created_at, created_at_epoch)
        VALUES (?, 'search-project', 'feature', ?, ?, ?, ?)
      `);
      const sessionId = store.createSDKSession('search-content', 'search-project', 'Search fixture');
      store.updateMemorySessionId(sessionId, 'search-memory');
      for (const [hour, title, file] of [
        [10, 'First revision', 'src/a.ts'],
        [11, 'Related revision', 'src/b.ts'],
        [12, 'Final revision', 'src/a.ts'],
        [13, 'Follow-up revision', 'src/a.ts'],
      ] as const) {
        const createdAt = new Date(2026, 0, 4, hour);
        insert.run('search-memory', title, JSON.stringify([file]), createdAt.toISOString(), createdAt.getTime());
      }

      const ascend = await manager.search({ project: 'search-project', orderBy: 'date_asc', limit: '4' });
      const descend = await manager.search({ project: 'search-project', orderBy: 'date_desc', limit: '4' });
      const revisions = (result: typeof ascend) => result.content[0].text.match(/\b(?:First|Related|Final|Follow-up) revision\b/g);
      expect(revisions(ascend)).toEqual(['First revision', 'Related revision', 'Final revision', 'Follow-up revision']);
      expect(revisions(descend)).toEqual(['Follow-up revision', 'Final revision', 'Related revision', 'First revision']);
      // Adjacent rows for the same file still share a heading and table.
      const contiguous = await manager.search({ project: 'search-project', orderBy: 'date_desc', limit: '2' });
      expect(revisions(contiguous)).toEqual(['Follow-up revision', 'Final revision']);
      expect(contiguous.content[0].text.match(/\*\*src\/a\.ts\*\*/g)).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('hydrates semantic matches and adds FTS matches in the requested date order', async () => {
    const getObservationsByIds = mock(() => []);
    const getSessionSummariesByIds = mock(() => []);
    const getUserPromptsByIds = mock(() => []);
    const searchObservations = mock(() => []);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const searchByMeaning = mock(async () => [
      ...rankedHits('observation', [11], () => 0.1),
      ...rankedHits('summary', [22], () => 0.2),
      ...rankedHits('prompt', [33], () => 0.3),
    ]);

    const manager = makeSearchManager({
      search: {
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: {
        getObservationsByIds,
        getSessionSummariesByIds,
        getUserPromptsByIds,
      },
      vectors: { searchByMeaning },
    });

    await manager.search({
      query: 'trading',
      orderBy: 'date_asc',
      format: 'json',
      limit: 5,
    });

    expect(searchByMeaning).toHaveBeenCalledWith('trading', expect.objectContaining({ kinds: ['observation', 'summary', 'prompt'] }), 100, undefined);
    expect(getObservationsByIds).toHaveBeenCalledWith([11], expect.anything());
    expect(getSessionSummariesByIds).toHaveBeenCalledWith([22], expect.anything());
    expect(getUserPromptsByIds).toHaveBeenCalledWith([33], expect.anything());
    expect(searchObservations).toHaveBeenCalledWith('trading', expect.objectContaining({ orderBy: 'date_asc', limit: 5 }));
    expect(searchSessions).toHaveBeenCalledWith('trading', expect.objectContaining({ orderBy: 'date_asc', limit: 5 }));
    expect(searchUserPrompts).toHaveBeenCalledWith('trading', expect.objectContaining({ orderBy: 'date_asc', limit: 5 }));
  });

  // #4135: vector search picks its candidates by relevance, so the newest match can sit outside them.
  it('returns and renders first the newest keyword match that is outside the vector search candidates (date_desc)', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const makeRow = (id: number, title: string, epoch: number) => (observationRow(id, {
      title,
      narrative: title,
      created_at: new Date(epoch).toISOString(),
      created_at_epoch: epoch,
    }));
    const olderVectorCandidate = makeRow(11, 'Older semantic match', Date.now() - 10 * dayMs);
    const newestKeywordMatch = makeRow(99, 'Newest keyword match', Date.now() - dayMs);
    const searchByMeaning = mock(async () => rankedHits('observation', [olderVectorCandidate.id], i => [0.1][i]));

    const manager = makeSearchManager({
      search: { searchObservations: mock(() => [newestKeywordMatch]) },
      store: { getObservationsByIds: mock(() => [olderVectorCandidate]) },
      vectors: { searchByMeaning },
      formatter: {
        formatSearchTableHeader: mock(() => '| h |'),
        formatObservationSearchRow: mock((obs: any) => ({ row: obs.title, time: '' })),
      },
    });

    const newestOnly = await manager.search({ query: 'trading', type: 'observations', orderBy: 'date_desc', format: 'json', limit: 1 });
    expect(newestOnly.observations.map((o: { id: number }) => o.id)).toEqual([newestKeywordMatch.id]);

    const rendered = await manager.search({ query: 'trading', type: 'observations', orderBy: 'date_desc', format: 'text', limit: 2 });
    const text = rendered.content[0].text as string;
    expect(text.indexOf('Newest keyword match')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Newest keyword match')).toBeLessThan(text.indexOf('Older semantic match'));
  });

  it('renders relevance-ordered unified results with the most relevant day first, not oldest first', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const makeRow = (id: number, title: string, epoch: number) => (observationRow(id, {
      title,
      narrative: title,
      created_at: new Date(epoch).toISOString(),
      created_at_epoch: epoch,
    }));
    const mostRelevantNewer = makeRow(1, 'Most relevant match', Date.now() - dayMs);
    const lessRelevantOlder = makeRow(2, 'Less relevant match', Date.now() - 10 * dayMs);
    const searchByMeaning = mock(async () => rankedHits('observation', [1, 2], i => [0.1, 0.4][i]));

    const manager = makeSearchManager({
      store: { getObservationsByIds: mock((ids: number[]) =>
        ids.map(id => id === mostRelevantNewer.id ? mostRelevantNewer : lessRelevantOlder)) },
      vectors: { searchByMeaning },
      formatter: {
        formatSearchTableHeader: mock(() => '| h |'),
        formatObservationSearchRow: mock((obs: any) => ({ row: obs.title, time: '' })),
      },
    });

    const rendered = await manager.search({ query: 'trading', type: 'observations', format: 'text', limit: 5 });
    const text = rendered.content[0].text as string;
    expect(text.indexOf('Most relevant match')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Most relevant match')).toBeLessThan(text.indexOf('Less relevant match'));
  });

  it('hydrates vector search observation matches in relevance order, not by date', async () => {
    // vector search returns up to 100 candidates already ranked by distance. Hydrating
    // them with orderBy 'date_desc' discards that ranking and yields the N
    // newest candidates instead of the N most relevant, so an older exact match
    // loses to a newer vague one. 'relevance' preserves the caller-provided id
    // order (tests/services/sqlite/get-observations-by-ids-relevance.test.ts).
    // searchVector already does this; these two paths did not.
    const olderExactMatch = 11;
    const newerVagueMatch = 22;
    const makeManager = (getObservationsByIds: any) => makeSearchManager({
      store: { getObservationsByIds },
      vectors: {
        searchByMeaning: mock(async () => rankedHits('observation', [olderExactMatch, newerVagueMatch], i => [0.05, 0.4][i])),
      },
    });

    const searchHydrate = mock(() => []);
    await makeManager(searchHydrate).searchObservations({ query: 'exact phrase', limit: 1 });
    expect(searchHydrate).toHaveBeenCalledWith(
      [olderExactMatch, newerVagueMatch],
      expect.objectContaining({ orderBy: 'relevance' })
    );

    const timelineHydrate = mock(() => []);
    await makeManager(timelineHydrate).getTimelineByQuery({ query: 'exact phrase', limit: 1 });
    expect(timelineHydrate).toHaveBeenCalledWith(
      [olderExactMatch, newerVagueMatch],
      expect.objectContaining({ orderBy: 'relevance' })
    );

    // timeline() picks a single anchor via searchTimelineByMeaning; the anchor
    // should be the top-ranked match, not merely the most recent one.
    const anchorHydrate = mock(() => []);
    await makeManager(anchorHydrate).timeline({ query: 'exact phrase' });
    expect(anchorHydrate).toHaveBeenCalledWith(
      [olderExactMatch, newerVagueMatch],
      expect.objectContaining({ orderBy: 'relevance' })
    );
  });

  it('passes platformSource into vector search session where filter and SQLite hydration', async () => {
    const session = {
      id: 6,
      memory_session_id: 'cursor-memory-id',
      project: 'search-project',
      request: 'cursor overlap session',
      investigated: null,
      learned: null,
      completed: null,
      next_steps: null,
      files_read: null,
      files_edited: null,
      notes: null,
      prompt_number: 1,
      discovery_tokens: 0,
      created_at: new Date().toISOString(),
      created_at_epoch: Date.now(),
    };
    const getSessionSummariesByIds = mock(() => [session]);
    const searchByMeaning = mock(async () => rankedHits('summary', [session.id], i => [0.1][i]));

    const manager = makeSearchManager({
      store: { getSessionSummariesByIds },
      vectors: { searchByMeaning },
    });

    const result = await manager.search({
      query: 'overlap',
      type: 'sessions',
      project: 'search-project',
      platformSource: 'cursor',
      format: 'json',
      limit: 10,
    });

    expect(searchByMeaning).toHaveBeenCalledWith('overlap', expect.objectContaining({ kinds: ['summary'] }), expect.any(Number), undefined);
    expect(getSessionSummariesByIds).toHaveBeenCalledWith([session.id], {
      orderBy: 'relevance',
      project: 'search-project',
      projects: ['search-project'],
      platformSource: 'cursor',
    });
    expect(result.sessions).toEqual([session]);
  });

  it('passes platformSource into vector search prompt SQLite hydration', async () => {
    const prompt = {
      id: 7,
      content_session_id: 'shared-raw-id',
      prompt_number: 1,
      prompt_text: 'cursor overlap prompt',
      project: 'search-project',
      platform_source: 'cursor',
      created_at: new Date().toISOString(),
      created_at_epoch: Date.now(),
    };
    const getUserPromptsByIds = mock(() => [prompt]);
    const searchByMeaning = mock(async () => rankedHits('prompt', [prompt.id], i => [0.1][i]));

    const manager = makeSearchManager({
      store: { getUserPromptsByIds },
      vectors: { searchByMeaning },
    });

    const result = await manager.search({
      query: 'overlap',
      type: 'prompts',
      project: 'search-project',
      platformSource: 'cursor',
      format: 'json',
      limit: 10,
    });

    expect(getUserPromptsByIds).toHaveBeenCalledWith([prompt.id], {
      orderBy: 'relevance',
      project: 'search-project',
      projects: ['search-project'],
      platformSource: 'cursor',
    });
    expect(result.prompts).toEqual([prompt]);
  });

  it('passes platformSource and project scope through query-selected timeline hydration', async () => {
    const observation = observationRow(8, {
      memory_session_id: 'cursor-memory-id',
      title: 'cursor timeline anchor',
      narrative: 'cursor timeline narrative',
    });
    const searchObservations = mock(() => [observation]);
    const getTimelineAroundObservation = mock(() => ({
      observations: [],
      sessions: [],
      prompts: [],
    }));

    const manager = makeSearchManager({
      search: { searchObservations },
      store: { getTimelineAroundObservation },
      timeline: { filterByDepth: mock(() => []) },
    });

    await manager.getTimelineByQuery({
      query: 'timeline',
      project: 'search-project',
      platform_source: 'cursor',
    });

    expect(searchObservations).toHaveBeenCalledWith('timeline', {
      project: 'search-project',
      projects: ['search-project'],
      platformSource: 'cursor',
      limit: 1,
    });
    expect(getTimelineAroundObservation).toHaveBeenCalledWith(
      observation.id,
      observation.created_at_epoch,
      10,
      10,
      'search-project',
      'cursor',
      ['search-project'],
      null,
    );
  });

  it('falls back to scoped SQLite/FTS when platform-scoped vector search returns zero matches', async () => {
    const observation = observationRow(9, {
      memory_session_id: 'cursor-memory-id',
      title: 'cursor fallback observation',
      narrative: 'cursor fallback narrative',
    });
    const session = {
      id: 10,
      memory_session_id: 'cursor-memory-id',
      project: 'search-project',
      request: 'cursor fallback session',
      investigated: null,
      learned: null,
      completed: null,
      next_steps: null,
      files_read: null,
      files_edited: null,
      notes: null,
      prompt_number: 1,
      discovery_tokens: 0,
      created_at: new Date().toISOString(),
      created_at_epoch: Date.now(),
    };
    const prompt = {
      id: 11,
      content_session_id: 'shared-raw-id',
      prompt_number: 1,
      prompt_text: 'cursor fallback prompt',
      project: 'search-project',
      platform_source: 'cursor',
      created_at: new Date().toISOString(),
      created_at_epoch: Date.now(),
    };
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => [session]);
    const searchUserPrompts = mock(() => [prompt]);
    const searchByMeaning = mock(async () => []);

    const manager = makeSearchManager({
      search: {
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: {
        getObservationsByIds: mock(() => [observation]),
        getSessionSummariesByIds: mock(() => [session]),
        getUserPromptsByIds: mock(() => [prompt]),
      },
      vectors: { searchByMeaning },
    });
    const telemetry = {};

    const result = await manager.search({
      query: 'legacy metadata',
      project: 'search-project',
      platformSource: 'cursor',
      format: 'json',
      limit: 10,
    }, telemetry);

    expect(searchObservations).toHaveBeenCalledWith('legacy metadata', expect.objectContaining({
      project: 'search-project',
      platformSource: 'cursor',
    }));
    expect(searchSessions).toHaveBeenCalledWith('legacy metadata', expect.objectContaining({
      project: 'search-project',
      platformSource: 'cursor',
    }));
    expect(searchUserPrompts).toHaveBeenCalledWith('legacy metadata', expect.objectContaining({
      project: 'search-project',
      platformSource: 'cursor',
    }));
    expect(result).toEqual(expect.objectContaining({
      observations: [observation],
      sessions: [session],
      prompts: [prompt],
      totalResults: 3,
    }));
    expect(telemetry).toEqual(expect.objectContaining({
      result_count: 3,
      search_strategy: 'fts',
      vector_available: true,
      fallback_reason: 'vector_zero_results',
    }));
  });

  it('falls back to unscoped SQLite/FTS when unscoped vector search returns zero matches', async () => {
    const observation = observationRow(12, {
      memory_session_id: 'unscoped-memory-id',
      title: 'unscoped fallback observation',
      narrative: 'unscoped fallback narrative',
    });
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const searchByMeaning = mock(async () => []);

    const manager = makeSearchManager({
      search: {
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: { getObservationsByIds: mock(() => [observation]) },
      vectors: { searchByMeaning },
    });
    const telemetry = {};

    const result = await manager.search({
      query: 'legacy metadata',
      format: 'json',
    }, telemetry);

    expect(searchObservations).toHaveBeenCalledWith('legacy metadata', expect.objectContaining({}));
    expect(result).toEqual(expect.objectContaining({
      observations: [observation],
      totalResults: 1,
    }));
    expect(telemetry).toEqual(expect.objectContaining({
      result_count: 1,
      search_strategy: 'fts',
      vector_available: true,
      fallback_reason: 'vector_zero_results',
    }));
  });

  it('falls back to FTS5 when vector search returns candidates but none survive the date-range filter', async () => {
    const observation = observationRow(13, {
      memory_session_id: 'old-memory-id',
      title: 'old glossary observation',
      narrative: 'old glossary narrative',
      created_at: new Date(0).toISOString(),
      created_at_epoch: 0,
    });
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    // vector search returns a non-empty candidate set (nearest-neighbor match on
    // today's unrelated session content), but its created_at_epoch is
    // "today" -- entirely outside the caller's requested historical
    // dateRange, so it must be filtered out by the recency check.
    const searchByMeaning = mock(async () => rankedHits('observation', [999], i => [0.2][i]));

    const manager = makeSearchManager({
      search: {
        getVectorScopeIds: () => new Set(),
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: { getObservationsByIds: mock(() => [observation]) },
      vectors: { searchByMeaning },
    });

    const result = await manager.search({
      query: 'glossary',
      project: 'search-project',
      dateRange: { start: '2020-01-01', end: '2020-12-31' },
      format: 'json',
    });

    expect(searchObservations).toHaveBeenCalledWith('glossary', expect.objectContaining({
      project: 'search-project',
    }));
    expect(result).toEqual(expect.objectContaining({
      observations: [observation],
      totalResults: 1,
    }));
  });

  // #3531 — SQLite reads compare project keys case-insensitively, but vector search
  // metadata filters are exact, so every stored spelling is passed to vector search.
  it('hands vector search every stored spelling of the project', async () => {
    const searchByMeaning = mock(async () => []);
    const getVectorScopeIds = mock(() => undefined);
    const manager = makeSearchManager({
      search: { getVectorScopeIds },
      store: { getProjectReadKeys: () => ['pasteypal', 'PasteyPal'] },
      vectors: { searchByMeaning },
    });

    await manager.search({ query: 'overlap', type: 'observations', project: 'pasteypal', format: 'json', limit: 10 });
    expect(getVectorScopeIds).toHaveBeenCalledWith('observation', expect.objectContaining({ projects: ['pasteypal', 'PasteyPal'] }));

    expect(searchByMeaning).toHaveBeenCalledWith('overlap', expect.objectContaining({ kinds: ['observation'] }), expect.any(Number), undefined);
  });

  // Gate P2-5: a checkout's search covers every key it reads (its current key
  // and the ones it wrote under before a re-key), in vector search and in the SQLite
  // hydration alike.
  it('searches every project of a checkout and hydrates with the same keys', async () => {
    const observation = { id: 7, title: 'from the folder key', created_at_epoch: Date.now() };
    const searchByMeaning = mock(async () => rankedHits('observation', [observation.id], i => [0.1][i]));
    const getProjectReadKeys = mock((projects: string[]) => [...projects, 'old-folder']);
    const getObservationsByIds = mock(() => [observation]);
    const manager = makeSearchManager({
      store: {
        getObservationsByIds,
        getProjectReadKeys,
      },
      vectors: { searchByMeaning },
    });

    await manager.search({ query: 'overlap', type: 'observations', project: 'acme/api', projects: 'api,acme/api', format: 'json', limit: 10 });

    expect(getProjectReadKeys).toHaveBeenCalledWith(['acme/api', 'api']);
    expect(searchByMeaning).toHaveBeenCalledWith('overlap', expect.objectContaining({ kinds: ['observation'] }), expect.any(Number), undefined);
    expect(getObservationsByIds).toHaveBeenCalledWith([observation.id], expect.objectContaining({
      projects: ['acme/api', 'api', 'old-folder'],
    }));
  });

  // #4248: /api/search/observations parses `projects` at the route (#4304) and
  // its keyword fallback reads it, but the vector search query and the hydration read
  // only `project`, so a `projects`-scoped search returned every project.
  it('scopes /api/search/observations vector search and hydration by `projects`', async () => {
    const observation = { id: 9, title: 'from api', created_at: new Date().toISOString(), created_at_epoch: Date.now() };
    const searchByMeaning = mock(async () => rankedHits('observation', [observation.id], i => [0.1][i]));
    const getProjectReadKeys = mock((projects: string[]) => [...projects, 'old-folder']);
    const getObservationsByIds = mock(() => [observation]);
    const manager = makeSearchManager({
      store: {
        getObservationsByIds,
        getProjectReadKeys,
      },
      vectors: { searchByMeaning },
      formatter: {
        formatTableHeader: () => '',
        formatObservationIndex: () => '',
      },
    });

    await manager.searchObservations({ query: 'overlap', projects: ['api', 'acme/api'] });

    expect(getProjectReadKeys).toHaveBeenCalledWith(['api', 'acme/api']);
    expect(searchByMeaning).toHaveBeenCalledWith('overlap', expect.objectContaining({ kinds: ['observation'] }), expect.any(Number), undefined);
    expect(getObservationsByIds).toHaveBeenCalledWith([observation.id], expect.objectContaining({
      projects: ['api', 'acme/api', 'old-folder'],
    }));
  });

  it('reports a keyword error when both search paths fail', async () => {
    const manager = makeSearchManager({
      search: { searchObservations: mock(() => { throw new Error('Expression tree is too large (maximum depth 1000)'); }) },
      vectors: { searchByMeaning: mock(() => Promise.reject(new MeaningSearchUnavailableError('Embedding runtime unavailable'))) },
    });

    await expect(manager.search({ query: 'a pasted wall of text', format: 'json', limit: 10 }))
      .rejects.toMatchObject({ code: 'KEYWORD_SEARCH_FAILED' });
  });
});

describe('SearchManager search result grouping', () => {
  const makeObservation = (id: number, title: string, createdAt: string) => (observationRow(id, {
    title,
    created_at: createdAt,
    created_at_epoch: new Date(createdAt).getTime(),
  }));

  it.each(['day', 'file'])('keeps the ranked text prefix when a %s recurs at a higher limit', async repeated => {
    const { FormattingService } = await import('../../src/services/worker/FormattingService.js');
    const { ModeManager } = await import('../../src/services/domain/ModeManager.js');
    ModeManager.getInstance().loadMode('code');
    const day = '2026-03-02T12:00:00Z';
    const secondDay = repeated === 'day' ? '2026-03-01T12:00:00Z' : day;
    const secondFile = repeated === 'file' ? 'src/b.ts' : 'src/a.ts';
    const ranked = [
      { ...makeObservation(1, 'First', day), files_read: '["src/a.ts"]' },
      { ...makeObservation(2, 'Second', secondDay), files_read: JSON.stringify([secondFile]) },
      { ...makeObservation(3, 'Third', day), files_read: '["src/a.ts"]' },
    ];
    const manager = makeSearchManager({
      search: { searchObservations: () => ranked },
      formatter: new FormattingService(),
    });
    const args = { query: 'match', type: 'observations', orderBy: 'relevance' };
    const text = async (limit: number) => (await manager.search({ ...args, format: 'text', limit })).content[0].text;
    expect((await text(2)).match(/^\| #\d+/gm)).toEqual(['| #1', '| #2']);
    const full = await text(3);
    expect(full.match(/^\| #\d+/gm)).toEqual(['| #1', '| #2', '| #3']);
    expect(full.match(/^### /gm)).toHaveLength(repeated === 'day' ? 3 : 1);
    expect(full.match(/^\*\*src\/.+\*\*$/gm)).toEqual(['**src/a.ts**', `**${secondFile}**`, '**src/a.ts**']);
  });

  it('renders results under day headers so older results are not undated', async () => {
    const { FormattingService } = await import('../../src/services/worker/FormattingService.js');
    const { ModeManager } = await import('../../src/services/domain/ModeManager.js');
    ModeManager.getInstance().loadMode('code');
    const april = makeObservation(1, 'April observation', '2026-04-10T12:00:00Z');
    const august = makeObservation(2, 'August observation', '2026-08-22T12:00:00Z');

    const manager = makeSearchManager({
      search: { searchObservations: mock(() => [august, april]) },
      formatter: new FormattingService(),
    });

    const result = await manager.searchObservations({ query: 'observation' });
    const text = result.content[0].text;

    expect(text).toContain('Found 2 observation(s) matching "observation"');
    expect(text).toContain('### Apr 10, 2026');
    expect(text).toContain('### Aug 22, 2026');
    expect(text).toContain('April observation');
    expect(text).toContain('August observation');
  });

  it('keeps relevance order across day headers instead of sorting chronologically', async () => {
    const { FormattingService } = await import('../../src/services/worker/FormattingService.js');
    const { ModeManager } = await import('../../src/services/domain/ModeManager.js');
    ModeManager.getInstance().loadMode('code');
    // The search backend ranks the August match first because it is more
    // relevant, even though the April match is older. Day headers must not
    // undo that ranking by sorting the August group after the April group.
    const august = makeObservation(1, 'August observation', '2026-08-22T12:00:00Z');
    const april = makeObservation(2, 'April observation', '2026-04-10T12:00:00Z');
    const anotherAugust = makeObservation(3, 'Another observation', august.created_at);

    const manager = makeSearchManager({
      search: { searchObservations: mock(() => [august, april, anotherAugust]) },
      formatter: new FormattingService(),
    });

    const result = await manager.searchObservations({ query: 'observation' });
    const text = result.content[0].text;

    const augustHeaderIndex = text.indexOf('### Aug 22, 2026');
    const aprilHeaderIndex = text.indexOf('### Apr 10, 2026');
    expect(augustHeaderIndex).toBeGreaterThanOrEqual(0);
    expect(aprilHeaderIndex).toBeGreaterThan(augustHeaderIndex);
    expect(text.match(/^\| #\d+/gm)).toEqual(['| #1', '| #2', '| #3']);
    expect(text.lastIndexOf('### Aug 22, 2026')).toBeGreaterThan(aprilHeaderIndex);
  });
});

describe('SearchManager per-category SQLite supplement (unified /api/search path)', () => {
  const observation = observationRow(21, {
    memory_session_id: 'memory-21',
    project: 'supplement-project',
    title: 'fts supplement observation',
    narrative: 'found via fts supplement',
  });
  const userPrompt = {
    id: 7,
    content_session_id: 'session-7',
    prompt_number: 1,
    prompt_text: 'テストを実行して',
    created_at: new Date().toISOString(),
    created_at_epoch: Date.now(),
  };

  function rankPrompt(promptId: number) {
    return mock(async () => rankedHits('prompt', [promptId], i => [0.1][i]));
  }

  it('fills observations from SQLite FTS when vector search only surfaces prompts (CJK query)', async () => {
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const getUserPromptsByIds = mock(() => [userPrompt]);

    const manager = makeSearchManager({
      search: {
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: { getUserPromptsByIds, getObservationsByIds: mock(() => [observation]) },
      vectors: { searchByMeaning: rankPrompt(userPrompt.id) },
    });

    const telemetry = {};
    const result = await manager.search({ query: 'テスト', format: 'json', limit: 10 }, telemetry);

    expect(searchObservations).toHaveBeenCalledWith('テスト', expect.objectContaining({ orderBy: 'relevance' }));
    expect(result.observations).toEqual([observation]);
    expect(result.prompts).toEqual([userPrompt]);
    expect(result.totalResults).toBe(2);
    expect(telemetry).toEqual(expect.objectContaining({
      result_count: 2,
      search_strategy: 'hybrid',
      vector_available: true,
      fallback_reason: 'none',
    }));
  });

  it('reads the keyword leg even when vector search fills every requested category, and counts a row both legs rank once', async () => {
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => [userPrompt]);
    const getUserPromptsByIds = mock(() => [userPrompt]);

    const manager = makeSearchManager({
      search: {
        searchObservations,
        searchSessions,
        searchUserPrompts,
      },
      store: { getUserPromptsByIds },
      vectors: { searchByMeaning: rankPrompt(userPrompt.id) },
    });

    const result = await manager.search({ query: 'テスト', type: 'prompts', format: 'json', limit: 10 });

    // Before #6539 a full vector search page kept the keyword leg out of relevance order.
    expect(searchObservations).not.toHaveBeenCalled();
    expect(searchUserPrompts).toHaveBeenCalledTimes(1);
    expect(result.prompts).toEqual([userPrompt]);
    expect(result.totalResults).toBe(1);
  });

  describe('against a real database', () => {
    let db: Database;
    let store: SessionStore;
    let sdkSessionId: number;

    function storeObservation(title: string, type: string): number {
      return store.storeObservation('supplement-mem', 'supplement-project', {
        type,
        title,
        subtitle: null,
        facts: [],
        narrative: `${title} narrative`,
        concepts: [],
        files_read: [],
        files_modified: [],
      }, 1).id;
    }

    function managerWithVectors(searchByMeaning: ReturnType<typeof mock>): SearchManager {
      return new SearchManager(new SessionSearch(db), store, { ...fixedVectorSearch(), searchByMeaning }, {} as any, {} as any);
    }

    beforeEach(() => {
      db = new Database(':memory:');
      store = new SessionStore(db);
      sdkSessionId = store.createSDKSession('supplement-content', 'supplement-project', 'prompt');
      store.ensureMemorySessionIdRegistered(sdkSessionId, 'supplement-mem');
    });

    afterEach(() => {
      db.close();
    });

    // Plan-25's founding repro: vector search's top-N for a CJK query is all prompts, so the
    // observations bucket comes back empty although the substring path finds the row.
    it('fills observations from the CJK substring path when vector search only returns a prompt', async () => {
      storeObservation('用户身份验证流程', 'discovery');
      const promptId = store.saveUserPrompt('supplement-content', 2, '检查用户身份验证', sdkSessionId);

      const result = await managerWithVectors(rankPrompt(promptId))
        .search({ query: '用户身份', format: 'json' });

      expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['用户身份验证流程']);
      expect(result.prompts.map((p: { id: number }) => p.id)).toEqual([promptId]);
    });

    it('refills observations when the obs_type filter excludes every vector search candidate', async () => {
      const discoveryId = storeObservation('cache eviction discovery', 'discovery');
      storeObservation('cache eviction bugfix', 'bugfix');
      const searchByMeaning = mock(async () => rankedHits('observation', [discoveryId], i => [0.1][i]));

      const result = await managerWithVectors(searchByMeaning)
        .search({ query: 'cache eviction', obs_type: 'bugfix', format: 'json' });

      expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['cache eviction bugfix']);
    });

    it('caps the supplemented category at the requested limit', async () => {
      for (let i = 1; i <= 8; i++) storeObservation(`队列积压排查 ${i}`, 'discovery');
      const promptId = store.saveUserPrompt('supplement-content', 2, '队列为什么积压', sdkSessionId);

      const result = await managerWithVectors(rankPrompt(promptId))
        .search({ query: '队列', limit: 3, format: 'json' });

      expect(result.observations).toHaveLength(3);
      expect(result.prompts.map((p: { id: number }) => p.id)).toEqual([promptId]);
    });
  });
});

describe('SearchManager dates survive a host whose date formatter cannot initialize (#4126)', () => {
  // Bun/JavaScriptCore on Windows with an unresolvable system time zone: every
  // toLocale* call throws. #4126 guarded the shared helpers; these four dates
  // in SearchManager still called toLocaleString() directly.
  const ts = '2025-01-04T21:34:56.000Z';
  const originalToLocaleString = Date.prototype.toLocaleString;

  beforeEach(() => {
    Date.prototype.toLocaleString = (() => {
      throw new TypeError('failed to initialize DateTimeFormat');
    }) as typeof Date.prototype.toLocaleString;
  });

  afterEach(() => {
    Date.prototype.toLocaleString = originalToLocaleString;
  });

  it('renders recent session context instead of failing', async () => {
    const manager = makeSearchManager({
      store: {
        getRecentSessionsWithStatus: () => [
          { memory_session_id: 'summarized', has_summary: true, status: 'completed', started_at: ts, user_prompt: 'one' },
          { memory_session_id: 'running', has_summary: false, status: 'active', started_at: ts, user_prompt: 'two' },
          { memory_session_id: 'stopped', has_summary: false, status: 'failed', started_at: ts, user_prompt: 'three' },
        ],
        getSummaryForSession: () => ({ request: 'Fix the worker', created_at: ts, prompt_number: 1 }),
        getObservationsForSession: () => [],
      },
    });

    const rendered = await manager.getRecentContext({ project: 'dates-project', limit: 3 });
    const text = rendered.content[0].text as string;

    expect(text.match(/\*\*Date:\*\* 2025-01-04 9:34 PM UTC/g)).toHaveLength(3);
  });

  it('renders timeline anchor matches instead of failing', async () => {
    const manager = makeSearchManager({
      search: { searchObservations: () => [{ id: 7, title: 'Anchor', subtitle: null, type: 'bugfix', created_at_epoch: Date.parse(ts) }] },
    });

    const rendered = await manager.getTimelineByQuery({ query: 'anchor', mode: 'interactive' });
    const text = rendered.content[0].text as string;

    expect(text).toContain('   - Date: 2025-01-04 9:34 PM UTC');
  });
});

describe('SearchManager recent context file lists', () => {
  // #3423: a summary's file list can hold one path as a JSON string or as
  // plain text. The timeline shows that path either way (parseJsonArray).
  function recentContext(filesRead: string | null, filesEdited: string | null): Promise<string> {
    const manager = makeSearchManager({
      store: {
        getRecentSessionsWithStatus: () => [
          { memory_session_id: 'summarized', has_summary: true, status: 'completed', started_at: '2025-01-04T21:34:56.000Z', user_prompt: 'one' },
        ],
        getSummaryForSession: () => ({
          request: 'Fix the worker', files_read: filesRead, files_edited: filesEdited,
          created_at: '2025-01-04T21:34:56.000Z', prompt_number: 1,
        }),
      },
    });
    return manager.getRecentContext({ project: 'files-project', limit: 1 })
      .then((rendered: { content: Array<{ text: string }> }) => rendered.content[0].text);
  }

  it('lists a path stored as a JSON string', async () => {
    const text = await recentContext('"docs/notes.md"', '"src/worker.ts"');

    expect(text).toContain('**Files Read:** docs/notes.md');
    expect(text).toContain('**Files Edited:** src/worker.ts');
  });

  it('lists a JSON array and a plain-text path as before', async () => {
    const text = await recentContext('["docs/notes.md","README.md"]', 'src/worker.ts');

    expect(text).toContain('**Files Read:** docs/notes.md, README.md');
    expect(text).toContain('**Files Edited:** src/worker.ts');
  });

  it('leaves out blank entries, as the timeline does', async () => {
    const text = await recentContext('["docs/notes.md",""]', '["  ","src/worker.ts"]');

    expect(text).toContain('**Files Read:** docs/notes.md\n');
    expect(text).toContain('**Files Edited:** src/worker.ts\n');
  });

  it('prints no file line for an empty list or a value that is not a path', async () => {
    for (const stored of [null, '', '   ', '[]', '{"path":"src/worker.ts"}', '7', 'null']) {
      const text = await recentContext(stored, stored);

      expect(text).not.toContain('**Files Read:**');
      expect(text).not.toContain('**Files Edited:**');
    }
  });
});

describe('SearchManager recency window wiring (#4770)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  // One fresh hit (10 days old) and one ancient hit (365 days old) served by
  // the same mocked vector search response, so every window wiring below is judged
  // by whether the ancient match survives the manager's own filtering.
  function makeManager(recencyWindowMs?: number) {
    const newEpoch = Date.now() - 10 * DAY_MS;
    const oldEpoch = Date.now() - 365 * DAY_MS;
    const searchByMeaning = mock(async () => rankedHits('observation', [101, 102], i => [0.2, 0.3][i]));
    const getObservationsByIds = mock((ids: number[]) =>
      ids.map(id => ({ id, created_at_epoch: id === 101 ? newEpoch : oldEpoch }))
    );
    const manager = makeSearchManager({
      search: {
        getVectorScopeIds: (_kind: string, filters: { dateRange?: DateRange }) => {
          const start = Number(filters.dateRange?.start ?? -Infinity);
          return new Set([101, 102].filter(id => (id === 101 ? newEpoch : oldEpoch) >= start));
        },
      },
      store: { getObservationsByIds },
      vectors: { searchByMeaning },
      recencyWindowMs,
    });
    return { manager, searchByMeaning, getObservationsByIds };
  }

  const keptIds = (rows: Array<{ id: number }>) => rows.map(row => row.id);

  // A typed relevance search ranks vector search matches of any age (#6758); the
  // window applies to the per-prompt injection search (`recencyWindow`).
  it('keeps the shipped 90-day window when the constructor gets no window (injection search)', async () => {
    const { manager } = makeManager();
    const results = await manager.search({ query: 'memory', type: 'observations', limit: 10, format: 'json' },
      undefined, { recencyWindow: true });
    expect(keptIds(results.observations)).toEqual([101]);
  });

  it('keeps every match for a typed relevance search (unified search)', async () => {
    const { manager } = makeManager();
    const results = await manager.search({ query: 'memory', type: 'observations', limit: 10, format: 'json' });
    expect(keptIds(results.observations)).toEqual([101, 102]);
  });

  it('keeps every match when the window is disabled with 0 (unified search)', async () => {
    const { manager } = makeManager(0);
    const results = await manager.search({ query: 'memory', type: 'observations', limit: 10, format: 'json' });
    expect(keptIds(results.observations)).toEqual([101, 102]);
  });

  it('honors a custom window of 30 days (injection search)', async () => {
    const { manager } = makeManager(30 * DAY_MS);
    const results = await manager.search({ query: 'memory', type: 'observations', limit: 10, format: 'json' },
      undefined, { recencyWindow: true });
    expect(keptIds(results.observations)).toEqual([101]);
  });

  it('keeps every match when the window is disabled with 0 (timeline vector filter)', async () => {
    const { manager } = makeManager(0);
    const { results: { observations: rows } } = await manager.getOrchestrator().searchVector({
      query: 'memory', searchType: 'observations', orderBy: 'relevance',
    });
    expect(keptIds(rows)).toEqual([101, 102]);
  });

  it('honors a custom window of 30 days (timeline vector filter)', async () => {
    const { manager } = makeManager(30 * DAY_MS);
    const { results: { observations: rows } } = await manager.getOrchestrator().searchVector({
      query: 'memory', searchType: 'observations', orderBy: 'relevance',
    });
    expect(keptIds(rows)).toEqual([101]);
  });

  it('forwards the constructor window to the orchestrator vector search strategy', async () => {
    const disabled = makeManager(0);
    const disabledResult = await disabled.manager.getOrchestrator().search({ query: 'memory', type: 'observations' });
    expect(keptIds(disabledResult.results.observations)).toEqual([101, 102]);

    const custom = makeManager(30 * DAY_MS);
    const customResult = await custom.manager.getOrchestrator().search({ query: 'memory', type: 'observations' });
    expect(keptIds(customResult.results.observations)).toEqual([101]);
  });
});

describe('SearchManager obs_type category scope', () => {
  const resolve = (type: unknown, obsType: unknown) =>
    (makeSearchManager() as unknown as {
      resolveTypeFilters(t: unknown, o: unknown): { category: unknown; effectiveObsType: unknown };
    }).resolveTypeFilters(type, obsType);

  it('scopes a non-empty obs_type to observations', () => {
    expect(resolve(null, 'bugfix')).toEqual({ category: 'observations', effectiveObsType: ['bugfix'] });
  });

  it('keeps a blank repeated obs_type as no filter', () => {
    for (const value of [['', ''], [',', ''], [',,', ' '], ' , ']) {
      expect(resolve(null, value)).toEqual({ category: null, effectiveObsType: undefined });
    }
  });

  it('trims repeated obs_type values without splitting on commas', () => {
    for (const type of [null, 'observations']) {
      expect(resolve(type, [' bugfix ', 'type,with,commas', ' '])).toEqual({
        category: 'observations',
        effectiveObsType: ['bugfix', 'type,with,commas'],
      });
    }
  });

  it('leaves the category selector alone when type names one', () => {
    expect(resolve('sessions', 'bugfix')).toEqual({ category: 'sessions', effectiveObsType: ['bugfix'] });
  });
});
