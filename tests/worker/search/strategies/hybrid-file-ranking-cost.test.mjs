import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridSearchStrategy } from '../../../../src/services/worker/search/strategies/HybridSearchStrategy.js';

function fixture(ids, ranking) {
  const observations = ids.map(id => ({ id, created_at_epoch: id }));
  const sessions = [{ id: 8 }];
  const strategy = new HybridSearchStrategy(
    { searchByMeaning: async () => ranking.map(id => ({ id, kind: 'observation', distance: 0, similarity: 1 })) },
    {
      getProjectReadKeys: projects => projects,
      db: { transaction: operation => operation },
      getObservationsByIds: ids => ids.map(id => ({ id, created_at_epoch: id })),
    },
    {
      findByFile: () => ({ observations, sessions }),
      findFileObservationIds: () => new Set([...ids].sort((a, b) => b - a)),
      findFileSessions: () => sessions,
    },
  );
  return { strategy, sessions };
}

test('semantic ranks precede remaining metadata matches without duplicates', async () => {
  const f = fixture([1, 2, 3, 4, 2], [3, 3, 999, 1]);
  const result = await f.strategy.findByFile('src/main.ts', { limit: 10 });
  assert.deepEqual(result.observations.map(row => row.id), [3, 1, 4, 2]);
  assert.equal(result.sessions, f.sessions);
  assert.equal(result.usedVector, true);
});

test('an explicit date order keeps the storage ordering', async () => {
  const f = fixture([1, 2, 3], [3, 1]);
  const result = await f.strategy.findByFile('src/main.ts', { limit: 10, orderBy: 'date_asc' });
  assert.deepEqual(result.observations.map(row => row.id), [1, 2, 3]);
});

test('empty semantic intersection retains metadata fallback ordering and limit', async () => {
  const f = fixture([1, 3, 2], [999]);
  const result = await f.strategy.findByFile('src/main.ts', { limit: 2 });
  assert.deepEqual(result.observations.map(row => row.id), [3, 2]);
  assert.equal(result.usedVector, false);
});

test('large file histories retain every metadata match and the semantic prefix', async () => {
  const ids = Array.from({ length: 50000 }, (_, index) => index + 1);
  const f = fixture(ids, [50000, 3, 50000, 1]);
  const result = await f.strategy.findByFile('src/main.ts', { limit: ids.length });
  assert.equal(result.observations.length, ids.length);
  assert.deepEqual(result.observations.slice(0, 5).map(row => row.id), [50000, 3, 1, 49999, 49998]);
  assert.equal(new Set(result.observations.map(row => row.id)).size, ids.length);
});
