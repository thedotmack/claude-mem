import type { VectorSearchSource } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { describe, it, expect, mock } from 'bun:test';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

const observation = {
  id: 21,
  memory_session_id: 'cursor-memory',
  project: 'orchestrator-project',
  text: null,
  type: 'discovery',
  title: 'cursor sqlite fallback',
  subtitle: null,
  facts: '[]',
  narrative: 'fallback through sqlite strategy',
  concepts: '[]',
  files_read: '[]',
  files_modified: '[]',
  prompt_number: 1,
  discovery_tokens: 0,
  created_at: '2025-01-01T00:00:00.000Z',
  created_at_epoch: 1735689600000,
};

describe('SearchOrchestrator vector search zero fallback', () => {
  it('normalizes date_from/date_to filters into dateRange for SQLite search', async () => {
    const searchObservations = mock(() => [observation]);
    const orchestrator = new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations,
        searchSessions: mock(() => []),
        searchUserPrompts: mock(() => []),
      } as any,
      {} as any,
      null,
    );

    const result = await orchestrator.search({
      searchType: 'observations',
      date_from: '2025-01-01',
      date_to: '2025-01-31',
    });

    expect(searchObservations).toHaveBeenCalledWith(undefined, expect.objectContaining({
      dateRange: {
        start: '2025-01-01',
        end: '2025-01-31',
      },
    }));
    expect(result.usedVector).toBe(false);
    expect(result.strategy).toBe('sqlite');
    expect(result.results.observations).toEqual([observation]);
  });

  it('falls back to SQLiteStrategy when platform-scoped vector search search returns no rows', async () => {
    const searchByMeaning = mock(async () => []);
    const searchObservations = mock(() => [observation]);
    const orchestrator = new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations,
        searchSessions: mock(() => []),
        searchUserPrompts: mock(() => []),
      } as any,
      {
        getObservationsByIds: mock(() => []),
        getSessionSummariesByIds: mock(() => []),
        getUserPromptsByIds: mock(() => []),
        getProjectReadKeys: (projects: string[]) => projects,
      } as any,
      { ...fixedVectorSearch(), searchByMeaning },
    );

    const result = await orchestrator.search({
      query: 'legacy docs',
      searchType: 'observations',
      project: 'orchestrator-project',
      platform_source: 'Cursor',
      limit: 5,
    });

    expect(searchByMeaning).toHaveBeenCalledWith('legacy docs', expect.objectContaining({ kinds: ['observation'] }), 100, undefined);
    expect(searchObservations).toHaveBeenCalledWith('legacy docs', expect.objectContaining({
      project: 'orchestrator-project',
      platformSource: 'cursor',
    }));
    expect(result.usedVector).toBe(false);
    expect(result.strategy).toBe('sqlite');
    expect(result.results.observations).toEqual([observation]);
  });

  it('keeps non-empty vector search matches final', async () => {
    const recentObservation = { ...observation, created_at_epoch: Date.now() };
    const searchByMeaning = mock(async () => rankedHits('observation', [21]));
    const searchObservations = mock(() => [observation]);
    const orchestrator = new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations,
        searchSessions: mock(() => []),
        searchUserPrompts: mock(() => []),
      } as any,
      {
        getObservationsByIds: mock(() => [recentObservation]),
        getSessionSummariesByIds: mock(() => []),
        getUserPromptsByIds: mock(() => []),
        getProjectReadKeys: (projects: string[]) => projects,
      } as any,
      { ...fixedVectorSearch(), searchByMeaning },
    );

    const result = await orchestrator.search({
      query: 'legacy docs',
      searchType: 'observations',
      project: 'orchestrator-project',
      limit: 5,
    });

    expect(searchObservations).not.toHaveBeenCalled();
    expect(result.usedVector).toBe(true);
    expect(result.strategy).toBe('vector');
    expect(result.results.observations).toEqual([recentObservation]);
  });
});

/**
 * Regression coverage for #4284: vectorSearch is null when vector search is turned off
 * (CLAUDE_MEM_SEARCH_BY_MEANING=false). `executeWithFallback` must then run the
 * SQLite/FTS5 strategy for queries instead of returning an empty result that
 * reads as "no matches". Before the fix this branch returned
 * `{observations:[], sessions:[], prompts:[]}` for every query, so a
 * query-filtered knowledge corpus was built empty.
 */
describe('SearchOrchestrator vectorSearch=null fallback (#4284)', () => {
  it('runs SQLite strategy for a query when vectorSearch is null and SQLite returns matches', async () => {
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const orchestrator = new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations,
        searchSessions,
        searchUserPrompts,
      } as any,
      { getProjectReadKeys: (projects: string[]) => projects } as any,
      null,
    );

    const result = await orchestrator.search({
      query: 'cursor sqlite fallback',
      searchType: 'observations',
      project: 'orchestrator-project',
      limit: 5,
    });

    expect(searchObservations).toHaveBeenCalledWith('cursor sqlite fallback', expect.objectContaining({
      project: 'orchestrator-project',
      limit: 5,
    }));
    expect(result.usedVector).toBe(false);
    expect(result.strategy).toBe('sqlite');
    expect(result.results.observations).toEqual([observation]);
    expect(result.results.sessions).toEqual([]);
    expect(result.results.prompts).toEqual([]);
  });

  it('forwards query text to SQLite when vectorSearch is null and searchType=all', async () => {
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const orchestrator = new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations,
        searchSessions,
        searchUserPrompts,
      } as any,
      { getProjectReadKeys: (projects: string[]) => projects } as any,
      null,
    );

    const result = await orchestrator.search({
      query: 'cursor sqlite fallback',
      searchType: 'all',
      project: 'orchestrator-project',
      limit: 5,
    });

    expect(searchObservations).toHaveBeenCalledWith('cursor sqlite fallback', expect.objectContaining({
      project: 'orchestrator-project',
    }));
    expect(searchSessions).toHaveBeenCalledWith('cursor sqlite fallback', expect.anything());
    expect(searchUserPrompts).toHaveBeenCalledWith('cursor sqlite fallback', expect.anything());
    expect(result.usedVector).toBe(false);
    expect(result.strategy).toBe('sqlite');
    expect(result.results.observations).toEqual([observation]);
  });
});

describe('SearchOrchestrator per-category SQLite supplement', () => {
  const userPrompt = {
    id: 7,
    content_session_id: 'session-7',
    prompt_number: 1,
    prompt_text: 'テストを実行して',
    created_at: '2025-01-01T00:00:00.000Z',
    created_at_epoch: Date.now(),
  };

  function buildOrchestrator(mocks: {
    searchObservations?: ReturnType<typeof mock>;
    searchSessions?: ReturnType<typeof mock>;
    searchUserPrompts?: ReturnType<typeof mock>;
    searchByMeaning: ReturnType<typeof mock>;
    getUserPromptsByIds?: ReturnType<typeof mock>;
    getObservationsByIds?: ReturnType<typeof mock>;
    status?: VectorSearchSource['status'];
  }) {
    return new SearchOrchestrator(
      {
        getVectorScopeIds: () => undefined,
        searchObservations: mocks.searchObservations ?? mock(() => []),
        searchSessions: mocks.searchSessions ?? mock(() => []),
        searchUserPrompts: mocks.searchUserPrompts ?? mock(() => []),
      } as any,
      {
        getObservationsByIds: mocks.getObservationsByIds ?? mock(() => []),
        getSessionSummariesByIds: mock(() => []),
        getUserPromptsByIds: mocks.getUserPromptsByIds ?? mock(() => []),
        getProjectReadKeys: (projects: string[]) => projects,
      } as any,
      { ...fixedVectorSearch(), searchByMeaning: mocks.searchByMeaning, ...(mocks.status && { status: mocks.status }) },
    );
  }

  it('supplements empty observations from SQLite FTS when vector search only returns prompts (CJK query)', async () => {
    const searchByMeaning = mock(async () => rankedHits('prompt', [7]));
    const searchObservations = mock(() => [observation]);
    const getUserPromptsByIds = mock(() => [userPrompt]);
    const orchestrator = buildOrchestrator({ searchByMeaning, searchObservations, getUserPromptsByIds });

    const result = await orchestrator.search({
      query: 'テスト',
      searchType: 'all',
      limit: 5,
    });

    expect(searchObservations).toHaveBeenCalledWith('テスト', expect.objectContaining({ limit: 5 }));
    expect(result.usedVector).toBe(true);
    expect(result.strategy).toBe('hybrid');
    expect(result.results.observations).toEqual([observation]);
    expect(result.results.prompts).toEqual([userPrompt]);
  });

  it('does not supplement categories that were not requested', async () => {
    const searchByMeaning = mock(async () => rankedHits('prompt', [7]));
    const searchObservations = mock(() => [observation]);
    const searchSessions = mock(() => []);
    const getUserPromptsByIds = mock(() => [userPrompt]);
    const orchestrator = buildOrchestrator({ searchByMeaning, searchObservations, searchSessions, getUserPromptsByIds });

    const result = await orchestrator.search({
      query: 'テスト',
      searchType: 'prompts',
      limit: 5,
    });

    expect(searchObservations).not.toHaveBeenCalled();
    expect(searchSessions).not.toHaveBeenCalled();
    expect(result.results.observations).toHaveLength(0);
  });

  it('keeps chroma strategy when supplement also finds nothing', async () => {
    const searchByMeaning = mock(async () => rankedHits('prompt', [7]));
    const searchObservations = mock(() => []);
    const getUserPromptsByIds = mock(() => [userPrompt]);
    const orchestrator = buildOrchestrator({ searchByMeaning, searchObservations, getUserPromptsByIds });

    const result = await orchestrator.search({
      query: 'テスト',
      searchType: 'all',
      limit: 5,
    });

    expect(searchObservations).toHaveBeenCalled();
    expect(result.usedVector).toBe(true);
    expect(result.strategy).toBe('vector');
    expect(result.results.prompts).toEqual([userPrompt]);
    expect(result.results.observations).toHaveLength(0);
    const supplementOptions = (searchObservations.mock.calls[0] as any[])[1];
    expect(supplementOptions.dateRange).toBeUndefined();
  });

  it('preserves an explicit dateRange in supplement queries', async () => {
    const searchByMeaning = mock(async () => rankedHits('prompt', [7]));
    const searchObservations = mock(() => []);
    const getUserPromptsByIds = mock(() => [userPrompt]);
    const orchestrator = buildOrchestrator({ searchByMeaning, searchObservations, getUserPromptsByIds });

    const dateRange = { start: 123, end: 456 };
    await orchestrator.search({
      query: 'テスト',
      searchType: 'all',
      limit: 5,
      dateRange,
    });

    expect(searchObservations).toHaveBeenCalledWith('テスト', expect.objectContaining({
      dateRange,
    }));
  });

  it('sorts supplemented partial pages by date_desc when orderBy is omitted', async () => {
    const now = Date.now();
    const oldest = { ...observation, id: 1, title: 'oldest', created_at_epoch: now - 5_000 };
    const middle = { ...observation, id: 2, title: 'middle', created_at_epoch: now - 2_000 };
    const newest = { ...observation, id: 3, title: 'newest', created_at_epoch: now - 1_000 };

    // Only `oldest` has vectors yet, so the semantic page is partial (< limit)
    // while the index is being built, and SQLite refills it.
    const searchByMeaning = mock(async () => rankedHits('observation', [1]));
    const status = () => ({ state: 'loading' as const, model: null, indexed: 1, total: 3 });
    const getObservationsByIds = mock((ids: number[]) => (ids.includes(1) ? [oldest] : []));
    const searchObservations = mock(() => [newest, middle, oldest]);
    const orchestrator = buildOrchestrator({ searchByMeaning, status, searchObservations, getObservationsByIds });

    const implicitDefault = await orchestrator.search({
      query: 'auth',
      searchType: 'observations',
      project: 'orchestrator-project',
      limit: 2,
    });
    const explicitDesc = await orchestrator.search({
      query: 'auth',
      searchType: 'observations',
      project: 'orchestrator-project',
      limit: 2,
      orderBy: 'date_desc',
    });

    expect(implicitDefault.strategy).toBe('hybrid');
    expect(implicitDefault.results.observations.map(row => row.id)).toEqual([3, 2]);
    expect(implicitDefault.results.observations.map(row => row.id)).toEqual(
      explicitDesc.results.observations.map(row => row.id),
    );
  });
});
