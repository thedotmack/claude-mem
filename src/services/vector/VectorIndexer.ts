import type { Database } from 'bun:sqlite';
import {
  countIndexed,
  deleteVectorsForOtherModels,
  listDocumentsMissingVectors,
  startDocumentRanges,
  quarantineSearchDocument,
  readSearchDocument,
  refreshSearchIndexPages,
  searchIndexRevisions,
  writeDocumentVectors,
  type SearchDocument,
  type SearchIndexPages,
} from '../sqlite/search-vectors.js';
import { logger } from '../../utils/logger.js';
import { isTransientSqliteBusy } from '../worker/db-init-retry.js';
import type { EmbeddingHostDocumentOutcome } from './embedding-host.js';
import {
  DEFAULT_EMBEDDING_BACKFILL_PAUSE_RATIO,
  EmbeddingHostError,
  EmbeddingService,
  resolveEmbeddingBackfillPauseRatio,
  resolveEmbeddingMaxThreads,
  resolveEmbeddingNiceness,
} from './EmbeddingService.js';
import { LOAD_RETRY_MS, WORKER_DEFAULT_EMBEDDING_MODEL, type EmbeddingModelName } from './models.js';

// The pause is the batch time times the ratio, and only a slow machine reaches
// this cap: a batch of 32 took 0.7 s (1.2 s at most) on an Apple laptop. It stays
// well below the host's 5 minute idle exit, so a long backfill never reloads
// the model between two batches.
const MAX_BACKFILL_PAUSE_MS = 30_000;

export class VectorIndexer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private cancelPause: (() => void) | undefined;
  private active: Promise<void> | undefined;
  private activated = false;
  private stopped = false;
  private failure: { error: Error; busy: boolean; at: number } | undefined;
  private counts: { documents: number; vectors: number; indexed: number; quarantined: number; total: number } | undefined;
  private countPages: SearchIndexPages<{ indexed: number; quarantined: number; total: number }> = new Map();
  private completed: ReturnType<typeof searchIndexRevisions> | undefined;
  private readonly batchSize: number;
  private readonly debounceMs: number;
  private readonly pauseRatio: number;
  private readonly retryMs: number;

  constructor(
    private readonly db: Database,
    private readonly embeddings: Pick<EmbeddingService, 'embedDocuments'> & Partial<Pick<EmbeddingService, 'embedDocumentBatch' | 'unavailableReason' | 'retryAfterInferenceFailure'>>,
    private readonly model: EmbeddingModelName,
    options: { batchSize?: number; debounceMs?: number; pauseRatio?: number; retryMs?: number } = {},
  ) {
    this.batchSize = options.batchSize ?? 32;
    this.debounceMs = options.debounceMs ?? 1_000;
    this.pauseRatio = options.pauseRatio ?? DEFAULT_EMBEDDING_BACKFILL_PAUSE_RATIO;
    this.retryMs = options.retryMs ?? LOAD_RETRY_MS;
  }

  start(): void {
    this.activated = true;
    // An explicit backfill request clears a prior transient storage failure
    // immediately so recovery (e.g. after freeing disk space) does not wait
    // for retryMs or a worker restart.
    this.failure = undefined;
    this.schedule(0);
  }

  /** A sync transaction can apply several records at once. */
  noteDocumentsChanged(): void {
    if (!this.activated) return;
    this.schedule(this.debounceMs);
  }

  progress(): { indexed: number; quarantined: number; total: number; running: boolean } {
    const { indexed, quarantined, total } = this.db.transaction(() => {
      const revisions = searchIndexRevisions(this.db);
      if (this.counts?.documents === revisions.documents && this.counts.vectors === revisions.vectors) return this.counts;
      this.countPages = refreshSearchIndexPages(this.db, this.countPages, page => page.documents + page.vectors,
        page => countIndexed(this.db, this.model, page));
      const counts = { ...revisions, indexed: 0, quarantined: 0, total: 0 };
      for (const { value } of this.countPages.values()) {
        counts.indexed += value.indexed;
        counts.quarantined += value.quarantined;
        counts.total += value.total;
      }
      return this.counts = counts;
    })();
    // CLI imports commit through a different connection. Observe their
    // committed text on demand once search by meaning has been activated.
    if (this.activated && indexed + quarantined < total) this.noteDocumentsChanged();
    return { indexed, quarantined, total, running: this.active !== undefined };
  }

  /** Search observes externally committed writes without counting records. */
  observeChanges(): void {
    this.activated = true;
    const revisions = searchIndexRevisions(this.db);
    if (this.completed?.documents !== revisions.documents || this.completed.vectors !== revisions.vectors) {
      this.noteDocumentsChanged();
    }
  }

  unavailableReason(): string | undefined {
    this.expireFailure();
    return this.failure?.error.message;
  }

  /** A full disk or another write error can clear without a restart, so let the next demand try again, as EmbeddingService does. */
  private expireFailure(): void {
    if (this.failure && !this.failure.busy && Date.now() - this.failure.at >= this.retryMs) {
      this.failure = undefined;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.pauseTimer);
    this.cancelPause?.();
    await this.active;
  }

  private schedule(delay: number): void {
    this.expireFailure();
    if (this.stopped || (this.failure && !this.failure.busy) ||
        this.active || this.timer || this.embeddings.unavailableReason?.()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.active = this.backfill().then(() => { this.failure = undefined; }).catch((error: unknown) => {
        if (this.stopped) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        // EmbeddingService owns the host failure and its on-demand expiry.
        if (!(failure instanceof EmbeddingHostError)) {
          this.failure = { error: failure, busy: isTransientSqliteBusy(error), at: Date.now() };
        }
        logger.warn('SEARCH', 'Local search indexing stopped', {}, failure);
      }).finally(() => { this.active = undefined; });
    }, delay);
    this.timer.unref();
  }

  private async backfill(): Promise<void> {
    let read = startDocumentRanges(this.db);
    let foundAny = false;
    while (!this.stopped) {
      const { batch, revisions } = this.db.transaction(() => ({
        revisions: searchIndexRevisions(this.db),
        batch: listDocumentsMissingVectors(this.db, this.model, this.batchSize, read),
      }))();
      if (batch.length === 0) {
        // Recheck every ID once at the end of the pass. A write could have
        // changed a document while the host was embedding other rows.
        if (foundAny) {
          foundAny = false;
          read = startDocumentRanges(this.db);
          continue;
        }
        deleteVectorsForOtherModels(this.db, this.model);
        this.completed = revisions;
        return;
      }
      const embedStartedAt = Date.now();
      const outcomes = await this.embedBatch(batch);
      const embedElapsedMs = Date.now() - embedStartedAt;
      if (this.stopped) return;
      this.db.transaction(() => {
        batch.forEach((doc, i) => {
          // The text may have changed or been deleted during the async embed.
          // Check under the same write lock as the insert, including across DB connections.
          if (readSearchDocument(this.db, doc.kind, doc.id)?.textHash !== doc.textHash) return;
          const outcome = outcomes[i];
          if (!outcome || 'error' in outcome || outcome.vectors.length === 0) {
            const reason = !outcome
              ? 'The search model returned an incomplete document batch'
              : 'error' in outcome
                ? outcome.error
                : 'The search model returned no vectors for a non-empty document';
            quarantineSearchDocument(this.db, doc.kind, doc.id, this.model, doc.textHash, reason);
            logger.warn('SEARCH', 'Quarantined document after embedding failure', {
              kind: doc.kind,
              id: doc.id,
              reason,
            });
            return;
          }
          writeDocumentVectors(this.db, doc.kind, doc.id, this.model, doc.textHash, outcome.vectors);
        });
      }).immediate();
      foundAny = true;
      for (const { kind, id } of batch) {
        read[kind].oldest = Math.min(read[kind].oldest, id);
        read[kind].newest = Math.max(read[kind].newest, id);
      }
      const pauseMs = this.pauseRatio > 0
        ? Math.min(MAX_BACKFILL_PAUSE_MS, Math.round(embedElapsedMs * this.pauseRatio))
        : 0;
      if (pauseMs > 0) {
        await this.sleepForBackfill(pauseMs);
      } else {
        const { promise, resolve } = Promise.withResolvers<void>();
        setImmediate(resolve);
        await promise;
      }
    }
  }

  private async embedBatch(batch: SearchDocument[]): Promise<EmbeddingHostDocumentOutcome[]> {
    const texts = batch.map(doc => doc.text);
    if (this.embeddings.embedDocumentBatch) {
      try {
        return await this.embeddings.embedDocumentBatch(texts);
      } catch (error) {
        if (this.stopped || !this.embeddings.retryAfterInferenceFailure?.()) throw error;
        return this.embedOneByOne(batch);
      }
    }
    try {
      const vectors = await this.embeddings.embedDocuments(texts);
      if (vectors.length !== batch.length) {
        return batch.map((_, i) => (vectors[i] ? { vectors: vectors[i] } : { error: 'The search model returned an incomplete document batch' }));
      }
      return vectors.map(chunks => ({ vectors: chunks }));
    } catch (error) {
      if (error instanceof EmbeddingHostError) throw error;
      if (batch.length === 1) {
        return [{ error: error instanceof Error ? error.message : String(error) }];
      }
      // Isolate poison documents individually when a batch call throws a non-host error.
      const outcomes: EmbeddingHostDocumentOutcome[] = [];
      for (const doc of batch) {
        if (this.stopped) return outcomes;
        try {
          const [chunks] = await this.embeddings.embedDocuments([doc.text]);
          outcomes.push(chunks ? { vectors: chunks } : { error: 'The search model returned no vectors for a non-empty document' });
        } catch (docError) {
          if (docError instanceof EmbeddingHostError) throw docError;
          outcomes.push({ error: docError instanceof Error ? docError.message : String(docError) });
        }
      }
      return outcomes;
    }
  }

  /**
   * A document in this batch may have crashed or hung the host. Embed each one
   * alone. When one stops the host again, quarantine it only if the host then
   * embeds a plain word: a host that fails on any text is broken, and blaming
   * the document would quarantine the whole index.
   */
  private async embedOneByOne(batch: SearchDocument[]): Promise<EmbeddingHostDocumentOutcome[]> {
    const embed = async (text: string) => (await this.embeddings.embedDocumentBatch!([text]))[0]!;
    const outcomes: EmbeddingHostDocumentOutcome[] = [];
    for (const doc of batch) {
      if (this.stopped) return outcomes;
      try {
        outcomes.push(await embed(doc.text));
      } catch (error) {
        if (this.stopped || !this.embeddings.retryAfterInferenceFailure?.()) throw error;
        await embed('memory');
        outcomes.push({ error: `The search model host stopped on this document: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    return outcomes;
  }

  private async sleepForBackfill(ms: number): Promise<void> {
    if (this.stopped || ms <= 0) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const finish = () => {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = undefined;
      this.cancelPause = undefined;
      resolve();
    };
    this.cancelPause = finish;
    this.pauseTimer = setTimeout(finish, ms);
    this.pauseTimer.unref();
    await promise;
  }
}

export interface MeaningSearchIndex {
  model: EmbeddingModelName;
  embeddings: EmbeddingService;
  indexer: VectorIndexer;
}

export interface MeaningSearchIndexSettings {
  CLAUDE_MEM_EMBEDDING_PROCESS_NICE?: string;
  CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO?: string;
  CLAUDE_MEM_EMBEDDING_MAX_THREADS?: string;
}

export function createMeaningSearchIndex(
  db: Database,
  setting: string,
  createEmbeddings?: (model: EmbeddingModelName) => EmbeddingService,
  pacingSettings?: MeaningSearchIndexSettings,
): MeaningSearchIndex | null {
  if (setting === 'false') return null;
  const model = WORKER_DEFAULT_EMBEDDING_MODEL;
  const niceness = resolveEmbeddingNiceness(pacingSettings?.CLAUDE_MEM_EMBEDDING_PROCESS_NICE);
  const threads = resolveEmbeddingMaxThreads(pacingSettings?.CLAUDE_MEM_EMBEDDING_MAX_THREADS);
  const pauseRatio = resolveEmbeddingBackfillPauseRatio(pacingSettings?.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO);
  const embeddings = createEmbeddings
    ? createEmbeddings(model)
    : new EmbeddingService({ model, niceness, threads });
  return { model, embeddings, indexer: new VectorIndexer(db, embeddings, model, { pauseRatio }) };
}
