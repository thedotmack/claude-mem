import { afterEach, expect, it, mock, spyOn } from 'bun:test';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { replaceObservationFileIndex } from '../../../../src/services/sqlite/observations/files.js';
import { HybridSearchStrategy } from '../../../../src/services/worker/search/strategies/HybridSearchStrategy.js';
import { MeaningSearchUnavailableError } from '../../../../src/services/worker/search/errors.js';
import { fixedVectorSearch, rankedHits } from '../../../helpers/vector-search.js';

let store: SessionStore;
afterEach(() => store?.close());

function fixture() {
  store = new SessionStore(':memory:');
  const id = store.createSDKSession('content', 'app', 'prompt', undefined, 'cursor');
  store.ensureMemorySessionIdRegistered(id, 'memory');
  for (let number = 1; number <= 3; number++) {
    store.storeObservation('memory', 'app', {
      type: 'discovery', title: `Observation ${number}`, subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: ['src/auth.ts'], files_modified: [],
    }, number, 0, number * 1000);
  }
  store.importSessionSummary({
    memory_session_id: 'memory', project: 'app', request: 'Summary',
    investigated: null, learned: null, completed: null, next_steps: null, notes: null,
    files_read: '["src/auth.ts"]', files_edited: null, prompt_number: 1, discovery_tokens: 0,
    created_at: new Date(1000).toISOString(), created_at_epoch: 1000,
  });
  return new SessionSearch(store.db);
}

it('uses the SQLite file scope to rank and preserve all matching observations', async () => {
  const search = fixture();
  const findFileObservationIds = spyOn(search, 'findFileObservationIds');
  spyOn(store, 'getProjectReadKeys').mockReturnValue(['app', 'App', 'app/worktree']);
  const vectors = fixedVectorSearch(rankedHits('observation', [42, 3, 1]));
  const searchByMeaning = mock(vectors.searchByMeaning);
  const strategy = new HybridSearchStrategy({ ...vectors, searchByMeaning }, store, search);
  const result = await strategy.findByFile('src/auth.ts', { project: 'app', platformSource: 'cursor' });
  expect(findFileObservationIds).toHaveBeenCalledWith('src/auth.ts', expect.objectContaining({
    projects: ['app', 'App', 'app/worktree'], platformSource: 'cursor',
  }));
  expect(searchByMeaning).toHaveBeenCalledWith('src/auth.ts', {
    kinds: ['observation'], allowedIds: new Map([['observation', new Set([1, 2, 3])]]),
  }, 3);
  expect(result.observations.map(row => row.id)).toEqual([3, 1, 2]);
  expect(result.sessions.map(row => row.request)).toEqual(['Summary']);
  expect(result.usedVector).toBe(true);
});

it('rechecks the file scope when a matching row is edited during embedding', async () => {
  const search = fixture();
  const vectors = fixedVectorSearch();
  vectors.searchByMeaning = async () => {
    store.db.run("UPDATE observations SET files_read = '[]' WHERE id = 1");
    replaceObservationFileIndex(store.db, 1, '[]', '[]');
    return rankedHits('observation', [1, 2]);
  };
  const strategy = new HybridSearchStrategy(vectors, store, search);
  const result = await strategy.findByFile('src/auth.ts', {});
  expect(result.observations.map(row => row.id)).toEqual([2, 3]);
});

it('returns the SQLite page on an embedding error and never retries', async () => {
  const search = fixture();
  const vectors = fixedVectorSearch();
  const searchByMeaning = mock(async () => { throw new MeaningSearchUnavailableError('offline'); });
  const strategy = new HybridSearchStrategy({ ...vectors, searchByMeaning }, store, search);
  const result = await strategy.findByFile('src/auth.ts', { offset: 1, limit: 1 });
  expect(result.observations.map(row => row.id)).toEqual([2]);
  expect(result.usedVector).toBe(false);
  expect(result.keywordFallback).toBe(true);
  expect(searchByMeaning).toHaveBeenCalledTimes(1);
});
