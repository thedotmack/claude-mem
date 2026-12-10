import { describe, it, expect, mock, beforeEach } from 'bun:test';
import { SQLiteSearchStrategy } from '../../../../src/services/worker/search/strategies/SQLiteSearchStrategy.js';
import { SearchOrchestrator } from '../../../../src/services/worker/search/SearchOrchestrator.js';
import type { ContextReadWorkerClient } from '../../../../src/services/context/ContextReadWorkerClient.js';
import type { StrategySearchOptions, ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult } from '../../../../src/services/worker/search/types.js';

const mockObservation: ObservationSearchResult = {
  id: 1,
  memory_session_id: 'session-123',
  project: 'test-project',
  text: 'Test observation text',
  type: 'decision',
  title: 'Test Decision',
  subtitle: 'A test subtitle',
  facts: '["fact1", "fact2"]',
  narrative: 'Test narrative',
  concepts: '["concept1", "concept2"]',
  files_read: '["file1.ts"]',
  files_modified: '["file2.ts"]',
  prompt_number: 1,
  discovery_tokens: 100,
  created_at: '2025-01-01T12:00:00.000Z',
  created_at_epoch: 1735732800000
};

const mockSession: SessionSummarySearchResult = {
  id: 1,
  memory_session_id: 'session-123',
  project: 'test-project',
  request: 'Test request',
  investigated: 'Test investigated',
  learned: 'Test learned',
  completed: 'Test completed',
  next_steps: 'Test next steps',
  files_read: '["file1.ts"]',
  files_edited: '["file2.ts"]',
  notes: 'Test notes',
  prompt_number: 1,
  discovery_tokens: 500,
  created_at: '2025-01-01T12:00:00.000Z',
  created_at_epoch: 1735732800000
};

const mockPrompt: UserPromptSearchResult = {
  id: 1,
  content_session_id: 'content-session-123',
  prompt_number: 1,
  prompt_text: 'Test prompt text',
  created_at: '2025-01-01T12:00:00.000Z',
  created_at_epoch: 1735732800000
};

/**
 * #7019: a text query's keyword legs (FTS5 match plus the substring/any-term
 * fallbacks) do per-term work that grows with the prompt length. When the
 * strategy is wired to a context reader, the legs must run on the reader
 * thread instead of the worker's event loop.
 */
describe('SQLiteSearchStrategy context-reader offload', () => {
  let mockSessionSearch: any;
  let mockReader: ContextReadWorkerClient;

  beforeEach(() => {
    mockSessionSearch = {
      searchObservations: mock(() => [mockObservation]),
      searchSessions: mock(() => [mockSession]),
      searchUserPrompts: mock(() => [mockPrompt]),
      findByFile: mock(() => ({ observations: [mockObservation], sessions: [mockSession] }))
    };
    mockReader = {
      searchObservations: mock(async () => [mockObservation]),
      searchSessions: mock(async () => [mockSession]),
      searchUserPrompts: mock(async () => [mockPrompt])
    } as unknown as ContextReadWorkerClient;
  });

  it('runs text-query keyword legs on the reader, not sessionSearch', async () => {
    const strategy = new SQLiteSearchStrategy(mockSessionSearch, mockReader);
    const options: StrategySearchOptions = { query: 'a natural language prompt with many words', limit: 5 };

    const result = await strategy.search(options);

    expect(mockReader.searchObservations).toHaveBeenCalledTimes(1);
    expect(mockSessionSearch.searchObservations).not.toHaveBeenCalled();
    expect(result.results.observations).toEqual([mockObservation]);
    expect(result.strategy).toBe('sqlite');
  });

  it('keeps filter-only reads inline on sessionSearch', async () => {
    const strategy = new SQLiteSearchStrategy(mockSessionSearch, mockReader);
    const options: StrategySearchOptions = { searchType: 'observations', limit: 5 };

    const result = await strategy.search(options);

    expect(mockReader.searchObservations).not.toHaveBeenCalled();
    expect(mockSessionSearch.searchObservations).toHaveBeenCalledTimes(1);
    expect(result.results.observations).toEqual([mockObservation]);
  });

  it('keeps the historical inline behavior when no reader is wired', async () => {
    const strategy = new SQLiteSearchStrategy(mockSessionSearch);
    const options: StrategySearchOptions = { query: 'some prompt', limit: 5 };

    const result = await strategy.search(options);

    expect(mockSessionSearch.searchObservations).toHaveBeenCalledTimes(1);
    expect(result.results.observations).toEqual([mockObservation]);
  });

  it('only reads the categories the caller requested', async () => {
    const strategy = new SQLiteSearchStrategy(mockSessionSearch, mockReader);
    const options: StrategySearchOptions = { query: 'some prompt', searchType: 'observations', limit: 5 };

    await strategy.search(options);

    expect(mockReader.searchObservations).toHaveBeenCalledTimes(1);
    expect(mockReader.searchSessions).not.toHaveBeenCalled();
    expect(mockReader.searchUserPrompts).not.toHaveBeenCalled();
  });

  it('propagates a reader failure like an inline failure', async () => {
    (mockReader.searchObservations as any) = mock(async () => {
      throw new Error('reader exploded');
    });
    const strategy = new SQLiteSearchStrategy(mockSessionSearch, mockReader);
    const options: StrategySearchOptions = { query: 'some prompt', searchType: 'observations', limit: 5 };

    expect(strategy.search(options)).rejects.toThrow('reader exploded');
    expect(mockSessionSearch.searchObservations).not.toHaveBeenCalled();
  });

  it('receives the reader through SearchOrchestrator wiring', async () => {
    const orchestrator = new SearchOrchestrator(
      mockSessionSearch,
      {} as any,
      null,
      undefined,
      undefined,
      mockReader
    );
    const options: StrategySearchOptions = { query: 'a natural language prompt', searchType: 'observations', limit: 5 };

    const result = await orchestrator.search(options as any);

    expect(mockReader.searchObservations).toHaveBeenCalledTimes(1);
    expect(mockSessionSearch.searchObservations).not.toHaveBeenCalled();
    expect(result.results.observations).toEqual([mockObservation]);
  });
});
