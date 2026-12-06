import type { Database } from 'bun:sqlite';
import {
  countIndexed,
  deleteVectorsForOtherModels,
  listDocumentsMissingVectors,
  readSearchDocument,
  searchVectorDatabaseVersion,
  writeDocumentVectors,
  type SearchDocument,
} from '../sqlite/search-vectors.js';
import { logger } from '../../utils/logger.js';
import { EmbeddingService } from './EmbeddingService.js';
import type { DocKind } from './doc-kind.js';
import type { EmbeddingModelName } from './models.js';

export class VectorIndexer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private stopped = false;
  private failure: string | undefined;
  private counts: { version: string; indexed: number; total: number } | undefined;
  private readonly batchSize: number;
  private readonly debounceMs: number;

  constructor(
    private readonly db: Database,
    private readonly embeddings: Pick<EmbeddingService, 'embedDocuments'>,
    private readonly model: EmbeddingModelName,
    options: { batchSize?: number; debounceMs?: number } = {},
  ) {
    this.batchSize = options.batchSize ?? 32;
    this.debounceMs = options.debounceMs ?? 1_000;
  }

  start(): void {
    this.schedule(0);
  }

  noteDocumentSaved(_kind: DocKind, _id: number): void {
    this.noteDocumentsChanged();
  }

  /** A sync transaction can apply several records at once. */
  noteDocumentsChanged(): void {
    this.schedule(this.debounceMs);
  }

  progress(): { indexed: number; total: number; running: boolean } {
    const version = searchVectorDatabaseVersion(this.db);
    if (this.counts?.version !== version) {
      this.counts = { ...countIndexed(this.db, this.model), version };
    }
    const { indexed, total } = this.counts;
    return { indexed, total, running: this.active !== undefined };
  }

  unavailableReason(): string | undefined {
    return this.failure;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private schedule(delay: number): void {
    if (this.stopped || this.failure || this.active) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.active = this.backfill().catch((error: unknown) => {
        if (this.stopped) return;
        this.failure = error instanceof Error ? error.message : String(error);
        logger.warn('SEARCH', 'Local search indexing stopped', {}, new Error(this.failure));
      }).finally(() => { this.active = undefined; });
    }, delay);
    this.timer.unref();
  }

  private async backfill(): Promise<void> {
    let after: Pick<SearchDocument, 'kind' | 'id'> | undefined;
    while (!this.stopped) {
      const batch = listDocumentsMissingVectors(this.db, this.model, this.batchSize, after);
      if (batch.length === 0) {
        // Recheck earlier IDs once at the end of the pass. A write could have
        // changed a document while the thread was embedding later rows.
        if (after) {
          after = undefined;
          continue;
        }
        deleteVectorsForOtherModels(this.db, this.model);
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
  // Provisional worker model until the multilingual evaluation picks the default.
  const model = 'multilingual-e5-small';
  const embeddings = createEmbeddings(model);
  return { model, embeddings, indexer: new VectorIndexer(db, embeddings, model) };
}
