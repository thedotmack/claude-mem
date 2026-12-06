import type { Database } from 'bun:sqlite';
import {
  countIndexed,
  deleteVectorsForOtherModels,
  listDocumentsMissingVectors,
  readSearchDocument,
  refreshSearchIndexPages,
  searchIndexRevisions,
  writeDocumentVectors,
  type SearchDocument,
  type SearchIndexPages,
} from '../sqlite/search-vectors.js';
import { logger } from '../../utils/logger.js';
import { isTransientSqliteBusy } from '../worker/db-init-retry.js';
import { EmbeddingHostError, EmbeddingService } from './EmbeddingService.js';
import { WORKER_DEFAULT_EMBEDDING_MODEL, type EmbeddingModelName } from './models.js';

export class VectorIndexer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private stopped = false;
  private failure: { error: Error; busy: boolean } | undefined;
  private counts: { documents: number; vectors: number; indexed: number; total: number } | undefined;
  private countPages: SearchIndexPages<{ indexed: number; total: number }> = new Map();
  private completed: ReturnType<typeof searchIndexRevisions> | undefined;
  private readonly batchSize: number;
  private readonly debounceMs: number;

  constructor(
    private readonly db: Database,
    private readonly embeddings: Pick<EmbeddingService, 'embedDocuments'> & Partial<Pick<EmbeddingService, 'unavailableReason'>>,
    private readonly model: EmbeddingModelName,
    options: { batchSize?: number; debounceMs?: number } = {},
  ) {
    this.batchSize = options.batchSize ?? 32;
    this.debounceMs = options.debounceMs ?? 1_000;
  }

  start(): void {
    this.schedule(0);
  }

  /** A sync transaction can apply several records at once. */
  noteDocumentsChanged(): void {
    this.schedule(this.debounceMs);
  }

  progress(): { indexed: number; total: number; running: boolean } {
    const { indexed, total } = this.db.transaction(() => {
      const revisions = searchIndexRevisions(this.db);
      if (this.counts?.documents === revisions.documents && this.counts.vectors === revisions.vectors) return this.counts;
      this.countPages = refreshSearchIndexPages(this.db, this.countPages, page => page.documents + page.vectors,
        page => countIndexed(this.db, this.model, page));
      const counts = { ...revisions, indexed: 0, total: 0 };
      for (const { value } of this.countPages.values()) {
        counts.indexed += value.indexed;
        counts.total += value.total;
      }
      return this.counts = counts;
    })();
    // CLI imports commit through a different connection. Observe their
    // committed text on demand, using the same scheduler as in-process writes.
    if (indexed < total) this.noteDocumentsChanged();
    return { indexed, total, running: this.active !== undefined };
  }

  /** Search observes externally committed writes without counting records. */
  observeChanges(): void {
    const revisions = searchIndexRevisions(this.db);
    if (this.completed?.documents !== revisions.documents || this.completed.vectors !== revisions.vectors) {
      this.noteDocumentsChanged();
    }
  }

  unavailableReason(): string | undefined {
    return this.failure?.error.message;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(delay: number): void {
    if (this.stopped || (this.failure && !this.failure.busy) ||
        this.active || this.timer || this.embeddings.unavailableReason?.()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.active = this.backfill().then(() => { this.failure = undefined; }).catch((error: unknown) => {
        if (this.stopped) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        // EmbeddingService owns the host failure and its on-demand expiry.
        if (!(failure instanceof EmbeddingHostError)) this.failure = { error: failure, busy: isTransientSqliteBusy(error) };
        logger.warn('SEARCH', 'Local search indexing stopped', {}, failure);
      }).finally(() => { this.active = undefined; });
    }, delay);
    this.timer.unref();
  }

  private async backfill(): Promise<void> {
    let after: Pick<SearchDocument, 'kind' | 'id'> | undefined;
    while (!this.stopped) {
      const { batch, revisions } = this.db.transaction(() => ({
        revisions: searchIndexRevisions(this.db),
        batch: listDocumentsMissingVectors(this.db, this.model, this.batchSize, after),
      }))();
      if (batch.length === 0) {
        // Recheck earlier IDs once at the end of the pass. A write could have
        // changed a document while the host was embedding later rows.
        if (after) {
          after = undefined;
          continue;
        }
        deleteVectorsForOtherModels(this.db, this.model);
        this.completed = revisions;
        return;
      }
      const vectors = await this.embeddings.embedDocuments(batch.map(doc => doc.text));
      if (this.stopped) return;
      if (vectors.length !== batch.length || vectors.some(chunks => chunks.length === 0)) {
        throw new Error('The search model returned an incomplete document batch');
      }
      this.db.transaction(() => {
        batch.forEach((doc, i) => {
          // The text may have changed or been deleted during the async embed.
          // Check under the same write lock as the insert, including across DB connections.
          if (readSearchDocument(this.db, doc.kind, doc.id)?.textHash === doc.textHash) {
            writeDocumentVectors(this.db, doc.kind, doc.id, this.model, doc.textHash, vectors[i]);
          }
        });
      }).immediate();
      after = batch[batch.length - 1];
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
}

export interface MeaningSearchIndex {
  model: EmbeddingModelName;
  embeddings: EmbeddingService;
  indexer: VectorIndexer;
}

export function createMeaningSearchIndex(
  db: Database,
  setting: string,
  createEmbeddings: (model: EmbeddingModelName) => EmbeddingService = model => new EmbeddingService({ model }),
): MeaningSearchIndex | null {
  if (setting === 'false') return null;
  const model = WORKER_DEFAULT_EMBEDDING_MODEL;
  const embeddings = createEmbeddings(model);
  return { model, embeddings, indexer: new VectorIndexer(db, embeddings, model) };
}
