import type { Database } from 'bun:sqlite';
import {
  countIndexed,
  clearQuarantinedDocuments,
  deleteVectorsForOtherModels,
  listDocumentsMissingVectors,
  quarantineSearchDocument,
  readSearchDocument,
  refreshSearchIndexPages,
  warmSearchIndexPages,
  searchIndexRevisions,
  writeDocumentVectors,
  type SearchDocument,
  type SearchIndexPages,
} from '../sqlite/search-vectors.js';
import { logger } from '../../utils/logger.js';
import { isTransientSqliteBusy } from '../worker/db-init-retry.js';
import { DOC_KINDS, type DocKind } from './doc-kind.js';
import { eventLoopSlices } from './event-loop-slices.js';
import { loadRemoteEmbedder, REMOTE_DOCUMENT_BATCH } from './RemoteEmbedder.js';
import { REMOTE_INDEX_PREFIX } from './search-documents.js';
import type { EmbeddingHostDocumentOutcome } from './embedding-host.js';
import {
  DEFAULT_EMBEDDING_BACKFILL_PAUSE_RATIO,
  EmbeddingHostError,
  EmbeddingService,
  resolveEmbeddingBackfillPauseRatio,
  resolveEmbeddingMaxThreads,
  resolveEmbeddingNiceness,
} from './EmbeddingService.js';
import {
  LOAD_RETRY_MS, WORKER_DEFAULT_EMBEDDING_MODEL, localIndexName, resolveWorkerEmbeddingConfig, type EmbeddingModelName,
} from './models.js';

// The pause is the batch time times the ratio, and only a slow machine reaches
// this cap: a batch of 32 took 0.7 s (1.2 s at most) on an Apple laptop. It stays
// well below the host's 5 minute idle exit, so a long backfill never reloads
// the model between two batches.
const MAX_BACKFILL_PAUSE_MS = 30_000;

const pageRevision = (page: { documents: number; vectors: number }) => page.documents + page.vectors;

function failureReason(outcome: EmbeddingHostDocumentOutcome | undefined): string | undefined {
  if (!outcome) return 'The search model returned an incomplete document batch';
  if ('error' in outcome) return outcome.error;
  return outcome.vectors.length === 0 ? 'The search model returned no vectors for a non-empty document' : undefined;
}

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
  private otherModelsDeleted = false;
  /** The one batch whose write failed. The next try writes it instead of embedding, and maybe paying for, it again. */
  private unsaved: { batch: SearchDocument[]; outcomes: EmbeddingHostDocumentOutcome[] } | undefined;
  private readonly batchSize: number;
  private readonly debounceMs: number;
  private readonly pauseRatio: number;
  private readonly retryMs: number;

  constructor(
    private readonly db: Database,
    private readonly embeddings: Pick<EmbeddingService, 'embedDocuments'> & Partial<Pick<EmbeddingService, 'embedDocumentBatch' | 'unavailableReason' | 'retryAfterInferenceFailure'>>,
    private readonly model: string,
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
    // for retryMs or a worker restart. Quarantined records get another try too.
    this.failure = undefined;
    clearQuarantinedDocuments(this.db, this.model);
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
      this.refreshCountPages();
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
    if (this.activated && (indexed + quarantined < total || this.failure?.busy)) this.noteDocumentsChanged();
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
    if (this.failure && Date.now() - this.failure.at >= this.retryMs) {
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

  /** Count the index in slices, so that the progress() after it is short. */
  async warm(): Promise<void> {
    const pages = this.countPages;
    await warmSearchIndexPages(this.db, pages, pageRevision, page => countIndexed(this.db, this.model, page),
      () => this.stopped || this.countPages !== pages);
  }

  /**
   * Records without a vector, from the newest pages first: a large backlog takes
   * hours, and people mostly search for recent work. The newest page of each kind
   * also holds whatever was saved meanwhile. Only pages that changed are read
   * again, so one save does not read every record.
   */
  private nextBatch(): { batch: SearchDocument[]; revisions: ReturnType<typeof searchIndexRevisions> } {
    return this.db.transaction(() => {
      const revisions = searchIndexRevisions(this.db);
      this.refreshCountPages();
      const pages = [...this.countPages.values()];
      const newest = new Map<DocKind, number>();
      for (const { kind, page } of pages) newest.set(kind, Math.max(newest.get(kind) ?? page, page));
      const age = ({ kind, page }: { kind: DocKind; page: number }) => newest.get(kind)! - page;
      const incomplete = pages.filter(({ value }) => value.indexed + value.quarantined < value.total)
        .sort((a, b) => age(a) - age(b) || DOC_KINDS.indexOf(a.kind) - DOC_KINDS.indexOf(b.kind));
      const batch: SearchDocument[] = [];
      for (const page of incomplete) {
        if (batch.length >= this.batchSize) break;
        batch.push(...listDocumentsMissingVectors(this.db, this.model, this.batchSize - batch.length, page));
      }
      return { batch, revisions };
    })();
  }

  private refreshCountPages(): void {
    this.countPages = refreshSearchIndexPages(this.db, this.countPages, pageRevision, page => countIndexed(this.db, this.model, page));
  }

  private saveUnsaved(): void {
    if (!this.unsaved) return;
    const { batch, outcomes } = this.unsaved;
    this.db.transaction(() => {
      batch.forEach((doc, i) => {
        // The text may have changed or been deleted during the async embed.
        // Check under the same write lock as the insert, including across DB connections.
        if (readSearchDocument(this.db, doc.kind, doc.id)?.textHash !== doc.textHash) return;
        const outcome = outcomes[i]!;
        const reason = failureReason(outcome);
        if (reason) {
          quarantineSearchDocument(this.db, doc.kind, doc.id, this.model, doc.textHash, reason);
          logger.warn('SEARCH', 'Quarantined document after embedding failure', { kind: doc.kind, id: doc.id, reason });
        } else {
          writeDocumentVectors(this.db, doc.kind, doc.id, this.model, doc.textHash, (outcome as { vectors: Float32Array[] }).vectors);
        }
      });
    }).immediate();
    this.unsaved = undefined;
    this.failure = undefined;
  }

  private async backfill(): Promise<void> {
    this.saveUnsaved();
    while (!this.stopped) {
      await this.warm();
      if (this.stopped) return;
      const { batch, revisions } = this.nextBatch();
      if (batch.length === 0) {
        await this.deleteOtherModels();
        this.completed = revisions;
        return;
      }
      const embedStartedAt = Date.now();
      const outcomes = await this.embed(batch.map(doc => doc.text));
      for (const [i, doc] of batch.entries()) {
        if (this.stopped) return;
        if (failureReason(outcomes[i])) outcomes[i] = await this.embedAlone(doc);
      }
      const embedElapsedMs = Date.now() - embedStartedAt;
      if (this.stopped) return;
      this.unsaved = { batch, outcomes };
      this.saveUnsaved();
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

  /** Retire superseded local models only. Remote indexes can cost money to replace. */
  private async deleteOtherModels(): Promise<void> {
    if (this.otherModelsDeleted || this.model.startsWith(REMOTE_INDEX_PREFIX)) return;
    const nextSlice = eventLoopSlices();
    for (const page of [...this.countPages.values()]) {
      if (this.stopped) return;
      deleteVectorsForOtherModels(this.db, this.model, page);
      await nextSlice();
    }
    this.otherModelsDeleted = true;
  }

  private async requestOutcomes(texts: string[]): Promise<EmbeddingHostDocumentOutcome[]> {
    if (this.embeddings.embedDocumentBatch) return this.embeddings.embedDocumentBatch(texts);
    const vectors = await this.embeddings.embedDocuments(texts);
    return texts.map((_, i) => ({ vectors: vectors[i] ?? [] }));
  }

  /** One outcome for each text. A host that stopped during the batch leaves an error for every text in it. */
  private async embed(texts: string[]): Promise<EmbeddingHostDocumentOutcome[]> {
    try {
      return await this.requestOutcomes(texts);
    } catch (error) {
      if (this.stopped || (error instanceof EmbeddingHostError && !this.embeddings.retryAfterInferenceFailure?.(error))) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return texts.map(() => ({ error: error instanceof EmbeddingHostError ? `The search model host stopped on this document: ${reason}` : reason }));
    }
  }

  /**
   * Try a document that failed in its batch on its own. It is to blame only if
   * the model then still embeds a plain word. A model that fails on any text has
   * a problem of its own, perhaps a temporary one, and blaming the documents
   * would quarantine the whole index.
   */
  private async embedAlone(doc: SearchDocument): Promise<EmbeddingHostDocumentOutcome> {
    const [outcome] = await this.embed([doc.text]);
    if (this.stopped || !failureReason(outcome)) return outcome!;
    const [control] = await this.requestOutcomes(['memory']);
    const reason = failureReason(control);
    if (reason) throw new Error(`The search model could not embed any text: ${reason}`);
    return { error: failureReason(outcome)! };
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
  model: string;
  embeddings: EmbeddingService;
  indexer: VectorIndexer;
}

export interface MeaningSearchIndexSettings {
  CLAUDE_MEM_WORKER_EMBEDDING_MODEL?: string;
  CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS?: string;
  CLAUDE_MEM_EMBEDDING_PROCESS_NICE?: string;
  CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO?: string;
  CLAUDE_MEM_EMBEDDING_MAX_THREADS?: string;
}

export function createMeaningSearchIndex(
  db: Database,
  setting: string,
  createEmbeddings?: (model: EmbeddingModelName) => EmbeddingService,
  pacingSettings?: MeaningSearchIndexSettings,
  dataDir?: string,
): MeaningSearchIndex | null {
  if (setting === 'false') return null;
  const niceness = resolveEmbeddingNiceness(pacingSettings?.CLAUDE_MEM_EMBEDDING_PROCESS_NICE);
  const threads = resolveEmbeddingMaxThreads(pacingSettings?.CLAUDE_MEM_EMBEDDING_MAX_THREADS);
  const pauseRatio = resolveEmbeddingBackfillPauseRatio(pacingSettings?.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO);
  let remote;
  try {
    remote = dataDir && !createEmbeddings ? loadRemoteEmbedder(dataDir) : undefined;
  } catch {
    logger.warn('SEARCH', 'Check remote-embeddings.json and its permissions; meaning search disabled');
    return null;
  }
  let model: EmbeddingModelName = WORKER_DEFAULT_EMBEDDING_MODEL;
  let truncateDims: number | undefined;
  if (!remote) {
    try {
      ({ model, truncateDims } = resolveWorkerEmbeddingConfig({
        CLAUDE_MEM_WORKER_EMBEDDING_MODEL:
          process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL ?? pacingSettings?.CLAUDE_MEM_WORKER_EMBEDDING_MODEL,
        CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS:
          process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS ?? pacingSettings?.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS,
      }));
    } catch (error) {
      logger.warn('SEARCH', 'Invalid embedding setting; meaning search disabled', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
  const embeddings = createEmbeddings
    ? createEmbeddings(model)
    : new EmbeddingService({ model, truncateDims, niceness, threads, remote });
  const namespace = remote?.namespace ?? localIndexName(model, process.arch, truncateDims);
  const indexer = new VectorIndexer(db, embeddings, namespace, { pauseRatio, batchSize: remote ? REMOTE_DOCUMENT_BATCH : undefined });
  return { model: namespace, embeddings, indexer };
}
