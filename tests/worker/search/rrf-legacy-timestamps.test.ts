import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

describe('hybrid relevance with legacy observation timestamps', () => {
  it('keeps the newer memory on the first page when the fusion scores tie', async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('content', 'search-project', 'ask');
      store.ensureMemorySessionIdRegistered(session, 'memory');
      const newerEpoch = Date.parse('2026-01-02T00:00:00Z');
      const olderEpoch = Date.parse('2025-01-01T00:00:00Z');
      const save = (epoch: number) => store.storeObservation('memory', 'search-project', {
        type: 'discovery', title: `Authentication finding ${epoch}`, subtitle: null,
        narrative: 'Authentication investigation', facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch).id;
      const newer = save(newerEpoch);
      const older = save(olderEpoch);
      // Older installs left some epoch columns in seconds. Preserve the ISO
      // timestamp and content, changing only that historical storage unit.
      store.db.prepare('UPDATE observations SET created_at_epoch = ? WHERE id = ?')
        .run(newerEpoch / 1000, newer);
      const sqlite = new SessionSearch(store.db);
      const keyword = sqlite.searchObservations('Authentication', { project: 'search-project' });
      expect(keyword).toHaveLength(2);
      // Reversed rankings give both rows exactly 1/61 + 1/62, leaving recency
      // to decide which observation fills a one-result page.
      const semantic = [...keyword].reverse();
      const chroma = Object.create(ChromaSync.prototype) as ChromaSync;
      chroma.queryChroma = async () => ({
        ids: semantic.map(row => row.id), distances: [0.1, 0.2],
        metadatas: semantic.map(row => ({
          sqlite_id: row.id, doc_type: 'observation', project: 'search-project',
          platform_source: 'claude', created_at_epoch: row.created_at_epoch,
        })),
      });
      const search = new SearchOrchestrator(sqlite, store, chroma);
      const query = {
        query: 'Authentication', project: 'search-project', searchType: 'observations',
        orderBy: 'relevance', ignoreDefaultRecencyWindow: true, limit: 1,
      };
      const first = await search.search(query);
      const second = await search.search({ ...query, offset: 1 });
      expect(first.results.observations.map(row => row.id)).toEqual([newer]);
      expect(second.results.observations.map(row => row.id)).toEqual([older]);
      expect(store.getObservationById(newer)?.created_at_epoch).toBe(newerEpoch / 1000);
      expect(store.getObservationById(older)?.created_at_epoch).toBe(olderEpoch);
    } finally {
      store.close();
    }
  });
});
