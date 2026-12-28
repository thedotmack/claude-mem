import { VectorCache } from '../../../src/services/vector/VectorCache.js';
import { createMeaningSearchIndex } from '../../../src/services/vector/VectorIndexer.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { SearchManager, type SearchTelemetryEnvelope } from '../../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { VectorSearchStrategy } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import type { ObservationSearchResult } from '../../../src/services/sqlite/types.js';
import type { EvalContext, RankQuery } from './arm.js';

export async function prepareProduct({ search, store }: Pick<EvalContext, 'search' | 'store'>) {
  const index = createMeaningSearchIndex(store.db, 'true');
  if (!index) throw new Error('Search by meaning is disabled in the product arm');
  const vectors = new VectorSearchStrategy({ ...index, cache: new VectorCache(store.db, index.model) });
  const manager = new SearchManager(search, store, vectors, new FormattingService(), new TimelineService());
  const close = async () => {
    const stopped = index.indexer.stop();
    try {
      await index.embeddings.dispose();
    } finally {
      await stopped;
    }
  };
  const started = performance.now();
  index.indexer.start();
  try {
    const deadline = started + 15 * 60_000;
    for (;;) {
      const status = await manager.getMeaningSearchStatus();
      if (status.state === 'unavailable') throw new Error(status.reason ?? 'Indexing failed');
      if (status.indexed === status.total && !index.indexer.progress().running) break;
      if (performance.now() >= deadline) throw new Error(`Only ${status.indexed}/${status.total} documents were indexed`);
      await Bun.sleep(250);
    }
    const rank: RankQuery = async query => {
      const telemetry: SearchTelemetryEnvelope = {};
      const result: { observations: ObservationSearchResult[] } = await manager.search({
        query: query.text, project: query.project, type: 'observations', limit: 10, format: 'json',
      }, telemetry);
      if (!telemetry.vector_available) throw new Error(`Product vector search did not run for ${query.key}: ${telemetry.fallback_reason}`);
      return result.observations.map(row => row.id);
    };
    return { rank, manager, close };
  } catch (error) {
    await close();
    throw error;
  }
}
