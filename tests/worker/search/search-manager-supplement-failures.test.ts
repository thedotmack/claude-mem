import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';
import { MeaningSearchUnavailableError } from '../../../src/services/worker/search/errors.js';
import { describe, expect, it } from 'bun:test';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';

const observation = {
  id: 5,
  memory_session_id: 'memory',
  project: 'app',
  type: 'discovery',
  title: 'Semantic memory match',
  created_at: new Date().toISOString(),
  created_at_epoch: Date.now(),
};

function fixture(options: {
  semanticMatch?: boolean;
  sqliteFailure?: Error;
  vectorFailure?: Error;
  sessions?: Array<{ id: number }>;
} = {}) {
  const calls = { observations: 0, sessions: 0 };
  const manager = new SearchManager({
    getVectorScopeIds: () => undefined,
    searchObservations() { calls.observations++; return []; },
    searchSessions() {
      calls.sessions++;
      if (options.sqliteFailure) throw options.sqliteFailure;
      return options.sessions ?? [];
    },
    searchUserPrompts: () => [],
  } as any, {
    getObservationsByIds: () => [observation],
    getSessionSummariesByIds: (ids: number[]) => options.sessions?.filter(row => ids.includes(row.id)) ?? [],
    getUserPromptsByIds: () => [],
    getProjectReadKeys: (projects: string[]) => projects,
  } as any, {
    ...fixedVectorSearch(),
    async searchByMeaning() {
      if (options.vectorFailure) throw options.vectorFailure;
      return options.semanticMatch === false ? [] : rankedHits('observation', [observation.id]);
    },
  } as any, {} as any, {} as any);
  return { manager, calls };
}

const searchArgs = {
  query: 'memory',
  type: ['observations', 'sessions'],
  project: 'app',
  format: 'json',
  limit: 10,
};

describe('SearchManager SQLite supplementation failures', () => {
  it('propagates a failed category refill without discarding semantic matches in a second keyword fallback', async () => {
    const failure = new Error('database is locked');
    const { manager, calls } = fixture({ sqliteFailure: failure });
    let caught: unknown;
    try { await manager.search(searchArgs); }
    catch (error) { caught = error; }
    expect(caught).toBe(failure);
    // Relevance order reads the keyword leg of every requested category (#6539).
    expect(calls).toEqual({ observations: 1, sessions: 1 });
  });

  it('propagates a failed SQLite search after a successful zero-match vector search response', async () => {
    const failure = new Error('database disk image is malformed');
    const { manager, calls } = fixture({ semanticMatch: false, sqliteFailure: failure });
    let caught: unknown;
    try { await manager.search(searchArgs); }
    catch (error) { caught = error; }
    expect(caught).toBe(failure);
    expect(calls).toEqual({ observations: 1, sessions: 1 });
  });

  it('preserves semantic matches and telemetry for successful empty or populated refills', async () => {
    for (const sessions of [[], [{ id: 7 }]]) {
      const { manager, calls } = fixture({ sessions });
      const telemetry: SearchTelemetryEnvelope = {};
      const result = await manager.search(searchArgs, telemetry);
      expect(result.observations).toEqual([observation]);
      expect(result.sessions).toEqual(sessions);
      expect(result.totalResults).toBe(1 + sessions.length);
      expect(calls).toEqual({ observations: 1, sessions: 1 });
      expect(telemetry.search_strategy).toBe(sessions.length ? 'hybrid' : 'vector');
      expect(telemetry.vector_available).toBe(true);
    }
  });

  it('reports an error when neither the vector path nor the keyword fallback can produce results', async () => {
    const { manager, calls } = fixture({
      vectorFailure: new MeaningSearchUnavailableError('Embedding runtime unavailable'),
      sqliteFailure: new Error('keyword fallback unavailable'),
    });
    const telemetry: SearchTelemetryEnvelope = {};
    await expect(manager.search(searchArgs, telemetry)).rejects.toMatchObject({ code: 'KEYWORD_SEARCH_FAILED' });
    expect(calls).toEqual({ observations: 1, sessions: 1 });
    expect(telemetry.search_strategy).toBe('fts');
    expect(telemetry.vector_available).toBe(false);
  });
});
