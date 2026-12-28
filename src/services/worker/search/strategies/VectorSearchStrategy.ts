import type { EmbeddingService, ReplayEmbeddings } from '../../../vector/EmbeddingService.js';
import type { VectorCache } from '../../../vector/VectorCache.js';
import type { VectorIndexer } from '../../../vector/VectorIndexer.js';
import { DOC_KINDS, type DocKind } from '../../../vector/doc-kind.js';
import type { MeaningSearchStatus } from '../../../../ui/meaning-search-state.js';
import { eventLoopSlices } from '../../../vector/event-loop-slices.js';
import { scoreQuantized } from '../../../vector/quantize.js';
import { logger } from '../../../../utils/logger.js';
import { MeaningSearchUnavailableError } from '../errors.js';

/**
 * Longest one query waits for its embedding before keywords answer alone. A
 * warm model embeds a query in well under this; a cold one takes longer to
 * load, and it keeps loading in the background for the next query. Callers
 * give a search 30 s, so this leaves nearly all of it for the keyword answer.
 */
export const QUERY_EMBEDDING_WAIT_MS = 2_500;

async function awaitBeforeTimeout<T>(pending: Promise<T>, waitMs: number, message: string): Promise<T> {
  if (waitMs === Infinity) return pending;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new MeaningSearchUnavailableError(message, true)), Math.max(0, waitMs));
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function assertWithinDeadline(deadlineMs: number): void {
  if (Date.now() >= deadlineMs) throw new MeaningSearchUnavailableError('Vector search exceeded the query deadline', true);
}

export interface VectorSearchScope {
  kinds: readonly DocKind[];
  allowedIds?: ReadonlyMap<DocKind, { has(id: number): boolean }>;
}

export interface VectorSearchHit {
  kind: DocKind;
  id: number;
  similarity: number;
  distance: number;
}

export interface VectorSearchSource {
  /** Return up to k ranked hits for each requested kind within the optional epoch deadline. */
  searchByMeaning(query: string, scope: VectorSearchScope, k: number, deadlineMs?: number): Promise<VectorSearchHit[]>;
  status(): MeaningSearchStatus;
  /** Read the index in slices, so that the status() or search after it does not hold other requests. */
  warm?(): Promise<void>;
  /** Which of these records the index holds. */
  indexedIds(kind: DocKind, ids: number[]): Set<number>;
  startBackfill?(): void;
  getReplayEmbeddings?(): ReplayEmbeddings | undefined;
}

export class VectorSearchStrategy implements VectorSearchSource {
  private coldQuery: Promise<Float32Array> | undefined;

  constructor(private readonly options: {
    cache: VectorCache;
    model: string;
    embeddings: Pick<EmbeddingService, 'embedQuery' | 'state' | 'onStateChange' | 'unavailableReason'>
      & Partial<Pick<EmbeddingService, 'getReplayEmbeddings'>>;
    indexer: Pick<VectorIndexer, 'observeChanges' | 'unavailableReason'>
      & { progress(): { indexed: number; total: number; running: boolean; quarantined?: number } }
      & Partial<Pick<VectorIndexer, 'start' | 'warm'>>;
    timeoutMs?: number;
  }) {
    options.embeddings.onStateChange(state => {
      if (state !== 'ready') options.cache.drop();
    });
  }

  async warm(): Promise<void> {
    try {
      await this.options.indexer.warm?.();
    } catch {
      // status() reads the same rows and reports why it cannot.
    }
  }

  startBackfill(): void {
    this.options.indexer.start?.();
  }

  getReplayEmbeddings(): ReplayEmbeddings | undefined {
    const { embeddings, indexer } = this.options;
    if (embeddings.state() !== 'ready' || indexer.unavailableReason()) return undefined;
    return embeddings.getReplayEmbeddings?.();
  }

  indexedIds(kind: DocKind, ids: number[]): Set<number> {
    return this.readIndex(() => this.options.cache.indexedIds(kind, ids));
  }

  status(): MeaningSearchStatus {
    const { embeddings, indexer, model } = this.options;
    let progress: ReturnType<typeof indexer.progress>;
    try {
      progress = this.readIndex(() => indexer.progress());
    } catch (error) {
      if (!(error instanceof MeaningSearchUnavailableError)) throw error;
      return { state: 'unavailable', indexed: 0, total: 0, model, reason: error.message };
    }
    const { indexed, total, quarantined = 0 } = progress;
    const reason = embeddings.unavailableReason() ?? indexer.unavailableReason();
    const embeddingState = embeddings.state();
    const state = reason
      ? 'unavailable'
      : embeddingState === 'ready' && indexed + quarantined < total
        ? 'loading'
        : embeddingState;
    const quarantinedReason = !reason && quarantined > 0
      ? `${quarantined.toLocaleString('en-US')} ${quarantined === 1 ? 'record' : 'records'} could not be indexed`
      : undefined;
    const statusReason = reason ?? quarantinedReason;
    return {
      state,
      indexed,
      total,
      model,
      ...(quarantined > 0 && { quarantined }),
      ...(statusReason && { reason: statusReason }),
    };
  }

  private async embedWithinBudget(query: string, deadlineMs: number): Promise<Float32Array> {
    const { embeddings } = this.options;
    const state = embeddings.state();
    if (state === 'unavailable') {
      throw new MeaningSearchUnavailableError(embeddings.unavailableReason() ?? 'Search model unavailable');
    }
    if (state !== 'ready' && this.coldQuery) {
      throw new MeaningSearchUnavailableError('The search model is still loading');
    }
    const pending = embeddings.embedQuery(query).catch((error: unknown) => {
      throw new MeaningSearchUnavailableError(error instanceof Error ? error.message : String(error));
    });
    if (state !== 'ready') {
      this.coldQuery = pending;
      void pending.then(
        () => { this.coldQuery = undefined; },
        () => { this.coldQuery = undefined; },
      );
    }
    return awaitBeforeTimeout(pending, Math.min(this.options.timeoutMs ?? QUERY_EMBEDDING_WAIT_MS, deadlineMs - Date.now()),
      'Search model exceeded the query deadline');
  }

  async searchByMeaning(query: string, scope: VectorSearchScope, k: number, deadlineMs = Infinity): Promise<VectorSearchHit[]> {
    const limit = Math.trunc(k);
    if (!query.trim() || !(limit > 0) || scope.kinds.length === 0) return [];
    assertWithinDeadline(deadlineMs);
    this.readIndex(() => this.options.indexer.observeChanges());
    this.assertIndexAvailable();
    assertWithinDeadline(deadlineMs);
    const vector = await this.embedWithinBudget(query, deadlineMs);
    assertWithinDeadline(deadlineMs);
    // Not before the embedding: a model that starts to load drops the cached vectors.
    // A timed-out query can leave warming in progress for the next request.
    await awaitBeforeTimeout(this.warmIndex(), deadlineMs - Date.now(), 'Vector index warming exceeded the query deadline');
    assertWithinDeadline(deadlineMs);
    this.assertIndexAvailable();
    const matrices = this.readIndex(() => this.options.cache.snapshot());

    const byKind = DOC_KINDS.map(() => ({
      hits: [] as VectorSearchHit[],
      worstKept: undefined as VectorSearchHit | undefined,
    }));
    const compareHits = (a: VectorSearchHit, b: VectorSearchHit) => b.similarity - a.similarity || b.id - a.id;
    const kinds = new Set(scope.kinds);
    // Scoring 735,000 records takes about 0.3 s, too long to hold a waiting hook.
    const nextSlice = eventLoopSlices();
    for (const matrix of matrices) {
      await nextSlice();
      assertWithinDeadline(deadlineMs);
      if (vector.length !== matrix.dims) throw new MeaningSearchUnavailableError('Search model dimensions do not match the index');
      let i = 0;
      // Chunks for the same document are adjacent in the matrix.
      while (i < matrix.ids.length) {
        const id = matrix.ids[i];
        const kindIndex = matrix.kinds[i];
        const kind = DOC_KINDS[kindIndex];
        const allowedIds = scope.allowedIds?.get(kind);
        const allowed = kinds.has(kind) && (allowedIds === undefined || allowedIds.has(id));
        let similarity = -Infinity;
        do {
          if (allowed) {
            const score = scoreQuantized(vector, matrix.values, i * matrix.dims, matrix.dims, matrix.scales[i]);
            similarity = Math.max(similarity, score);
          }
          i++;
        } while (i < matrix.ids.length && matrix.ids[i] === id && matrix.kinds[i] === kindIndex);
        if (!allowed) continue;
        const bucket = byKind[kindIndex];
        const { hits, worstKept } = bucket;
        if (worstKept && (similarity < worstKept.similarity || (similarity === worstKept.similarity && id <= worstKept.id))) continue;
        hits.push({ kind, id, similarity, distance: 1 - similarity });
        // Score every document, but sort only the contenders for the top K of its kind.
        if (hits.length === 2 * limit) {
          hits.sort(compareHits);
          hits.length = limit;
          bucket.worstKept = hits[limit - 1];
        }
      }
    }
    const hits = byKind.flatMap(({ hits }) => hits.sort(compareHits).slice(0, limit));
    assertWithinDeadline(deadlineMs);
    return hits;
  }

  private assertIndexAvailable(): void {
    const reason = this.options.indexer.unavailableReason();
    if (reason) throw new MeaningSearchUnavailableError(reason);
  }

  private async warmIndex(): Promise<void> {
    try {
      await Promise.all([this.options.cache.warm(), this.options.indexer.warm?.()]);
    } catch (error) {
      this.throwUnreadableIndex(error);
    }
  }

  private readIndex<T>(read: () => T): T {
    try {
      return read();
    } catch (error) {
      return this.throwUnreadableIndex(error);
    }
  }

  private throwUnreadableIndex(error: unknown): never {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.warn('SEARCH', 'Could not read the search vector index', {}, cause);
    throw new MeaningSearchUnavailableError(`Could not read the search vector index: ${cause.message}`);
  }
}
