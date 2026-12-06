import { expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { insertTestVectors, sqliteVectorSearch } from '../../helpers/vector-search.js';
import type { StrategySearchOptions } from '../../../src/services/worker/search/types.js';

for (const filter of ['recency', 'dateRange', 'obsType', 'concepts', 'files'] as const) {
  it('filters ' + filter + ' before vector ranking and hydration', async () => {
    const store = new SessionStore(':memory:');
    try {
      const sid = store.createSDKSession('content', 'project', 'prompt');
      store.ensureMemorySessionIdRegistered(sid, 'memory');
      const now = Date.now();
      const old = (filter === 'recency' || filter === 'dateRange') ? now - 120 * 86_400_000 : now;
      const seed = (i: number, included: boolean) => {
        const id = store.storeObservation('memory', 'project', {
          title: 'Record ' + i, type: included ? 'decision' : 'discovery',
          subtitle: null, facts: [], narrative: 'A paraphrase',
          files_read: [included ? 'src/target.ts' : 'src/other.ts'], files_modified: [],
          concepts: [included ? 'target' : 'other'],
        }, i + 1, 0, included ? now : old).id;
        insertTestVectors(store.db, 'observation', id, included ? Float32Array.of(0, 1) : Float32Array.of(1, 0));
        return id;
      };
      const excluded = Array.from({ length: 105 }, (_, i) => seed(i, false));
      const wanted = [seed(105, true), seed(106, true), seed(107, true)].reverse();
      const vector = sqliteVectorSearch(store.db);
      const score = spyOn(vector, 'searchByMeaning');
      const hydrate = spyOn(store, 'getObservationsByIds');
      const manager = new SearchManager(new SessionSearch(store.db), store, vector, new FormattingService(), new TimelineService());
      const filters: Record<typeof filter, Partial<StrategySearchOptions>> = {
        recency: {}, dateRange: { dateRange: { start: now - 86_400_000 } },
        obsType: { obsType: 'decision' }, concepts: { concepts: 'target' }, files: { files: 'src/target.ts' },
      };
      const args = {
        query: 'needle', project: 'project', orderBy: 'relevance',
        searchType: 'observations', limit: 2, ...filters[filter],
      } as const;
      const first = await manager.getOrchestrator().search(args);
      const next = await manager.getOrchestrator().search({ ...args, offset: 2 });
      expect(first.results.observations.map(row => row.id)).toEqual(wanted.slice(0, 2));
      expect(next.results.observations.map(row => row.id)).toEqual(wanted.slice(2));
      for (const call of score.mock.calls) {
        const scope = call[1].allowedIds?.get('observation');
        expect([...wanted, ...excluded].filter(id => scope?.has(id))).toEqual(wanted);
      }
      expect(hydrate.mock.calls.map(([ids, options]) => [ids, options?.projection])).toEqual([
        [wanted, 'rank'], [wanted.slice(0, 2), undefined],
        [wanted, 'rank'], [wanted.slice(2), undefined],
      ]);
    } finally {
      store.close();
    }
  });
}
