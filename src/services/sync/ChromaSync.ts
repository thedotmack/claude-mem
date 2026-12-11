
import { ChromaMcpManager } from './ChromaMcpManager.js';
import { withinSearchBudget } from './chroma-search-budget.js';
import { estimateBacklogRemaining, orderByBacklogRemaining, runBackfillSweep } from './backfill-scheduler.js';
import {
  CHROMA_FACT_MODES,
  CHROMA_INDEX_LAG_DEADLINE_MS,
  CHROMA_INDEX_LAG_MAX_PROJECTS,
  ChromaSyncState,
  DEFAULT_CHROMA_FACT_MODE,
  parseChromaFactMode,
  ProjectWatermarks,
  type ChromaFactMode,
  type ChromaIndexLag,
  type ChromaIndexLagProject,
  type DocKind,
  type PendingRowDelete,
} from './ChromaSyncState.js';
import { isQueuedChromaRowDelete, runOnChromaRowCleanupLane } from './chroma-row-cleanup.js';
import { parseStringListField } from './string-list-field.js';
import { ParsedObservation, ParsedSummary } from '../../sdk/parser.js';
// cmem-sdk: keep SessionStore + parseFileList off the SDK's import graph.
// Both come from the SQLite layer (`bun:sqlite`). The SDK never calls the
// SQLite-only methods of ChromaSync, so a TYPE-ONLY import is sufficient —
// the value-level use (parseFileList(...)) is loaded lazily inside the
// methods that need it. Plan §3 anti-pattern: do NOT add `bun:sqlite` to
// the SDK bundle externals — fix the import chain.
import type { SessionStore as SessionStoreType } from '../sqlite/SessionStore.js';
import { logger } from '../../utils/logger.js';
import { ChromaCorruptCollectionError, ChromaDeleteOutcomeUnknownError, ChromaUnavailableError } from '../worker/search/errors.js';
import { parseBoundedNumber, resolveBoundedNumber } from '../../shared/bounded-setting.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, paths } from '../../shared/paths.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import type * as SqliteFilesModule from '../sqlite/observations/files.js';
import { streamRows } from '../sqlite/stream-rows.js';

type SessionStore = SessionStoreType;

// Lazy CJS require: the worker/Bun runtime reaches these SQLite-coupled
// modules at first call.
const lazyCreateRequire = (): ((id: string) => unknown) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('module') as typeof import('module');
  return mod.createRequire(import.meta.url);
};

let _filesHelper: typeof SqliteFilesModule | undefined;
function loadFilesHelper(): typeof SqliteFilesModule {
  if (!_filesHelper) {
    const req = lazyCreateRequire();
    _filesHelper = req('../sqlite/observations/files.js') as typeof SqliteFilesModule;
  }
  return _filesHelper;
}

// Exported for cmem-sdk Phase 6: the SDK builds ChromaDocument values from
// Postgres observations (UUID id, content string, metadata bag) and calls
// the now-public addDocuments() to index them. Shape is unchanged.
export interface ChromaDocument {
  id: string;
  document: string;
  metadata: Record<string, string | number>;
}

/**
 * Chroma doc_type → row-writer kind, mirroring the worker routes'
 * CHROMA_DOC_TYPES. Row cleanup (`deleteRowDocuments`) receives the doc_type
 * but must queue on the same `rowWriters` turn live writes and backfill key by
 * kind, so the two string spaces meet here. Unknown doc types fall back to
 * their own name: they match no writer key, which only matters if a new doc
 * type is added without updating this table.
 */
const DOC_TYPE_ROW_KIND: Record<string, string> = {
  observation: 'observations',
  session_summary: 'summaries',
  user_prompt: 'prompts',
};

/**
 * Chroma doc_type → the SQLite table whose row produced its documents. A
 * pending post-delete cleanup uses it to tell a stale delete (the row is back,
 * so its own sync owns the documents) from an orphaned document set.
 */
const DOC_TYPE_TABLE: Record<string, string> = {
  observation: 'observations',
  session_summary: 'session_summaries',
  user_prompt: 'user_prompts',
};

/**
 * How many recorded post-delete cleanups one pass retries. An outage-time
 * session delete can record hundreds or thousands of rows on a large install,
 * and the pass runs before the backfill's writes; the remainder waits for the
 * next sweep or reconnect instead of stalling startup.
 */
const MAX_PENDING_ROW_DELETE_RETRIES_PER_PASS = 100;

/**
 * Why a backfill run stopped before attempting every row: the worker began
 * shutting down (local Chroma then refuses every write), Chroma refused
 * writes for MAX_CONSECUTIVE_BATCH_FAILURES rows in a row, or the collection
 * was dropped as corrupt mid-run (#3202). In the first two cases the rows stay
 * pending or above the watermark and the next run resumes from them; after a
 * drop, every project is rebuilt from zero.
 */
export type BackfillAbortReason = 'shutdown' | 'write_failures' | 'collection_dropped';

/**
 * 'completed' when a project's backfill attempted every row and every write
 * landed; 'rows_pending' when it attempted every row but some writes failed
 * (those rows stay pending and the next run retries only them); else why it
 * stopped early.
 */
export type BackfillOutcome = 'completed' | 'rows_pending' | BackfillAbortReason;

/**
 * Outcome of one backfillKind() pass (#4069). `writtenDocs` counts documents
 * that actually landed in Chroma — not rows planned — and `emptyRows` counts
 * rows with nothing to index (no title and no body), which are drained instead
 * of being reported missing on every sweep. `writeFailures` is true when some
 * row's write failed even though the pass walked every row: unlike
 * `abortReason`, it does not stop the pipeline, so the remaining kinds still
 * run and the project reports 'rows_pending' instead of 'completed' (#4264).
 */
export interface BackfillKindResult {
  writtenDocs: number;
  emptyRows: number;
  abortReason: BackfillAbortReason | null;
  writeFailures: boolean;
}

export interface MergedIntoProjectTarget {
  docType: 'observation' | 'session_summary';
  sqliteId: number;
}

export interface StoredObservation {
  id: number;
  memory_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source?: string | null;
  text: string | null;
  type: string;
  title: string | null;
  subtitle: string | null;
  facts: string | null; 
  narrative: string | null;
  concepts: string | null; 
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

export interface StoredSummary {
  id: number;
  memory_session_id: string;
  project: string;
  merged_into_project: string | null;
  platform_source?: string | null;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  notes: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

export interface StoredUserPrompt {
  id: number;
  content_session_id: string;
  prompt_number: number;
  prompt_text: string;
  created_at_epoch: number;
  memory_session_id: string;
  project: string;
  platform_source: string;
}

/** A queued forward may now refer to a later revision than its original op. */
export interface CurrentRow<T> {
  row: T;
  replaceExisting: boolean;
}

interface BackfillPacing {
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const BACKFILL_PAUSE_RATIO_SETTING = 'CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO';
// Max 10: bulk writes then take at most 1/11 of a rebuild's wall time, so a
// rebuild runs up to 11x slower. A larger ratio only stretches a full rebuild
// into days without lowering the live path's cost, which is never paced.
const BACKFILL_PAUSE_RATIO_BOUNDS = { min: 0, max: 10, integer: false } as const;
const DEFAULT_BACKFILL_PAUSE_RATIO = 1;

const REAL_BACKFILL_PACING: BackfillPacing = {
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => performance.now(),
};
/** Longest single pause slice: shutdown is noticed within this, not after a whole pause. */
const BACKFILL_PAUSE_SLICE_MS = 1000;

/**
 * Whether the worker has begun shutting down: local Chroma then refuses every
 * mutation (see {@link ChromaMcpManager.acceptsMutations}).
 */
function shutdownBegan(): boolean {
  return !ChromaMcpManager.getInstance().acceptsMutations();
}

/**
 * Title and subtitle as one searchable text, or '' when the row has neither.
 * 'Untitled' is only the metadata placeholder for a missing title.
 */
function observationTitleText(obs: Pick<StoredObservation, 'title' | 'subtitle'>): string {
  const title = obs.title?.trim() === 'Untitled' ? '' : obs.title?.trim() ?? '';
  return [title, obs.subtitle?.trim() ?? ''].filter(part => part.length > 0).join('\n');
}

// The embedding functions the pinned chroma-mcp (0.2.6) knows. It resolves the
// name before checking whether the collection exists, so any other value would
// fail every chroma_create_collection call, and with it every write.
const CHROMA_MCP_EMBEDDING_FUNCTIONS: ReadonlySet<string> = new Set([
  'default', 'openai', 'cohere', 'jina', 'voyageai', 'roboflow',
]);

// Observation facts are indexed one document per fact by default. 'joined'
// combines them into one document and 'off' leaves them out, so a large history
// can keep semantic search with a much smaller index (#6818). A change rebuilds
// the collection once (see ChromaSync.applyFactModeChange).
const CHROMA_FACT_MODE_SETTING = 'CLAUDE_MEM_CHROMA_FACT_MODE';

/** The configured fact mode; an unknown value warns and uses the default. */
function readConfiguredFactMode(): ChromaFactMode {
  const raw = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[CHROMA_FACT_MODE_SETTING];
  const mode = parseChromaFactMode(raw);
  if (mode !== null) return mode;
  if (typeof raw === 'string' && raw.trim() !== '') {
    logger.warn('CHROMA_SYNC', 'Invalid observation fact mode; using the default', {
      setting: CHROMA_FACT_MODE_SETTING,
      value: raw,
      allowed: CHROMA_FACT_MODES,
      default: DEFAULT_CHROMA_FACT_MODE
    });
  }
  return DEFAULT_CHROMA_FACT_MODE;
}

// Chroma's error for an HNSW segment that can no longer apply its write-ahead
// log (#3202). Only this proves the collection itself is broken: an
// embedding-runtime failure (onnxruntime INVALID_PROTOBUF, #2371), a protobuf
// import error or one bad metadata value also come back as a tool error, and
// dropping every project's vectors for those would be wrong.
const CORRUPT_SEGMENT_ERROR_SIGNATURE = 'Failed to apply logs to the hnsw segment writer';
// A stuck segment fails every write, a fluke does not: the signature has to
// repeat on this many distinct batches, with no successful write in between.
const CORRUPT_SEGMENT_CONFIRMING_BATCHES = 2;

/** Raw-document exhaustion for consumers that widen a filtered candidate window. */
export interface ChromaQueryProgress {
  exhausted?: boolean;
}

/**
 * The SQLite ids of every row a scoped search can keep, or null when more than
 * `maxIds` rows match. queryChroma asks for them only when it falls back to a
 * filtered query, so a search the over-fetch answers never pays for the list.
 */
export type ChromaFallbackRowIds = (maxIds: number) => number[] | null;

/** The last corrupt collection this process dropped, for health reporting. */
export interface ChromaCollectionDrop {
  collection: string;
  droppedAt: string;
  documentCount: number | null;
  error: string;
}

/**
 * Chroma brute-forces the metadata-matched candidate set instead of walking the
 * HNSW graph, so a `where` clause costs ~30-50us per MATCHED document while an
 * unfiltered query is flat regardless of n_results. Measured on a 347k-doc
 * collection: unfiltered 0.15-0.29s for n_results 100..2000, versus 6.10s for
 * `where {project: <60% of corpus>}`.
 *
 * So over-fetch unfiltered and filter here. Over-fetching is close to free;
 * pushing a non-selective filter into chroma is not.
 */
const CHROMA_OVERFETCH_FACTOR = 20;
const CHROMA_OVERFETCH_CAP = 2000;

/**
 * A selective filter is not cheap when one of its members matches most of the
 * collection: chromadb 1.5.9 evaluates every `$and` member over every document
 * it matches before the selective member narrows anything (#4682). Every search
 * sends a `doc_type` clause, so the filtered fallback took 13-20s on a
 * 697k-document collection even for a 71-observation project or a 66-row
 * platform (#5091). `sqlite_id: {$in}` with the rows SQLite says the search can
 * keep matches only their fragments: 0.6-3.7s for 67-8,000 ids at n_results
 * 2000 on the same collection. Past this many ids the fallback drops the
 * `doc_type` clause instead and filters it client-side (#5354).
 */
const CHROMA_FALLBACK_ROW_ID_CAP = 5000;

type MetadataPredicate = (metadata: Record<string, unknown>) => boolean;

/**
 * Build a client-side equivalent of a chroma `where` clause, or null if the
 * clause uses anything we do not evaluate identically to chroma.
 *
 * Deliberately narrow: equality (a literal or `$eq`) or membership (`$in`) on
 * strings, numbers or booleans, combined with `$and` / `$or`. That covers every
 * clause the search paths build, including the dual-project scoping
 * `{ $or: [{ project }, { merged_into_project: project }] }` that scopes nearly
 * every project search, in every stored spelling of the project (an `$in` once
 * a project has more than one, #3531). Everything else returns null so the
 * query goes to chroma unchanged: other operators ($ne, $nin, ranges), and the
 * shapes chroma itself rejects (a clause with more than one key, an `$and` /
 * `$or` with fewer than two clauses, an `$in` that is empty or mixes types), so
 * an invalid filter still fails the way it did. A wrong client-side filter
 * would silently drop results, which is far worse than a slow query.
 */
function buildClientSidePredicate(where: unknown): MetadataPredicate | null {
  if (!where || typeof where !== 'object' || Array.isArray(where)) return null;

  const entries = Object.entries(where);
  if (entries.length !== 1) return null;
  const [key, value] = entries[0];

  if (key === '$and' || key === '$or') {
    if (!Array.isArray(value) || value.length < 2) return null;
    const clauses = value.map(clause => buildClientSidePredicate(clause));
    if (clauses.some(clause => clause === null)) return null;
    const predicates = clauses as MetadataPredicate[];
    return key === '$and'
      ? metadata => predicates.every(predicate => predicate(metadata))
      : metadata => predicates.some(predicate => predicate(metadata));
  }
  if (key.startsWith('$')) return null;

  const isOperatorObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  if (isOperatorObject && Object.keys(value).length === 1 && '$in' in value) {
    const allowed = (value as { $in: unknown }).$in;
    if (
      !Array.isArray(allowed) ||
      allowed.length === 0 ||
      !allowed.every(candidate => isMetadataScalar(candidate) && typeof candidate === typeof allowed[0])
    ) {
      return null;
    }
    // A document without the key never matches, exactly as in chroma.
    return metadata => allowed.includes(metadata[key]);
  }
  const expected = isOperatorObject && Object.keys(value).length === 1 && '$eq' in value
    ? (value as { $eq: unknown }).$eq
    : value;
  if (!isMetadataScalar(expected)) {
    return null;
  }
  // A document without the key never matches, exactly as in chroma.
  return metadata => metadata[key] === expected;
}

function isMetadataScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

interface DocTypeStripResult {
  clause: Record<string, any> | undefined;
  removed: boolean;
  blocked: boolean;
}

/**
 * Remove the `doc_type` clause from a `where` the client-side predicate
 * already evaluates, for the filtered fallback (#5354). A `doc_type` leaf
 * under an `$and` — or at the top level — only narrows its siblings, so
 * dropping it broadens the clause chroma sees and the predicate restores
 * the exact match here. Under an `$or` the leaf is one side of a union and
 * dropping it would lose the documents it alone matched, so it blocks the
 * rewrite unless it sits inside an `$and` branch, whose conjuncts stay
 * removable. Anything else is left untouched.
 */
function stripDocTypeClause(where: unknown, removable: boolean): DocTypeStripResult {
  if (!where || typeof where !== 'object' || Array.isArray(where)) {
    return { clause: where as Record<string, any>, removed: false, blocked: false };
  }
  const entries = Object.entries(where);
  if (entries.length !== 1) {
    return { clause: where as Record<string, any>, removed: false, blocked: false };
  }
  const [key, value] = entries[0];

  if (key === 'doc_type') {
    return removable
      ? { clause: undefined, removed: true, blocked: false }
      : { clause: where as Record<string, any>, removed: false, blocked: true };
  }

  if (key === '$and' || key === '$or') {
    if (!Array.isArray(value)) {
      return { clause: where as Record<string, any>, removed: false, blocked: false };
    }
    let removed = false;
    const kept: Array<Record<string, any>> = [];
    for (const child of value) {
      const childRemovable = key === '$and' ? removable : isSingleKeyClause(child, '$and');
      const result = stripDocTypeClause(child, childRemovable);
      if (result.blocked) {
        return { clause: where as Record<string, any>, removed: false, blocked: true };
      }
      if (key === '$or' && result.clause === undefined) {
        // The branch held `doc_type` alone, so stripping emptied it. An
        // emptied `$or` branch is still one side of the union: dropping it
        // would lose the documents it alone matched, so block the rewrite.
        return { clause: where as Record<string, any>, removed: false, blocked: true };
      }
      removed = removed || result.removed;
      if (result.clause !== undefined) kept.push(result.clause);
    }
    if (kept.length === 0) return { clause: undefined, removed, blocked: false };
    if (kept.length === 1) return { clause: kept[0], removed, blocked: false };
    return { clause: { [key]: kept }, removed, blocked: false };
  }

  return { clause: where as Record<string, any>, removed: false, blocked: false };
}

function isSingleKeyClause(value: unknown, key: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length === 1 && entries[0][0] === key;
}

// One `IN (...)` per chunk keeps a large pending list under SQLite's bound
// parameter limit (#4818).
const PENDING_ID_QUERY_CHUNK_SIZE = 500;

// Title-only lag scan page size: bounds the rows held per read; the scan
// yields between pages so a deadline abort is never delayed by one huge
// result set held in memory.
const TITLE_ONLY_LAG_SCAN_PAGE_SIZE = 500;

function selectRowsByIdChunks<T>(ids: number[], select: (placeholders: string, chunk: number[]) => T[]): T[] {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += PENDING_ID_QUERY_CHUNK_SIZE) {
    const chunk = ids.slice(start, start + PENDING_ID_QUERY_CHUNK_SIZE);
    rows.push(...select(chunk.map(() => '?').join(', '), chunk));
  }
  return rows;
}

/**
 * The listener ChromaMcpManager calls when chroma-mcp comes back after a
 * failure (#5664). Module-level so registering it repeatedly is a no-op.
 */
function requestPendingRowDeleteDrain(): void {
  ChromaSync.requestPendingRowDeleteDrain();
}

export class ChromaSync {
  private project: string;
  private collectionName: string;
  private collectionEnsuredGeneration = -1;
  /**
   * Where-clauses observed to be selective, keyed by clause signature.
   *
   * The over-fetch fast path is a net loss for a selective filter: it pays the
   * unfiltered fetch AND the filtered query it was trying to avoid. One miss is
   * enough to learn that, after which we go straight to chroma -- which is cheap
   * for exactly these filters. Bounded so it cannot grow without limit.
   */
  private selectiveFilters = new Map<string, number>();
  private static readonly SELECTIVE_FILTER_MEMO_CAP = 256;
  /**
   * Matches found in full doc_type-free windows that held too few, keyed by
   * query, clause and window size. Search widens its limit in steps, and past
   * the over-fetch cap each step asks the same window, so without this every
   * step pays for a window already known to fall short (#5354). Shares the
   * selective-filter memo's bound.
   */
  private thinDocTypeFreeWindows = new Map<string, number>();
  private collectionCreation: Promise<void> | null = null;
  /** Resolved once per instance; a settings change takes effect after restart. */
  private factMode: ChromaFactMode | null = null;
  private readonly BATCH_SIZE = 100;
  // How many rows in a row may fail to write before a backfill run gives up
  // (#3928). Set per run in ensureBackfilled and read by runBackfillPipeline.
  private readonly MAX_CONSECUTIVE_BATCH_FAILURES = 3;

  /**
   * Bumped when a corrupt collection is dropped. It invalidates every
   * instance's ensure-collection cache at once, so nothing writes into the
   * deleted collection, and stops backfill runs that were writing into it.
   */
  private static collectionGeneration = 0;

  /**
   * Registered at worker startup so a drop outside a backfill sweep (a live
   * write tripping it) can start the rebuild right away.
   */
  private static backfillStore: SessionStore | null = null;

  /**
   * The post-delete cleanup retry currently running (#5664). A sweep and a
   * connection recovery share this pass, so two of them never delete the same
   * rows at once.
   */
  private static pendingDeleteDrain: Promise<void> | null = null;

  /**
   * A connection recovery asked for a drain while a sweep was running. The
   * sweep runs it once its writes are done: a recovery must never run the
   * drain beside a sweep.
   */
  private static pendingDeleteDrainRequested = false;

  /** Shared by live writes and backfills, including different sync instances. */
  private static rowWriters = new Map<string, Promise<void>>();

  /**
   * Process-wide FIFO turn for paced backfill rows. The concurrent project
   * backfills share one pace budget, so only the turn holder writes or waits.
   * Live writes never take it.
   */
  private static backfillTurn: Promise<void> = Promise.resolve();

  /** Earliest time (on the pacing clock) the next paced backfill write may start. */
  private static backfillPaceUntil = 0;

  private static pacing: BackfillPacing = REAL_BACKFILL_PACING;
  /** Last invalid ratio already warned about, so a backfill's three kinds warn once. */
  private static lastWarnedPauseRatio: unknown;

  static setBackfillPacingForTesting(hooks: BackfillPacing | null): void {
    ChromaSync.pacing = hooks ?? REAL_BACKFILL_PACING;
    ChromaSync.backfillTurn = Promise.resolve();
    ChromaSync.backfillPaceUntil = 0;
    ChromaSync.lastWarnedPauseRatio = undefined;
  }

  /** Read once per backfill; an invalid value warns once until it changes. */
  private static readBackfillPauseRatio(): number {
    const raw = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[BACKFILL_PAUSE_RATIO_SETTING];
    if (raw === ChromaSync.lastWarnedPauseRatio && parseBoundedNumber(raw, BACKFILL_PAUSE_RATIO_BOUNDS) === null) {
      return DEFAULT_BACKFILL_PAUSE_RATIO;
    }
    ChromaSync.lastWarnedPauseRatio = raw;
    return resolveBoundedNumber('CHROMA_SYNC', BACKFILL_PAUSE_RATIO_SETTING, raw,
      BACKFILL_PAUSE_RATIO_BOUNDS, DEFAULT_BACKFILL_PAUSE_RATIO);
  }

  /** Sleeps until `deadline` in short slices; true as soon as shutdown is seen, so a long wait never delays it. */
  private static async waitUntilUnlessShutdown(deadline: number): Promise<boolean> {
    for (let remaining = deadline - ChromaSync.pacing.now(); remaining > 0;
         remaining = deadline - ChromaSync.pacing.now()) {
      await ChromaSync.pacing.sleep(Math.min(remaining, BACKFILL_PAUSE_SLICE_MS));
      if (shutdownBegan()) return true;
    }
    return shutdownBegan();
  }

  /** Joins the FIFO backfill turn; the returned function hands it to the next row. */
  private static async acquireBackfillTurn(): Promise<() => void> {
    const previous = ChromaSync.backfillTurn;
    let release!: () => void;
    ChromaSync.backfillTurn = new Promise<void>(resolve => { release = resolve; });
    await previous;
    return release;
  }

  private async acquireRowWriter(kind: string, id: number): Promise<() => void> {
    const key = JSON.stringify([this.collectionName, kind, id]);
    const previous = ChromaSync.rowWriters.get(key);
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    // Reserve the turn before awaiting. Different rows never wait on this key.
    ChromaSync.rowWriters.set(key, current);
    await previous;
    return () => {
      release();
      if (ChromaSync.rowWriters.get(key) === current) ChromaSync.rowWriters.delete(key);
    };
  }

  /**
   * Takes the backfill turn (ratio > 0), waits out the shared pace holding only
   * the turn, then takes the row writer, so live writes are never blocked by the
   * wait. Null on shutdown. The turn is released here if anything throws.
   */
  private async acquirePacedRowWriter(kind: string, rowId: number, pauseRatio: number):
      Promise<{ releaseRow: () => void; releaseTurn: () => void } | null> {
    const releaseTurn = pauseRatio > 0 ? await ChromaSync.acquireBackfillTurn() : () => {};
    try {
      if (pauseRatio > 0 && await ChromaSync.waitUntilUnlessShutdown(ChromaSync.backfillPaceUntil)) {
        releaseTurn();
        return null;
      }
      return { releaseRow: await this.acquireRowWriter(kind, rowId), releaseTurn };
    } catch (err) {
      releaseTurn();
      throw err;
    }
  }

  /**
   * First document id of each distinct batch that failed with the corrupt
   * segment signature since the collection's last successful write.
   */
  private static corruptSegmentBatches = new Map<string, Set<string>>();

  /**
   * The drop currently running for a collection, if any (#6113).
   * droppedCollections is only marked once the delete resolves, so parallel
   * sweeps failing on the same corrupt segment all passed that check and each
   * queued its own delete against chroma-mcp. Concurrent callers join this
   * promise instead: one drop per collection at a time, and its outcome —
   * success or rejection — is every joined caller's outcome.
   */
  private static inFlightCollectionDrops = new Map<string, Promise<void>>();

  /**
   * Collections dropped once already in this process. If the rebuilt
   * collection fails the same way, Chroma itself is broken: report it rather
   * than drop and rebuild in a loop.
   */
  private static droppedCollections = new Set<string>();

  /**
   * Drop attempts whose delete call rejected, per collection, in this process.
   * A rejection can follow a delete that committed (a request deadline) or a
   * delete that never reached chroma-mcp (no connection yet), so a few are
   * retried. Each one restarts the backfill sweep; once the budget is spent the
   * collection counts as dropped, so a delete that keeps failing cannot loop.
   */
  private static failedDropAttempts = new Map<string, number>();
  private static readonly MAX_FAILED_DROP_ATTEMPTS = 3;

  private static lastCollectionDrop: ChromaCollectionDrop | null = null;

  constructor(project: string) {
    this.project = project;
    const sanitized = project
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/[^a-zA-Z0-9]+$/, '');  
    this.collectionName = `cm__${sanitized || 'unknown'}`;
  }

  /** Public: cmem-sdk reuses the per-tenant collection name for raw queries. */
  public getCollectionName(): string {
    return this.collectionName;
  }

  static registerBackfillStore(store: SessionStore): void {
    ChromaSync.backfillStore = store;
    // Retry the post-delete cleanups Chroma refused as soon as it is back
    // (#5664), not only on the next sweep: a worker can outlive the outage for
    // days, and the records are the documents' only way out. The listener is a
    // module-level function so repeated registration cannot stack calls.
    ChromaMcpManager.getInstance().onConnectionRecovered(requestPendingRowDeleteDrain);
  }

  /**
   * Chroma came back after an outage: retry the cleanups it refused (#5664)
   * now instead of on the next worker start. Deferred while a backfill sweep
   * owns the lane — the sweep runs it before returning — because the two passes
   * must never run at the same time. Idempotent and single-flight: a repeated
   * reconnect joins the pass already running, and a pass that fails or is
   * stopped leaves the records in the checkpoint for the next attempt.
   */
  static requestPendingRowDeleteDrain(): void {
    const store = ChromaSync.backfillStore;
    if (!store) return;
    if (ChromaSync.backfillInProgress) {
      ChromaSync.pendingDeleteDrainRequested = true;
      return;
    }
    void ChromaSync.runPendingRowDeleteDrain(store);
  }

  /**
   * Run one drain pass, or join the one already running. Both startup sweeps
   * and recovery use the cleanup lane: newly scheduled deletes must wait for
   * this pass, so it cannot clear a later attempt's failure checkpoint.
   */
  private static runPendingRowDeleteDrain(store: SessionStore): Promise<void> {
    const running = ChromaSync.pendingDeleteDrain;
    if (running) return running;

    const pass = async (): Promise<void> => {
      // Cheap when nothing was refused: a recovery is common, records are not.
      if (ChromaSyncState.getPendingRowDeletes().length === 0) return;
      const sync = new ChromaSync('claude-mem');
      // One pass drains a bounded batch so a large outage backlog cannot stall
      // the backfill's writes. The next batch is only worth starting when the
      // previous one cleared something or yielded rows to queued cleanups:
      // those reservations are excluded from the next batch. A still-failing
      // provider must not retry the same head forever, and shutdown must leave
      // the rest recorded. Loop here, at the entry that owns the retry, rather than
      // leaving the remainder for "the next sweep", which can be days away.
      for (;;) {
        const { cleared, reserved } = await sync.drainPendingRowDeletes(store);
        if ((cleared === 0 && reserved === 0) || shutdownBegan()) return;
        if (ChromaSyncState.getPendingRowDeletes().length === 0) return;
      }
    };

    let drain: Promise<void>;
    drain = runOnChromaRowCleanupLane(pass)
      // A failed pass keeps every record and never rejects: the recovery call
      // is fire-and-forget, so an unhandled rejection would crash the worker.
      .catch((error: unknown) => {
        logger.warn('CHROMA_SYNC', 'Post-delete cleanup retry pass failed; the records stay for the next attempt',
          {}, error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        if (ChromaSync.pendingDeleteDrain === drain) {
          ChromaSync.pendingDeleteDrain = null;
        }
      });
    ChromaSync.pendingDeleteDrain = drain;
    return drain;
  }

  /** The last corrupt collection this process dropped, or null. */
  static getLastCollectionDrop(): ChromaCollectionDrop | null {
    return ChromaSync.lastCollectionDrop;
  }

  // Public: cmem-sdk requires Chroma at construction. Plan §3 line 192.
  public async ensureCollectionExists(): Promise<void> {
    if (this.collectionEnsuredGeneration === ChromaSync.collectionGeneration) {
      return;
    }

    if (!this.collectionCreation) {
      this.collectionCreation = this.createCollection().finally(() => {
        this.collectionCreation = null;
      });
    }
    await this.collectionCreation;
  }

  private async createCollection(): Promise<void> {
    const chromaMcp = ChromaMcpManager.getInstance();
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const embeddingFunction =
      settings.CLAUDE_MEM_CHROMA_EMBEDDING_FUNCTION || 'default';
    if (!CHROMA_MCP_EMBEDDING_FUNCTIONS.has(embeddingFunction)) {
      throw new Error(
        `CLAUDE_MEM_CHROMA_EMBEDDING_FUNCTION="${embeddingFunction}" is not an embedding function chroma-mcp supports ` +
        `(${[...CHROMA_MCP_EMBEDDING_FUNCTIONS].join(', ')})`
      );
    }
    try {
      await chromaMcp.callTool('chroma_create_collection', {
        collection_name: this.collectionName,
        embedding_function_name: embeddingFunction
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('already exists')) {
        throw error;
      }
      // Collection already exists - this is the expected path after first creation
    }

    this.collectionEnsuredGeneration = ChromaSync.collectionGeneration;

    logger.debug('CHROMA_SYNC', 'Collection ready', {
      collection: this.collectionName
    });
  }

  private static isCorruptSegmentError(error: unknown): boolean {
    if (error instanceof ChromaUnavailableError) {
      return false;
    }
    const message = error instanceof Error ? error.message : String(error);
    return message.includes(CORRUPT_SEGMENT_ERROR_SIGNATURE);
  }

  /**
   * A batch failed with the corrupt segment signature. Once that has happened
   * on CORRUPT_SEGMENT_CONFIRMING_BATCHES distinct batches, drop the
   * collection and throw ChromaCorruptCollectionError. Until then return, so
   * the batch counts as an ordinary failed write.
   */
  private async handleCorruptSegmentFailure(batch: ChromaDocument[], error: unknown): Promise<void> {
    const cause = error instanceof Error ? error : new Error(String(error));
    const failedBatches = ChromaSync.corruptSegmentBatches.get(this.collectionName) ?? new Set<string>();
    failedBatches.add(batch[0]?.id ?? '');
    ChromaSync.corruptSegmentBatches.set(this.collectionName, failedBatches);

    if (failedBatches.size < CORRUPT_SEGMENT_CONFIRMING_BATCHES) {
      logger.warn('CHROMA_SYNC', 'HNSW segment failed to apply its log; the collection is dropped if another batch fails the same way', {
        collection: this.collectionName
      });
      return;
    }
    if (ChromaSync.droppedCollections.has(this.collectionName)) {
      logger.error('CHROMA_SYNC', 'Collection still has a corrupt HNSW segment after this process dropped it (or tried to); not dropping it again in this process', {
        collection: this.collectionName
      }, cause);
      return;
    }

    await this.dropCorruptCollection(cause);
    throw new ChromaCorruptCollectionError(
      `Corrupt collection ${this.collectionName} dropped; rebuilding it from SQLite`,
      cause
    );
  }

  /**
   * Drop a collection whose HNSW segment is stuck (#3202) and rebuild it from
   * SQLite, the source of truth. Every write to such a segment fails the same
   * way and makes chroma-mcp replay its write-ahead log in memory (about
   * 20 GB within 4 minutes on the reporting host), so retrying never helps.
   *
   * The collection is shared by every project, so every project is flagged
   * for a rebuild from zero (see ChromaSyncState.resetForRebuild). Bumping
   * the generation stops backfill runs still writing into the old collection;
   * a running sweep then starts over, otherwise a new sweep starts here. If
   * the worker stops first, the persisted flags make the next start rebuild.
   *
   * The rebuild is booked before the delete is sent, and the generation moves
   * whether or not the call resolves: chroma-mcp can commit the delete and
   * still reject the call (a request deadline on a large collection). Booked
   * afterwards, a rejection left the watermarks claiming every row the
   * dropped collection took with it, and semantic search lost them silently.
   * A rejected delete is retried on a later failing batch, since it may never
   * have reached chroma-mcp, but only MAX_FAILED_DROP_ATTEMPTS times, so a
   * delete that keeps failing cannot restart the backfill sweep forever.
   * chroma-mcp serves requests one at a time, so the rebuild's writes only
   * run after a slow delete has finished.
   *
   * A drop runs at most once per collection at a time (#6113): the backfill
   * sweep writes projects in parallel, so many batches can confirm the same
   * corrupt segment while the first delete is still in flight. Those callers
   * join the in-flight drop here instead of queueing a delete each — on a
   * large collection the queued deletes were what drove chroma-mcp to a
   * 312 GB footprint. The entry is cleared as the drop settles, so a batch
   * that fails later can still retry a delete that never landed.
   */
  private async dropCorruptCollection(cause: Error): Promise<void> {
    const inFlight = ChromaSync.inFlightCollectionDrops.get(this.collectionName);
    if (inFlight) {
      await inFlight;
      return;
    }
    let drop: Promise<void>;
    drop = this.performCorruptCollectionDrop(cause).finally(() => {
      if (ChromaSync.inFlightCollectionDrops.get(this.collectionName) === drop) {
        ChromaSync.inFlightCollectionDrops.delete(this.collectionName);
      }
    });
    ChromaSync.inFlightCollectionDrops.set(this.collectionName, drop);
    await drop;
  }

  private async performCorruptCollectionDrop(cause: Error): Promise<void> {
    const chromaMcp = ChromaMcpManager.getInstance();
    let documentCount: number | null = null;
    try {
      const count = await chromaMcp.callTool('chroma_get_collection_count', {
        collection_name: this.collectionName
      });
      documentCount = typeof count === 'number' ? count : null;
    } catch (error) {
      logger.debug('CHROMA_SYNC', 'Could not count the corrupt collection before dropping it', {
        collection: this.collectionName,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    logger.error('CHROMA_SYNC', 'Chroma collection has a corrupt HNSW segment; dropping it and rebuilding from SQLite', {
      collection: this.collectionName,
      documentCount,
      chromaMode: settings.CLAUDE_MEM_CHROMA_MODE || 'local',
      chromaDataDir: settings.CLAUDE_MEM_CHROMA_MODE === 'remote' ? undefined : paths.chroma()
    }, cause);

    ChromaSyncState.markAllForRebuild();
    try {
      // A delete that fails, or whose outcome stays unknown, counts as a failed
      // attempt against MAX_FAILED_DROP_ATTEMPTS below, and the restarted
      // sweep retries the drop on the next corrupt batch.
      await this.deleteCollection(chromaMcp);

      ChromaSync.droppedCollections.add(this.collectionName);
      ChromaSync.corruptSegmentBatches.delete(this.collectionName);
      ChromaSync.lastCollectionDrop = {
        collection: this.collectionName,
        droppedAt: new Date().toISOString(),
        documentCount,
        error: cause.message
      };
    } catch (error) {
      const failedAttempts = (ChromaSync.failedDropAttempts.get(this.collectionName) ?? 0) + 1;
      ChromaSync.failedDropAttempts.set(this.collectionName, failedAttempts);
      if (failedAttempts >= ChromaSync.MAX_FAILED_DROP_ATTEMPTS) {
        ChromaSync.droppedCollections.add(this.collectionName);
      }
      throw error;
    } finally {
      ChromaSync.collectionGeneration += 1;
      this.startRebuildSweep();
    }
  }

  /**
   * Delete this collection. Resolves only when the delete landed: a lost reply
   * or a deadline leaves its outcome unknown, and the manager never replays a
   * delete, so one listing decides. Gone means the delete landed; still
   * listed, or no usable listing, rethrows.
   */
  private async deleteCollection(chromaMcp: ChromaMcpManager): Promise<void> {
    try {
      await chromaMcp.callTool('chroma_delete_collection', {
        collection_name: this.collectionName
      });
    } catch (error) {
      if (!(error instanceof ChromaDeleteOutcomeUnknownError)) throw error;
      if (await this.isCollectionListed(chromaMcp)) throw error;
    }
  }

  /**
   * One complete, unpaginated listing: after a delete whose outcome is
   * unknown, or before a fact-mode rebuild. Throws when no usable listing
   * comes back, so neither caller acts on a guess.
   */
  private async isCollectionListed(chromaMcp: ChromaMcpManager): Promise<boolean> {
    let names: unknown;
    try {
      names = await chromaMcp.callTool('chroma_list_collections', {});
    } catch (error) {
      throw new ChromaUnavailableError(
        'Could not list Chroma collections',
        error instanceof Error ? error : undefined
      );
    }
    if (!Array.isArray(names) || !names.every((name: unknown) => typeof name === 'string')) {
      throw new ChromaUnavailableError(
        'Could not list Chroma collections: unexpected chroma_list_collections reply'
      );
    }
    return names.includes(this.collectionName);
  }

  private startRebuildSweep(): void {
    if (ChromaSync.backfillInProgress) {
      return;
    }
    if (!ChromaSync.backfillStore) {
      logger.warn('CHROMA_SYNC', 'Collection dropped; it is rebuilt on the next worker start', {
        collection: this.collectionName
      });
      return;
    }
    void ChromaSync.backfillAllProjects(ChromaSync.backfillStore).catch((error) => {
      logger.error('CHROMA_SYNC', 'Rebuild after dropping a corrupt collection failed; the next worker start retries it', {
        collection: this.collectionName
      }, error instanceof Error ? error : new Error(String(error)));
    });
  }

  private resolveFactMode(): ChromaFactMode {
    this.factMode ??= readConfiguredFactMode();
    return this.factMode;
  }

  private formatObservationDocs(obs: StoredObservation): ChromaDocument[] {
    const documents: ChromaDocument[] = [];

    const facts = parseStringListField(obs.facts, 'facts', obs.id);
    const factMode = this.resolveFactMode();
    const concepts = parseStringListField(obs.concepts, 'concepts', obs.id);
    // parseFileList is SQLite-shaped (`bun:sqlite` in the import chain) —
    // resolve it through the deferred loader so this method stays out of
    // the SDK bundle's import graph. Plan §3.
    const filesHelper = loadFilesHelper();
    const files_read = filesHelper.parseFileList(obs.files_read);
    const files_modified = filesHelper.parseFileList(obs.files_modified);

    const baseMetadata: Record<string, string | number | null> = {
      sqlite_id: obs.id,
      doc_type: 'observation',
      memory_session_id: obs.memory_session_id,
      project: obs.project,
      merged_into_project: obs.merged_into_project ?? null,
      platform_source: obs.platform_source
        ? normalizePlatformSource(obs.platform_source)
        : normalizePlatformSource(undefined),
      created_at_epoch: obs.created_at_epoch,
      type: obs.type || 'discovery',
      title: obs.title || 'Untitled'
    };

    if (obs.subtitle) {
      baseMetadata.subtitle = obs.subtitle;
    }
    if (concepts.length > 0) {
      baseMetadata.concepts = concepts.join(',');
    }
    if (files_read.length > 0) {
      baseMetadata.files_read = files_read.join(',');
    }
    if (files_modified.length > 0) {
      baseMetadata.files_modified = files_modified.join(',');
    }

    if (obs.narrative) {
      documents.push({
        id: `obs_${obs.id}_narrative`,
        document: obs.narrative,
        metadata: { ...baseMetadata, field_type: 'narrative' }
      });
    }

    if (obs.text) {
      documents.push({
        id: `obs_${obs.id}_text`,
        document: obs.text,
        metadata: { ...baseMetadata, field_type: 'text' }
      });
    }

    if (facts.length > 0 && factMode === 'joined') {
      documents.push({
        id: `obs_${obs.id}_facts`,
        document: facts.join('\n'),
        metadata: { ...baseMetadata, field_type: 'fact', fact_count: facts.length }
      });
    } else if (factMode === 'separate') {
      facts.forEach((fact: string, index: number) => {
        documents.push({
          id: `obs_${obs.id}_fact_${index}`,
          document: fact,
          metadata: { ...baseMetadata, field_type: 'fact', fact_index: index }
        });
      });
    }

    // An observation with no narrative, text or facts still has a title. It
    // used to produce no document at all, so it was never searchable while the
    // watermark moved past it (#4069: over a third of one host's gap). Index
    // its title and subtitle as one document instead.
    if (documents.length === 0) {
      const titleText = observationTitleText(obs);
      if (titleText) {
        documents.push({
          id: `obs_${obs.id}_title`,
          document: titleText,
          metadata: { ...baseMetadata, field_type: 'title' }
        });
      }
    }

    return documents;
  }

  private formatSummaryDocs(summary: StoredSummary): ChromaDocument[] {
    const documents: ChromaDocument[] = [];

    const baseMetadata: Record<string, string | number | null> = {
      sqlite_id: summary.id,
      doc_type: 'session_summary',
      memory_session_id: summary.memory_session_id,
      project: summary.project,
      merged_into_project: summary.merged_into_project ?? null,
      platform_source: summary.platform_source
        ? normalizePlatformSource(summary.platform_source)
        : normalizePlatformSource(undefined),
      created_at_epoch: summary.created_at_epoch,
      prompt_number: summary.prompt_number || 0
    };

    if (summary.request) {
      documents.push({
        id: `summary_${summary.id}_request`,
        document: summary.request,
        metadata: { ...baseMetadata, field_type: 'request' }
      });
    }

    if (summary.investigated) {
      documents.push({
        id: `summary_${summary.id}_investigated`,
        document: summary.investigated,
        metadata: { ...baseMetadata, field_type: 'investigated' }
      });
    }

    if (summary.learned) {
      documents.push({
        id: `summary_${summary.id}_learned`,
        document: summary.learned,
        metadata: { ...baseMetadata, field_type: 'learned' }
      });
    }

    if (summary.completed) {
      documents.push({
        id: `summary_${summary.id}_completed`,
        document: summary.completed,
        metadata: { ...baseMetadata, field_type: 'completed' }
      });
    }

    if (summary.next_steps) {
      documents.push({
        id: `summary_${summary.id}_next_steps`,
        document: summary.next_steps,
        metadata: { ...baseMetadata, field_type: 'next_steps' }
      });
    }

    if (summary.notes) {
      documents.push({
        id: `summary_${summary.id}_notes`,
        document: summary.notes,
        metadata: { ...baseMetadata, field_type: 'notes' }
      });
    }

    return documents;
  }

  /**
   * Write `documents` to Chroma in BATCH_SIZE-sized batches.
   *
   * Returns the number of documents that were successfully written (or
   * confirmed via delete+add reconcile). Per-batch failures are logged and
   * the loop continues, so callers must use the returned count to advance
   * their watermark, otherwise an interrupted backfill can mark unsynced
   * records as synced. The one exception is a confirmed corrupt HNSW segment
   * (#3202): the collection is dropped for a rebuild and this throws
   * ChromaCorruptCollectionError, because retrying such a write never helps.
   *
   * Visibility: promoted from `private` to `public` for cmem-sdk Phase 6.
   * The SDK indexes Postgres observations into Chroma using this same
   * storage-agnostic document layer — same retry/dedupe semantics, same
   * BATCH_SIZE. SQLite-shaped `syncObservation` is NOT reusable for the
   * Postgres UUID path. See plan §6 line 244-247.
   */
  public async addDocuments(documents: ChromaDocument[]): Promise<number> {
    if (documents.length === 0) {
      return 0;
    }

    // SQLite FTS5's trigram tokenizer accepts NUL-containing TEXT but builds
    // an index that subsequently fails PRAGMA quick_check / integrity_check as
    // "malformed inverted index". Codex transcripts can legitimately contain
    // NUL bytes copied from terminal or binary output, so sanitize at the last
    // common boundary before every Chroma add/update path. U+FFFD preserves a
    // visible boundary without making unrelated text run together.
    let nulSanitizedDocuments = 0;
    const safeDocuments = documents.map(document => {
      if (!document.document.includes('\0')) return document;
      nulSanitizedDocuments += 1;
      return {
        ...document,
        document: document.document.replaceAll('\0', '�'),
      };
    });
    if (nulSanitizedDocuments > 0) {
      logger.warn('CHROMA_SYNC', 'Sanitized NUL bytes before Chroma FTS indexing', {
        collection: this.collectionName,
        documents: nulSanitizedDocuments,
      });
    }

    try {
      await this.ensureCollectionExists();
    } catch (error) {
      if (error instanceof ChromaUnavailableError) {
        logger.warn('CHROMA_SYNC', 'Chroma unavailable before write; leaving documents unsynced', {
          collection: this.collectionName,
          requested: documents.length,
          error: error.message
        });
        return 0;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('CHROMA_SYNC', 'Unexpected error ensuring collection before write', {
        collection: this.collectionName,
        requested: documents.length
      }, err);
      throw error;
    }

    const chromaMcp = ChromaMcpManager.getInstance();

    let written = 0;
    for (let i = 0; i < safeDocuments.length; i += this.BATCH_SIZE) {
      const batch = safeDocuments.slice(i, i + this.BATCH_SIZE);

      const cleanFor = (docs: ChromaDocument[]) => docs.map(d =>
        Object.fromEntries(
          Object.entries(d.metadata).filter(([_, v]) => v !== null && v !== undefined && v !== '')
        )
      );

      // Reconcile without delete+add. Document IDs are deterministic
      // (e.g. obs_<sqlite_id>_narrative), so every resync, backfill, retry, or
      // interruption collides on the same IDs. HNSW deletions are soft-deletes:
      // a delete+add cycle leaves the old graph nodes in link_lists.bin while
      // appending new ones, so the on-disk index grows without bound and can
      // exhaust disk/RAM.
      //
      // chroma_add_documents rejects the WHOLE batch when any single ID already
      // exists, so a mixed batch may contain both colliding IDs and
      // genuinely-new IDs. chroma_update_documents silently ignores IDs that are
      // not already present, so a blanket update would overwrite the duplicates
      // but never insert the new docs — while still advancing the watermark
      // past them (data loss). So split the batch: update the existing IDs in
      // place, add only the new ones, and count each part only if it actually
      // succeeds.
      //
      // Updating a document makes Chroma embed it again, which is the whole cost
      // of a write. A rebuild that restarts after an interruption replays rows
      // that are already indexed with the same text, so only re-send the text
      // when it changed and refresh the metadata alone otherwise.
      const reconcile = async (
        docs: ChromaDocument[],
        existing: { ids?: string[]; documents?: (string | null)[] },
        retryMissingOnConflict = true
      ): Promise<void> => {
        const batchIds = new Set(docs.map(d => d.id));
        const storedText = new Map<string, string | null>();
        (existing?.ids ?? []).forEach((id, index) => {
          if (batchIds.has(id)) storedText.set(id, existing?.documents?.[index] ?? null);
        });

        const toUpdate = docs.filter(d => storedText.has(d.id) && storedText.get(d.id) !== d.document);
        const unchanged = docs.filter(d => storedText.has(d.id) && storedText.get(d.id) === d.document);
        const toAdd = docs.filter(d => !storedText.has(d.id));

        if (toUpdate.length > 0) {
          await chromaMcp.callTool('chroma_update_documents', {
            collection_name: this.collectionName,
            ids: toUpdate.map(d => d.id),
            documents: toUpdate.map(d => d.document),
            metadatas: cleanFor(toUpdate)
          });
          written += toUpdate.length;
        }

        if (unchanged.length > 0) {
          await chromaMcp.callTool('chroma_update_documents', {
            collection_name: this.collectionName,
            ids: unchanged.map(d => d.id),
            metadatas: cleanFor(unchanged)
          });
          written += unchanged.length;
        }

        if (toAdd.length > 0) {
          try {
            await chromaMcp.callTool('chroma_add_documents', {
              collection_name: this.collectionName,
              ids: toAdd.map(d => d.id),
              documents: toAdd.map(d => d.document),
              metadatas: cleanFor(toAdd)
            });
            written += toAdd.length;
          } catch (error) {
            // A concurrent writer can insert an ID between our lookup and the
            // add. Reconcile only the missing subset so the existing IDs we
            // already updated are not written or counted twice.
            const message = error instanceof Error ? error.message : String(error);
            if (!retryMissingOnConflict || !message.includes('already exist')) throw error;
            const latest = await chromaMcp.callTool('chroma_get_documents', {
              collection_name: this.collectionName,
              ids: toAdd.map(d => d.id),
              include: ['documents']
            }) as { ids?: string[]; documents?: (string | null)[] };
            await reconcile(toAdd, latest, false);
          }
        }

        logger.info('CHROMA_SYNC', 'Batch reconciled via in-place update + add', {
          collection: this.collectionName,
          batchStart: i,
          batchSize: docs.length,
          updated: toUpdate.length,
          metadataOnly: unchanged.length,
          added: toAdd.length
        });
      };

      // Look up the batch IDs before adding. chroma_add_documents detects
      // duplicates by loading every ID in the collection, so replaying rows
      // that a rebuild already wrote would cost a full-collection scan per
      // batch. A get by IDs is a direct lookup; it also lets unchanged replayed
      // rows refresh metadata without re-sending their text.
      let existingBeforeAdd: { ids?: string[]; documents?: (string | null)[] } | null = null;
      try {
        existingBeforeAdd = await chromaMcp.callTool('chroma_get_documents', {
          collection_name: this.collectionName,
          ids: batch.map(d => d.id),
          include: ['documents']
        }) as { ids?: string[]; documents?: (string | null)[] };
      } catch {
        // Preserve the add-first path when the lookup itself is unavailable; a
        // real duplicate conflict still reconciles after the add fails.
        existingBeforeAdd = null;
      }

      if (existingBeforeAdd && (existingBeforeAdd.ids?.length ?? 0) > 0) {
        try {
          await reconcile(batch, existingBeforeAdd);
          // A write that lands proves the segment is not stuck.
          ChromaSync.corruptSegmentBatches.delete(this.collectionName);
        } catch (error) {
          if (ChromaSync.isCorruptSegmentError(error)) {
            await this.handleCorruptSegmentFailure(batch, error);
          }
          logger.error('CHROMA_SYNC', 'Batch reconcile (update+add) failed — watermark will not advance for this batch', {
            collection: this.collectionName,
            batchStart: i,
            batchSize: batch.length
          }, error as Error);
        }
        continue;
      }

      try {
        await chromaMcp.callTool('chroma_add_documents', {
          collection_name: this.collectionName,
          ids: batch.map(d => d.id),
          documents: batch.map(d => d.document),
          metadatas: cleanFor(batch)
        });
        written += batch.length;
        // A write that lands proves the segment is not stuck.
        ChromaSync.corruptSegmentBatches.delete(this.collectionName);
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        if (errMsg.includes('already exist')) {
          try {
            const existing = await chromaMcp.callTool('chroma_get_documents', {
              collection_name: this.collectionName,
              ids: batch.map(d => d.id),
              include: ['documents']
            }) as { ids?: string[]; documents?: (string | null)[] };
            await reconcile(batch, existing);
            ChromaSync.corruptSegmentBatches.delete(this.collectionName);
          } catch (reconcileError) {
            if (ChromaSync.isCorruptSegmentError(reconcileError)) {
              await this.handleCorruptSegmentFailure(batch, reconcileError);
            }
            logger.error('CHROMA_SYNC', 'Batch reconcile (update+add) failed — watermark will not advance for this batch', {
              collection: this.collectionName,
              batchStart: i,
              batchSize: batch.length
            }, reconcileError as Error);
          }
        } else {
          if (ChromaSync.isCorruptSegmentError(error)) {
            await this.handleCorruptSegmentFailure(batch, error);
          }
          logger.error('CHROMA_SYNC', 'Batch add failed — watermark will not advance for this batch, continuing with remaining batches', {
            collection: this.collectionName,
            batchStart: i,
            batchSize: batch.length
          }, error as Error);
        }
      }
    }

    logger.debug('CHROMA_SYNC', 'Documents added', {
      collection: this.collectionName,
      requested: documents.length,
      written
    });
    return written;
  }

  /**
   * Look up the deterministic fragment ids of one content row that belong to
   * `docType`. Query by sqlite_id alone: chromadb 1.5.9 evaluates an $and
   * member over every document matching it before the selective condition
   * narrows anything, so a doc_type prefix scanned ~1.2M observation docs per
   * lookup and blew the chroma-mcp 60s timeout on a cold page cache (#4682).
   * doc_type still matters — observation and session_summary ids overlap —
   * so it is filtered client-side here.
   */
  private async lookupRowFragmentIds(docType: string, sqliteId: number): Promise<string[]> {
    await this.ensureCollectionExists();
    const manager = ChromaMcpManager.getInstance();
    const existing = await manager.callTool('chroma_get_documents', {
      collection_name: this.collectionName,
      where: { sqlite_id: sqliteId },
      include: ['metadatas'],
    });
    // MCP transport success can still decode to null (empty/non-JSON content).
    // Only a valid id list paired with same-length metadatas proves which
    // fragments exist and which are this docType's; failures must leave the
    // durable reconciliation flag set for the next backfill.
    const response = (existing && typeof existing === 'object' ? existing : {}) as { ids?: unknown; metadatas?: unknown };
    const ids = response.ids;
    const metadatas = response.metadatas;
    if (!Array.isArray(ids)
      || !ids.every(id => typeof id === 'string' && id.length > 0)
      // An empty id list has nothing to delete, with or without metadatas.
      || (ids.length > 0 && (!Array.isArray(metadatas) || metadatas.length !== ids.length))) {
      throw new Error('Chroma fragment lookup did not return a valid document ID list with metadatas');
    }
    return (ids as string[]).filter((id, k) =>
      (metadatas as Array<Record<string, unknown> | null>)[k]?.doc_type === docType);
  }

  /** Remove only disappeared fragments; surviving deterministic IDs update in place. */
  private async removeObsoleteFragments(docType: string, sqliteId: number, documents: ChromaDocument[]): Promise<void> {
    const currentIds = new Set(documents.map(doc => doc.id));
    const obsolete = (await this.lookupRowFragmentIds(docType, sqliteId))
      .filter(id => !currentIds.has(id));
    const manager = ChromaMcpManager.getInstance();
    for (let i = 0; i < obsolete.length; i += this.BATCH_SIZE) {
      await manager.callTool('chroma_delete_documents', { collection_name: this.collectionName, ids: obsolete.slice(i, i + this.BATCH_SIZE) });
    }
  }

  /**
   * Delete every remaining fragment of one content row. The delete routes call
   * this after the SQLite row is committed gone; without it the row's documents
   * stay in the index forever (#4805) — backfill walks SQLite rows and never
   * reconciles toward Chroma, so nothing else reclaims them.
   * Returns the number of fragments removed.
   */
  public async deleteRowDocuments(docType: string, sqliteId: number): Promise<number> {
    // Queue on the same per-row writer turn live writes and backfill use: a
    // batch still being written when the delete committed must land before the
    // lookup below, or it would finish after these deletions and orphan its
    // fragments again even though every Chroma call here succeeded (Greptile
    // P1 on PR #4813). Holding the turn through deletion also makes a write
    // that races the delete wait instead of interleaving with it.
    const release = await this.acquireRowWriter(DOC_TYPE_ROW_KIND[docType] ?? docType, sqliteId);
    try {
      const doomed = await this.lookupRowFragmentIds(docType, sqliteId);
      const manager = ChromaMcpManager.getInstance();
      for (let i = 0; i < doomed.length; i += this.BATCH_SIZE) {
        await manager.callTool('chroma_delete_documents', { collection_name: this.collectionName, ids: doomed.slice(i, i + this.BATCH_SIZE) });
      }
      return doomed.length;
    } finally {
      release();
    }
  }

  /**
   * Finish post-delete cleanups that failed or were interrupted. They are recorded in
   * the sync checkpoint by scheduleChromaRowCleanup, because the row is already
   * committed gone: the DELETE route answers 404 from then on and backfill only
   * walks rows that still exist, so this pass is the documents' only way out.
   *
   * Runs before the writes of a backfill sweep and, through
   * runPendingRowDeleteDrain, as soon as chroma-mcp comes back. Both entries
   * share one pass and the per-row turn deleteRowDocuments uses. A row that
   * exists again (a restore or re-import reused its id) keeps its documents:
   * the stale delete is dropped instead, since its own sync now owns them. A
   * cleanup that fails again stays recorded for the next attempt.
   */
  private async drainPendingRowDeletes(store: SessionStore): Promise<{ cleared: number; reserved: number }> {
    const pending = ChromaSyncState.getPendingRowDeletes()
      .filter(row => !isQueuedChromaRowDelete(row));
    if (pending.length === 0) return { cleared: 0, reserved: 0 };
    const batch = pending.slice(0, MAX_PENDING_ROW_DELETE_RETRIES_PER_PASS);
    if (batch.length < pending.length) {
      logger.info('CHROMA_SYNC', 'Post-delete cleanup retry pass bounded; the rest continues in the next batch', {
        retrying: batch.length,
        remaining: pending.length - batch.length
      });
    }

    const finished: PendingRowDelete[] = [];
    let removedDocuments = 0;
    for (const row of batch) {
      // A delete route can reserve another row while the previous I/O awaits.
      if (isQueuedChromaRowDelete(row)) continue;
      if (shutdownBegan()) {
        logger.info('CHROMA_SYNC', 'Post-delete cleanup retry stopped: worker shutdown began', {
          remaining: pending.length - finished.length
        });
        break;
      }
      try {
        const table = DOC_TYPE_TABLE[row.docType];
        const rowIsBack = table
          ? store.db.prepare(`SELECT 1 AS found FROM ${table} WHERE id = ? LIMIT 1`).get(row.sqliteId) != null
          : false;
        if (rowIsBack) {
          // A restore or re-import reused the id, so its own sync owns these
          // documents now: the stale delete must not remove them.
          logger.info('CHROMA_SYNC', 'Dropped a post-delete cleanup whose row exists again', {
            doc_type: row.docType,
            sqlite_id: row.sqliteId
          });
          finished.push(row);
          continue;
        }
        removedDocuments += await this.deleteRowDocuments(row.docType, row.sqliteId);
        finished.push(row);
      } catch (error: unknown) {
        logger.warn('CHROMA_SYNC', 'Post-delete Chroma cleanup retry failed; keeping it for the next backfill', {
          doc_type: row.docType,
          sqlite_id: row.sqliteId
        }, error instanceof Error ? error : new Error(String(error)));
      }
    }

    // New cleanup reservations can arrive while this pass awaits I/O. They
    // run after it on the shared lane and must keep their durable checkpoint.
    const completed = finished.filter(row => !isQueuedChromaRowDelete(row));
    if (completed.length > 0) {
      ChromaSyncState.clearPendingRowDeletes(completed);
      logger.info('CHROMA_SYNC', 'Post-delete Chroma cleanup retry finished', {
        cleared: completed.length,
        removedDocuments,
        remaining: ChromaSyncState.getPendingRowDeletes().length
      });
    }
    // Rows reserved during I/O also make progress: the next batch excludes
    // them and can reach unreserved rows beyond this one. Only failure (or
    // shutdown) without either kind of progress should stop the drain.
    return { cleared: completed.length, reserved: batch.filter(isQueuedChromaRowDelete).length };
  }

  async syncObservation(
    observationId: number,
    memorySessionId: string,
    project: string,
    obs: ParsedObservation & { text?: string | null; merged_into_project?: string | null },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting = false,
    loadCurrent?: () => CurrentRow<StoredObservation> | undefined
  ): Promise<void> {
    const stored: StoredObservation = {
      id: observationId,
      memory_session_id: memorySessionId,
      project: project,
      // New local observations have neither; a replicated row passes its
      // stored values so these documents match what backfill writes.
      merged_into_project: obs.merged_into_project ?? null,
      platform_source: platformSource ? normalizePlatformSource(platformSource) : normalizePlatformSource(undefined),
      text: obs.text ?? null,
      type: obs.type,
      title: obs.title,
      subtitle: obs.subtitle,
      facts: JSON.stringify(obs.facts),
      narrative: obs.narrative,
      concepts: JSON.stringify(obs.concepts),
      files_read: JSON.stringify(obs.files_read),
      files_modified: JSON.stringify(obs.files_modified),
      prompt_number: promptNumber,
      created_at_epoch: createdAtEpoch
    };

    // Only advance the watermark on a confirmed full write. addDocuments() now
    // returns a written count and tolerates per-batch failures, so a transient
    // Chroma error must NOT mark this observation as synced — otherwise the
    // backfill pass on next boot will skip past it (CodeRabbit review on PR
    // #2282).
    const release = await this.acquireRowWriter('observations', observationId);
    try {
      const loaded = loadCurrent?.();
      if (loadCurrent && !loaded) return;
      const current = loaded?.row ?? stored;
      replaceExisting ||= loaded?.replaceExisting ?? false;
      project = current.project;
      const documents = this.formatObservationDocs(current);
      logger.info('CHROMA_SYNC', 'Syncing observation', { observationId, documentCount: documents.length, project });
      if (replaceExisting) ChromaSyncState.markFragmentReconciliation(project, 'observations', observationId);
      if (ChromaSyncState.needsFragmentReconciliation(project, 'observations', observationId)) {
        await this.removeObsoleteFragments('observation', observationId, documents);
        ChromaSyncState.clearFragmentReconciliation(project, 'observations', observationId);
      }
      const written = await this.addDocuments(documents);
      if (written === documents.length) {
        ChromaSyncState.clearPending(project, 'observations', [observationId]);
        ChromaSyncState.bump(project, 'observations', observationId);
      } else {
        // Not bumping is not enough: the watermark is a high-water mark, so the
        // next row that does write would skip past this one for good (#3917).
        // Record it as pending so the backfill retries it, like backfillKind().
        ChromaSyncState.markPending(project, 'observations', [observationId]);
        logger.warn('CHROMA_SYNC', 'Observation watermark bump skipped — partial write, row marked pending', {
          observationId,
          project,
          requested: documents.length,
          written
        });
      }
    } finally {
      release();
    }
  }

  async syncSummary(
    summaryId: number,
    memorySessionId: string,
    project: string,
    summary: ParsedSummary & { merged_into_project?: string | null },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting = false,
    loadCurrent?: () => CurrentRow<StoredSummary> | undefined
  ): Promise<void> {
    const stored: StoredSummary = {
      id: summaryId,
      memory_session_id: memorySessionId,
      project: project,
      merged_into_project: summary.merged_into_project ?? null,
      platform_source: platformSource ? normalizePlatformSource(platformSource) : normalizePlatformSource(undefined),
      request: summary.request,
      investigated: summary.investigated,
      learned: summary.learned,
      completed: summary.completed,
      next_steps: summary.next_steps,
      notes: summary.notes,
      prompt_number: promptNumber,
      created_at_epoch: createdAtEpoch
    };

    // Only bump on a confirmed full write — see syncObservation() for rationale.
    const release = await this.acquireRowWriter('summaries', summaryId);
    try {
      const loaded = loadCurrent?.();
      if (loadCurrent && !loaded) return;
      const current = loaded?.row ?? stored;
      replaceExisting ||= loaded?.replaceExisting ?? false;
      project = current.project;
      const documents = this.formatSummaryDocs(current);
      logger.info('CHROMA_SYNC', 'Syncing summary', { summaryId, documentCount: documents.length, project });
      if (replaceExisting) ChromaSyncState.markFragmentReconciliation(project, 'summaries', summaryId);
      if (ChromaSyncState.needsFragmentReconciliation(project, 'summaries', summaryId)) {
        await this.removeObsoleteFragments('session_summary', summaryId, documents);
        ChromaSyncState.clearFragmentReconciliation(project, 'summaries', summaryId);
      }
      const written = await this.addDocuments(documents);
      if (written === documents.length) {
        ChromaSyncState.clearPending(project, 'summaries', [summaryId]);
        ChromaSyncState.bump(project, 'summaries', summaryId);
      } else {
        ChromaSyncState.markPending(project, 'summaries', [summaryId]);
        logger.warn('CHROMA_SYNC', 'Summary watermark bump skipped — partial write, row marked pending', {
          summaryId,
          project,
          requested: documents.length,
          written
        });
      }
    } finally {
      release();
    }
  }

  private formatUserPromptDoc(prompt: StoredUserPrompt): ChromaDocument {
    return {
      id: `prompt_${prompt.id}`,
      document: prompt.prompt_text,
      metadata: {
        sqlite_id: prompt.id,
        doc_type: 'user_prompt',
        memory_session_id: prompt.memory_session_id,
        project: prompt.project,
        platform_source: prompt.platform_source,
        created_at_epoch: prompt.created_at_epoch,
        prompt_number: prompt.prompt_number
      }
    };
  }

  async syncUserPrompt(
    promptId: number,
    memorySessionId: string,
    project: string,
    promptText: string,
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    loadCurrent?: () => StoredUserPrompt | undefined
  ): Promise<void> {
    const stored: StoredUserPrompt = {
      id: promptId,
      content_session_id: '', // Not needed for Chroma sync
      prompt_number: promptNumber,
      prompt_text: promptText,
      created_at_epoch: createdAtEpoch,
      memory_session_id: memorySessionId,
      project: project,
      platform_source: normalizePlatformSource(platformSource)
    };

    // Only bump on a confirmed full write — see syncObservation() for rationale.
    const release = await this.acquireRowWriter('prompts', promptId);
    try {
      const current = loadCurrent ? loadCurrent() : stored;
      if (!current) return;
      project = current.project;
      const document = this.formatUserPromptDoc(current);
      logger.info('CHROMA_SYNC', 'Syncing user prompt', { promptId, project });
      const written = await this.addDocuments([document]);
      if (written === 1) {
        ChromaSyncState.clearPending(project, 'prompts', [promptId]);
        ChromaSyncState.bump(project, 'prompts', promptId);
      } else {
        ChromaSyncState.markPending(project, 'prompts', [promptId]);
        logger.warn('CHROMA_SYNC', 'Prompt watermark bump skipped — write failed, row marked pending', {
          promptId,
          project,
          written
        });
      }
    } finally {
      release();
    }
  }

  private mergeRowsById<T extends { id: number }>(rows: T[], pendingRows: T[]): T[] {
    const merged = new Map<number, T>();
    for (const row of rows) {
      merged.set(row.id, row);
    }
    for (const row of pendingRows) {
      merged.set(row.id, row);
    }
    return [...merged.values()].sort((a, b) => a.id - b.id);
  }

  private summarizeBootstrapPending(
    sourceIds: number[],
    existingIds: Set<number>
  ): { watermark: number; pending: number[] } {
    let watermark = 0;
    for (const id of existingIds) {
      if (id > watermark) watermark = id;
    }
    return {
      watermark,
      // Every unindexed row is pending, including rows above the watermark:
      // bootstrap snapshots every project up front while each backfill runs
      // much later, so a live bump() in between would advance the watermark
      // past them and hide them from the `id > watermark` scan (#4818). A
      // live bump() only removes the id it actually wrote from pending.
      pending: sourceIds.filter(id => !existingIds.has(id)),
    };
  }

  private async getExistingChromaIds(project: string): Promise<{
    observations: Set<number>;
    summaries: Set<number>;
    prompts: Set<number>;
    documents: Set<string>;
  }> {
    await this.ensureCollectionExists();

    const chromaMcp = ChromaMcpManager.getInstance();

    const observationIds = new Set<number>();
    const summaryIds = new Set<number>();
    const promptIds = new Set<number>();
    const documentIds = new Set<string>();

    let offset = 0;
    const limit = 1000; 

    logger.info('CHROMA_SYNC', 'Fetching existing Chroma document IDs...', { project });

    while (true) {
      const result = await chromaMcp.callTool('chroma_get_documents', {
        collection_name: this.collectionName,
        limit: limit,
        offset: offset,
        where: { project },
        include: ['metadatas']
      }) as any;

      for (const id of result?.ids ?? []) documentIds.add(id);
      const metadatas = result?.metadatas || [];

      if (metadatas.length === 0) {
        break; 
      }

      for (const meta of metadatas) {
        if (meta && meta.sqlite_id) {
          const sqliteId = meta.sqlite_id as number;
          if (meta.doc_type === 'observation') {
            observationIds.add(sqliteId);
          } else if (meta.doc_type === 'session_summary') {
            summaryIds.add(sqliteId);
          } else if (meta.doc_type === 'user_prompt') {
            promptIds.add(sqliteId);
          }
        }
      }

      offset += limit;

      logger.debug('CHROMA_SYNC', 'Fetched batch of existing IDs', {
        project,
        offset,
        batchSize: metadatas.length
      });
    }

    logger.info('CHROMA_SYNC', 'Existing IDs fetched', {
      project,
      observations: observationIds.size,
      summaries: summaryIds.size,
      prompts: promptIds.size,
      total: observationIds.size + summaryIds.size + promptIds.size
    });

    return { observations: observationIds, summaries: summaryIds, prompts: promptIds, documents: documentIds };
  }

  async bootstrapWatermarksFromChroma(project: string, store: SessionStore): Promise<void> {
    const existing = await this.getExistingChromaIds(project);
    // A row can span several Chroma documents. Seeing one fragment is not
    // proof the others landed before a restart or a lost watermark file.
    // Stream source rows so checking completeness does not materialize the
    // whole project's text in memory.
    const completeRows = <T extends { id: number }>(
      sql: string,
      existingIds: Set<number>,
      format: (row: T) => ChromaDocument[],
    ): { sourceIds: number[]; completeIds: Set<number> } => {
      const sourceIds: number[] = [];
      const completeIds = new Set<number>();
      const statement = store.db.prepare(sql);
      try {
        for (const row of streamRows(statement, project) as Iterable<T>) {
          sourceIds.push(row.id);
          if (!existingIds.has(row.id)) continue;
          if (format(row).every(document => existing.documents.has(document.id))) {
            completeIds.add(row.id);
          }
        }
      } finally {
        statement.finalize();
      }
      return { sourceIds, completeIds };
    };
    const observationRows = completeRows<StoredObservation>(
      'SELECT o.* FROM observations o WHERE o.project = ? ORDER BY o.id ASC',
      existing.observations,
      row => this.formatObservationDocs(row),
    );
    const summaryRows = completeRows<StoredSummary>(
      'SELECT * FROM session_summaries WHERE project = ? ORDER BY id ASC',
      existing.summaries,
      row => this.formatSummaryDocs(row),
    );
    const promptIds = store.db.prepare(`
      SELECT up.id
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ?
      ORDER BY up.id ASC
    `).all(project) as Array<{ id: number }>;
    const observationBootstrap = this.summarizeBootstrapPending(observationRows.sourceIds, observationRows.completeIds);
    const summaryBootstrap = this.summarizeBootstrapPending(summaryRows.sourceIds, summaryRows.completeIds);
    const promptBootstrap = this.summarizeBootstrapPending(promptIds.map(row => row.id), existing.prompts);

    const hasSourceRows = observationRows.sourceIds.length > 0
      || summaryRows.sourceIds.length > 0
      || promptIds.length > 0;
    const hasIndexedRows = observationRows.completeIds.size > 0
      || summaryRows.completeIds.size > 0
      || existing.prompts.size > 0;
    if (hasSourceRows && !hasIndexedRows) {
      // Chroma holds none of this project's rows (a wiped or fresh collection).
      // Rebuild it from zero at its backfill turn rather than listing every
      // row pending: resetForRebuild drops whatever watermark live writes
      // bumped while the project waited in the queue (#4818).
      ChromaSyncState.replace(project, { observations: 0, summaries: 0, prompts: 0, rebuildPending: true });
      logger.info('CHROMA_SYNC', 'Bootstrapped watermarks from Chroma: no rows indexed, project will rebuild from SQLite', { project });
      return;
    }

    ChromaSyncState.replace(project, {
      observations: observationBootstrap.watermark,
      summaries: summaryBootstrap.watermark,
      prompts: promptBootstrap.watermark,
      pending: {
        observations: observationBootstrap.pending,
        summaries: summaryBootstrap.pending,
        prompts: promptBootstrap.pending,
      }
    });
    logger.info('CHROMA_SYNC', 'Bootstrapped watermarks from Chroma', {
      project,
      watermarks: ChromaSyncState.get(project)
    });
  }

  /**
   * Backfill one project's rows above its watermarks. Resolves 'completed' when
   * every row's documents actually landed, 'rows_pending' when every row was
   * attempted but some writes failed, otherwise why the run stopped early (a
   * worker shutdown, repeated write failures, or a dropped collection). The
   * next run resumes from the watermarks and pending rows.
   */
  async ensureBackfilled(project: string, store: SessionStore): Promise<BackfillOutcome> {
    if (shutdownBegan()) {
      logger.info('CHROMA_SYNC', 'Backfill skipped: worker shutdown began', { project });
      return 'shutdown';
    }
    logger.info('CHROMA_SYNC', 'Starting smart backfill', { project });

    try {
      await this.ensureCollectionExists();
    } catch (error) {
      // stop() can begin while the create call is in flight; Chroma then
      // refuses it. That is an interrupted run, not a failed one.
      if (shutdownBegan()) {
        logger.info('CHROMA_SYNC', 'Backfill stopped: worker shutdown began', { project });
        return 'shutdown';
      }
      throw error;
    }

    const rebuilding = ChromaSyncState.isRebuildPending(project);
    if (rebuilding) {
      // This project's documents went with a dropped collection (corrupt,
      // #3202, or a fact-mode change, #6818). Start from zero: live writes may
      // have bumped its watermark since the drop, and that must not hide older
      // rows from the rebuild.
      ChromaSyncState.resetForRebuild(project);
      logger.info('CHROMA_SYNC', 'Rebuilding project from SQLite after the collection was dropped', { project });
    }
    const watermarks = ChromaSyncState.get(project);

    try {
      const outcome = await this.runBackfillPipeline(store, project, watermarks);
      // A rebuild is done once every row was attempted. Rows that failed are
      // pending, and finishRebuild keeps them; restarting the rebuild from
      // zero would re-embed the whole project just to retry those rows.
      if (rebuilding && (outcome === 'completed' || outcome === 'rows_pending')) {
        ChromaSyncState.finishRebuild(project);
      }
      return outcome;
    } catch (error) {
      logger.error('CHROMA_SYNC', 'Backfill failed', { project }, error instanceof Error ? error : new Error(String(error)));
      throw new Error(`Backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      // Per-row watermarks are coalesced: write them before this run reports
      // back, so a completed or aborted backfill leaves a current checkpoint.
      ChromaSyncState.flush();
    }
  }

  private async runBackfillPipeline(
    db: SessionStore,
    backfillProject: string,
    watermarks: ProjectWatermarks
  ): Promise<BackfillOutcome> {
    const observations = await this.backfillObservations(db, backfillProject, watermarks.observations);
    if (observations.abortReason) {
      return observations.abortReason;
    }
    const summaries = await this.backfillSummaries(db, backfillProject, watermarks.summaries);
    if (summaries.abortReason) {
      return summaries.abortReason;
    }
    const prompts = await this.backfillPrompts(db, backfillProject, watermarks.prompts);
    if (prompts.abortReason) {
      return prompts.abortReason;
    }

    // An isolated write failure stops neither its own kind's run nor the kinds
    // after it: the failed rows stay pending for the next sweep, and the
    // project reports 'rows_pending' rather than claiming it finished (#4264).
    const writeFailures = observations.writeFailures || summaries.writeFailures || prompts.writeFailures;

    logger.info('CHROMA_SYNC',
      writeFailures ? 'Smart backfill finished with write failures' : 'Smart backfill complete', {
      project: backfillProject,
      writeFailures,
      synced: {
        observationDocs: observations.writtenDocs,
        summaryDocs: summaries.writtenDocs,
        promptDocs: prompts.writtenDocs
      },
      emptyRows: observations.emptyRows + summaries.emptyRows + prompts.emptyRows,
      watermarks: ChromaSyncState.get(backfillProject)
    });
    return writeFailures ? 'rows_pending' : 'completed';
  }

  /**
   * Shared batch/watermark loop for all three backfill kinds. Returns how
   * many documents actually landed, how many rows were drained as empty,
   * whether any row's write failed, and why the run stopped early, if it did
   * (worker shutdown, the consecutive-failure guard, or a dropped collection).
   * Isolated write failures do not stop the run: the kind reports them via
   * `writeFailures` instead of `abortReason`, so the pipeline keeps going and
   * the project is reported as 'rows_pending' rather than claimed complete
   * while a document is missing.
   *
   * Watermark durability is row-atomic, not batch-atomic: one observation or
   * summary can expand into several Chroma documents and span multiple
   * BATCH_SIZE writes. We only clear pending state and bump the row watermark
   * after every document for that row lands, otherwise a later batch failure or
   * restart can strand the tail of a split row forever.
   *
   * Keep only row IDs while waiting for writer turns. Fetch and format each
   * body inside its turn, so a large project never retains all raw bodies and
   * a second set of preformatted documents while the first write is in flight.
   *
   * Abort state is local to this call's return value, not an instance field:
   * backfillAllProjects runs several projects concurrently on one ChromaSync
   * instance, so a shared flag would let one project's abort spuriously stop
   * another (#4069).
   */
  private async backfillKind<T extends { id: number }>(
    rows: Array<{ id: number }>,
    formatDocs: (row: T) => ChromaDocument[],
    kind: 'observations' | 'summaries' | 'prompts',
    backfillProject: string,
    loadRow: (id: number) => T | undefined
  ): Promise<BackfillKindResult> {
    let processedDocs = 0;
    let writtenDocs = 0;
    let emptyRows = 0;
    let consecutiveFailures = 0;
    let hadWriteFailures = false;
    // A corrupt collection dropped mid-run (#3202) took this run's writes with
    // it; nothing may be bumped after that, since every project is rebuilt.
    const generation = ChromaSync.collectionGeneration;
    const pauseRatio = ChromaSync.readBackfillPauseRatio();
    const collectionDropped = (): BackfillKindResult | null => {
      if (ChromaSync.collectionGeneration === generation) {
        return null;
      }
      logger.info('CHROMA_SYNC', 'Backfill stopped: the collection was dropped for a rebuild', {
        project: backfillProject,
        kind
      });
      return { writtenDocs, emptyRows, abortReason: 'collection_dropped', writeFailures: false };
    };

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const rowId = rows[rowIndex].id;
      const writers = await this.acquirePacedRowWriter(kind, rowId, pauseRatio);
      if (!writers) {
        return { writtenDocs, emptyRows, abortReason: 'shutdown', writeFailures: hadWriteFailures };
      }
      const { releaseRow, releaseTurn } = writers;
      // Write time of this row's batches only; the next backfill write waits for it x ratio.
      let rowWriteMs = 0;
      let rowWroteDocs = false;
      try {
        // A live revision can finish while another row is being backfilled. A
        // lock around the cached documents alone would still write that older
        // snapshot after the newer revision, so read SQLite inside the turn.
        const row = loadRow(rowId);
        if (!row) {
          ChromaSyncState.clearPending(backfillProject, kind, [rowId]);
          continue;
        }
        let docs: ChromaDocument[];
        try {
          docs = formatDocs(row);
        } catch (error) {
          ChromaSyncState.markPending(backfillProject, kind, [row.id]);
          hadWriteFailures = true;
          logger.warn('CHROMA_SYNC', 'Skipped unformattable current row during backfill', {
            project: backfillProject, kind, rowId: row.id
          }, error instanceof Error ? error : new Error(String(error)));
          continue;
        }
        const droppedBeforeRow = collectionDropped();
        if (droppedBeforeRow) {
          return droppedBeforeRow;
        }
        if (ChromaSyncState.needsFragmentReconciliation(backfillProject, kind, row.id)) {
          try {
            await this.removeObsoleteFragments(kind === 'observations' ? 'observation' : 'session_summary', row.id, docs);
            ChromaSyncState.clearFragmentReconciliation(backfillProject, kind, row.id);
          } catch (error) {
            hadWriteFailures = true;
            consecutiveFailures += 1;
            logger.warn('CHROMA_SYNC', 'Fragment reconciliation failed; row remains pending', { project: backfillProject, kind, rowId: row.id }, error as Error);
            if (consecutiveFailures >= this.MAX_CONSECUTIVE_BATCH_FAILURES) {
              return { writtenDocs, emptyRows, abortReason: 'write_failures', writeFailures: true };
            }
            continue;
          }
        }
        if (docs.length === 0) {
          // Nothing to index at all: no title and no body (a title-only
          // observation still gets its title document). Drain the row so it
          // stops being reported missing on every sweep; it is vacuously synced
          // and counted in the completion log (#4069).
          ChromaSyncState.clearPending(backfillProject, kind, [row.id]);
          ChromaSyncState.bump(backfillProject, kind, row.id);
          emptyRows += 1;
          continue;
        }

        let rowComplete = true;
        for (let i = 0; i < docs.length; i += this.BATCH_SIZE) {
          // Checked before every batch, not once per row: a row can span
          // several batches, and shutdown can begin between any two of them.
          if (shutdownBegan()) {
            if (i > 0) {
              // Part of this row landed; keep it pending like any partial write.
              ChromaSyncState.markPending(backfillProject, kind, [row.id]);
            }
            rowComplete = false;
            break;
          }
          const batch = docs.slice(i, i + this.BATCH_SIZE);
          let writtenInBatch: number;
          const writeStartedAt = ChromaSync.pacing.now();
          try {
            writtenInBatch = await this.addDocuments(batch);
            rowWriteMs += ChromaSync.pacing.now() - writeStartedAt;
            rowWroteDocs = true;
          } catch (error) {
            if (error instanceof ChromaCorruptCollectionError) {
              return collectionDropped() ?? { writtenDocs, emptyRows, abortReason: 'collection_dropped', writeFailures: false };
            }
            throw error;
          }
          processedDocs += batch.length;
          writtenDocs += writtenInBatch;
          // Only advance the watermark for documents that actually landed in
          // Chroma. addDocuments() logs and continues on per-batch failures, so a
          // partial write must not mark unwritten docs as synced.
          if (writtenInBatch < batch.length) {
            ChromaSyncState.markPending(backfillProject, kind, [row.id]);
            logger.debug('CHROMA_SYNC', 'Recorded pending watermark gap for failed/partial row batch', {
              project: backfillProject,
              kind,
              rowId: row.id,
              batchStart: i,
              requested: batch.length,
              written: writtenInBatch
            });
            rowComplete = false;
            break;
          }

          consecutiveFailures = 0;
          logger.debug('CHROMA_SYNC', 'Backfill progress', {
            project: backfillProject,
            processedDocs,
            row: rowIndex + 1,
            totalRows: rows.length
          });
        }

        if (!rowComplete) {
          // Once the worker begins shutting down, local Chroma refuses every
          // write (#4069), including one already in flight. Stop the run rather
          // than walking the remaining rows through the same refusal; they stay
          // above the watermark or pending and the next start resumes from them.
          if (shutdownBegan()) {
            logger.info('CHROMA_SYNC', 'Backfill stopped: worker shutdown began', {
              project: backfillProject,
              kind,
              lastRowId: row.id,
              remainingRows: rows.length - rowIndex - 1
            });
            return { writtenDocs, emptyRows, abortReason: 'shutdown', writeFailures: false };
          }

          consecutiveFailures += 1;
          hadWriteFailures = true;
          // A write that fails for several rows in a row is not a per-row
          // problem, it is Chroma refusing writes. Walking every remaining row
          // through the same failure logs one identical error per row (millions
          // of lines on a large store, #3928) and never advances anything, so
          // stop this run here. Nothing is lost: the rows keep their pending
          // marks or stay above the watermark and the next backfill retries them.
          if (consecutiveFailures >= this.MAX_CONSECUTIVE_BATCH_FAILURES) {
            logger.error('CHROMA_SYNC', 'Backfill stopped after repeated batch failures', {
              project: backfillProject,
              kind,
              consecutiveFailures,
              lastRowId: row.id,
              remainingRows: rows.length - rowIndex - 1
            });
            return { writtenDocs, emptyRows, abortReason: 'write_failures', writeFailures: hadWriteFailures };
          }
          continue;
        }

        const droppedDuringRow = collectionDropped();
        if (droppedDuringRow) {
          return droppedDuringRow;
        }
        ChromaSyncState.clearPending(backfillProject, kind, [row.id]);
        ChromaSyncState.bump(backfillProject, kind, row.id);
      } finally {
        releaseRow();
        // Set once the row writer is released and before the turn is handed on,
        // on every exit path, so the next backfill write (any project) waits.
        if (rowWroteDocs && pauseRatio > 0) {
          ChromaSync.backfillPaceUntil = ChromaSync.pacing.now() + rowWriteMs * pauseRatio;
        }
        releaseTurn();
      }
    }

    // A run that walked every row but lost some to isolated write failures is
    // not a completed backfill: the failed rows stay pending for the next run,
    // but a document is still missing now. Report that without aborting the
    // pipeline, so the remaining kinds still run (#4264).
    return { writtenDocs, emptyRows, abortReason: null, writeFailures: hadWriteFailures };
  }

  /**
   * One-time recovery (#4069). Before title documents existed, an observation
   * with no narrative, text or facts produced no document while the watermark
   * still moved past it, so it is neither indexed nor pending. Mark every such
   * row at or below the watermark pending, once per project, so this backfill
   * indexes its title. Rows above the watermark are picked up anyway.
   */
  private requeueTitleOnlyObservationsOnce(db: SessionStore, project: string, watermark: number): void {
    if (ChromaSyncState.isTitleOnlyRequeued(project)) {
      return;
    }
    const candidates = db.db.prepare(`
      SELECT id, title, subtitle, facts
      FROM observations
      WHERE project = ? AND id <= ?
        AND COALESCE(narrative, '') = '' AND COALESCE(text, '') = ''
    `).all(project, watermark) as Array<Pick<StoredObservation, 'id' | 'title' | 'subtitle' | 'facts'>>;
    const titleOnlyIds = candidates
      .filter(row => observationTitleText(row) && parseStringListField(row.facts, 'facts', row.id).length === 0)
      .map(row => row.id);

    ChromaSyncState.markPending(project, 'observations', titleOnlyIds);
    ChromaSyncState.markTitleOnlyRequeued(project);
    if (titleOnlyIds.length > 0) {
      logger.info('CHROMA_SYNC', 'Requeued title-only observations that earlier versions never indexed', {
        project,
        count: titleOnlyIds.length
      });
    }
  }

  private async backfillObservations(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    this.requeueTitleOnlyObservationsOnce(db, backfillProject, watermark);
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'observations');
    const observations = db.db.prepare(`
      SELECT o.id
      FROM observations o
      WHERE o.project = ? AND o.id > ?
      ORDER BY o.id ASC
    `).all(backfillProject, watermark) as Array<{ id: number }>;
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectRowsByIdChunks(pendingIds, (placeholders, chunk) =>
        db.db.prepare(`
          SELECT o.id
          FROM observations o
          WHERE o.project = ? AND o.id IN (${placeholders})
          ORDER BY o.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'observations', missingPendingIds);
      }
    }
    const rows = this.mergeRowsById(observations, pendingRows);

    if (rows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalObsCount = db.db.prepare(`
      SELECT COUNT(*) as count FROM observations WHERE project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling observations', {
      project: backfillProject,
      missing: rows.length,
      pending: pendingIds.length,
      watermark,
      total: totalObsCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT o.*, COALESCE(NULLIF(s.platform_source, ''), 'claude') as platform_source
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.project = ? AND o.id = ?
    `);
    try {
      return await this.backfillKind<StoredObservation>(rows, obs => this.formatObservationDocs(obs), 'observations', backfillProject,
        id => currentRow.get(backfillProject, id) as StoredObservation | undefined);
    } finally {
      currentRow.finalize();
    }
  }

  private async backfillSummaries(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'summaries');
    const summaries = db.db.prepare(`
      SELECT ss.id
      FROM session_summaries ss
      WHERE ss.project = ? AND ss.id > ?
      ORDER BY ss.id ASC
    `).all(backfillProject, watermark) as Array<{ id: number }>;
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectRowsByIdChunks(pendingIds, (placeholders, chunk) =>
        db.db.prepare(`
          SELECT ss.id
          FROM session_summaries ss
          WHERE ss.project = ? AND ss.id IN (${placeholders})
          ORDER BY ss.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'summaries', missingPendingIds);
      }
    }
    const rows = this.mergeRowsById(summaries, pendingRows);

    if (rows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalSummaryCount = db.db.prepare(`
      SELECT COUNT(*) as count FROM session_summaries WHERE project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling summaries', {
      project: backfillProject,
      missing: rows.length,
      pending: pendingIds.length,
      watermark,
      total: totalSummaryCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT ss.*, COALESCE(NULLIF(s.platform_source, ''), 'claude') as platform_source
      FROM session_summaries ss
      LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
      WHERE ss.project = ? AND ss.id = ?
    `);
    try {
      return await this.backfillKind<StoredSummary>(rows, summary => this.formatSummaryDocs(summary), 'summaries', backfillProject,
        id => currentRow.get(backfillProject, id) as StoredSummary | undefined);
    } finally {
      currentRow.finalize();
    }
  }

  private async backfillPrompts(
    db: SessionStore,
    backfillProject: string,
    watermark: number
  ): Promise<BackfillKindResult> {
    const pendingIds = ChromaSyncState.getPending(backfillProject, 'prompts');
    const prompts = db.db.prepare(`
      SELECT up.id
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ? AND up.id > ?
      ORDER BY up.id ASC
    `).all(backfillProject, watermark) as Array<{ id: number }>;
    let pendingRows: Array<{ id: number }> = [];
    if (pendingIds.length > 0) {
      pendingRows = selectRowsByIdChunks(pendingIds, (placeholders, chunk) =>
        db.db.prepare(`
          SELECT up.id
          FROM user_prompts up
          JOIN sdk_sessions s ON up.session_db_id = s.id
          WHERE s.project = ? AND up.id IN (${placeholders})
          ORDER BY up.id ASC
        `).all(backfillProject, ...chunk) as Array<{ id: number }>);
      const foundPendingIds = new Set(pendingRows.map(row => row.id));
      const missingPendingIds = pendingIds.filter(id => !foundPendingIds.has(id));
      if (missingPendingIds.length > 0) {
        ChromaSyncState.clearPending(backfillProject, 'prompts', missingPendingIds);
      }
    }
    const rows = this.mergeRowsById(prompts, pendingRows);

    if (rows.length === 0) {
      return { writtenDocs: 0, emptyRows: 0, abortReason: null, writeFailures: false };
    }

    const totalPromptCount = db.db.prepare(`
      SELECT COUNT(*) as count
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ?
    `).get(backfillProject) as { count: number };

    logger.info('CHROMA_SYNC', 'Backfilling user prompts', {
      project: backfillProject,
      missing: rows.length,
      pending: pendingIds.length,
      watermark,
      total: totalPromptCount.count
    });

    const currentRow = db.db.prepare(`
      SELECT up.*, s.project, s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), 'claude') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE s.project = ? AND up.id = ?
    `);
    try {
      return await this.backfillKind<StoredUserPrompt>(rows, prompt => [this.formatUserPromptDoc(prompt)], 'prompts', backfillProject,
        id => currentRow.get(backfillProject, id) as StoredUserPrompt | undefined);
    } finally {
      currentRow.finalize();
    }
  }

  async queryChroma(
    query: string,
    limit: number,
    whereFilter?: Record<string, any>,
    progress?: ChromaQueryProgress,
    fallbackRowIds?: ChromaFallbackRowIds,
    /** Absolute epoch ms after which the search stops waiting on Chroma reads and falls back (CHROMA_SEARCH_BUDGET_MS). */
    deadlineMs?: number
  ): Promise<{ ids: number[]; distances: number[]; metadatas: any[] }> {
    if (progress) progress.exhausted = false;
    await this.ensureCollectionExists();

    let results: any;
    const runQuery = async (nResults: number, where: Record<string, any> | undefined, include: string[]) => {
      const chromaMcp = ChromaMcpManager.getInstance();
      return await withinSearchBudget(() => chromaMcp.callTool('chroma_query_documents', {
        collection_name: this.collectionName,
        query_texts: [query],
        n_results: nResults,
        ...(where && { where }),
        include
      }), deadlineMs);
    };

    try {
      // Fast path: keep a non-selective filter out of chroma by over-fetching
      // unfiltered and applying the clause here (see CHROMA_OVERFETCH_FACTOR).
      const predicate = whereFilter && limit > 0 ? buildClientSidePredicate(whereFilter) : null;
      const filterKey = whereFilter ? JSON.stringify(whereFilter) : '';
      const knownSurvivors = this.selectiveFilters.get(filterKey);
      if (predicate && (knownSurvivors === undefined || knownSurvivors >= limit)) {
        const overfetch = Math.min(
          Math.max(limit * CHROMA_OVERFETCH_FACTOR, limit),
          CHROMA_OVERFETCH_CAP
        );
        // Only ids, metadatas and distances are read below, so the (up to
        // CHROMA_OVERFETCH_CAP) document texts are not worth shipping over MCP.
        const raw: any = await runQuery(overfetch, undefined, ['metadatas', 'distances']);
        const rawIds = raw?.ids?.[0] || [];
        const rawMetadatas = raw?.metadatas?.[0] || [];
        const rawDistances = raw?.distances?.[0] || [];

        const keptIds: string[] = [];
        const keptMetadatas: any[] = [];
        const keptDistances: number[] = [];
        for (let i = 0; i < rawIds.length; i++) {
          if (!predicate(rawMetadatas[i] ?? {})) continue;
          keptIds.push(rawIds[i]);
          keptMetadatas.push(rawMetadatas[i]);
          keptDistances.push(rawDistances[i]);
        }

        const filtered = this.deduplicateQueryResults({
          ids: [keptIds], metadatas: [keptMetadatas], distances: [keptDistances]
        });

        // Enough survivors means the filter was not selective and the fast path
        // is sound. Too few means it WAS selective -- the case SearchManager
        // pushes into chroma so small projects are not crowded out of the top-N
        // -- and chroma handles a selective filter cheaply. So fall through.
        if (filtered.ids.length >= limit) {
          this.selectiveFilters.delete(filterKey);
          // A full unique-row window can still hide later rows, even when the
          // over-fetch reached the end of the raw document list.
          if (progress) progress.exhausted = rawIds.length < overfetch && filtered.ids.length <= limit;
          return {
            ids: filtered.ids.slice(0, limit),
            distances: filtered.distances.slice(0, limit),
            metadatas: filtered.metadatas.slice(0, limit)
          };
        }

        if (this.selectiveFilters.size >= ChromaSync.SELECTIVE_FILTER_MEMO_CAP) {
          this.selectiveFilters.clear();
        }
        this.selectiveFilters.set(filterKey, filtered.ids.length);
      }

      // A selective filter can still be slow in chroma; try it narrowed to the
      // rows the caller can keep first (see CHROMA_FALLBACK_ROW_ID_CAP).
      if (predicate && fallbackRowIds) {
        const narrowed = await this.queryByRowIds(runQuery, limit, predicate, fallbackRowIds, progress);
        if (narrowed) return narrowed;
      }

      // The plain fallback still sends `doc_type` to chroma, and that clause
      // matches most of the collection (#5354). Send the clause without it
      // and let the predicate restore the exact match client-side; only a
      // window that cannot prove the top matches falls through to the plain
      // query below.
      if (predicate && whereFilter) {
        const stripped = stripDocTypeClause(whereFilter, true);
        if (!stripped.blocked && stripped.removed) {
          const fallback = await this.queryDocTypeFreeFallback(
            runQuery, query, limit, predicate, stripped.clause, progress
          );
          if (fallback) return fallback;
        }
      }

      // The fallback consumes the same row metadata and distances as the fast
      // path; document text is never read, even for large corpus budgets.
      results = await runQuery(limit, whereFilter, ['metadatas', 'distances']);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      const isConnectionError =
        errorMessage.includes('ECONNREFUSED') || // [ANTI-PATTERN IGNORED]: ChromaMcpManager.callTool re-wraps transport failures as plain Errors, so the Node error code only survives in the message text; the full error object is logged below.
        errorMessage.includes('ENOTFOUND') || // [ANTI-PATTERN IGNORED]: same MCP transport re-wrapping as above; no structured code field is available on the re-wrapped error.
        errorMessage.includes('fetch failed') || 
        errorMessage.includes('subprocess closed') || 
        errorMessage.includes('timed out'); 

      if (isConnectionError) {
        this.collectionEnsuredGeneration = -1;
        logger.error('CHROMA_SYNC', 'Connection lost during query',
          { project: this.project, query }, error as Error);
        throw new Error(`Chroma query failed - connection lost: ${errorMessage}`);
      }

      logger.error('CHROMA_SYNC', 'Query failed', { project: this.project, query }, error as Error);
      throw error;
    }

    // Use raw fragments, not deduplicated row IDs: one observation can occupy
    // many document slots, so a short unique-ID list does not imply exhaustion.
    if (progress) progress.exhausted = (results?.ids?.[0]?.length ?? 0) < limit;
    return this.deduplicateQueryResults(results);
  }

  /**
   * The filtered fallback, asked as `sqlite_id: {$in}` of the rows the caller's
   * SQLite scope can keep. Those ids repeat across doc types, and chroma's
   * metadata is what the plain `where` would have matched, so the fast path's
   * predicate picks the matching fragments. Returns null when the ids are
   * unknown or too many, or when the window cannot prove the top `limit`
   * matches; the caller then sends the plain `where`.
   */
  private async queryByRowIds(
    runQuery: (nResults: number, where: Record<string, any> | undefined, include: string[]) => Promise<any>,
    limit: number,
    predicate: MetadataPredicate,
    fallbackRowIds: ChromaFallbackRowIds,
    progress?: ChromaQueryProgress
  ): Promise<{ ids: number[]; distances: number[]; metadatas: any[] } | null> {
    let rowIds: number[] | null;
    try {
      rowIds = fallbackRowIds(CHROMA_FALLBACK_ROW_ID_CAP);
    } catch (error) {
      logger.warn('CHROMA_SYNC', 'Could not list the rows in scope; sending the plain filter',
        { project: this.project }, error as Error);
      return null;
    }
    if (!rowIds || rowIds.length > CHROMA_FALLBACK_ROW_ID_CAP) return null;
    if (rowIds.length === 0) {
      // Nothing in scope: the caller's hydration would drop whatever chroma returned.
      if (progress) progress.exhausted = true;
      return { ids: [], distances: [], metadatas: [] };
    }

    // Over-fetch as the fast path does, because the predicate drops the other
    // doc types' fragments that share these ids.
    const nResults = Math.max(limit, Math.min(limit * CHROMA_OVERFETCH_FACTOR, CHROMA_OVERFETCH_CAP));
    const raw: any = await runQuery(nResults, { sqlite_id: { $in: rowIds } }, ['metadatas', 'distances']);
    const rawIds = raw?.ids?.[0] || [];
    const rawMetadatas = raw?.metadatas?.[0] || [];
    const rawDistances = raw?.distances?.[0] || [];

    const keptIds: string[] = [];
    const keptMetadatas: any[] = [];
    const keptDistances: number[] = [];
    for (let i = 0; i < rawIds.length; i++) {
      if (!predicate(rawMetadatas[i] ?? {})) continue;
      keptIds.push(rawIds[i]);
      keptMetadatas.push(rawMetadatas[i]);
      keptDistances.push(rawDistances[i]);
    }

    const filtered = this.deduplicateQueryResults({
      ids: [keptIds], metadatas: [keptMetadatas], distances: [keptDistances]
    });
    // Count rows, not fragments: one observation's facts can fill the raw
    // limit while later memories already present in this window are lost.
    // A full window with enough matching fragments already contains the
    // plain fallback's first `limit` fragments. Keep its distinct rows and
    // report that the caller may widen; another query cannot improve that
    // same fragment prefix. Fall through only when filtering removed too
    // many fragments to establish that prefix.
    const windowExhausted = rawIds.length < nResults;
    if (keptIds.length < limit && !windowExhausted) return null;
    logger.debug('CHROMA_SYNC', 'Filtered fallback narrowed to row ids', {
      rows: rowIds.length, fragments: rawIds.length, kept: filtered.ids.length
    });
    if (progress) progress.exhausted = windowExhausted && filtered.ids.length <= limit;
    return {
      ids: filtered.ids.slice(0, limit),
      metadatas: filtered.metadatas.slice(0, limit),
      distances: filtered.distances.slice(0, limit)
    };
  }

  /**
   * The filtered fallback with `doc_type` left out of the clause sent to
   * chroma (#5354): the remaining clauses still narrow server-side, and the
   * predicate applies the full clause — `doc_type` included — to the
   * returned metadata, the split #4682's fragment lookups use. Returns null
   * when the over-fetched window is full yet holds too few matches: more
   * matches may sit past it, and only the plain `where` can prove the top
   * `limit` then.
   */
  private async queryDocTypeFreeFallback(
    runQuery: (nResults: number, where: Record<string, any> | undefined, include: string[]) => Promise<any>,
    query: string,
    limit: number,
    predicate: MetadataPredicate,
    where: Record<string, any> | undefined,
    progress?: ChromaQueryProgress
  ): Promise<{ ids: number[]; distances: number[]; metadatas: any[] } | null> {
    const nResults = Math.max(limit, Math.min(limit * CHROMA_OVERFETCH_FACTOR, CHROMA_OVERFETCH_CAP));
    const windowKey = JSON.stringify([query, where, nResults]);
    const knownMatches = this.thinDocTypeFreeWindows.get(windowKey);
    if (knownMatches !== undefined && knownMatches < limit) return null;

    const raw: any = await runQuery(nResults, where, ['metadatas', 'distances']);
    const rawIds = raw?.ids?.[0] || [];
    const rawMetadatas = raw?.metadatas?.[0] || [];
    const rawDistances = raw?.distances?.[0] || [];

    const keptIds: string[] = [];
    const keptMetadatas: any[] = [];
    const keptDistances: number[] = [];
    for (let i = 0; i < rawIds.length; i++) {
      if (!predicate(rawMetadatas[i] ?? {})) continue;
      keptIds.push(rawIds[i]);
      keptMetadatas.push(rawMetadatas[i]);
      keptDistances.push(rawDistances[i]);
    }

    const filtered = this.deduplicateQueryResults({
      ids: [keptIds], metadatas: [keptMetadatas], distances: [keptDistances]
    });

    if (filtered.ids.length >= limit) {
      if (progress) progress.exhausted = rawIds.length < nResults && filtered.ids.length <= limit;
      return {
        ids: filtered.ids.slice(0, limit),
        distances: filtered.distances.slice(0, limit),
        metadatas: filtered.metadatas.slice(0, limit)
      };
    }

    // A short window held every candidate the remaining clauses match, so
    // the matches are complete even though they do not fill the limit.
    if (rawIds.length < nResults) {
      if (progress) progress.exhausted = true;
      return filtered;
    }

    if (this.thinDocTypeFreeWindows.size >= ChromaSync.SELECTIVE_FILTER_MEMO_CAP) {
      this.thinDocTypeFreeWindows.clear();
    }
    this.thinDocTypeFreeWindows.set(windowKey, filtered.ids.length);
    return null;
  }

  private deduplicateQueryResults(results: any): { ids: number[]; distances: number[]; metadatas: any[] } {
    const ids: number[] = [];
    const seen = new Set<string>();
    const docIds = results?.ids?.[0] || [];
    const rawMetadatas = results?.metadatas?.[0] || [];
    const rawDistances = results?.distances?.[0] || [];

    const metadatas: any[] = [];
    const distances: number[] = [];

    for (let i = 0; i < docIds.length; i++) {
      const docId = docIds[i];
      const obsMatch = docId.match(/obs_(\d+)_/);
      const summaryMatch = docId.match(/summary_(\d+)_/);
      const promptMatch = docId.match(/prompt_(\d+)/);

      let sqliteId: number | null = null;
      let entityType: string | null = null;
      if (obsMatch) {
        sqliteId = parseInt(obsMatch[1], 10);
        entityType = 'observation';
      } else if (summaryMatch) {
        sqliteId = parseInt(summaryMatch[1], 10);
        entityType = 'session_summary';
      } else if (promptMatch) {
        sqliteId = parseInt(promptMatch[1], 10);
        entityType = 'user_prompt';
      }

      if (sqliteId !== null && entityType) {
        const dedupeKey = `${entityType}:${sqliteId}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        ids.push(sqliteId);
        metadatas.push(rawMetadatas[i] ?? null);
        distances.push(rawDistances[i] ?? Number.NaN);
      }
    }

    return { ids, distances, metadatas };
  }

  /** Maximum number of concurrent project backfills to run at once. */
  private static readonly BACKFILL_CONCURRENCY_LIMIT = 3;

  /** Guard flag to prevent overlapping backfill runs from fire-and-forget callers. */
  private static backfillInProgress = false;
  /**
   * True while the sweep's one-time watermark bootstrap loop is running.
   * State becomes readable (hasProjectState) as soon as the first project
   * persists, but projects the loop has not reached yet have no entry:
   * counting them from zero would report their whole rows as lag even
   * though Chroma already holds them (see getIndexLag).
   */
  private static watermarkBootstrapInProgress = false;

  /**
   * Backfill every project that has indexable rows in SQLite (observations,
   * summaries or session-joined prompts) but may be missing from Chroma.
   * Uses a single shared ChromaSync('claude-mem') instance and Chroma connection.
   * Per-project scoping is passed as a parameter to ensureBackfilled(), avoiding
   * instance state mutation. All documents land in the cm__claude-mem collection
   * with project scoped via metadata, matching how DatabaseManager and SearchManager operate.
   * Designed to be called fire-and-forget on worker startup.
   *
   * Concurrency: processes at most BACKFILL_CONCURRENCY_LIMIT projects in parallel
   * to bound CPU and memory pressure from concurrent Chroma embedding operations.
   * A re-entrant guard prevents overlapping backfill runs from accumulating.
   *
   * Resolves true only when every project's backfill finished; false when a
   * project failed or stopped early, when the sweep stopped for a worker
   * shutdown, or when another sweep was already running.
   */
  static async backfillAllProjects(store: SessionStore): Promise<boolean> {
    if (ChromaSync.backfillInProgress) {
      logger.info('CHROMA_SYNC', 'Backfill already in progress, skipping duplicate run');
      return false;
    }

    ChromaSync.backfillInProgress = true;
    try {
      // A connection recovery may be retrying refused cleanups right now
      // (#5664); let that pass finish rather than run a second one beside it.
      const recoveryDrain = ChromaSync.pendingDeleteDrain;
      if (recoveryDrain) {
        await recoveryDrain;
      }
      await ChromaSync.applyFactModeChange();
      for (;;) {
        const generation = ChromaSync.collectionGeneration;
        const completed = await ChromaSync.sweepAllProjects(store, generation);
        if (ChromaSync.collectionGeneration === generation) {
          // A recovery that arrived while this sweep was writing could not run
          // its retry beside them; run it now that they are done.
          if (ChromaSync.pendingDeleteDrainRequested) {
            ChromaSync.pendingDeleteDrainRequested = false;
            await ChromaSync.runPendingRowDeleteDrain(store);
          }
          return completed;
        }
        // A corrupt collection was dropped during this sweep (#3202) and took
        // its work with it, so start over and rebuild every project. Each
        // collection is dropped at most once per process, so this is bounded.
        logger.info('CHROMA_SYNC', 'Collection dropped during the backfill sweep; rebuilding every project');
      }
    } finally {
      ChromaSync.backfillInProgress = false;
    }
  }

  /**
   * Make a changed CLAUDE_MEM_CHROMA_FACT_MODE apply to the rows already
   * indexed (#6818). The mode only shapes documents as they are written, and
   * rows already indexed are not written again, so the old documents would
   * stay. Deleting them in place would not shrink the index either: Chroma's
   * HNSW file keeps deleted slots until the collection is rebuilt. So a change
   * takes the corrupt-collection path (#3202): every project is flagged for a
   * rebuild from zero, the collection is deleted, and the sweep that follows
   * re-indexes every row from SQLite in the new shape, paced like any
   * backfill.
   *
   * No recorded mode counts as the default, so an install that never changed
   * the mode never rebuilds. The new mode is recorded only after the delete
   * landed (or there was no collection to delete); if anything fails, the
   * next worker start tries again.
   */
  private static async applyFactModeChange(): Promise<void> {
    if (shutdownBegan()) return;
    const configured = readConfiguredFactMode();
    const applied = ChromaSyncState.getAppliedFactMode() ?? DEFAULT_CHROMA_FACT_MODE;
    if (configured === applied) return;

    const sync = new ChromaSync('claude-mem');
    const chromaMcp = ChromaMcpManager.getInstance();
    logger.info('CHROMA_SYNC', 'Observation fact mode changed; rebuilding the collection from SQLite', {
      collection: sync.collectionName,
      from: applied,
      to: configured
    });
    try {
      const collectionExists = await sync.isCollectionListed(chromaMcp);
      // The collection may already be gone while its saved indexing progress survives.
      // Keep the rebuild pending before recording the new mode in either case.
      if (collectionExists || ChromaSyncState.hasProjectState()) {
        ChromaSyncState.markAllForRebuild();
      }
      if (collectionExists) {
        try {
          await sync.deleteCollection(chromaMcp);
        } finally {
          // As with a corrupt drop, the delete may have landed even when the
          // call rejected, so no instance may keep writing into it.
          ChromaSync.collectionGeneration += 1;
        }
      }
      ChromaSyncState.recordAppliedFactMode(configured);
    } catch (error) {
      logger.error('CHROMA_SYNC', 'Could not rebuild the collection for the changed observation fact mode; the next worker start tries again', {
        collection: sync.collectionName,
        from: applied,
        to: configured
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Every project with rows in an indexed table. Shared by the sweep and the
   * index-lag read so both walk the same project universe: a project with
   * only summaries or session-joined prompts — or an empty-string project —
   * is a backfill candidate too (#4069). Each table is walked one distinct
   * project at a time through its project index, so the cost follows the
   * project count, not the row count (#6246). Synchronous by design: the
   * sweep's setImmediate yield stays in its caller, before this query.
   */
  private static discoverProjectsWithRows(store: SessionStore): string[] {
    const rows = store.db.prepare(`
      WITH RECURSIVE
        observation_projects(project) AS (
          SELECT MIN(project) FROM observations
          UNION ALL
          SELECT (SELECT MIN(project) FROM observations WHERE project > p.project)
          FROM observation_projects p WHERE p.project IS NOT NULL
        ),
        summary_projects(project) AS (
          SELECT MIN(project) FROM session_summaries
          UNION ALL
          SELECT (SELECT MIN(project) FROM session_summaries WHERE project > p.project)
          FROM summary_projects p WHERE p.project IS NOT NULL
        ),
        session_projects(project) AS (
          SELECT MIN(project) FROM sdk_sessions
          UNION ALL
          SELECT (SELECT MIN(project) FROM sdk_sessions WHERE project > p.project)
          FROM session_projects p WHERE p.project IS NOT NULL
        )
      SELECT project FROM observation_projects WHERE project IS NOT NULL
      UNION
      SELECT project FROM summary_projects WHERE project IS NOT NULL
      UNION
      SELECT p.project FROM session_projects p
      WHERE p.project IS NOT NULL AND EXISTS (
        SELECT 1 FROM sdk_sessions s JOIN user_prompts up ON up.session_db_id = s.id
        WHERE s.project = p.project
      )
    `).all() as { project: string }[];
    return rows.map(row => row.project);
  }

  /**
   * Rows the next backfill would write, per project and kind, read-only
   * (#3610 plan-22 step 2). Mirrors the sweep's selection exactly: the queue
   * past each watermark, pending ids at or below it that still exist, and
   * title-only observations the sweep has not requeued yet. Null before the
   * one-time bootstrap recorded any state (a from-zero count would report the
   * whole database while Chroma may already hold it), while that bootstrap
   * is still running, and when the deadline passes between projects or
   * scan pages (no partial figures). Never writes state: unlike the
   * backfill it does not clear pending ids whose rows are gone. The
   * snapshot is point-in-time but not transactional across kinds: the read
   * yields between projects and between title-only scan pages, and
   * concurrent writes between yields can move the total by a row or two.
   */
  async getIndexLag(store: SessionStore): Promise<ChromaIndexLag | null> {
    if (!ChromaSyncState.hasProjectState()) return null;
    // During the one-time bootstrap the state file exists (first project
    // persisted) while later projects have no entry yet: their rows would
    // be counted from zero and reported as lag even when Chroma already
    // holds them. Suppress the read until the bootstrap loop finishes;
    // genuinely new projects still count from zero afterwards.
    if (ChromaSync.watermarkBootstrapInProgress) return null;
    const deadline = Date.now() + CHROMA_INDEX_LAG_DEADLINE_MS;
    const lagging: ChromaIndexLagProject[] = [];
    let totalBehind = 0;
    let firstProject = true;
    for (const project of ChromaSync.discoverProjectsWithRows(store)) {
      // Yield between projects (the sweep yields the same way before its
      // synchronous discovery query) so a long multi-project lag read never
      // monopolizes the event loop; the deadline is rechecked after each yield.
      if (!firstProject) await new Promise(resolve => setImmediate(resolve));
      firstProject = false;
      if (Date.now() > deadline) return null;
      const marks = ChromaSyncState.get(project);
      const kinds: Partial<Record<DocKind, number>> = {};
      let behind = 0;
      for (const kind of ['observations', 'summaries', 'prompts'] as const) {
        const watermark = marks.rebuildPending ? 0 : marks[kind];
        const counted = await ChromaSync.countLagForKind(
          store, project, kind, watermark, marks.pending?.[kind] ?? [], deadline);
        if (!counted) return null;
        const { count, countedIds } = counted;
        let kindCount = count;
        if (kind === 'observations' && !marks.rebuildPending && !marks.titleOnlyRequeued) {
          const titleOnlyCount = await ChromaSync.countTitleOnlyLag(store, project, watermark, countedIds, deadline);
          if (titleOnlyCount === null) return null;
          kindCount += titleOnlyCount;
        }
        if (kindCount > 0) {
          kinds[kind] = kindCount;
          behind += kindCount;
        }
      }
      if (behind > 0) {
        lagging.push({ project, behind, kinds });
        totalBehind += behind;
      }
    }
    lagging.sort((a, b) => b.behind - a.behind
      || (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
    const projects = lagging.slice(0, CHROMA_INDEX_LAG_MAX_PROJECTS);
    return {
      totalBehind,
      projectCount: lagging.length,
      projects,
      truncatedProjectCount: lagging.length - projects.length,
    };
  }

  /**
   * One kind's lag for one project: rows past the watermark plus pending ids
   * at or below it whose rows still exist under that project's predicate —
   * the same existence check the backfill runs before clearing missing ids
   * (#4818), minus the clearing. Pending ids past the watermark are already
   * in the queue count and stay out of the existence check. Existence reads
   * run in bounded chunks, yielding between chunks and rechecking the
   * deadline per chunk; past the deadline the whole lag read aborts (null).
   */
  private static async countLagForKind(
    store: SessionStore,
    project: string,
    kind: DocKind,
    watermark: number,
    pendingIds: number[],
    deadline: number,
  ): Promise<{ count: number; countedIds: Set<number> } | null> {
    const queueCount = (sql: string): number =>
      (store.db.prepare(sql).get(project, watermark) as { count: number }).count;
    const atOrBelow = pendingIds.filter(id => id <= watermark);
    const selectExistingPending = async (
      sqlForChunk: (placeholders: string) => string,
    ): Promise<Array<{ id: number }> | null> => {
      const rows: Array<{ id: number }> = [];
      for (let start = 0; start < atOrBelow.length; start += PENDING_ID_QUERY_CHUNK_SIZE) {
        if (start > 0) await new Promise(resolve => setImmediate(resolve));
        if (Date.now() > deadline) return null;
        const chunk = atOrBelow.slice(start, start + PENDING_ID_QUERY_CHUNK_SIZE);
        rows.push(...store.db.prepare(sqlForChunk(chunk.map(() => '?').join(', ')))
          .all(project, ...chunk) as Array<{ id: number }>);
      }
      return rows;
    };
    let queued: number;
    let pendingRows: Array<{ id: number }>;
    if (kind === 'observations') {
      queued = queueCount('SELECT COUNT(*) AS count FROM observations WHERE project = ? AND id > ?');
      const existing = await selectExistingPending(placeholders => `
          SELECT o.id
          FROM observations o
          WHERE o.project = ? AND o.id IN (${placeholders})
          ORDER BY o.id ASC
        `);
      if (!existing) return null;
      pendingRows = existing;
    } else if (kind === 'summaries') {
      queued = queueCount('SELECT COUNT(*) AS count FROM session_summaries WHERE project = ? AND id > ?');
      const existing = await selectExistingPending(placeholders => `
          SELECT ss.id
          FROM session_summaries ss
          WHERE ss.project = ? AND ss.id IN (${placeholders})
          ORDER BY ss.id ASC
        `);
      if (!existing) return null;
      pendingRows = existing;
    } else {
      queued = queueCount(`
        SELECT COUNT(*) AS count
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        WHERE s.project = ? AND up.id > ?
      `);
      const existing = await selectExistingPending(placeholders => `
          SELECT up.id
          FROM user_prompts up
          JOIN sdk_sessions s ON up.session_db_id = s.id
          WHERE s.project = ? AND up.id IN (${placeholders})
          ORDER BY up.id ASC
        `);
      if (!existing) return null;
      pendingRows = existing;
    }
    const countedIds = new Set(pendingRows.map(row => row.id));
    return { count: queued + pendingRows.length, countedIds };
  }

  /**
   * Title-only observations at or below the watermark that the sweep would
   * requeue, counted without requeueing them: the same candidate selection
   * and in-memory filter as requeueTitleOnlyObservationsOnce — no SQL
   * substitute, because the filter trims titles, excludes the 'Untitled'
   * placeholder, falls back to the subtitle, and forgives malformed facts,
   * none of which reduces to SQL. Ids already counted as pending are
   * excluded: the bootstrap puts holes (title-only included) in pending
   * without setting the requeued flag. The scan is paginated (bounded rows
   * per read, a yield between pages, deadline rechecked per page): a legacy
   * project whose rows are mostly title-only must neither hold every
   * candidate in memory nor block the event loop past the deadline, which
   * aborts the whole lag read (null) instead of returning partial figures.
   */
  private static async countTitleOnlyLag(
    store: SessionStore,
    project: string,
    watermark: number,
    countedIds: Set<number>,
    deadline: number,
  ): Promise<number | null> {
    let counted = 0;
    let lastId = 0;
    for (;;) {
      if (Date.now() > deadline) return null;
      const candidates = store.db.prepare(`
        SELECT id, title, subtitle, facts
        FROM observations
        WHERE project = ? AND id > ? AND id <= ?
          AND COALESCE(narrative, '') = '' AND COALESCE(text, '') = ''
        ORDER BY id ASC
        LIMIT ${TITLE_ONLY_LAG_SCAN_PAGE_SIZE}
      `).all(project, lastId, watermark) as Array<Pick<StoredObservation, 'id' | 'title' | 'subtitle' | 'facts'>>;
      if (candidates.length === 0) break;
      counted += candidates.filter(row => !countedIds.has(row.id)
        && observationTitleText(row)
        && parseStringListField(row.facts, 'facts', row.id).length === 0).length;
      lastId = candidates[candidates.length - 1]!.id;
      if (candidates.length < TITLE_ONLY_LAG_SCAN_PAGE_SIZE) break;
      await new Promise(resolve => setImmediate(resolve));
    }
    return counted;
  }

  private static async sweepAllProjects(store: SessionStore, generation: number): Promise<boolean> {
    const sync = new ChromaSync('claude-mem');
    const completed: string[] = [];
    const incomplete: string[] = [];

    // The worker starts this sweep right after it begins to listen; let the
    // requests that are already waiting run before the synchronous query.
    await new Promise(resolve => setImmediate(resolve));

    const projects = ChromaSync.discoverProjectsWithRows(store);

    logger.info('CHROMA_SYNC', `Backfill check for ${projects.length} projects`);

    if (!ChromaSyncState.hasProjectState()) {
      logger.info('CHROMA_SYNC', 'Watermark cache missing — bootstrapping from Chroma (one-time)');
      ChromaSync.watermarkBootstrapInProgress = true;
      try {
        for (const project of projects) {
          if (shutdownBegan()) {
            logger.info('CHROMA_SYNC', 'Bootstrap stopped: worker shutdown began', { project });
            return false;
          }
          try {
            await sync.bootstrapWatermarksFromChroma(project, store);
          } catch (error) {
            if (shutdownBegan()) {
              logger.info('CHROMA_SYNC', 'Bootstrap stopped: worker shutdown began', { project });
              return false;
            }
            logger.error('CHROMA_SYNC', `Bootstrap failed for project: ${project}`,
              {}, error instanceof Error ? error : new Error(String(error)));
          }
        }
        logger.info('CHROMA_SYNC', 'Bootstrap complete — incremental backfills will use watermarks');
      } finally {
        ChromaSync.watermarkBootstrapInProgress = false;
      }
    }

    // A committed delete records its cleanup before entering the cleanup lane.
    // Finish those before the writes below: the orphaned
    // documents are not reachable any other way. A failure here never stops the
    // backfill — the records stay for the next sweep or recovery. This pass
    // also serves a recovery that asked for one before the sweep started.
    ChromaSync.pendingDeleteDrainRequested = false;
    await ChromaSync.runPendingRowDeleteDrain(store);

    // Order projects by exact remaining backlog so a small project is not
    // starved behind the largest one. The counts are computed once, before
    // the pool starts; a project whose estimate fails is ordered last
    // instead of blocking the sweep. Each count reuses the same project
    // predicate as the corresponding backfill SELECT, plus `id > watermark`.
    // A store that rejects the count statements makes estimation unavailable
    // for every project; that must degrade to unordered planning, never to
    // aborting the sweep.
    const countStatements = (() => {
      try {
        return {
          observations: store.db.prepare('SELECT COUNT(*) as count FROM observations WHERE project = ? AND id > ?'),
          summaries: store.db.prepare('SELECT COUNT(*) as count FROM session_summaries WHERE project = ? AND id > ?'),
          prompts: store.db.prepare(
            'SELECT COUNT(*) as count FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.project = ? AND up.id > ?',
          ),
        };
      } catch (error) {
        logger.warn('CHROMA_SYNC', 'Backfill order estimate failed; ordering projects last', {},
          error instanceof Error ? error : new Error(String(error)));
        return null;
      }
    })();
    // Pending ids only count when their row still exists for this project;
    // the backfill drops missing or moved rows without writing them.
    const pendingExistingSql = {
      observations: 'SELECT id FROM observations WHERE project = ? AND id IN',
      summaries: 'SELECT id FROM session_summaries WHERE project = ? AND id IN',
      prompts: 'SELECT up.id FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.project = ? AND up.id IN',
    };
    const remaining = new Map<string, number>();
    try {
      for (const project of projects) {
        if (!countStatements) {
          remaining.set(project, Number.MAX_SAFE_INTEGER);
          continue;
        }
        try {
          remaining.set(project, estimateBacklogRemaining(ChromaSyncState.get(project), (kind, watermark) => {
            const row = countStatements[kind].get(project, watermark) as { count: number };
            return row.count;
          }, (kind, ids) => selectRowsByIdChunks([...ids], (placeholders, chunk) =>
            store.db.prepare(`${pendingExistingSql[kind]} (${placeholders})`).all(project, ...chunk) as Array<{ id: number }>).length));
        } catch (error) {
          logger.warn('CHROMA_SYNC', 'Backfill order estimate failed; ordering project last', { project },
            error instanceof Error ? error : new Error(String(error)));
          remaining.set(project, Number.MAX_SAFE_INTEGER);
        }
      }
    } finally {
      countStatements?.observations.finalize();
      countStatements?.summaries.finalize();
      countStatements?.prompts.finalize();
    }
    const ordered = orderByBacklogRemaining(projects, p => remaining.get(p)!, p => p);
    logger.info('CHROMA_SYNC', 'Backfill order', {
      projects: ordered.map(p => ({ project: p, remaining: remaining.get(p) })),
    });

    // Sliding window: a freed slot immediately pulls the next project in
    // backlog order instead of waiting for the whole chunk. The bound stays
    // BACKFILL_CONCURRENCY_LIMIT and the shared pacing turn still bounds
    // CPU/memory pressure from concurrent Chroma embedding operations.
    let stopReason: 'shutdown' | 'generation' | 'guard-error' | null = null;
    let guardError: unknown = null;
    const result = await runBackfillSweep(
      ordered,
      ChromaSync.BACKFILL_CONCURRENCY_LIMIT,
      async (project) => (await sync.ensureBackfilled(project, store)) === 'completed' ? 'completed' : 'incomplete',
      () => {
        // Capture the stop reason at the moment of stopping; never re-read
        // it after the in-flight projects drain.
        try {
          if (shutdownBegan()) { stopReason ??= 'shutdown'; return false; }
          if (ChromaSync.collectionGeneration !== generation) { stopReason ??= 'generation'; return false; }
          return true;
        } catch (error) {
          // The scheduler swallows a throwing shouldContinue without setting
          // the caller's stop reason; capture it here so the stop branch can
          // name the remaining projects instead of returning silently.
          stopReason ??= 'guard-error';
          guardError = error;
          return false;
        }
      },
      (project, error) => {
        if (error instanceof Error) {
          logger.error('CHROMA_SYNC', `Backfill failed for project: ${project}`, {}, error);
        } else {
          logger.error('CHROMA_SYNC', `Backfill failed for project: ${project}`, { error: String(error) });
        }
      },
    );
    completed.push(...result.completed);
    incomplete.push(...result.incomplete);
    if (result.stoppedEarly) {
      // Same distinction as the chunk loop: shutdown (and a throwing guard)
      // logged with the remaining projects; a generation mismatch returns
      // silently (the rebuild log is emitted by the caller).
      if (stopReason === 'guard-error') {
        logger.warn('CHROMA_SYNC', 'Backfill sweep stopped: shouldContinue guard threw', {
          remainingProjects: result.notStarted,
          error: guardError instanceof Error ? guardError.message : String(guardError),
        });
      } else if (stopReason === 'shutdown') {
        logger.info('CHROMA_SYNC', 'Backfill sweep stopped: worker shutdown began', {
          remainingProjects: result.notStarted,
        });
      }
      return false;
    }

    if (incomplete.length > 0) {
      logger.warn('CHROMA_SYNC', `Backfill sweep finished with ${incomplete.length} incomplete project(s)`, {
        incomplete,
        completed: completed.length
      });
    }
    return incomplete.length === 0;
  }

  async updateMergedIntoProject(
    targets: MergedIntoProjectTarget[],
    mergedIntoProject: string
  ): Promise<void> {
    if (targets.length === 0) return;

    await this.ensureCollectionExists();
    const chromaMcp = ChromaMcpManager.getInstance();

    let totalPatched = 0;
    let totalAlreadyPatched = 0;

    for (const docType of ['observation', 'session_summary'] as const) {
      const sqliteIds = targets
        .filter(target => target.docType === docType)
        .map(target => target.sqliteId);

      for (let i = 0; i < sqliteIds.length; i += this.BATCH_SIZE) {
        const idBatch = sqliteIds.slice(i, i + this.BATCH_SIZE);

        // Query by sqlite_id alone (#4682): chromadb 1.5.9 evaluates an $and
        // member over every document matching it before the selective
        // condition or the limit narrows anything, which cost ~33s per call on
        // a cold page cache and timed out worktree adoption. doc_type still
        // matters — observation and session_summary ids overlap — so it is
        // filtered client-side here; without that a sibling type's document
        // would get stamped with merged_into_project.
        const existing = await chromaMcp.callTool('chroma_get_documents', {
          collection_name: this.collectionName,
          where: { sqlite_id: { $in: idBatch } },
          include: ['metadatas']
        }) as { ids?: string[]; metadatas?: Array<Record<string, any> | null> };

        // The client-side doc_type filter needs one metadata entry per id; a
        // short or missing list would silently skip documents while callers
        // count every requested row as patched, so fail fast instead.
        const allIds = existing?.ids ?? [];
        const allMetadatas = existing?.metadatas;
        if (allIds.length > 0 && (!Array.isArray(allMetadatas) || allMetadatas.length !== allIds.length)) {
          throw new Error('Chroma merged-project lookup did not return metadatas for every document ID');
        }
        const keep: number[] = [];
        for (let k = 0; k < allIds.length; k++) {
          if (allMetadatas?.[k]?.doc_type === docType) keep.push(k);
        }
        if (keep.length === 0) continue;

        // Adoption re-sends rows it already merged on every start, and synced
        // documents already carry merged_into_project, so only write the ones
        // whose value would change.
        const staleIds: string[] = [];
        const staleMetadatas: Array<Record<string, any>> = [];
        keep.forEach(k => {
          const docId = allIds[k];
          const current = allMetadatas?.[k] ?? {};
          if (current.merged_into_project === mergedIntoProject) {
            totalAlreadyPatched++;
            return;
          }
          staleIds.push(docId);
          // Chroma merges metadata keys. A live row sync can finish between
          // this lookup and the update, so sending the old metadata snapshot
          // would roll its title, filters and timestamps back. This operation
          // owns only the merge target.
          staleMetadatas.push({ merged_into_project: mergedIntoProject });
        });
        if (staleIds.length === 0) continue;

        await chromaMcp.callTool('chroma_update_documents', {
          collection_name: this.collectionName,
          ids: staleIds,
          metadatas: staleMetadatas
        });
        totalPatched += staleIds.length;
      }
    }

    logger.info('CHROMA_SYNC', 'merged_into_project metadata patched', {
      collection: this.collectionName,
      mergedIntoProject,
      sqliteIdCount: targets.length,
      chromaDocsPatched: totalPatched,
      chromaDocsAlreadyPatched: totalAlreadyPatched
    });
  }
}
