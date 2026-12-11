import { existsSync } from 'fs';
import { join } from 'path';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';

export type DocKind = 'observations' | 'summaries' | 'prompts';

type PendingIdsByKind = Partial<Record<DocKind, number[]>>;

/**
 * One unfinished post-delete Chroma cleanup (queued, in flight, or failed). The
 * SQLite row is already committed gone, so the Chroma doc_type and sqlite_id
 * are all a retry needs: the row's DELETE route answers 404 from now on, and
 * backfill only walks rows that still exist, so nothing else can reach the
 * documents these name.
 */
export interface PendingRowDelete {
  /** Chroma doc_type, e.g. 'observation' — what deleteRowDocuments takes. */
  docType: string;
  sqliteId: number;
}

/**
 * Key of the retry list inside chroma-sync-state.json, whose other entries are
 * project watermarks. The list is an array and a project entry is an object, so
 * a project that happens to carry this name still loads as a project.
 */
const PENDING_DELETES_KEY = '__pending_row_deletes__';

/**
 * How ChromaSync indexes an observation's facts (#6818): `separate` writes one
 * document per fact, `joined` one document for all of a row's facts, and `off`
 * none. Set by CLAUDE_MEM_CHROMA_FACT_MODE; the mode the collection was last
 * built with is recorded here, so a change can rebuild it once.
 */
export const CHROMA_FACT_MODES = ['separate', 'joined', 'off'] as const;
export type ChromaFactMode = typeof CHROMA_FACT_MODES[number];
/** Today's shape, and what an install that never recorded a mode was built with. */
export const DEFAULT_CHROMA_FACT_MODE: ChromaFactMode = 'separate';

/** The mode `raw` names (case and surrounding space ignored), or null. */
export function parseChromaFactMode(raw: unknown): ChromaFactMode | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return (CHROMA_FACT_MODES as readonly string[]).includes(value) ? value as ChromaFactMode : null;
}

/**
 * Key of the applied fact mode inside chroma-sync-state.json. Its value is a
 * string and a project entry is an object, so a project with this name still
 * loads as a project.
 */
const APPLIED_FACT_MODE_KEY = '__applied_fact_mode__';

export interface ProjectWatermarks {
  observations: number;
  summaries: number;
  prompts: number;
  pending?: PendingIdsByKind;
  /** Rows whose remote revision must remove obsolete document fragments. */
  fragmentReconciliation?: PendingIdsByKind;
  /**
   * Set once this project's title-only observations, which older versions
   * skipped while advancing the watermark, have been requeued (#4069).
   */
  titleOnlyRequeued?: boolean;
  /**
   * Set when this project's documents went with a dropped collection (corrupt,
   * #3202, or a fact-mode change, #6818). Its next backfill starts from zero and clears the flag only when
   * it completes, so a restart mid-rebuild simply rebuilds again.
   */
  rebuildPending?: boolean;
  /**
   * Digest of the ids of every row adopted into this project (observations and
   * session summaries whose `merged_into_project` names it), taken when one
   * Chroma read had covered them all. Worktree adoption makes no Chroma call
   * while the adopted rows still match it. Nothing clears it: an old digest
   * describes an older set of rows, so it can cost one extra read and can
   * never skip one.
   */
  mergedPatchVerified?: string;
}

/**
 * Per-project index lag: rows the next backfill sweep would write for one
 * project, so `doctor` can show an unindexed backlog instead of a green lie
 * (#3610 plan-22 step 2). `kinds` carries only kinds with a nonzero count and
 * `behind` is their sum; the aggregate lists the largest lags first.
 */
export interface ChromaIndexLagProject {
  project: string;
  behind: number;
  kinds: Partial<Record<DocKind, number>>;
}

export interface ChromaIndexLag {
  totalBehind: number;
  projectCount: number;
  projects: ChromaIndexLagProject[];
  truncatedProjectCount: number;
}

/**
 * Most lagging projects listed in one lag payload. Bounds the payload (and the
 * doctor output built from it) to a readable size; projects past the cap are
 * not hidden — their count rides along as truncatedProjectCount and
 * totalBehind stays exact.
 */
export const CHROMA_INDEX_LAG_MAX_PROJECTS = 10;

/**
 * Inter-project deadline for one lag computation, in milliseconds. The lag
 * rides the same admin fetch as the crash-state and dependency blocks under
 * the doctor CLI's 3 s timeout, so the budget stays well under it: past the
 * deadline the whole lag is dropped (null, no partial figures) instead of
 * starving those blocks. The deadline is checked only between projects —
 * discovery and each project's counts are synchronous and non-interruptible,
 * bounded in practice by the project indexes rather than by this budget.
 */
export const CHROMA_INDEX_LAG_DEADLINE_MS = 1_000;

const ZERO: ProjectWatermarks = { observations: 0, summaries: 0, prompts: 0 };

function statePath(): string {
  const dataDir = SettingsDefaultsManager.get('CLAUDE_MEM_DATA_DIR');
  return join(dataDir, 'chroma-sync-state.json');
}

let cache: Record<string, ProjectWatermarks> | null = null;
/**
 * Unfinished post-delete cleanups, in the same file as the watermarks so they
 * survive the worker that scheduled them. Null until the file is read.
 */
let pendingDeletesCache: PendingRowDelete[] | null = null;
/** The fact mode the collection was last built with; null when none is recorded. */
let appliedFactModeCache: ChromaFactMode | null = null;

/**
 * The last attempt to persist a retry record failed, so the record exists only
 * in memory. A repeated mark of the same rows must then retry the write instead
 * of taking the duplicate shortcut: while Chroma is down nothing else writes
 * the file, and an exit would lose the documents' only record (#5664).
 */
let pendingDeletesPersistFailed = false;

function createProjectMap(): Record<string, ProjectWatermarks> {
  // Project names come from directory names, so every string (including
  // __proto__) must be an own, serializable entry in the checkpoint map.
  return Object.create(null);
}

/**
 * After a failed write, skip writes for this long. The backfill writes once or
 * twice per row, and each failed write can block for the full rename retry.
 */
const PERSIST_FAILURE_BACKOFF_MS = 5_000;
let persistBlockedUntil = 0;

/**
 * How long per-row progress may stay in memory before it is written. A backfill
 * bumps the watermark and clears pending for every row it indexes; persisting
 * each bump rewrote the whole (shrinking) pending list every time, so the bytes
 * written grew quadratically with the batch (#6203). One coalesced write per
 * window keeps the file consistent while bounding a crash to the progress made
 * since the last flush: those rows keep their previous watermark and pending
 * entry, so the next run indexes them again.
 */
const PERSIST_COALESCE_MS = 250;

let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
let persistPending = false;
/**
 * The checkpoint file the dirty in-memory state belongs to. The data directory
 * can change between calls (tests, a settings reload), and a coalesced write
 * must land next to the state it describes, not in whatever directory is
 * current when the timer fires.
 */
let dirtyPath: string | null = null;

/** Remember that the in-memory state differs from the file, and schedule one write. */
function schedulePersist(): void {
  persistPending = true;
  dirtyPath = statePath();
  if (coalesceTimer) return;
  // A failed write backs off; the retry waits it out instead of dropping the
  // change on the floor.
  const delay = Math.max(PERSIST_COALESCE_MS, persistBlockedUntil - Date.now());
  coalesceTimer = setTimeout(() => {
    coalesceTimer = null;
    flushScheduledPersist();
  }, delay);
  // A pending state write must not keep a short-lived process alive.
  (coalesceTimer as { unref?: () => void }).unref?.();
}

function flushScheduledPersist(): void {
  if (coalesceTimer) {
    clearTimeout(coalesceTimer);
    coalesceTimer = null;
  }
  if (!persistPending) return;
  if (!persist(dirtyPath ?? statePath())) {
    // Only a write that reached the disk may clear the flag. Otherwise a
    // finished backfill stays dirty for an explicit flush() to retry, even
    // after the disk recovers.
    schedulePersist();
    return;
  }
  persistPending = false;
  dirtyPath = null;
}

function normalizePendingIds(ids: unknown): number[] {
  if (!Array.isArray(ids)) {
    return [];
  }

  return [...new Set(
    ids.filter((id): id is number => Number.isInteger(id) && id > 0)
  )].sort((a, b) => a - b);
}

/** Drop malformed and duplicate entries; keep the first occurrence's order. */
function normalizePendingRowDeletes(value: unknown): PendingRowDelete[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const rows: PendingRowDelete[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const docType = (entry as { docType?: unknown }).docType;
    const sqliteId = (entry as { sqliteId?: unknown }).sqliteId;
    if (typeof docType !== 'string' || docType.length === 0) continue;
    if (typeof sqliteId !== 'number' || !Number.isInteger(sqliteId) || sqliteId <= 0) continue;
    const key = pendingDeleteKey({ docType, sqliteId });
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ docType, sqliteId });
  }
  return rows;
}

function pendingDeleteKey(row: PendingRowDelete): string {
  return `${row.docType}:${row.sqliteId}`;
}

function normalizeProjectWatermarks(marks: Partial<ProjectWatermarks> | undefined): ProjectWatermarks {
  const pending = typeof marks?.pending === 'object' && marks?.pending !== null
    ? {
        observations: normalizePendingIds(marks?.pending?.observations),
        summaries: normalizePendingIds(marks?.pending?.summaries),
        prompts: normalizePendingIds(marks?.pending?.prompts),
      }
    : undefined;

  const normalized: ProjectWatermarks = {
    observations: Number.isInteger(marks?.observations) ? marks?.observations as number : 0,
    summaries: Number.isInteger(marks?.summaries) ? marks?.summaries as number : 0,
    prompts: Number.isInteger(marks?.prompts) ? marks?.prompts as number : 0,
  };

  if (pending && (pending.observations.length > 0 || pending.summaries.length > 0 || pending.prompts.length > 0)) {
    normalized.pending = pending;
  }

  if (marks?.fragmentReconciliation) {
    normalized.fragmentReconciliation = {
      observations: normalizePendingIds(marks.fragmentReconciliation.observations),
      summaries: normalizePendingIds(marks.fragmentReconciliation.summaries),
    };
  }

  if (marks?.titleOnlyRequeued === true) {
    normalized.titleOnlyRequeued = true;
  }

  if (marks?.rebuildPending === true) {
    normalized.rebuildPending = true;
  }

  if (typeof marks?.mergedPatchVerified === 'string' && marks.mergedPatchVerified !== '') {
    normalized.mergedPatchVerified = marks.mergedPatchVerified;
  }

  return normalized;
}

function load(): Record<string, ProjectWatermarks> {
  if (cache) return cache;
  const path = statePath();
  appliedFactModeCache = null;
  if (!existsSync(path)) {
    cache = createProjectMap();
    pendingDeletesCache = [];
    return cache;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = readJsonFileWithBom<Record<string, unknown>>(path);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('checkpoint must be a project-watermark object');
    }
  } catch (error) {
    // A truncated or corrupt state file must not abort the sync pipeline. Treat
    // it as empty and rebuild from the SQLite watermarks on the next backfill.
    logger.warn('CHROMA_SYNC', 'Unreadable chroma-sync-state.json, treating as empty', {
      path
    }, error instanceof Error ? error : new Error(String(error)));
    cache = createProjectMap();
    pendingDeletesCache = [];
    return cache;
  }
  const normalized = createProjectMap();
  pendingDeletesCache = [];
  for (const [project, marks] of Object.entries(parsed)) {
    // The retry list is the file's one array-valued entry; a project entry is
    // always an object, so a project named like the reserved key still loads.
    if (project === PENDING_DELETES_KEY && Array.isArray(marks)) {
      pendingDeletesCache = normalizePendingRowDeletes(marks);
      continue;
    }
    if (project === APPLIED_FACT_MODE_KEY && typeof marks === 'string') {
      appliedFactModeCache = parseChromaFactMode(marks);
      continue;
    }
    normalized[project] = normalizeProjectWatermarks(marks as Partial<ProjectWatermarks>);
  }
  cache = normalized;
  return cache;
}

function persistOrThrow(path: string = statePath()): void {
  if (!cache) return;
  const hasPendingDeletes = (pendingDeletesCache?.length ?? 0) > 0;
  // The common path (a watermark or pending-row change) writes the project map
  // exactly as before; only retry records and an applied fact mode need an
  // extra entry.
  if (!hasPendingDeletes && appliedFactModeCache === null) {
    writeJsonFileAtomic(path, cache);
    return;
  }
  const body: Record<string, unknown> = createProjectMap();
  for (const [project, marks] of Object.entries(cache)) {
    body[project] = marks;
  }
  if (hasPendingDeletes) {
    if (Object.hasOwn(body, PENDING_DELETES_KEY)) {
      // A project own-names the reserved key. Keeping its watermarks matters
      // more than the retry list, which is only ever a fallback.
      logger.warn('CHROMA_SYNC', 'A project shadows the pending-delete key; its watermarks are kept and the retry list is not persisted', {
        project: PENDING_DELETES_KEY
      });
    } else {
      body[PENDING_DELETES_KEY] = pendingDeletesCache;
    }
  }
  if (appliedFactModeCache !== null) {
    if (Object.hasOwn(body, APPLIED_FACT_MODE_KEY)) {
      // Losing the record costs one extra rebuild; losing a project's
      // watermarks would hide its rows.
      logger.warn('CHROMA_SYNC', 'A project shadows the applied fact mode key; its watermarks are kept and the mode is not persisted', {
        project: APPLIED_FACT_MODE_KEY
      });
    } else {
      body[APPLIED_FACT_MODE_KEY] = appliedFactModeCache;
    }
  }
  writeJsonFileAtomic(path, body);
}

/**
 * A failed write must not abort the sync pipeline. The cache keeps the
 * change, the next persist writes it, and SQLite stays the source of truth.
 * `path` is the file the dirty state belongs to; it may differ from the current
 * data directory when that setting changed after the change was made.
 */
function persist(path: string = statePath()): boolean {
  if (Date.now() < persistBlockedUntil) return false;
  try {
    persistOrThrow(path);
    return true;
  } catch (error) {
    persistBlockedUntil = Date.now() + PERSIST_FAILURE_BACKOFF_MS;
    logger.warn('CHROMA_SYNC', 'Could not write chroma-sync-state.json, will retry on the next change', {
      path
    }, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

export const ChromaSyncState = {
  /** Test hook: drop the in-memory watermark cache so the next read hits disk. */
  resetCacheForTests(): void {
    // Keep the tests' "bump, then reload" contract: write what is pending
    // before the cache goes away.
    flushScheduledPersist();
    // Test isolation: a failed write must not carry its retry into the next
    // test's data directory.
    if (coalesceTimer) {
      clearTimeout(coalesceTimer);
      coalesceTimer = null;
    }
    persistPending = false;
    dirtyPath = null;
    cache = null;
    pendingDeletesCache = null;
    appliedFactModeCache = null;
    persistBlockedUntil = 0;
  },

  /**
   * Write coalesced progress now. A backfill calls this when it finishes so the
   * checkpoint is current before the run reports back; the timer alone is
   * bounded by PERSIST_COALESCE_MS.
   */
  flush(): void {
    flushScheduledPersist();
  },

  exists(): boolean {
    return existsSync(statePath());
  },

  /**
   * True when the file records at least one project watermark. A file holding
   * only pending row deletes says nothing about which rows are already
   * indexed, so it still needs the one-time bootstrap.
   */
  hasProjectState(): boolean {
    if (!this.exists()) return false;
    return Object.keys(load()).length > 0;
  },

  get(project: string): ProjectWatermarks {
    const all = load();
    return normalizeProjectWatermarks(all[project] ?? ZERO);
  },

  getPending(project: string, kind: DocKind): number[] {
    return this.get(project).pending?.[kind] ?? [];
  },

  /**
   * Unfinished post-delete cleanups, oldest first. They are retried by the
   * next backfill sweep, the same pass that drains pending writes.
   */
  getPendingRowDeletes(): PendingRowDelete[] {
    load();
    return (pendingDeletesCache ?? []).map(row => ({ ...row }));
  },

  /** Record unfinished cleanups. One write per batch, not per row. */
  markPendingRowDeletes(rows: ReadonlyArray<PendingRowDelete>): void {
    const added = normalizePendingRowDeletes(rows);
    if (added.length === 0) return;

    load();
    const existing = pendingDeletesCache ?? [];
    const seen = new Set(existing.map(pendingDeleteKey));
    const merged = [...existing];
    for (const row of added) {
      const key = pendingDeleteKey(row);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(row);
    }
    if (merged.length === existing.length && !pendingDeletesPersistFailed) return;

    pendingDeletesCache = merged;
    // The record must reach the disk before the caller proceeds: its worker
    // may exit before the cleanup starts or finishes, and `persist`
    // silently defers behind its failure backoff. Keep the cleanup lane
    // non-throwing, but report a write that could not happen. A failed write
    // leaves the record in memory only, so a repeated mark of the same rows has
    // to try again instead of taking the duplicate shortcut above.
    try {
      persistOrThrow();
      pendingDeletesPersistFailed = false;
    } catch (error) {
      pendingDeletesPersistFailed = true;
      logger.warn('CHROMA_SYNC', 'Could not record a pending post-delete cleanup', {},
        error instanceof Error ? error : new Error(String(error)));
    }
  },

  /** Forget cleanups that succeeded (or whose row came back) in one write. */
  clearPendingRowDeletes(rows: ReadonlyArray<PendingRowDelete>): void {
    const done = normalizePendingRowDeletes(rows);
    if (done.length === 0) return;

    load();
    const existing = pendingDeletesCache ?? [];
    if (existing.length === 0) return;
    const finished = new Set(done.map(pendingDeleteKey));
    const remaining = existing.filter(row => !finished.has(pendingDeleteKey(row)));
    if (remaining.length === existing.length) return;

    pendingDeletesCache = remaining;
    persist();
  },

  /** The fact mode the collection was last built with, or null when none was recorded. */
  getAppliedFactMode(): ChromaFactMode | null {
    load();
    return appliedFactModeCache;
  },

  /**
   * Record the fact mode the collection is now built with. Throws when the
   * write fails, so the caller knows the next start will apply the mode again.
   */
  recordAppliedFactMode(mode: ChromaFactMode): void {
    load();
    if (appliedFactModeCache === mode) return;
    appliedFactModeCache = mode;
    persistOrThrow();
  },

  isTitleOnlyRequeued(project: string): boolean {
    return this.get(project).titleOnlyRequeued === true;
  },

  markTitleOnlyRequeued(project: string): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (current.titleOnlyRequeued) return;
    current.titleOnlyRequeued = true;
    all[project] = current;
    persist();
  },

  getMergedPatchVerified(project: string): string | null {
    return this.get(project).mergedPatchVerified ?? null;
  },

  markMergedPatchVerified(project: string, digest: string): void {
    const all = load();
    // Never write the file's first project entry: a file with no project
    // state is what starts the one-time watermark bootstrap.
    if (Object.keys(all).length === 0) return;
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (current.mergedPatchVerified === digest) return;
    current.mergedPatchVerified = digest;
    all[project] = current;
    persist();
  },

  /**
   * Flag every project with recorded progress for a rebuild from zero (#3202,
   * #6818).
   * Throws when the write fails: the collection is dropped only after the
   * flags are on disk.
   */
  markAllForRebuild(): void {
    const all = load();
    for (const project of Object.keys(all)) {
      all[project] = { ...normalizeProjectWatermarks(all[project]), rebuildPending: true };
    }
    persistOrThrow();
  },

  isRebuildPending(project: string): boolean {
    return this.get(project).rebuildPending === true;
  },

  /**
   * Zero a flagged project's progress at the start of its rebuild. This drops
   * whatever live writes bumped since the collection was dropped, so they
   * cannot hide older rows; the flag stays until finishRebuild.
   */
  resetForRebuild(project: string): void {
    const all = load();
    all[project] = { ...ZERO, rebuildPending: true };
    persist();
  },

  finishRebuild(project: string): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (!current.rebuildPending) return;
    delete current.rebuildPending;
    all[project] = current;
    persist();
  },

  bump(project: string, kind: DocKind, id: number): void {
    if (!Number.isInteger(id) || id <= 0) return;
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    let changed = false;

    if (id > current[kind]) {
      current[kind] = id;
      changed = true;
    }

    const pending = current.pending?.[kind] ?? [];
    if (pending.includes(id)) {
      const filtered = pending.filter(pendingId => pendingId !== id);
      current.pending = current.pending ?? {};
      if (filtered.length === 0) {
        delete current.pending[kind];
      } else {
        current.pending[kind] = filtered;
      }
      if (current.pending && Object.keys(current.pending).length === 0) {
        delete current.pending;
      }
      changed = true;
    }

    if (!changed) return;
    all[project] = current;
    schedulePersist();
  },

  replace(project: string, marks: ProjectWatermarks): void {
    const all = load();
    all[project] = normalizeProjectWatermarks(marks);
    persist();
  },

  markPending(project: string, kind: DocKind, ids: number[]): void {
    const normalizedIds = normalizePendingIds(ids);
    if (normalizedIds.length === 0) return;

    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    const existing = current.pending?.[kind] ?? [];
    const merged = [...new Set([...existing, ...normalizedIds])].sort((a, b) => a - b);
    if (merged.length === existing.length && merged.every((id, index) => id === existing[index])) {
      return;
    }

    current.pending = current.pending ?? {};
    current.pending[kind] = merged;
    all[project] = current;
    persist();
  },

  /**
   * Throws when the write fails: the caller changes a row's existing documents
   * only after its pending entry and repair flag are on disk, so a restart
   * mid-repair retries the row even below the watermark.
   */
  markFragmentReconciliation(project: string, kind: DocKind, id: number): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    current.pending = current.pending ?? {};
    current.pending[kind] = normalizePendingIds([...(current.pending[kind] ?? []), id]);
    current.fragmentReconciliation = current.fragmentReconciliation ?? {};
    current.fragmentReconciliation[kind] = normalizePendingIds([...(current.fragmentReconciliation[kind] ?? []), id]);
    all[project] = current;
    persistOrThrow();
  },

  needsFragmentReconciliation(project: string, kind: DocKind, id: number): boolean {
    return this.get(project).fragmentReconciliation?.[kind]?.includes(id) ?? false;
  },

  clearFragmentReconciliation(project: string, kind: DocKind, id: number): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (!current.fragmentReconciliation?.[kind]?.includes(id)) return;
    current.fragmentReconciliation[kind] = current.fragmentReconciliation[kind]!.filter(value => value !== id);
    all[project] = current;
    persist();
  },

  clearPending(project: string, kind: DocKind, ids: number[]): void {
    const normalizedIds = normalizePendingIds(ids);
    if (normalizedIds.length === 0) return;

    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    const existing = current.pending?.[kind] ?? [];
    if (existing.length === 0) return;

    const toRemove = new Set(normalizedIds);
    const filtered = existing.filter(id => !toRemove.has(id));
    if (filtered.length === existing.length) return;

    current.pending = current.pending ?? {};
    if (filtered.length === 0) {
      delete current.pending[kind];
    } else {
      current.pending[kind] = filtered;
    }
    if (current.pending && Object.keys(current.pending).length === 0) {
      delete current.pending;
    }
    all[project] = current;
    schedulePersist();
  }
};
