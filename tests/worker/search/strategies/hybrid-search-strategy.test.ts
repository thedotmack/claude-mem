import { expect, it, mock } from 'bun:test';
import { HybridSearchStrategy } from '../../../../src/services/worker/search/strategies/HybridSearchStrategy.js';
import { MeaningSearchUnavailableError } from '../../../../src/services/worker/search/errors.js';
import { fixedVectorSearch, rankedHits } from '../../../helpers/vector-search.js';

const observations = [1, 2, 3].map(id => ({ id, created_at_epoch: id }));
const sessions = [{ id: 9 }];

it('uses the SQLite file scope to rank and preserve all matching observations', async () => {
  const findByFile = mock(() => ({ observations, sessions }));
  const vectors = fixedVectorSearch(rankedHits('observation', [42, 3, 1]));
  const searchByMeaning = mock(vectors.searchByMeaning);
  const strategy = new HybridSearchStrategy({ ...vectors, searchByMeaning }, {
    getProjectReadKeys: () => ['app', 'App', 'app/worktree'],
  } as any, { findByFile } as any);
  const result = await strategy.findByFile('src/auth.ts', { project: 'app', platformSource: 'cursor' });
  expect(findByFile).toHaveBeenCalledWith('src/auth.ts', expect.objectContaining({
    projects: ['app', 'App', 'app/worktree'], platformSource: 'cursor',
  }));
  expect(searchByMeaning).toHaveBeenCalledWith('src/auth.ts', {
    kinds: ['observation'], allowedIds: new Map([['observation', new Set([1, 2, 3])]]),
  }, 3);
  expect(result.observations.map(row => row.id)).toEqual([3, 1, 2]);
  expect(result.sessions).toBe(sessions);
  expect(result.usedVector).toBe(true);
});

it('rechecks the SQLite file page when a matching row is deleted during embedding', async () => {
  const findByFile = mock(() => ({ observations, sessions }));
  const vectors = fixedVectorSearch();
  vectors.searchByMeaning = async () => {
    findByFile.mockImplementation(() => ({ observations: observations.slice(1), sessions }));
    return rankedHits('observation', [1, 2]);
  };
  const strategy = new HybridSearchStrategy(vectors, {} as any, { findByFile } as any);
  const result = await strategy.findByFile('src/auth.ts', {});
  expect(result.observations.map(row => row.id)).toEqual([2, 3]);
});

it('returns the SQLite page on an embedding error and never retries', async () => {
  const vectors = fixedVectorSearch();
  const searchByMeaning = mock(async () => { throw new MeaningSearchUnavailableError('offline'); });
  const strategy = new HybridSearchStrategy({ ...vectors, searchByMeaning }, {} as any, {
    findByFile: () => ({ observations, sessions }),
  } as any);
  expect(await strategy.findByFile('src/auth.ts', {})).toEqual({
    observations: [...observations].reverse(), sessions, usedVector: false, keywordFallback: true,
  });
  expect(searchByMeaning).toHaveBeenCalledTimes(1);
});
