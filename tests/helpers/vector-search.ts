import type { Database } from 'bun:sqlite';
import { writeDocumentVectors } from '../../src/services/sqlite/search-vectors.js';
import { VectorCache } from '../../src/services/vector/VectorCache.js';
import type { DocKind } from '../../src/services/vector/doc-kind.js';
import { VectorSearchStrategy, type VectorSearchHit, type VectorSearchSource } from '../../src/services/worker/search/strategies/VectorSearchStrategy.js';

const model = 'multilingual-e5-small';

export function insertTestVectors(db: Database, kind: DocKind, id: number, ...vectors: Float32Array[]): void {
  writeDocumentVectors(db, kind, id, model, 'fixture', vectors);
}

export function sqliteVectorSearch(db: Database, embedQuery = async (_query: string) => Float32Array.of(1, 0)): VectorSearchStrategy {
  return new VectorSearchStrategy({
    cache: new VectorCache(db, model),
    model,
    embeddings: {
      embedQuery,
      state: () => 'ready',
      onStateChange: () => () => {},
      unavailableReason: () => undefined,
    },
    indexer: {
      observeChanges: () => {},
      progress: () => ({ indexed: 0, total: 0, running: false }),
      unavailableReason: () => undefined,
    },
  });
}

export function rankedHits(kind: DocKind, ids: number[], distance = (i: number) => i / 100): VectorSearchHit[] {
  return ids.map((id, i) => ({ kind, id, distance: distance(i), similarity: 1 - distance(i) }));
}

/** Stub scores while retaining the production search paths and their SQLite scope. */
export function fixedVectorSearch(hits: VectorSearchHit[] = []): VectorSearchSource {
  return {
    async searchByMeaning(_query, scope, k) {
      const remaining = new Map(scope.kinds.map(kind => [kind, k]));
      return hits.filter(({ kind, id }) => {
        const slots = remaining.get(kind) ?? 0;
        if (slots <= 0 || !(scope.allowedIds?.get(kind)?.has(id) ?? true)) return false;
        remaining.set(kind, slots - 1);
        return true;
      });
    },
    status: () => ({ state: 'ready', model, indexed: 0, total: 0 }),
    indexedIds: (_kind, ids) => new Set(ids),
  };
}
