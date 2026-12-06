import { expect, it } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { insertTestVectors, sqliteVectorSearch } from '../../helpers/vector-search.js';

it('counts documents once in the exact vector window, even when a document has four strong chunks', async () => {
  const store = new SessionStore(':memory:');
  try {
    const sid = store.createSDKSession('content', 'project', 'prompt');
    store.ensureMemorySessionIdRegistered(sid, 'memory');
    const best = Float32Array.of(1, 0);
    const now = Date.now();
    for (let i = 0; i < 120; i++) {
      const title = 'Stored record ' + i;
      const id = store.storeObservation('memory', 'project', {
        title, type: 'discovery', subtitle: null, facts: [], narrative: null,
        files_read: [], files_modified: [], concepts: [],
      }, i + 1, 0, now - i).id;
      const similar = Float32Array.of(Math.cos(i / 100), Math.sin(i / 100));
      insertTestVectors(store.db, 'observation', id, ...(i === 0 ? [best, best, best, best] : [similar]));
    }
    const vectors = sqliteVectorSearch(store.db);
    const hits = await vectors.searchByMeaning('paraphrase', { kinds: ['observation'] }, 100);
    expect(hits).toHaveLength(100);
    expect(new Set(hits.map(hit => hit.id)).size).toBe(100);
    expect(hits.some(hit => hit.id === 1)).toBe(true);
    const search = new SearchOrchestrator(new SessionSearch(store.db), store, vectors);
    const args = { query: 'paraphrase', project: 'project', searchType: 'observations', orderBy: 'relevance', limit: 2 } as const;
    const first = await search.search(args);
    const second = await search.search({ ...args, offset: 2 });
    expect(first.results.observations.map(row => row.id)).toEqual(hits.slice(0, 2).map(hit => hit.id));
    expect(second.results.observations.map(row => row.id)).toEqual(hits.slice(2, 4).map(hit => hit.id));
  } finally {
    store.close();
  }
});
