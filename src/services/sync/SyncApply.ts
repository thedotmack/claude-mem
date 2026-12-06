// SyncApply — the client-side apply path for the two-lane sync hub
// (plan Phase 2, tasks 2-3). Pulled ops from the per-user SyncHub log
// (services/sync-hub/src/do/SyncHub.ts) are applied to the local SQLite in ONE
// transaction per batch, with the pull cursor advanced in that SAME
// transaction — crash-safe exactly-once: either a batch's rows AND its cursor
// land together, or neither does. Application is idempotent (re-applying any
// prefix of the log converges to the same state), so an epoch reset can
// simply re-pull from seq 0.
//
// ECHO GUARD (structural, not heuristic): every row this module writes is
// pre-stamped `synced_at = now`. The push drain (CloudSync.drainKind) selects
// `WHERE synced_at IS NULL`, so an applied remote row can never be selected
// for re-push. Ops from this device are ordinary push echoes, except while a
// restored database catches up on the observations, summaries and prompts
// this device pushed after its snapshot (see restore-catch-up.ts).
//
// DEVICE IDENTITY: this module never resolves an identity of its own. The
// caller MUST pass the id resolved by CloudSync.resolveDeviceId
// (CloudSync.ts:529-594 — settings key CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID,
// legacy-state adoption, fail-closed). A second identity source would fork
// origin attribution; do not add one.
//
// ---------------------------------------------------------------------------
// BODY FIELD MAPPING (canonical — Phase 3's push MUST construct op bodies
// exactly like this; field names are the local column names, values exactly
// as stored — JSON-string columns stay JSON strings, no re-parsing):
//
// kind 'observation'  (op.origin_id = String(observations.id) on the origin):
//   { memory_session_id, project, text, type, title, subtitle, facts,
//     narrative, concepts, files_read, files_modified, prompt_number,
//     discovery_tokens, content_hash, generated_by_model, agent_type,
//     agent_id, metadata, merged_into_project, created_at, created_at_epoch }
//
// kind 'summary'  (op.origin_id = String(session_summaries.id)):
//   { memory_session_id, project, request, investigated, learned, completed,
//     next_steps, files_read, files_edited, notes, prompt_number,
//     discovery_tokens, merged_into_project, created_at, created_at_epoch }
//
// kind 'prompt'  (op.origin_id = String(user_prompts.id)):
//   { content_session_id, prompt_number, prompt_text, created_at,
//     created_at_epoch, memory_session_id, project, platform_source }
//   The last three are resolved on the ORIGIN via the same LEFT JOIN the
//   prompt drain already uses (user_prompts up LEFT JOIN sdk_sessions s ON
//   up.session_db_id = s.id → s.memory_session_id, s.project,
//   s.platform_source); they are nullable. `session_db_id` NEVER travels —
//   it is a device-local rowid and is re-resolved locally on apply.
//
// Excluded from every row body: id (rides as op.origin_id), synced_at
// (device-local push state), origin_device_id/origin_local_id/sync_rev (ride
// as op.origin_device/op.origin_id/op.rev), relevance_count (device-local
// usage counter), occurrence_count and title_norm_key (device-local #3038
// dedup bookkeeping; a Tier-0 merge bumps the count without re-dirtying the
// row, and the key is recomputed locally by the dedup scan), and
// reinforcement_dates and last_reinforced (device-local ACT-R reinforcement
// history; a replica ranks on its own confirmations).
//
// kind 'mutation'  (op.origin_id = op UUID minted at the mutation site):
//   set_title:
//     { op: 'set_title',
//       target: { memory_session_id?, content_session_id?, platform_source? },
//       fields: { custom_title } }
//   set_prompt_session (the requeuePromptSync repair as an ordered op):
//     { op: 'set_prompt_session',
//       target: { origin_device_id, origin_local_id },
//       fields: { memory_session_id, project?, content_session_id?,
//                 platform_source? } }
//   remap_project (both remap sites — WorktreeAdoption.ts:210-215 emits
//     where:{project, merged_into_project_is_null:true} +
//     fields:{merged_into_project}; ProcessManager.ts:312-314 emits
//     where:{memory_session_id} + fields:{project}):
//     { op: 'remap_project',
//       where: { project?, memory_session_id?, merged_into_project_is_null? },
//       fields: { project?, merged_into_project? } }
// ---------------------------------------------------------------------------
//
// REV SEMANTICS (apply side):
//   - Row ops: applied only when op.rev > the local row's sync_rev. Equal rev
//     is skipped — the hub's ops_entity unique index is first-write-wins, so
//     one (device, kind, origin_id, rev) has exactly one body and re-applying
//     it would rewrite identical values (skipping also avoids FTS trigger
//     churn on re-pulls).
//   - Mutation ops: applied when op.rev >= the target row's sync_rev (plan
//     Phase 2 task 2); stale mutations are silently skipped. Matched rows get
//     sync_rev = op.rev. set_title does not consult rev at all — see the
//     parking section below.
//
// REV MINTING RULES (emit side — Phase 3 MUST implement these verbatim; the
// apply guards above are written against them, and an emitter that sends
// rev:1 where a bump is required produces silently-skipped ops):
//   - mutation origin_id: a per-op UUID (crypto.randomUUID()) minted ONCE
//     when the mutation is enqueued, stored with the queued op, and REUSED on
//     every retry of that same push (the hub dedupes on
//     (origin_device, kind, origin_id, rev)). A UUID is never reused for a
//     different logical mutation — unique forever.
//   - set_prompt_session: at the mutation site, bump the target user_prompts
//     row's sync_rev by 1 (UPDATE ... SET sync_rev = sync_rev + 1) and emit
//     rev = that post-bump sync_rev. Replicas apply when
//     op.rev >= their row's sync_rev.
//   - remap_project: compute R = 1 + COALESCE(MAX(sync_rev) over the rows the
//     where-predicate matches on the emitting device, 0); stamp
//     sync_rev = R on those matched rows in the same transaction, and emit
//     rev = R. This guarantees op.rev >= every matched row's sync_rev on the
//     emitting device (the stated invariant; replicas that carry
//     higher-revved rows for the same predicate skip those rows per the
//     guard).
//   - set_title: emit rev = 1 always; rev is not consulted when applying —
//     titles converge by hub-log order plus parking (below).
//
// SET_TITLE CONVERGENCE (title parking): custom_title's only writer runs at
// session creation (createSDKSession, SessionStore.ts:1922-1937), so the hub
// log always carries set_title BEFORE the row ops that would create the
// session locally, and the op targets {content_session_id, platform_source}
// (no memory_session_id is registered at emit time). applySetTitle therefore
// resolves in three steps: (1) direct sdk_sessions match (by
// memory_session_id or (platform_source, content_session_id)); (2) via a
// replicated prompt's content_session_id → session_db_id (covers
// row-ops-first arrival, where an observation-created stub carries a
// synthetic content id); (3) otherwise the title is PARKED in sync_state
// (key 'parked_title:mem:<memory_session_id>' or
// 'parked_title:content:<platform>:<content_session_id>') and claimed the
// moment a session is created for — or an op carrying the content↔memory
// association passes through ensureSessionForMemoryId for — that identity.
// Claims are NULL-guarded (only fill an unset custom_title — the
// createSDKSession precedent); direct applications overwrite (log order
// wins). Parking lives in sync_state, so it commits in the same transaction
// as the op that parked it, and a parked title whose session never
// materializes is inert residue. A parked set_title counts as 'applied'.
//
// SESSION STUBS: observations/session_summaries FK memory_session_id →
// sdk_sessions(memory_session_id) and foreign keys are ON
// (connection.ts:45), but sdk_sessions rows themselves do not sync. Applying
// a remote row whose session is unknown locally therefore creates a minimal
// stub session (precedent: SessionStore.getOrCreateManualSession). Stubs use
// the body's content_session_id/platform_source when the body carries them
// (prompts do); otherwise content_session_id falls back to the
// memory_session_id (globally unique, so no collision). A prompt whose
// origin session has no memory id yet gets a content-keyed stub when the
// op carries a real project (the origin session exists; its memory agent
// may never register), and stays an orphan when the project is 'unknown'
// (no session on the origin either; set_prompt_session links it later).
// When an op later links that content id to a memory id that already has
// its own stub, mergeContentSession folds the content-keyed stub into the
// memory-keyed one: referencing rows move, and the memory-keyed row takes
// the real content id and platform if it still had the synthetic ones.
// Only sync stubs (SYNC_STUB_PREDICATE) are ever folded or handed a remote
// memory id; a session native to this device is left untouched.
//
// FTS: all writes here are plain SQL INSERT/UPDATE against the base tables,
// so the existing FTS5 triggers (observations/summaries:
// SessionSearch.ts:76-152; user_prompts: SessionStore.ts:867-895) index them
// automatically. There is no FTS-external write path in this module.
//
// CHROMA: inserted and revised rows are forwarded to Chroma AFTER commit,
// fire-and-forget (.then().catch() — the ResponseProcessor.ts pattern).
// The ChromaSyncLike instance is injected; Phase 3's SyncClient wires
// DatabaseManager.getChromaSync() here. Omitting it skips Chroma (the boot
// backfill pass reconciles later).
//
// KNOWN LIMITATIONS (accepted for Phase 2 — documented, not bugs to trip on):
//   - Content-hash collision path: an incoming observation whose
//     (memory_session_id, content_hash) already exists under a DIFFERENT
//     identity is skipped and its origin identity is never recorded locally,
//     so later revs of that origin row also skip (no row matches the origin
//     pair). Convergence for such rows relies on the mutation lane
//     (remap/repair predicates), not the row lane.
//   - Stub-session warts: a stub created from observations/summaries only
//     keeps content_session_id = memory_session_id (their bodies carry no
//     content id) until an op carrying the real association (prompt row op
//     or set_prompt_session) arrives. An existing native content identity
//     keeps its ownership, so that replica retains a synthetic content id.
//     Prompts orphaned before a content-keyed stub could be created stay
//     orphaned (their project was never stored locally). Stubs are created
//     with status 'completed' and stay
//     'completed' even if a live local session later adopts them.

import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { syncReplicaMediaLinks } from '../media/replica.js';
import type { Database } from 'bun:sqlite';
import type { CurrentRow, StoredObservation, StoredSummary, StoredUserPrompt } from './ChromaSync.js';
import { logger } from '../../utils/logger.js';
import { logChromaWriteFailure } from '../worker/search/errors.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { parseFileList, replaceObservationFileIndex } from '../sqlite/observations/files.js';
import {
  assertCanonicalDecimal,
  compareCanonicalDecimals,
  incrementCanonicalDecimal,
} from './CanonicalContent.js';
import { parseStringListField } from './string-list-field.js';
import { getRedactionConfig, redactJsonStrings, redactSensitive, type RedactionConfig } from '../../utils/redaction.js';
import { redactSyncDiagnostic } from './diagnostic-redaction.js';
import { isSharedWorkList } from '../work-view/shared-records.mjs';
import { redactSharedInboundRow, repairReplayedReviewCard, saveSharedRedactionReceipt } from '../work-view/shared-redaction.mjs';
import { scheduleChromaRowCleanup, type IndexedRowKind } from './chroma-row-cleanup.js';
import {
  isRestoreCatchUpKind,
  parseRestoreCatchUp,
  RESTORE_CATCH_UP_KEY,
  RESTORE_CATCH_UP_TABLES,
  type RestoreCatchUp,
} from './restore-catch-up.js';

/** sync_state key: replaySetAsideWorkState has run on this database. */
const WORK_STATE_REPLAY_MARKER = 'work_state_set_aside_replayed';

/** Text fields redacted as plain text; a marker sits inside the value. */
const OBSERVATION_TEXT_FIELDS = ['text', 'title', 'subtitle', 'narrative'] as const;
/**
 * JSON-string columns redacted by walking parsed values. Text-level patterns
 * must start and end inside string literals, so a multi-quote pattern (the PEM
 * block) would swallow the members between its two fragments while leaving the
 * document parseable; the walker redacts each string on its own instead.
 */
const OBSERVATION_JSON_FIELDS = ['facts', 'concepts', 'metadata'] as const;
const SUMMARY_TEXT_FIELDS = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes'] as const;
const PROMPT_TEXT_FIELDS = ['prompt_text'] as const;
const WORK_STATE_JSON_FIELDS = ['fields'] as const;

/**
 * Apply this device's redaction policy to a body pulled from a peer.
 *
 * Capture redaction runs only where the content is captured: the origin
 * writes `stripMemoryTags(JSON.stringify(...))`, whose `stripTags` finishes
 * with `redactSensitive`. A peer running with `CLAUDE_MEM_REDACT_ENABLED` off
 * — the default — therefore ships raw values, and applying them here would
 * store them raw even though this device opted in. `content_hash` is left as
 * the origin sent it: it is the dedup identity of that content, not a checksum
 * of the stored text.
 */
function redactInboundFields(
  body: Record<string, unknown>,
  textFields: readonly string[],
  jsonFields: readonly string[] = []
): Record<string, unknown> {
  const config = getRedactionConfig();
  if (!config.enabled) return body;
  return redactFields(body, config, textFields, jsonFields);
}

function redactFields(
  body: Record<string, unknown>,
  config: RedactionConfig,
  textFields: readonly string[],
  jsonFields: readonly string[]
): Record<string, unknown> {
  let redacted: Record<string, unknown> | null = null;
  const replace = (field: string, value: string): void => {
    redacted ??= { ...body };
    redacted[field] = value;
  };
  for (const field of textFields) {
    const value = body[field];
    if (typeof value !== 'string' || value.length === 0) continue;
    const next = redactSensitive(value, config).redacted;
    if (next !== value) replace(field, next);
  }
  for (const field of jsonFields) {
    const value = body[field];
    if (typeof value !== 'string' || value.length === 0) continue;
    const next = redactJsonText(value, config);
    if (next !== value) replace(field, next);
  }
  return redacted ?? body;
}

/** Redact a JSON string by walking its parsed values; fall back to text if it does not parse. */
function redactJsonText(value: string, config: RedactionConfig): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object') {
      return redactSensitive(value, config).redacted;
    }
    const walked = redactJsonStrings(parsed, config);
    const before = JSON.stringify(parsed);
    const after = JSON.stringify(walked);
    return after === before ? value : after;
  } catch {
    return redactSensitive(value, config).redacted;
  }
}

/**
 * A hub change this client could not decode. It keeps its seq so the page
 * stays contiguous; applyOps sets it aside (sync_pull_quarantine) instead of
 * failing every op behind it.
 */
export interface UndecodableOp {
  seq: string;
  /** The decode error message. */
  undecodable: string;
  /** The raw change as received, kept for diagnosis. */
  raw: string;
}

/** One op as returned by the hub's getChanges (SyncHub.ts ChangeOp). */
export interface SyncOp {
  seq: string;
  kind: 'observation' | 'summary' | 'prompt' | 'work_state' | 'mutation';
  origin_device: string;
  origin_id: string;
  rev: string;
  body: string;
  server_ts: number;
  /** Canonical-v2 identity/head metadata (present on Hub wire decoding). */
  entity_id?: string;
  entity_rev?: string;
  operation_sha256?: string;
  deleted?: boolean;
  deleted_at?: string | null;
}

/**
 * Structural subset of ChromaSync (ChromaSync.ts:375-530) so tests can stub
 * it and Phase 3 can pass the real instance.
 */
export interface ChromaSyncLike {
  deleteRowDocuments?(docType: string, sqliteId: number): Promise<unknown>;
  syncObservation(
    observationId: number,
    memorySessionId: string,
    project: string,
    obs: {
      type: string;
      title: string | null;
      subtitle: string | null;
      facts: string[];
      narrative: string | null;
      concepts: string[];
      files_read: string[];
      files_modified: string[];
      text?: string | null;
      merged_into_project?: string | null;
    },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting?: boolean,
    loadCurrent?: () => CurrentRow<StoredObservation> | undefined
  ): Promise<void>;
  syncSummary(
    summaryId: number,
    memorySessionId: string,
    project: string,
    summary: {
      request: string | null;
      investigated: string | null;
      learned: string | null;
      completed: string | null;
      next_steps: string | null;
      notes: string | null;
      merged_into_project?: string | null;
    },
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    replaceExisting?: boolean,
    loadCurrent?: () => CurrentRow<StoredSummary> | undefined
  ): Promise<void>;
  syncUserPrompt(
    promptId: number,
    memorySessionId: string,
    project: string,
    promptText: string,
    promptNumber: number,
    createdAtEpoch: number,
    platformSource?: string,
    loadCurrent?: () => StoredUserPrompt | undefined
  ): Promise<void>;
}

export interface SyncApplyOptions {
  /**
   * This device's sync identity — MUST be the id CloudSync resolved
   * (status().deviceId); never mint a separate one here.
   */
  deviceId: string;
  /** Optional Chroma forwarder; fired after commit, never awaited. */
  chromaSync?: ChromaSyncLike | null;
  /** Notify the local search index once the entire apply transaction commits. */
  onSearchDocumentsChanged?: () => void;
  /** The configured hub, account and device; a restore catch-up marker applies only to the same one. */
  restoreCatchUpScope?: string;
  /** Injectable clock for the synced_at stamp (tests). NEVER row identity. */
  now?: () => number;
}

export interface ApplyOpsOptions {
  /**
   * The epoch the pull response carried. If it differs from the stored
   * epoch, the cursor is reset to 0, the new epoch is stored, and NOTHING
   * from this batch is applied (the batch was fetched with the stale
   * cursor); the caller re-pulls from 0 — apply is idempotent by design, so
   * the re-pull converges.
   */
  epoch?: string;
  /** Hub head from this HTTP page, used to bound post-restore catch-up. */
  headSeq?: string;
  /** HTTP pages must begin at cursor+1 and contain no gaps. */
  requireContiguous?: boolean;
}

export interface ApplyResult {
  /** Ops that inserted or updated at least one row. */
  applied: number;
  /** Ops skipped because origin_device is this device (echo of our push). */
  skippedOwn: number;
  /** Ops skipped by the rev guard (or content-dupe DO NOTHING). */
  skippedStale: number;
  /** Ops skipped because seq <= stored cursor (already applied earlier). */
  skippedCursor: number;
  /** Ops that can never apply here, set aside in sync_pull_quarantine. */
  quarantined: number;
  /** Cursor after this call. */
  cursor: string;
  /** True when the epoch guard reset the cursor; batch was NOT applied. */
  epochReset: boolean;
}

interface RowIdRev {
  id: number;
  sync_rev: string;
}

type ChromaJob = () => Promise<void>;

/** An op that can never apply on this device as-is (deterministic, not transient). */
export class SyncApplyInvalidOpError extends Error {}

function invalidOp(op: SyncOp, message: string): SyncApplyInvalidOpError {
  return new SyncApplyInvalidOpError(redactSyncDiagnostic(`SyncApply: invalid op seq=${op.seq} kind=${op.kind} origin=${op.origin_device}/${op.origin_id}: ${message}`));
}

/** A violated constraint depends on local rows, so a later retry can succeed. */
function isConstraintViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

/**
 * True when re-running the op against the same database can only fail the
 * same way: a malformed or conflicting op, or a constraint it violates. Any
 * other error (busy, I/O, disk full) is transient and must fail the batch so
 * the page is retried — never set aside.
 */
function isUnapplicableOp(error: unknown): boolean {
  return error instanceof SyncApplyInvalidOpError || isConstraintViolation(error);
}

/**
 * Typed field readers — loud, not lossy: a MISSING (or null) field is
 * tolerated as null (required-ness is enforced by the per-kind checks), but
 * a field that is PRESENT with the wrong type is a malformed body and throws,
 * so applyOps sets the op aside instead of silently writing NULL.
 */
function fieldString(op: SyncOp, obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  throw invalidOp(op, `field ${key} must be a string, got ${typeof v}`);
}

function fieldNumber(op: SyncOp, obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key];
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  throw invalidOp(op, `field ${key} must be a finite number, got ${typeof v}`);
}

export class SyncApply {
  private readonly db: Database;
  private readonly deviceId: string;
  private readonly restoreCatchUpScope: string | undefined;
  private readonly chromaSync: ChromaSyncLike | null;
  private readonly onSearchDocumentsChanged?: () => void;
  private readonly now: () => number;
  private readonly chromaWrites = new Map<string, Promise<void>>();

  constructor(db: Database, options: SyncApplyOptions) {
    if (!options.deviceId) {
      // Same fail-closed posture as CloudSync device resolution: applying
      // without an identity would mis-classify our own echoes as remote rows.
      throw new Error('SyncApply requires a non-empty deviceId (use the CloudSync-resolved id)');
    }
    this.db = db;
    this.deviceId = options.deviceId;
    this.restoreCatchUpScope = options.restoreCatchUpScope;
    this.chromaSync = options.chromaSync ?? null;
    this.onSearchDocumentsChanged = options.onSearchDocumentsChanged;
    this.now = options.now ?? Date.now;
  }

  // -------------------------------------------------------------------------
  // sync_state (cursor + epoch)
  // -------------------------------------------------------------------------

  getCursor(): string {
    const row = this.db.prepare(`SELECT v FROM sync_state WHERE k = 'cursor'`).get() as { v: string } | undefined;
    return assertCanonicalDecimal(row?.v ?? '0');
  }

  getEpoch(): string | null {
    const row = this.db.prepare(`SELECT v FROM sync_state WHERE k = 'epoch'`).get() as { v: string } | undefined;
    return row?.v ?? null;
  }

  private setState(k: 'cursor' | 'epoch', v: string): void {
    this.db.prepare(`
      INSERT INTO sync_state (k, v) VALUES (?, ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v
    `).run(k, v);
  }

  /** The raw post-restore catch-up marker. Only HTTP pages, which carry the hub head, consult it. */
  private readRestoreCatchUpMarker(options: ApplyOpsOptions): string | null {
    if (!this.restoreCatchUpScope || options.epoch === undefined || options.headSeq === undefined) return null;
    const row = this.db.query('SELECT v FROM sync_state WHERE k = ?').get(RESTORE_CATCH_UP_KEY) as { v: string } | null;
    return row?.v ?? null;
  }

  /**
   * Epoch guard (plan Phase 2 task 3). Returns true when the epoch changed
   * and the cursor was reset to 0 — the caller must discard the current page
   * and re-pull from 0. First-ever epoch is adopted without a reset.
   *
   * An epoch MISMATCH means the hub's log was lost/rebuilt: eligible native
   * revisions this device previously pushed are re-nulled so the push drain
   * can repopulate the rebuilt log. The one-time v47 launch baseline is
   * deliberately excluded through the exact revisions recorded in
   * sync_launch_exclusions; a later edit has a higher revision and is
   * eligible. Replica rows and quarantined (-1) rows are never requeued.
   */
  handleEpoch(epoch: string): boolean {
    const stored = this.getEpoch();
    if (stored === epoch) return false;
    let requeued = 0;
    const tx = this.db.transaction(() => {
      this.setState('epoch', epoch);
      if (stored !== null) {
        this.setState('cursor', '0');
        for (const { table, kind } of [
          { table: 'observations', kind: 'observation' },
          { table: 'session_summaries', kind: 'summary' },
          { table: 'user_prompts', kind: 'prompt' },
          { table: 'work_state_entries', kind: 'work_state' },
        ]) {
          requeued += this.db.prepare(`
            UPDATE ${table} SET synced_at = NULL
            WHERE synced_at > 0
              AND origin_device_id IS NULL
              AND NOT EXISTS (
                SELECT 1
                FROM sync_launch_exclusions AS launch
                WHERE launch.kind = ?
                  AND launch.origin_local_id = CAST(${table}.id AS TEXT)
                  AND (
                    LENGTH(launch.through_rev) > LENGTH(CAST(${table}.sync_rev AS TEXT))
                    OR (
                      LENGTH(launch.through_rev) = LENGTH(CAST(${table}.sync_rev AS TEXT))
                      AND launch.through_rev >= CAST(${table}.sync_rev AS TEXT)
                    )
                  )
              )
          `).run(kind).changes;
        }
      }
    });
    tx();
    if (stored !== null) {
      logger.warn('SYNC_APPLY', 'Sync hub epoch changed — cursor reset, full re-pull required, eligible native revisions requeued', {
        oldEpoch: stored,
        newEpoch: epoch,
        requeued,
      });
      return true;
    }
    logger.info('SYNC_APPLY', 'Adopted initial sync hub epoch', { epoch });
    return false;
  }

  // -------------------------------------------------------------------------
  // applyOps
  // -------------------------------------------------------------------------

  /**
   * Apply one pulled batch. Ops must be in ascending seq order (the hub
   * returns them that way). Runs in ONE transaction: row upserts, mutation
   * UPDATEs, and the cursor advance commit together or roll back together.
   *
   * Each op runs in its own savepoint. An op that can never apply here (a
   * malformed body, an equal-revision hash conflict, a violated constraint,
   * an undecodable change) is rolled back alone, recorded with its reason
   * and raw body in sync_pull_quarantine, logged, and the cursor moves past
   * it. One bad op used to roll back its whole page forever: a hash conflict
   * from a device that reused its local ids held one Mac's pull at cursor 0
   * for three days (3,000 failed retries). Page-level problems (sequence
   * gaps, out-of-order ops) and transient errors (busy, I/O) still fail the
   * batch, so the page is retried.
   */
  applyOps(ops: Array<SyncOp | UndecodableOp>, options: ApplyOpsOptions = {}): ApplyResult {
    if (options.epoch !== undefined && this.handleEpoch(options.epoch)) {
      return {
        applied: 0,
        skippedOwn: 0,
        skippedStale: 0,
        skippedCursor: 0,
        quarantined: 0,
        cursor: '0',
        epochReset: true,
      };
    }

    const result: ApplyResult = {
      applied: 0,
      skippedOwn: 0,
      skippedStale: 0,
      skippedCursor: 0,
      quarantined: 0,
      cursor: this.getCursor(),
      epochReset: false,
    };
    if (ops.length === 0 && this.readRestoreCatchUpMarker(options) === null) return result;

    const chromaJobs: ChromaJob[] = [];
    const setAside: Array<Record<string, unknown>> = [];
    const recovered: Array<Record<string, unknown>> = [];
    let removedOrRemapped = false;
    const changedKinds = new Set<string>();
    const changedLists = new Set<string>();
    let unknownWorkStateList = false;
    let discardedMalformedCatchUp = false;

    const tx = this.db.transaction(() => {
      const cursor = this.getCursor();
      const epoch = this.getEpoch() ?? '';
      const restoreMarker = this.readRestoreCatchUpMarker(options);
      const restore = restoreMarker === null ? null : parseRestoreCatchUp(restoreMarker);
      if (restoreMarker !== null && !restore) {
        // A marker this version cannot read would throw on every page and
        // stall the pull. Drop it so ordinary echo handling resumes.
        this.db.run('DELETE FROM sync_state WHERE k = ?', [RESTORE_CATCH_UP_KEY]);
        discardedMalformedCatchUp = true;
      }
      const through = restore?.through ?? (options.headSeq === undefined ? null : { epoch, headSeq: options.headSeq });
      const restoreFloors = restore && restore.scope === this.restoreCatchUpScope && through?.epoch === epoch
        ? restore.idFloors : null;
      let lastSeq = cursor;

      for (const op of ops) {
        const seq = assertCanonicalDecimal(op.seq, { positive: true });
        // Strict HTTP pages describe the exact raw suffix after our cursor.
        // Validate every supplied sequence before the ordinary replay skip;
        // otherwise a stale prefix (even an out-of-order one) is silently
        // discarded and a malformed page can look contiguous.
        if (options.requireContiguous === true && seq !== incrementCanonicalDecimal(lastSeq)) {
          throw new Error(`SyncApply: sequence gap (expected ${incrementCanonicalDecimal(lastSeq)}, got ${seq})`);
        }
        if (compareCanonicalDecimals(seq, cursor) <= 0) {
          result.skippedCursor++;
          continue;
        }
        if (compareCanonicalDecimals(seq, lastSeq) <= 0) {
          throw new Error(`SyncApply: ops out of order (seq ${op.seq} after ${lastSeq})`);
        }
        lastSeq = seq;

        if ('undecodable' in op) {
          setAside.push(this.quarantine(epoch, seq, null, op.undecodable, op.raw));
          result.quarantined++;
          continue;
        }

        // Own-device work_state and mutation ops are never caught up after a
        // restore; they stay skipped as echoes (see restore-catch-up.ts).
        const own = op.origin_device === this.deviceId;
        const nativeRowId = own && restoreFloors !== null && through && compareCanonicalDecimals(seq, through.headSeq) <= 0
          ? this.restoredNativeRowId(op, restoreFloors)
          : undefined;
        if (own && nativeRowId === undefined) {
          result.skippedOwn++;
          continue;
        }

        const attempt = this.applyInSavepoint(chromaJobs, () => {
          try {
            assertCanonicalDecimal(op.rev, { positive: true });
          } catch (error) {
            throw invalidOp(op, error instanceof Error ? error.message : String(error));
          }
          return op.kind === 'mutation'
            ? this.applyMutation(op, chromaJobs)
            : this.applyCanonicalRowOp(op, chromaJobs, nativeRowId);
        });
        if ('unapplicable' in attempt) {
          const error = attempt.unapplicable;
          // A violated constraint depends on other local rows, so retry it
          // later. Only head-ledger row ops: the ledger orders a late retry
          // (stale once a newer revision applied); mutations depend on log
          // order and are never replayed out of it. Later retries use replica
          // identity, so a failed native recovery stays a diagnostic.
          const retryable = !own && op.kind !== 'mutation' && Boolean(op.entity_id) && isConstraintViolation(error);
          const reason = error instanceof Error ? error.message : String(error);
          setAside.push(this.quarantine(epoch, seq, op, reason, op.body, retryable));
          result.quarantined++;
          continue;
        }
        if (attempt.outcome === 'applied') {
          result.applied++;
          changedKinds.add(op.kind);
          if (op.kind === 'work_state') {
            const list = op.deleted ? null : (JSON.parse(op.body) as Record<string, unknown>).list_name;
            if (!op.deleted && typeof list === 'string') changedLists.add(list);
            else unknownWorkStateList = true;
          }
          // A later row revision can replace content too. Only first-revision
          // inserts are known to be additive; cached old text must stop being
          // served as soon as a replacement commits.
          if (op.kind === 'mutation' || op.deleted === true || op.rev !== '1') removedOrRemapped = true;
        } else {
          result.skippedStale++;
        }
      }

      // A recovered row may replace a revision that was served while its
      // update was blocked. Stale recoveries have not changed stored content.
      if (this.retrySetAside(chromaJobs, recovered)) removedOrRemapped = true;

      // Cursor advance IN THE SAME TRANSACTION as the rows (crash-safe
      // exactly-once): a crash before COMMIT leaves both unmoved.
      if (compareCanonicalDecimals(lastSeq, cursor) > 0) {
        this.setState('cursor', lastSeq);
      }
      if (restore) {
        if (restoreFloors === null || !through || compareCanonicalDecimals(lastSeq, through.headSeq) >= 0) {
          this.db.run('DELETE FROM sync_state WHERE k = ?', [RESTORE_CATCH_UP_KEY]);
        } else if (!restore.through) {
          const persisted: RestoreCatchUp = { ...restore, through };
          this.db.run('UPDATE sync_state SET v = ? WHERE k = ?', [JSON.stringify(persisted), RESTORE_CATCH_UP_KEY]);
        }
      }
      result.cursor = lastSeq;
    });
    // IMMEDIATE: take the write lock before the first read. A deferred
    // transaction reads the cursor first, and SQLite never runs the busy
    // handler for a connection that holds a read snapshot and then asks for
    // the write lock: the first write failed at once with "database is
    // locked" whenever another connection (the shared-work-sync thread)
    // was writing, ignoring busy_timeout. A large first pull met that on
    // page after page and backed off for minutes each time (Phase 8 staging).
    tx.immediate();
    if (discardedMalformedCatchUp) {
      logger.warn('CLOUD_SYNC', 'Discarded malformed restore catch-up marker; own-device ops are skipped as echoes again', {
        key: RESTORE_CATCH_UP_KEY,
      });
    }

    // Pulled rows change what SessionStart shows. 'all': a mutation (remap,
    // set-title) can move rows between projects, so no single project names it.
    // 'removal' when a tombstone, mutation, later row revision or recovered
    // row applied: the cached block may show removed or replaced content,
    // so it must not be served until re-rendered.
    if (result.applied > 0 || recovered.length > 0) {
      this.onSearchDocumentsChanged?.();
      emitContextInvalidation('all', 'SyncApply.applyOps', removedOrRemapped ? 'removal' : 'additive', recovered.length ? undefined : {
        kinds: [...changedKinds], ...(!unknownWorkStateList ? { workStateLists: [...changedLists] } : {}),
      });
    }

    // Logged after commit so a batch that later rolls back (and is retried)
    // does not report ops it never set aside.
    for (const entry of setAside) {
      logger.warn('SYNC_APPLY', 'Set aside a pulled op that cannot apply on this device; sync continues past it (sync_pull_quarantine)', entry);
    }
    for (const entry of recovered) {
      logger.info('SYNC_APPLY', 'Applied a previously set-aside op on retry', entry);
    }

    // Chroma AFTER commit, fire-and-forget (ResponseProcessor.ts pattern):
    // a Chroma failure must never fail or re-order durable application.
    for (const job of chromaJobs) {
      job().then(() => {
        logger.debug('SYNC_APPLY', 'Applied row forwarded to Chroma');
      }).catch((error) => {
        logChromaWriteFailure('SYNC_APPLY', 'Chroma forward of applied row failed, continuing without vector search', {},
          error instanceof Error ? error : new Error(String(error)));
      });
    }

    return result;
  }

  /** Preserve hub order per row while unrelated rows can still forward concurrently. */
  private enqueueChromaWrite(key: string, write: () => Promise<void>): Promise<void> {
    const previous = this.chromaWrites.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(write);
    this.chromaWrites.set(key, next);
    const clear = () => { if (this.chromaWrites.get(key) === next) this.chromaWrites.delete(key); };
    void next.then(clear, clear);
    return next;
  }

  /**
   * Run one op in a savepoint. An op that can never apply here is rolled
   * back alone (its writes and queued Chroma jobs) and returned as
   * `unapplicable`; any other error fails the batch.
   */
  private applyInSavepoint(
    chromaJobs: ChromaJob[],
    applyOp: () => 'applied' | 'stale',
  ): { outcome: 'applied' | 'stale' } | { unapplicable: unknown } {
    const chromaJobCount = chromaJobs.length;
    this.db.run('SAVEPOINT sync_apply_op');
    try {
      const outcome = applyOp();
      this.db.run('RELEASE sync_apply_op');
      return { outcome };
    } catch (error) {
      try {
        this.db.run('ROLLBACK TO sync_apply_op');
        this.db.run('RELEASE sync_apply_op');
      } catch {
        // SQLite already rolled the whole transaction back (I/O, full
        // disk): fail the batch on the original cause.
        throw error;
      }
      chromaJobs.length = chromaJobCount;
      if (!isUnapplicableOp(error)) throw error;
      return { unapplicable: error };
    }
  }

  /**
   * Retry set-aside row ops whose failure depended on other local rows (a
   * violated constraint — e.g. a rev-2 update whose content hash another row
   * held until it was deleted). Runs at the end of every batch; the head
   * ledger makes a late retry safe (stale once a newer revision applied). A
   * retry that still fails stays set aside and never fails the batch.
   */
  private retrySetAside(chromaJobs: ChromaJob[], recovered: Array<Record<string, unknown>>): boolean {
    let applied = false;
    // Keep only identities while waiting for each retry. Constraint failures
    // can accumulate across many pull pages, so loading every raw_body here
    // makes each new page retain the entire historical backlog in memory.
    const rowIds = this.db.query(
      'SELECT id FROM sync_pull_quarantine WHERE retryable = 1 ORDER BY id'
    ).all() as Array<{ id: number }>;
    if (rowIds.length === 0) return false;
    const readRow = this.db.prepare(`
      SELECT id, epoch, seq, kind, entity_id, origin_device_id, origin_local_id,
             entity_rev, operation_sha256, raw_body, reason
      FROM sync_pull_quarantine WHERE id = ? AND retryable = 1
    `);
    type RetryableRow = {
      id: number; epoch: string; seq: string; kind: SyncOp['kind']; entity_id: string; origin_device_id: string;
      origin_local_id: string; entity_rev: string; operation_sha256: string; raw_body: string; reason: string;
    };
    try {
      for (const { id } of rowIds) {
        const row = readRow.get(id) as RetryableRow | undefined;
        if (!row) continue;
        const safe = redactSyncDiagnostic(row);
        if (JSON.stringify(safe) !== JSON.stringify(row)) {
          const replaySafe = safe.epoch === row.epoch && safe.seq === row.seq && safe.kind === row.kind
            && safe.entity_id === row.entity_id && safe.origin_device_id === row.origin_device_id
            && safe.origin_local_id === row.origin_local_id && safe.entity_rev === row.entity_rev
            && safe.operation_sha256 === row.operation_sha256 && safe.raw_body === row.raw_body;
          this.db.prepare(`UPDATE sync_pull_quarantine SET epoch=?, seq=?, kind=?, entity_id=?,
            origin_device_id=?, origin_local_id=?, entity_rev=?, operation_sha256=?, raw_body=?, reason=?, retryable=? WHERE id=?`)
            .run(safe.epoch, safe.seq, safe.kind, safe.entity_id, safe.origin_device_id, safe.origin_local_id,
              safe.entity_rev, safe.operation_sha256, safe.raw_body, safe.reason, Number(replaySafe), row.id);
          if (!replaySafe) continue;
        }
        const op: SyncOp = {
          seq: row.seq,
          kind: row.kind,
          origin_device: row.origin_device_id,
          origin_id: row.origin_local_id,
          rev: row.entity_rev,
          body: row.raw_body,
          server_ts: 0, // read only by mutations, which are never retried
          entity_id: row.entity_id,
          entity_rev: row.entity_rev,
          operation_sha256: row.operation_sha256,
          deleted: false, // a tombstone cannot violate a constraint
        };
        let attempt: ReturnType<SyncApply['applyInSavepoint']>;
        try {
          attempt = this.applyInSavepoint(chromaJobs, () => this.applyCanonicalRowOp(op, chromaJobs));
        } catch (error) {
          if (!this.db.inTransaction) throw error; // the batch itself is gone
          continue; // transient: the next batch retries it again
        }
        if ('unapplicable' in attempt) continue;
        this.db.prepare('DELETE FROM sync_pull_quarantine WHERE id = ?').run(row.id);
        if (attempt.outcome === 'applied') applied = true;
        recovered.push(redactSyncDiagnostic({ seq: row.seq, entityId: row.entity_id, outcome: attempt.outcome }));
      }
    } finally {
      readRow.finalize();
    }
    return applied;
  }

  /**
   * Builds from before work_state was a content kind could not decode a pulled
   * work_state op, so they set it aside as undecodable (kind NULL, the raw hub
   * change kept), and retrySetAside never retries those. Once per database,
   * decode them again with this build's decoder and apply the work_state ones
   * the normal way. The sync_state marker commits with them; an op that still
   * cannot apply stays set aside under its new reason. Returns the ops applied.
   */
  replaySetAsideWorkState(decode: (changes: unknown[]) => Array<SyncOp | UndecodableOp>): number {
    if (this.db.prepare('SELECT 1 FROM sync_state WHERE k = ?').get(WORK_STATE_REPLAY_MARKER) !== null) return 0;
    const chromaJobs: ChromaJob[] = []; // work_state has no Chroma copy
    let applied = 0;
    const tx = this.db.transaction(() => {
      const rows = this.db.prepare(
        'SELECT id, epoch, seq, entity_id, origin_device_id, origin_local_id, entity_rev, operation_sha256, reason, raw_body FROM sync_pull_quarantine WHERE kind IS NULL ORDER BY id'
      ).all() as Array<{ id: number; epoch: string; seq: string; entity_id: string | null; origin_device_id: string | null;
        origin_local_id: string | null; entity_rev: string | null; operation_sha256: string | null; reason: string; raw_body: string }>;
      for (const row of rows) {
        const safe = redactSyncDiagnostic(row);
        const replaySafe = safe.epoch === row.epoch && safe.seq === row.seq
          && safe.entity_id === row.entity_id && safe.origin_device_id === row.origin_device_id
          && safe.origin_local_id === row.origin_local_id && safe.entity_rev === row.entity_rev
          && safe.operation_sha256 === row.operation_sha256 && safe.raw_body === row.raw_body;
        if (JSON.stringify(safe) !== JSON.stringify(row)) this.db.prepare(`UPDATE sync_pull_quarantine
          SET epoch=?, seq=?, entity_id=?, origin_device_id=?, origin_local_id=?, entity_rev=?, operation_sha256=?, reason=?, raw_body=?, retryable=0 WHERE id=?`)
          .run(safe.epoch, safe.seq, safe.entity_id, safe.origin_device_id, safe.origin_local_id,
            safe.entity_rev, safe.operation_sha256, safe.reason, safe.raw_body, row.id);
        // A sanitized wrapper is diagnostic evidence, not an operation with
        // the same authenticated bytes. Never decode its original raw form.
        if (!replaySafe) continue;
        let op: SyncOp | UndecodableOp | undefined;
        try { [op] = decode([JSON.parse(safe.raw_body)]); }
        catch { continue; } // A redacted/invalid diagnostic is never a replay source.
        if (!op || 'undecodable' in op || op.kind !== 'work_state') continue;
        if (op.origin_device !== this.deviceId) {
          const attempt = this.applyInSavepoint(chromaJobs, () => this.applyCanonicalRowOp(op, chromaJobs));
          if ('unapplicable' in attempt) {
            const reason = attempt.unapplicable instanceof Error ? attempt.unapplicable.message : String(attempt.unapplicable);
            const diagnostic = redactSyncDiagnostic({ kind: op.kind, entityId: op.entity_id ?? null,
              originDevice: op.origin_device, originId: op.origin_id, entityRev: op.entity_rev ?? op.rev,
              operationHash: op.operation_sha256 ?? null, reason });
            this.db.prepare(`
              UPDATE sync_pull_quarantine
              SET kind = ?, entity_id = ?, origin_device_id = ?, origin_local_id = ?,
                  entity_rev = ?, operation_sha256 = ?, reason = ?
              WHERE id = ?
            `).run(diagnostic.kind, diagnostic.entityId, diagnostic.originDevice, diagnostic.originId,
              diagnostic.entityRev, diagnostic.operationHash, diagnostic.reason, row.id);
            continue;
          }
          if (attempt.outcome === 'applied') applied++;
        }
        this.db.prepare('DELETE FROM sync_pull_quarantine WHERE id = ?').run(row.id);
      }
      this.db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING')
        .run(WORK_STATE_REPLAY_MARKER, String(this.now()));
    });
    tx();
    if (applied > 0) {
      emitContextInvalidation('all', 'SyncApply.replaySetAsideWorkState', 'additive');
      logger.info('SYNC_APPLY', 'Applied work_state ops an older build had set aside', { applied });
    }
    return applied;
  }

  /**
   * Record an op that can never apply here, inside the batch transaction so
   * the record commits with the cursor advance past it. Returns the log
   * entry; applyOps logs it after commit.
   */
  private quarantine(
    epoch: string,
    seq: string,
    op: SyncOp | null,
    reason: string,
    rawBody: string,
    retryable = false,
  ): Record<string, unknown> {
    const diagnostic = redactSyncDiagnostic({
      epoch, seq, kind: op?.kind ?? null, entityId: op?.entity_id ?? null,
      originDevice: op?.origin_device ?? null, originId: op?.origin_id ?? null,
      entityRev: op?.entity_rev ?? op?.rev ?? null, operationHash: op?.operation_sha256 ?? null,
      reason, rawBody,
    });
    // A transformed body or identity is diagnostic evidence, not a replayable
    // operation. Keep safe hashes/sequence facts but never fabricate a retry.
    retryable = retryable && diagnostic.rawBody === rawBody
      && diagnostic.epoch === epoch && diagnostic.seq === seq && diagnostic.kind === (op?.kind ?? null)
      && diagnostic.entityId === (op?.entity_id ?? null)
      && diagnostic.originDevice === (op?.origin_device ?? null)
      && diagnostic.originId === (op?.origin_id ?? null)
      && diagnostic.entityRev === (op?.entity_rev ?? op?.rev ?? null)
      && diagnostic.operationHash === (op?.operation_sha256 ?? null);
    this.db.prepare(`
      INSERT OR IGNORE INTO sync_pull_quarantine
        (epoch, seq, kind, entity_id, origin_device_id, origin_local_id,
         entity_rev, operation_sha256, reason, raw_body, retryable, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      diagnostic.epoch, diagnostic.seq, diagnostic.kind, diagnostic.entityId, diagnostic.originDevice,
      diagnostic.originId, diagnostic.entityRev, diagnostic.operationHash,
      diagnostic.reason, diagnostic.rawBody, retryable ? 1 : 0, this.now(),
    );
    return {
      seq: diagnostic.seq,
      kind: diagnostic.kind,
      entityId: diagnostic.entityId,
      origin: op ? `${diagnostic.originDevice}/${diagnostic.originId}` : null,
      reason: diagnostic.reason,
      retryable,
    };
  }

  // -------------------------------------------------------------------------
  // Row ops
  // -------------------------------------------------------------------------

  private parseBody(op: SyncOp): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(op.body);
    } catch {
      throw invalidOp(op, 'body is not parseable JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw invalidOp(op, 'body must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  }

  private findByOrigin(table: string, originDevice: string, originId: string): RowIdRev | undefined {
    return this.db.prepare(
      `SELECT id, CAST(sync_rev AS TEXT) AS sync_rev
       FROM ${table} WHERE origin_device_id = ? AND origin_local_id = ?`
    ).get(originDevice, originId) as RowIdRev | undefined;
  }

  private findNativeRow(table: string, id: number): RowIdRev | undefined {
    return this.db.query(`
      SELECT id, CAST(sync_rev AS TEXT) AS sync_rev FROM ${table} WHERE id = ? AND origin_device_id IS NULL
    `).get(id) as RowIdRev | undefined;
  }

  /**
   * The local row ID an own-device op restores after a snapshot swap, or
   * undefined when the op is an ordinary echo. Above the snapshot's ID floor,
   * the row was created after the snapshot, so any revision applies. At or
   * below it, the snapshot already holds the row: only a later revision or a
   * tombstone of a row it still has applies, so a row deleted before the
   * snapshot is never resurrected by its first revision.
   */
  private restoredNativeRowId(op: SyncOp, floors: RestoreCatchUp['idFloors']): number | undefined {
    if (!isRestoreCatchUpKind(op.kind) || !op.entity_id || !op.entity_rev || !op.operation_sha256) return;
    const table = RESTORE_CATCH_UP_TABLES[op.kind];
    const id = Number(op.origin_id);
    if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== op.origin_id) return;
    if (compareCanonicalDecimals(op.origin_id, floors[op.kind]) <= 0) {
      if (op.deleted !== true && op.rev === '1') return;
      if (!this.findNativeRow(table, id)) return;
    }

    // Respect local edits and deletes made while catch-up is running. A row
    // at this ID is ours to update only when its last revision is acknowledged.
    const occupied = this.db.query(`
      SELECT 1 FROM ${table} o WHERE o.id = ? AND (
        o.origin_device_id IS NOT NULL OR COALESCE(o.synced_at, 0) <= 0 OR NOT EXISTS (
          SELECT 1 FROM sync_entity_heads h
          WHERE h.entity_id = ? AND h.deleted = 0 AND h.entity_rev = CAST(o.sync_rev AS TEXT)
        )
      )
      UNION ALL SELECT 1 FROM sync_content_outbox WHERE entity_id = ?
      UNION ALL SELECT 1 FROM sync_dead_letter WHERE lane = 'content' AND queue_key = ?
      LIMIT 1
    `).get(id, op.entity_id, op.entity_id, op.entity_id);
    if (occupied || this.findByOrigin(table, op.origin_device, op.origin_id)) return;
    return id;
  }

  /**
   * Canonical-v2 head ledger. It survives local row deletion and epoch replay,
   * so a stale live op cannot resurrect a tombstoned entity.
   */
  private applyCanonicalRowOp(op: SyncOp, chromaJobs: ChromaJob[], nativeRowId?: number): 'applied' | 'stale' {
    if (!op.entity_id || !op.entity_rev || !op.operation_sha256) {
      return this.applyRowOp(op, chromaJobs); // internal legacy fixtures only
    }
    const head = this.db.prepare(`
      SELECT entity_rev, operation_sha256
      FROM sync_entity_heads WHERE entity_id = ?
    `).get(op.entity_id) as { entity_rev: string; operation_sha256: string } | undefined;
    if (head) {
      const order = compareCanonicalDecimals(op.entity_rev, head.entity_rev);
      if (order < 0) return 'stale';
      if (order === 0) {
        if (op.operation_sha256 !== head.operation_sha256) {
          // Two different bodies claim one (entity, rev): a device reused a
          // local id (restored or cloned database) or a rebuilt hub kept the
          // other copy. The first accepted copy stays, matching the cloud
          // projector's cross-epoch rule; applyOps sets this op aside.
          throw invalidOp(op, `same entity revision has a different canonical operation hash (kept local ${head.operation_sha256}, hub sent ${op.operation_sha256})`);
        }
        if (op.kind === 'work_state' && !op.deleted) {
          const row = this.parseBody(op);
          try {
            if (typeof row.list_name === 'string' && repairReplayedReviewCard(this.db, this.deviceId, {
              project: typeof row.project === 'string' ? row.project : undefined, list_name: row.list_name, fields: String(row.fields),
              origin_device_id: op.origin_device, origin_local_id: op.origin_id, sync_rev: op.rev,
            })) return 'applied';
          } catch (error) {
            if (error instanceof TypeError || error instanceof SyntaxError) throw invalidOp(op, error.message);
            throw error;
          }
        }
        return 'stale';
      }
    }

    let outcome: 'applied' | 'stale';
    if (op.deleted === true) {
      const table = op.kind === 'observation'
        ? 'observations'
        : op.kind === 'summary'
          ? 'session_summaries'
          : op.kind === 'work_state'
            ? 'work_state_entries'
            : 'user_prompts';
      // Capture the local row ID before deletion so only its fragments are removed.
      const existing = nativeRowId !== undefined
        ? this.findNativeRow(table, nativeRowId)
        : op.kind === 'work_state' ? undefined : this.findByOrigin(table, op.origin_device, op.origin_id);
      if (nativeRowId !== undefined) {
        this.db.prepare(`DELETE FROM ${table} WHERE id = ? AND origin_device_id IS NULL`).run(nativeRowId);
      } else {
        this.db.prepare(
          `DELETE FROM ${table} WHERE origin_device_id = ? AND origin_local_id = ?`
        ).run(op.origin_device, op.origin_id);
      }
      const chroma = this.chromaSync;
      if (existing && chroma?.deleteRowDocuments) {
        const kind = op.kind as IndexedRowKind;
        const row = { kind, id: existing.id };
        const deleter = { deleteRowDocuments: chroma.deleteRowDocuments.bind(chroma) };
        // The normal post-commit dispatch discards this work on rollback.
        // Follow earlier writes of the same row, then join the cleanup lane
        // shared with local deletes; neither path can resurrect fragments.
        chromaJobs.push(() => this.enqueueChromaWrite(`${kind}:${existing.id}`,
          () => scheduleChromaRowCleanup(deleter, [row])));
      }
      outcome = 'applied';
    } else {
      outcome = this.applyRowOp(op, chromaJobs, nativeRowId);
    }

    this.db.prepare(`
      INSERT INTO sync_entity_heads
        (entity_id, kind, origin_device_id, origin_local_id, entity_rev,
         operation_sha256, deleted, updated_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_id) DO UPDATE SET
        entity_rev=excluded.entity_rev,
        operation_sha256=excluded.operation_sha256,
        deleted=excluded.deleted,
        updated_at_epoch=excluded.updated_at_epoch
    `).run(
      op.entity_id, op.kind, op.origin_device, op.origin_id, op.entity_rev,
      op.operation_sha256, op.deleted === true ? 1 : 0, this.now(),
    );
    return outcome;
  }

  private applyRowOp(op: SyncOp, chromaJobs: ChromaJob[], nativeRowId?: number): 'applied' | 'stale' {
    const body = this.parseBody(op);
    if (op.kind !== 'work_state' && this.isDeletedSessionIdentity(
      fieldString(op, body, 'memory_session_id'),
      fieldString(op, body, 'content_session_id'),
      fieldString(op, body, 'platform_source'),
      fieldNumber(op, body, 'created_at_epoch'),
    )) return 'stale';
    switch (op.kind) {
      case 'observation':
        return this.applyObservation(op, body, chromaJobs, nativeRowId);
      case 'summary':
        return this.applySummary(op, body, chromaJobs, nativeRowId);
      case 'prompt':
        return this.applyPrompt(op, body, chromaJobs, nativeRowId);
      case 'work_state':
        return this.applyWorkState(op, body);
      default:
        throw invalidOp(op, `unknown row kind`);
    }
  }

  private isDeletedSessionIdentity(
    memorySessionId: string | null,
    contentSessionId: string | null,
    platformSource: string | null,
    createdAtEpoch: number | null = null,
  ): boolean {
    if (memorySessionId && this.db.prepare(`
      SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?
    `).get(memorySessionId)) return true;
    if (contentSessionId) {
      const deleted = this.db.prepare(`
        SELECT deleted_at_epoch_ms FROM deleted_content_sessions
        WHERE platform_source = ? AND content_session_id = ?
      `).get(normalizePlatformSource(platformSource ?? undefined), contentSessionId) as { deleted_at_epoch_ms: number } | null;
      // v74 permits new work in the same conversation, while an old memory
      // identity above remains permanently deleted. Hub arrival time is not
      // evidence that the source row was created after the deletion.
      if (deleted && (createdAtEpoch === null || createdAtEpoch <= deleted.deleted_at_epoch_ms)) return true;
    }
    return false;
  }

  /**
   * work_state rows (sqlite/work-state.ts) are an append-only log the agent
   * keeps: a pulled row is inserted once under its origin identity and only a
   * higher revision rewrites it. The table has no session FK and no Chroma
   * copy, so nothing else is created for it.
   */
  private applyWorkState(op: SyncOp, body: Record<string, unknown>): 'applied' | 'stale' {
    let shared: ReturnType<typeof redactSharedInboundRow> = null;
    if (typeof body.list_name === 'string' && isSharedWorkList(body.list_name)) {
      try { shared = redactSharedInboundRow({ project: typeof body.project === 'string' ? body.project : undefined, list_name: body.list_name, fields: String(body.fields), origin_device_id: op.origin_device }, this.deviceId); }
      catch (error) { throw invalidOp(op, error instanceof Error ? error.message : 'invalid shared record'); }
    }
    body = shared ? { ...body, fields: shared.fields } : redactInboundFields(body, [], WORK_STATE_JSON_FIELDS);
    const project = fieldString(op, body, 'project');
    const listName = fieldString(op, body, 'list_name');
    const fields = fieldString(op, body, 'fields');
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch');
    if (!project || !listName || fields === null || createdAtEpoch === null) {
      throw invalidOp(op, 'work_state body requires project, list_name, fields, created_at_epoch');
    }
    let parsedFields: unknown;
    try {
      parsedFields = JSON.parse(fields);
    } catch {
      throw invalidOp(op, 'work_state fields is not parseable JSON');
    }
    if (parsedFields === null || typeof parsedFields !== 'object' || Array.isArray(parsedFields)) {
      throw invalidOp(op, 'work_state fields must be a JSON object');
    }
    const createdAt = fieldString(op, body, 'created_at') ?? new Date(createdAtEpoch).toISOString();

    const existing = this.findByOrigin('work_state_entries', op.origin_device, op.origin_id);
    if (existing) {
      if (compareCanonicalDecimals(op.rev, existing.sync_rev) <= 0) return 'stale';
      this.db.prepare(`
        UPDATE work_state_entries SET
          project = ?, list_name = ?, fields = ?, created_at = ?, created_at_epoch = ?,
          sync_rev = ?, synced_at = ?
        WHERE id = ?
      `).run(project, listName, fields, createdAt, createdAtEpoch, op.rev, this.now(), existing.id);
      if (shared) saveSharedRedactionReceipt(this.db, { id: existing.id, origin_device_id: op.origin_device, origin_local_id: op.origin_id, sync_rev: op.rev }, shared.receipt);
      return 'applied';
    }
    // synced_at pre-stamped: the push drain's WHERE synced_at IS NULL never selects it.
    const inserted = this.db.prepare(`
      INSERT INTO work_state_entries
        (project, list_name, fields, created_at, created_at_epoch,
         synced_at, origin_device_id, origin_local_id, sync_rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(project, listName, fields, createdAt, createdAtEpoch, this.now(), op.origin_device, op.origin_id, op.rev);
    if (shared) saveSharedRedactionReceipt(this.db, { id: String(inserted.lastInsertRowid), origin_device_id: op.origin_device, origin_local_id: op.origin_id, sync_rev: op.rev }, shared.receipt);
    return 'applied';
  }

  // ------------------------------------------------------------------------
  // Title parking (see SET_TITLE CONVERGENCE in the module header)
  // ------------------------------------------------------------------------

  private static parkedTitleMemKey(memorySessionId: string): string {
    return `parked_title:mem:${memorySessionId}`;
  }

  private static parkedTitleContentKey(platform: string, contentSessionId: string): string {
    return `parked_title:content:${platform}:${contentSessionId}`;
  }

  private parkTitle(key: string, title: string): void {
    // Last parked title for an identity wins (log order — a later set_title
    // in the same replay overwrites the earlier one).
    this.db.prepare(`
      INSERT INTO sync_state (k, v) VALUES (?, ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v
    `).run(key, title);
  }

  /**
   * Apply a parked title to a session, if one is parked under `key`.
   * NULL-guarded like createSDKSession (SessionStore.ts:1922-1927): a title
   * that already landed (or a native title) is never overwritten by a
   * deferred claim. The parking entry is consumed either way.
   */
  private claimParkedTitle(sessionId: number, key: string): void {
    const parked = this.db.prepare('SELECT v FROM sync_state WHERE k = ?').get(key) as { v: string } | undefined;
    if (!parked) return;
    this.db.prepare(
      'UPDATE sdk_sessions SET custom_title = ? WHERE id = ? AND custom_title IS NULL'
    ).run(parked.v, sessionId);
    this.db.prepare('DELETE FROM sync_state WHERE k = ?').run(key);
  }

  /**
   * Insert a stub sdk_sessions row for a remote session, or adopt the local
   * row that already holds its (platform_source, content_session_id) identity
   * (migration v33) instead of failing the batch. An adopted row without a
   * memory id takes this one, so a prompt's content-keyed session and the
   * memory id that arrives later end up in one row. Returns the row id.
   */
  private upsertStubSession(
    contentSessionId: string,
    memorySessionId: string | null,
    project: string,
    platform: string,
    createdAtEpoch: number
  ): number {
    const row = this.db.prepare(`
      INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, NULL, ?, ?, 'completed')
      ON CONFLICT(platform_source, content_session_id)
        DO UPDATE SET memory_session_id = CASE
          WHEN sdk_sessions.memory_session_id IS NULL AND ${SyncApply.SYNC_STUB_PREDICATE}
            THEN excluded.memory_session_id
          ELSE sdk_sessions.memory_session_id
        END
      RETURNING id
    `).all(
      contentSessionId, memorySessionId, project, platform, new Date(createdAtEpoch).toISOString(), createdAtEpoch
    )[0] as { id: number };
    return row.id;
  }

  /**
   * True for an sdk_sessions row this module created (a sync stub), false for
   * a session native to this device. Stubs are inserted with user_prompt NULL
   * and only ever hold replica prompts; createSDKSession always stores the
   * prompt, and a live local session owns native prompts or queued messages.
   * A native session is never folded away or handed a remote memory id: the
   * same content session can run here too (resume on a second machine), and
   * its own memory agent registers its own id.
   */
  private static readonly SYNC_STUB_PREDICATE = `(
    sdk_sessions.user_prompt IS NULL
    AND NOT EXISTS (SELECT 1 FROM user_prompts up WHERE up.session_db_id = sdk_sessions.id AND up.origin_device_id IS NULL)
    AND NOT EXISTS (SELECT 1 FROM pending_messages pm WHERE pm.session_db_id = sdk_sessions.id)
  )`;

  /**
   * Fold a content-keyed session (no memory id) into the memory session
   * `targetId` once an op links the two ids. A prompt that arrived before
   * its memory id got the content-keyed row (resolvePromptSession), and an
   * observation that overtook the repair op got the memory-keyed one, with
   * the memory id as its synthetic content id and the default platform. The
   * merge moves the rows that point at the content-keyed session, keeps its
   * title when the target has none, and gives the target the real content
   * id and platform.
   */
  private mergeContentSession(targetId: number, platform: string, contentSessionId: string): void {
    const other = this.db.prepare(`
      SELECT id, custom_title FROM sdk_sessions
      WHERE platform_source = ? AND content_session_id = ? AND memory_session_id IS NULL AND id != ?
        AND ${SyncApply.SYNC_STUB_PREDICATE}
    `).get(platform, contentSessionId, targetId) as { id: number; custom_title: string | null } | undefined;
    if (other) {
      // Every column that references sdk_sessions(id): the declared foreign keys,
      // read from the schema so a new referencing table moves instead of
      // cascading away, plus tool_uses.session_db_id, which has none on purpose.
      const refs = this.db.prepare(`
        SELECT m.name AS tbl, f."from" AS col FROM sqlite_master m
        JOIN pragma_foreign_key_list(m.name) f
        WHERE m.type = 'table' AND f."table" = 'sdk_sessions' AND f."to" = 'id'
      `).all() as Array<{ tbl: string; col: string }>;
      for (const { tbl, col } of [...refs, { tbl: 'tool_uses', col: 'session_db_id' }]) {
        this.db.prepare(`UPDATE "${tbl}" SET "${col}" = ? WHERE "${col}" = ?`).run(targetId, other.id);
      }
      // Delete first: the target cannot take the content id while the other row
      // still holds it under the (platform_source, content_session_id) index.
      this.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(other.id);
      this.db.prepare('UPDATE sdk_sessions SET custom_title = COALESCE(custom_title, ?) WHERE id = ?')
        .run(other.custom_title, targetId);
    }
    // Learning the association does not require a second stub. Keep a native
    // content identity in place while correcting this replica's platform.
    // A deleted content identity also stays out: block_deleted_sdk_session_rekey
    // refuses to re-key any row into it, even for work created after the
    // deletion cutoff, so the stub keeps its synthetic id and only adopts the
    // platform (its synthetic id is not the deleted one, so the trigger allows it).
    this.db.prepare(`
      UPDATE sdk_sessions SET
        platform_source = ?,
        content_session_id = CASE WHEN NOT EXISTS (
          SELECT 1 FROM sdk_sessions owner WHERE owner.platform_source = ?
            AND owner.content_session_id = ? AND owner.id != ?
        ) AND NOT EXISTS (
          SELECT 1 FROM deleted_content_sessions d
          WHERE d.platform_source = ? AND d.content_session_id = ?
        ) THEN ? ELSE content_session_id END
      WHERE id = ? AND content_session_id = memory_session_id
        AND ${SyncApply.SYNC_STUB_PREDICATE}
    `).run(platform, platform, contentSessionId, targetId, platform, contentSessionId, contentSessionId, targetId);
  }

  /**
   * Ensure a local sdk_sessions row exists for a remote memory_session_id;
   * returns its local id. Creates a minimal stub when unknown (see module
   * header — FK is enforced and sessions do not sync). Every path through
   * here also claims any parked title for the identities it learns.
   */
  private ensureSessionForMemoryId(
    memorySessionId: string,
    project: string,
    createdAtEpoch: number,
    contentSessionId?: string | null,
    platformSource?: string | null,
    association?: { op: SyncOp; chromaJobs: ChromaJob[] },
  ): number {
    const platform = normalizePlatformSource(platformSource ?? undefined);
    const existing = this.db.prepare(
      'SELECT id, platform_source FROM sdk_sessions WHERE memory_session_id = ?'
    ).get(memorySessionId) as { id: number; platform_source: string } | undefined;
    if (existing) {
      // An op carrying the content↔memory association can satisfy a title
      // parked under the content key: obs-created stubs have a synthetic
      // content id, so the association first shows up here (via a prompt row
      // op or a set_prompt_session repair), not at stub creation.
      if (contentSessionId) {
        this.mergeContentSession(existing.id, platform, contentSessionId);
        if (association && this.chromaSync && this.sessionPlatformSource(memorySessionId) !== existing.platform_source) {
          const chroma = this.chromaSync;
          const rows = this.db.query(`
            SELECT 'observations' AS tbl, id FROM observations WHERE memory_session_id = ?1
            UNION ALL SELECT 'session_summaries', id FROM session_summaries WHERE memory_session_id = ?1
            UNION ALL SELECT 'user_prompts', id FROM user_prompts WHERE session_db_id = ?2
          `).all(memorySessionId, existing.id) as Array<{ tbl: 'observations' | 'session_summaries' | 'user_prompts'; id: number }>;
          association.chromaJobs.push(() => this.refreshRemappedVectors(chroma, association.op, rows.map(row => ({ table: row.tbl, id: row.id }))));
        }
        this.claimParkedTitle(existing.id, SyncApply.parkedTitleContentKey(platform, contentSessionId));
      }
      return existing.id;
    }

    const sessionId = this.upsertStubSession(
      contentSessionId ?? memorySessionId, memorySessionId, project, platform, createdAtEpoch
    );
    logger.debug('SYNC_APPLY', 'Linked remote memory session to a local sdk_session', {
      memorySessionId,
      project,
    });

    this.claimParkedTitle(sessionId, SyncApply.parkedTitleMemKey(memorySessionId));
    if (contentSessionId) {
      this.claimParkedTitle(sessionId, SyncApply.parkedTitleContentKey(platform, contentSessionId));
    }
    return sessionId;
  }

  private applyObservation(op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[], nativeId?: number): 'applied' | 'stale' {
    body = redactInboundFields(body, OBSERVATION_TEXT_FIELDS, OBSERVATION_JSON_FIELDS);
    const memorySessionId = fieldString(op, body, 'memory_session_id');
    const project = fieldString(op, body, 'project');
    const type = fieldString(op, body, 'type');
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch');
    if (!memorySessionId || !project || !type || createdAtEpoch === null) {
      throw invalidOp(op, 'observation body requires memory_session_id, project, type, created_at_epoch');
    }
    const createdAt = fieldString(op, body, 'created_at') ?? new Date(createdAtEpoch).toISOString();

    const existing = nativeId === undefined
      ? this.findByOrigin('observations', op.origin_device, op.origin_id)
      : this.findNativeRow('observations', nativeId);
    if (existing) {
      if (compareCanonicalDecimals(op.rev, existing.sync_rev) <= 0) return 'stale';
      this.ensureSessionForMemoryId(memorySessionId, project, createdAtEpoch); // FK holds even if the body re-homed the row
      this.db.prepare(`
        UPDATE observations SET
          memory_session_id = ?, project = ?, text = ?, type = ?, title = ?, subtitle = ?,
          facts = ?, narrative = ?, concepts = ?, files_read = ?, files_modified = ?,
          prompt_number = ?, discovery_tokens = ?, content_hash = ?, generated_by_model = ?,
          agent_type = ?, agent_id = ?, metadata = ?, merged_into_project = ?,
          created_at = ?, created_at_epoch = ?, sync_rev = ?, synced_at = ?
        WHERE id = ?
      `).run(
        memorySessionId, project, fieldString(op, body, 'text'), type, fieldString(op, body, 'title'), fieldString(op, body, 'subtitle'),
        fieldString(op, body, 'facts'), fieldString(op, body, 'narrative'), fieldString(op, body, 'concepts'), fieldString(op, body, 'files_read'), fieldString(op, body, 'files_modified'),
        fieldNumber(op, body, 'prompt_number'), fieldNumber(op, body, 'discovery_tokens') ?? 0, fieldString(op, body, 'content_hash'), fieldString(op, body, 'generated_by_model'),
        fieldString(op, body, 'agent_type'), fieldString(op, body, 'agent_id'), fieldString(op, body, 'metadata'), fieldString(op, body, 'merged_into_project'),
        createdAt, createdAtEpoch, op.rev, this.now(),
        existing.id
      );
      // A revision replaces the row's file columns, so its index rows are
      // replaced too — otherwise the previous revision's paths stay
      // searchable and the new ones never resolve. Inside the batch tx.
      replaceObservationFileIndex(this.db, existing.id, fieldString(op, body, 'files_read'), fieldString(op, body, 'files_modified'));
      syncReplicaMediaLinks(this.db, existing.id, fieldString(op, body, 'metadata'), this.now());
      this.forwardObservation(existing.id, op, body, chromaJobs, true);
      return 'applied';
    }

    this.ensureSessionForMemoryId(memorySessionId, project, createdAtEpoch);
    // synced_at is pre-stamped (NEVER NULL on an applied row) — the push
    // drain's WHERE synced_at IS NULL structurally cannot re-push this row.
    // ON CONFLICT on the content-hash identity (migration v29): identical
    // content already present under another identity is a skip, not a crash.
    const inserted = this.db.prepare(`
      INSERT INTO observations
        (id, memory_session_id, project, text, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, content_hash, generated_by_model,
         agent_type, agent_id, metadata, merged_into_project, created_at, created_at_epoch,
         synced_at, origin_device_id, origin_local_id, sync_rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(memory_session_id, content_hash) DO NOTHING
      RETURNING id
    `).all(
      nativeId ?? null, memorySessionId, project, fieldString(op, body, 'text'), type, fieldString(op, body, 'title'), fieldString(op, body, 'subtitle'),
      fieldString(op, body, 'facts'), fieldString(op, body, 'narrative'), fieldString(op, body, 'concepts'), fieldString(op, body, 'files_read'), fieldString(op, body, 'files_modified'),
      fieldNumber(op, body, 'prompt_number'), fieldNumber(op, body, 'discovery_tokens') ?? 0, fieldString(op, body, 'content_hash'), fieldString(op, body, 'generated_by_model'),
      fieldString(op, body, 'agent_type'), fieldString(op, body, 'agent_id'), fieldString(op, body, 'metadata'), fieldString(op, body, 'merged_into_project'),
      createdAt, createdAtEpoch,
      this.now(), nativeId === undefined ? op.origin_device : null, nativeId === undefined ? op.origin_id : null, op.rev
    )[0] as { id: number } | null;

    if (!inserted) {
      logger.debug('SYNC_APPLY', 'Remote observation content already present locally (content-hash dupe); skipped', {
        originDevice: op.origin_device,
        originId: op.origin_id,
      });
      return 'stale';
    }
    syncReplicaMediaLinks(this.db, inserted.id, fieldString(op, body, 'metadata'), this.now());

    // Pulled observations bypass storeObservations, so their paths are
    // indexed here; inside the batch tx, atomic with the row itself.
    replaceObservationFileIndex(this.db, inserted.id, fieldString(op, body, 'files_read'), fieldString(op, body, 'files_modified'));
    // A restored native ID can already have fragments from before the swap.
    this.forwardObservation(inserted.id, op, body, chromaJobs, nativeId !== undefined);
    return 'applied';
  }

  /**
   * The platform backfill attributes to rows of this memory session: it
   * joins sdk_sessions on memory_session_id and defaults to claude. Forwards
   * use the same value so a revision keeps the row's platform scope.
   */
  private sessionPlatformSource(memorySessionId: string): string | undefined {
    const session = this.db.prepare(
      'SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ?'
    ).get(memorySessionId) as { platform_source: string | null } | undefined;
    return session?.platform_source ?? undefined;
  }

  // Forwards hand Chroma the committed row's stored values, parsed as backfill
  // parses them. A revision deletes every fragment the new documents lack, so
  // any difference from backfill's documents would delete indexed content.
  // The synchronous loader runs inside ChromaSync's row writer: an op can
  // wait in either queue while a newer revision, remap or deletion commits.
  private forwardObservation(id: number, op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[], replaceExisting = false): void {
    if (this.chromaSync) {
      const write = this.observationChromaWrite(this.chromaSync, id, op, body, replaceExisting);
      chromaJobs.push(() => this.enqueueChromaWrite(`observation:${id}`, write));
    }
  }

  private observationChromaWrite(chroma: ChromaSyncLike, id: number, op: SyncOp, body: Record<string, unknown>, replaceExisting: boolean): () => Promise<void> {
    const memorySessionId = fieldString(op, body, 'memory_session_id')!;
    const project = fieldString(op, body, 'project')!;
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch')!;
    const type = fieldString(op, body, 'type')!;
    const platformSource = this.sessionPlatformSource(memorySessionId);
    return () => chroma.syncObservation(
      id,
      memorySessionId,
      project,
      {
        type,
        title: fieldString(op, body, 'title'),
        subtitle: fieldString(op, body, 'subtitle'),
        text: fieldString(op, body, 'text'),
        facts: parseStringListField(fieldString(op, body, 'facts'), 'facts', id),
        narrative: fieldString(op, body, 'narrative'),
        concepts: parseStringListField(fieldString(op, body, 'concepts'), 'concepts', id),
        files_read: parseFileList(fieldString(op, body, 'files_read')),
        files_modified: parseFileList(fieldString(op, body, 'files_modified')),
        merged_into_project: fieldString(op, body, 'merged_into_project'),
      },
      fieldNumber(op, body, 'prompt_number') ?? 0,
      createdAtEpoch,
      platformSource,
      replaceExisting,
      () => {
        const row = this.db.query('SELECT * FROM observations WHERE id = ?').get(id) as
          (StoredObservation & { sync_rev: string }) | undefined;
        return row && { row: { ...row, prompt_number: row.prompt_number ?? 0,
          platform_source: this.sessionPlatformSource(row.memory_session_id) },
          replaceExisting: row.sync_rev !== op.rev };
      }
    );
  }

  private applySummary(op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[], nativeId?: number): 'applied' | 'stale' {
    body = redactInboundFields(body, SUMMARY_TEXT_FIELDS);
    const memorySessionId = fieldString(op, body, 'memory_session_id');
    const project = fieldString(op, body, 'project');
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch');
    if (!memorySessionId || !project || createdAtEpoch === null) {
      throw invalidOp(op, 'summary body requires memory_session_id, project, created_at_epoch');
    }
    const createdAt = fieldString(op, body, 'created_at') ?? new Date(createdAtEpoch).toISOString();

    const existing = nativeId === undefined
      ? this.findByOrigin('session_summaries', op.origin_device, op.origin_id)
      : this.findNativeRow('session_summaries', nativeId);
    if (existing) {
      if (compareCanonicalDecimals(op.rev, existing.sync_rev) <= 0) return 'stale';
      this.ensureSessionForMemoryId(memorySessionId, project, createdAtEpoch); // FK holds even if the body re-homed the row
      this.db.prepare(`
        UPDATE session_summaries SET
          memory_session_id = ?, project = ?, request = ?, investigated = ?, learned = ?, completed = ?,
          next_steps = ?, files_read = ?, files_edited = ?, notes = ?, prompt_number = ?,
          discovery_tokens = ?, merged_into_project = ?, created_at = ?, created_at_epoch = ?,
          sync_rev = ?, synced_at = ?
        WHERE id = ?
      `).run(
        memorySessionId, project, fieldString(op, body, 'request'), fieldString(op, body, 'investigated'), fieldString(op, body, 'learned'), fieldString(op, body, 'completed'),
        fieldString(op, body, 'next_steps'), fieldString(op, body, 'files_read'), fieldString(op, body, 'files_edited'), fieldString(op, body, 'notes'), fieldNumber(op, body, 'prompt_number'),
        fieldNumber(op, body, 'discovery_tokens') ?? 0, fieldString(op, body, 'merged_into_project'), createdAt, createdAtEpoch,
        op.rev, this.now(),
        existing.id
      );
      this.forwardSummary(existing.id, op, body, chromaJobs, true);
      return 'applied';
    }

    this.ensureSessionForMemoryId(memorySessionId, project, createdAtEpoch);
    const inserted = this.db.prepare(`
      INSERT INTO session_summaries
        (id, memory_session_id, project, request, investigated, learned, completed, next_steps,
         files_read, files_edited, notes, prompt_number, discovery_tokens, merged_into_project,
         created_at, created_at_epoch, synced_at, origin_device_id, origin_local_id, sync_rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).all(
      nativeId ?? null, memorySessionId, project, fieldString(op, body, 'request'), fieldString(op, body, 'investigated'), fieldString(op, body, 'learned'), fieldString(op, body, 'completed'),
      fieldString(op, body, 'next_steps'), fieldString(op, body, 'files_read'), fieldString(op, body, 'files_edited'), fieldString(op, body, 'notes'), fieldNumber(op, body, 'prompt_number'),
      fieldNumber(op, body, 'discovery_tokens') ?? 0, fieldString(op, body, 'merged_into_project'),
      createdAt, createdAtEpoch, this.now(),
      nativeId === undefined ? op.origin_device : null, nativeId === undefined ? op.origin_id : null, op.rev
    )[0] as { id: number };

    // A restored native ID can already have fragments from before the swap.
    this.forwardSummary(inserted.id, op, body, chromaJobs, nativeId !== undefined);
    return 'applied';
  }

  private forwardSummary(id: number, op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[], replaceExisting = false): void {
    if (this.chromaSync) {
      const write = this.summaryChromaWrite(this.chromaSync, id, op, body, replaceExisting);
      chromaJobs.push(() => this.enqueueChromaWrite(`summary:${id}`, write));
    }
  }

  private summaryChromaWrite(chroma: ChromaSyncLike, id: number, op: SyncOp, body: Record<string, unknown>, replaceExisting: boolean): () => Promise<void> {
    const memorySessionId = fieldString(op, body, 'memory_session_id')!;
    const project = fieldString(op, body, 'project')!;
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch')!;
    const platformSource = this.sessionPlatformSource(memorySessionId);
    return () => chroma.syncSummary(
      id,
      memorySessionId,
      project,
      {
        request: fieldString(op, body, 'request'),
        investigated: fieldString(op, body, 'investigated'),
        learned: fieldString(op, body, 'learned'),
        completed: fieldString(op, body, 'completed'),
        next_steps: fieldString(op, body, 'next_steps'),
        notes: fieldString(op, body, 'notes'),
        merged_into_project: fieldString(op, body, 'merged_into_project'),
      },
      fieldNumber(op, body, 'prompt_number') ?? 0,
      createdAtEpoch,
      platformSource,
      replaceExisting,
      () => {
        const row = this.db.query('SELECT * FROM session_summaries WHERE id = ?').get(id) as
          (StoredSummary & { sync_rev: string }) | undefined;
        return row && { row: { ...row, prompt_number: row.prompt_number ?? 0,
          platform_source: this.sessionPlatformSource(row.memory_session_id) },
          replaceExisting: row.sync_rev !== op.rev };
      }
    );
  }

  private async refreshRemappedVectors(
    chroma: ChromaSyncLike,
    op: SyncOp,
    rows: Array<{ table: 'observations' | 'session_summaries' | 'user_prompts'; id: number }>,
  ): Promise<void> {
    for (const { table, id } of rows) {
      const kind = table === 'observations' ? 'observation' : table === 'session_summaries' ? 'summary' : 'prompt';
      try {
        await this.enqueueChromaWrite(`${kind}:${id}`, () => {
          // Read the row when its turn comes; one deleted meanwhile has nothing to refresh.
          const row = this.db.query(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
          if (!row) return Promise.resolve();
          return kind === 'observation'
            ? this.observationChromaWrite(chroma, id, op, row, true)()
            : kind === 'summary' ? this.summaryChromaWrite(chroma, id, op, row, true)()
            : this.promptChromaWrite(chroma, id, row)();
        });
      } catch (error) {
        logChromaWriteFailure('SYNC_APPLY', 'Chroma refresh of a remapped row failed, continuing with the rest of the remap', { id, kind },
          error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /** Resolve the local sdk_sessions id for a remote prompt, or NULL (orphan). */
  private resolvePromptSession(op: SyncOp, body: Record<string, unknown>, createdAtEpoch: number, chromaJobs: ChromaJob[]): number | null {
    const memorySessionId = fieldString(op, body, 'memory_session_id');
    if (memorySessionId) {
      return this.ensureSessionForMemoryId(
        memorySessionId,
        fieldString(op, body, 'project') ?? 'unknown',
        createdAtEpoch,
        fieldString(op, body, 'content_session_id'),
        fieldString(op, body, 'platform_source'),
        { op, chromaJobs },
      );
    }
    // No memory id on the origin yet (prompt captured before registration).
    const contentSessionId = fieldString(op, body, 'content_session_id');
    if (!contentSessionId) return null;
    const platform = normalizePlatformSource(fieldString(op, body, 'platform_source') ?? undefined);
    const row = this.db.prepare(`
      SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?
      LIMIT 1
    `).get(DEFAULT_PLATFORM_SOURCE, platform, contentSessionId) as { id: number } | undefined;
    if (row) return row.id;
    // The origin sends project 'unknown' when the prompt has no session there
    // either: orphan it, and the set_prompt_session repair op links it once
    // the origin registers.
    const project = fieldString(op, body, 'project');
    if (!project || project === 'unknown') return null;
    // A real project means the origin's session exists but has no memory id.
    // A session whose memory agent never started never gets one, so no repair
    // op would come: create the content-keyed session the origin has.
    const sessionId = this.upsertStubSession(contentSessionId, null, project, platform, createdAtEpoch);
    this.claimParkedTitle(sessionId, SyncApply.parkedTitleContentKey(platform, contentSessionId));
    return sessionId;
  }

  private applyPrompt(op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[], nativeId?: number): 'applied' | 'stale' {
    body = redactInboundFields(body, PROMPT_TEXT_FIELDS);
    const contentSessionId = fieldString(op, body, 'content_session_id');
    const promptNumber = fieldNumber(op, body, 'prompt_number');
    const promptText = fieldString(op, body, 'prompt_text');
    const createdAtEpoch = fieldNumber(op, body, 'created_at_epoch');
    if (!contentSessionId || promptNumber === null || promptText === null || createdAtEpoch === null) {
      throw invalidOp(op, 'prompt body requires content_session_id, prompt_number, prompt_text, created_at_epoch');
    }
    const createdAt = fieldString(op, body, 'created_at') ?? new Date(createdAtEpoch).toISOString();

    const existing = nativeId === undefined
      ? this.findByOrigin('user_prompts', op.origin_device, op.origin_id)
      : this.findNativeRow('user_prompts', nativeId);
    if (existing) {
      if (compareCanonicalDecimals(op.rev, existing.sync_rev) <= 0) return 'stale';
      const sessionDbId = this.resolvePromptSession(op, body, createdAtEpoch, chromaJobs);
      this.db.prepare(`
        UPDATE user_prompts SET
          session_db_id = ?, content_session_id = ?, prompt_number = ?, prompt_text = ?,
          created_at = ?, created_at_epoch = ?, sync_rev = ?, synced_at = ?
        WHERE id = ?
      `).run(
        sessionDbId, contentSessionId, promptNumber, promptText,
        createdAt, createdAtEpoch, op.rev, this.now(),
        existing.id
      );
      this.forwardPrompt(existing.id, op, body, chromaJobs);
      return 'applied';
    }

    const sessionDbId = this.resolvePromptSession(op, body, createdAtEpoch, chromaJobs);
    const inserted = this.db.prepare(`
      INSERT INTO user_prompts
        (id, session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch,
         synced_at, origin_device_id, origin_local_id, sync_rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `).all(
      nativeId ?? null, sessionDbId, contentSessionId, promptNumber, promptText, createdAt, createdAtEpoch,
      this.now(), nativeId === undefined ? op.origin_device : null, nativeId === undefined ? op.origin_id : null, op.rev
    )[0] as { id: number };

    this.forwardPrompt(inserted.id, op, body, chromaJobs);
    return 'applied';
  }

  private forwardPrompt(id: number, op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[]): void {
    if (this.chromaSync) {
      const chroma = this.chromaSync;
      chromaJobs.push(() => this.enqueueChromaWrite(`prompt:${id}`, this.promptChromaWrite(chroma, id, body)));
    }
  }

  private promptChromaWrite(chroma: ChromaSyncLike, id: number, body: Record<string, unknown>): () => Promise<void> {
    const loadCurrent = () => this.db.query(`
      SELECT up.*, COALESCE(s.memory_session_id, up.content_session_id) AS memory_session_id,
        COALESCE(s.project, 'unknown') AS project,
        COALESCE(NULLIF(s.platform_source, ''), ?) AS platform_source
      FROM user_prompts up LEFT JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(normalizePlatformSource(typeof body.platform_source === 'string' ? body.platform_source : undefined), id) as StoredUserPrompt | undefined;
    return async () => {
      const row = loadCurrent();
      if (!row) return;
      await chroma.syncUserPrompt(id, row.memory_session_id, row.project, row.prompt_text,
        row.prompt_number, row.created_at_epoch, row.platform_source, loadCurrent);
    };
  }

  // -------------------------------------------------------------------------
  // Mutation ops
  // -------------------------------------------------------------------------

  private applyMutation(op: SyncOp, chromaJobs: ChromaJob[]): 'applied' | 'stale' {
    const body = this.parseBody(op);
    const mutationOp = fieldString(op, body, 'op');
    switch (mutationOp) {
      case 'set_title':
        return this.applySetTitle(op, body);
      case 'set_prompt_session':
        return this.applySetPromptSession(op, body, chromaJobs);
      case 'remap_project':
        return this.applyRemapProject(op, body, chromaJobs);
      default:
        throw invalidOp(op, `unknown mutation op ${String(body.op)}`);
    }
  }

  /**
   * set_title resolution (three steps — see SET_TITLE CONVERGENCE in the
   * module header): direct session match → via a replicated prompt's content
   * id → park in sync_state for a later claim. sdk_sessions carries no
   * sync_rev (v41 touches only the synced tables), so rev is never
   * consulted: direct applications overwrite in hub-log order; parked
   * claims fill only a NULL custom_title.
   */
  private applySetTitle(op: SyncOp, body: Record<string, unknown>): 'applied' | 'stale' {
    const target = body.target as Record<string, unknown> | undefined;
    const fields = body.fields as Record<string, unknown> | undefined;
    if (!target || typeof target !== 'object' || Array.isArray(target) || !fields || typeof fields !== 'object' || Array.isArray(fields)) {
      throw invalidOp(op, 'set_title requires target and fields objects');
    }
    // Titles can arrive from peers with capture redaction disabled. Apply the
    // receiving policy before either writing the session or parking its title;
    // the canonical mutation and its hash remain unchanged.
    const customTitle = fieldString(op, redactInboundFields(fields, ['custom_title']), 'custom_title');
    if (customTitle === null) {
      throw invalidOp(op, 'set_title requires fields.custom_title');
    }

    // NOTE: every branch here is SELECT-then-UPDATE-by-id, never a decision
    // on `.run().changes` — bun:sqlite (1.3.9) has been observed reporting a
    // bogus non-zero `changes` for a zero-match UPDATE when it follows a
    // RETURNING statement inside the same transaction on this connection
    // (reported 4 with a verified 0 matching rows), which silently misroutes
    // apply-vs-park. SELECTs in our transaction are authoritative.
    const memorySessionId = fieldString(op, target, 'memory_session_id');
    if (memorySessionId) {
      if (this.isDeletedSessionIdentity(memorySessionId, null, null)) return 'stale';
      const session = this.db.prepare(
        'SELECT id FROM sdk_sessions WHERE memory_session_id = ?'
      ).get(memorySessionId) as { id: number } | undefined;
      if (session) {
        this.db.prepare('UPDATE sdk_sessions SET custom_title = ? WHERE id = ?')
          .run(customTitle, session.id);
        return 'applied';
      }
      // No such session yet — park until ensureSessionForMemoryId creates it.
      this.parkTitle(SyncApply.parkedTitleMemKey(memorySessionId), customTitle);
      return 'applied';
    }

    const contentSessionId = fieldString(op, target, 'content_session_id');
    if (!contentSessionId) {
      throw invalidOp(op, 'set_title target requires memory_session_id or content_session_id');
    }
    const platform = normalizePlatformSource(fieldString(op, target, 'platform_source') ?? undefined);
    if (this.isDeletedSessionIdentity(null, contentSessionId, platform)) return 'stale';

    // (1) Direct match on the session identity.
    const direct = this.db.prepare(`
      SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?
      LIMIT 1
    `).get(DEFAULT_PLATFORM_SOURCE, platform, contentSessionId) as { id: number } | undefined;
    if (direct) {
      this.db.prepare('UPDATE sdk_sessions SET custom_title = ? WHERE id = ?')
        .run(customTitle, direct.id);
      return 'applied';
    }

    // (2) Via a replicated prompt: when row ops arrived first, the
    // observation-created stub carries a synthetic content id, but any
    // replicated prompt knows its real content_session_id AND its local
    // session link.
    const viaPrompt = this.db.prepare(`
      SELECT up.session_db_id FROM user_prompts up
      JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.content_session_id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), ?) = ?
      LIMIT 1
    `).get(contentSessionId, DEFAULT_PLATFORM_SOURCE, platform) as { session_db_id: number } | undefined;
    if (viaPrompt) {
      this.db.prepare('UPDATE sdk_sessions SET custom_title = ? WHERE id = ?')
        .run(customTitle, viaPrompt.session_db_id);
      return 'applied';
    }

    // (3) Park — claimed when the session (or the content↔memory
    // association) shows up. Genuine hub-log order is [set_title, row ops…],
    // so this is the COMMON path on a device that has never seen the session.
    this.parkTitle(SyncApply.parkedTitleContentKey(platform, contentSessionId), customTitle);
    return 'applied';
  }

  private applySetPromptSession(op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[]): 'applied' | 'stale' {
    const target = body.target as Record<string, unknown> | undefined;
    const fields = body.fields as Record<string, unknown> | undefined;
    const targetDevice = target ? fieldString(op, target, 'origin_device_id') : null;
    const targetLocalId = target ? fieldString(op, target, 'origin_local_id') : null;
    const memorySessionId = fields ? fieldString(op, fields, 'memory_session_id') : null;
    if (!targetDevice || !targetLocalId || !memorySessionId) {
      throw invalidOp(op, 'set_prompt_session requires target.origin_device_id, target.origin_local_id, fields.memory_session_id');
    }
    if (this.isDeletedSessionIdentity(
      memorySessionId,
      fields ? fieldString(op, fields, 'content_session_id') : null,
      fields ? fieldString(op, fields, 'platform_source') : null,
    )) return 'stale';

    // Origin identity match: a row that originated HERE is a native row
    // (origin columns NULL, origin_local_id is its rowid); anywhere else it
    // is a replica keyed by the origin pair.
    const row = (targetDevice === this.deviceId
      ? this.db.prepare(
          `SELECT id, CAST(sync_rev AS TEXT) AS sync_rev
           FROM user_prompts WHERE origin_device_id IS NULL AND id = ?`
        ).get(targetLocalId)
      : this.db.prepare(
          `SELECT id, CAST(sync_rev AS TEXT) AS sync_rev
           FROM user_prompts WHERE origin_device_id = ? AND origin_local_id = ?`
        ).get(targetDevice, targetLocalId)) as RowIdRev | undefined;
    if (!row) return 'stale'; // row not replicated here (yet) — nothing to repair
    if (compareCanonicalDecimals(op.rev, row.sync_rev) < 0) return 'stale'; // stale mutation

    const sessionDbId = this.ensureSessionForMemoryId(
      memorySessionId,
      (fields && fieldString(op, fields, 'project')) ?? 'unknown',
      op.server_ts,
      fields ? fieldString(op, fields, 'content_session_id') : null,
      fields ? fieldString(op, fields, 'platform_source') : null,
      { op, chromaJobs },
    );
    // synced_at deliberately untouched: the repair travels through the log
    // itself, so applying it must not queue a re-push (echo guard).
    this.db.prepare(
      'UPDATE user_prompts SET session_db_id = ?, sync_rev = ? WHERE id = ?'
    ).run(sessionDbId, op.rev, row.id);
    this.forwardPrompt(row.id, op, fields!, chromaJobs);
    return 'applied';
  }

  private applyRemapProject(op: SyncOp, body: Record<string, unknown>, chromaJobs: ChromaJob[]): 'applied' | 'stale' {
    const where = body.where as Record<string, unknown> | undefined;
    const fields = body.fields as Record<string, unknown> | undefined;
    if (!where || typeof where !== 'object' || !fields || typeof fields !== 'object') {
      throw invalidOp(op, 'remap_project requires where and fields objects');
    }

    const setClauses: string[] = [];
    const setParams: (string | number)[] = [];
    const newProject = fieldString(op, fields, 'project');
    const mergedInto = fieldString(op, fields, 'merged_into_project');
    if (newProject !== null) {
      setClauses.push('project = ?');
      setParams.push(newProject);
    }
    if (mergedInto !== null) {
      setClauses.push('merged_into_project = ?');
      setParams.push(mergedInto);
    }
    if (setClauses.length === 0) {
      throw invalidOp(op, 'remap_project fields must set project and/or merged_into_project');
    }

    const whereClauses: string[] = [];
    const whereParams: (string | number)[] = [];
    const whereProject = fieldString(op, where, 'project');
    const whereMemorySessionId = fieldString(op, where, 'memory_session_id');
    if (whereProject !== null) {
      whereClauses.push('project = ?');
      whereParams.push(whereProject);
    }
    if (whereMemorySessionId !== null) {
      whereClauses.push('memory_session_id = ?');
      whereParams.push(whereMemorySessionId);
    }
    if (where.merged_into_project_is_null === true) {
      whereClauses.push('merged_into_project IS NULL');
    }
    if (whereClauses.length === 0) {
      // Refuse an unbounded remap outright — a predicate-free UPDATE across
      // the whole corpus is never intentional.
      throw invalidOp(op, 'remap_project where predicate is empty');
    }

    // Rev guard per matched row: apply only where op.rev >= sync_rev, and
    // stamp sync_rev = op.rev on the rows actually remapped (op.rev is the
    // max by the guard). synced_at untouched — the remap travels via the log.
    //
    // The applied/stale outcome comes from COUNT-then-UPDATE, never from
    // `.run().changes` — see the note in applySetTitle (bun:sqlite reports
    // unreliable `changes` after RETURNING statements in the same
    // transaction). Both statements see identical in-transaction state.
    let matched = 0;
    const remapped: Array<{ table: 'observations' | 'session_summaries'; id: number }> = [];
    for (const table of ['observations', 'session_summaries'] as const) {
      const rows = this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM ${table} WHERE ${whereClauses.join(' AND ')}
      `).all(...whereParams) as Array<{ id: string; sync_rev: string }>;
      for (const row of rows) {
        if (compareCanonicalDecimals(op.rev, row.sync_rev) < 0) continue;
        this.db.prepare(`
          UPDATE ${table} SET ${setClauses.join(', ')}, sync_rev = ? WHERE id = ?
        `).run(...setParams, op.rev, row.id);
        if (this.chromaSync) remapped.push({ table, id: Number(row.id) });
        matched++;
      }
    }
    // The same-revision row echo is stale after this mutation, so it cannot
    // refresh an already indexed row for us. One remap can match every row of
    // a project, so refresh them one at a time in a single job: a burst must
    // not flood chroma-mcp's single stdio channel or hold every row body in
    // memory. Each row goes through the committed row forwarder's writer and
    // current-row loader, behind any older in-flight write for that row.
    if (this.chromaSync && remapped.length) {
      const chroma = this.chromaSync;
      chromaJobs.push(() => this.refreshRemappedVectors(chroma, op, remapped));
    }
    // The cwd-remap shape (ProcessManager.ts:312-314) also retargets the
    // owning session row; sdk_sessions has no sync_rev — log order wins.
    if (newProject !== null && whereMemorySessionId !== null) {
      const session = this.db.prepare(
        'SELECT id FROM sdk_sessions WHERE memory_session_id = ?'
      ).get(whereMemorySessionId) as { id: number } | undefined;
      if (session) {
        this.db.prepare('UPDATE sdk_sessions SET project = ? WHERE id = ?')
          .run(newProject, session.id);
        matched += 1;
      }
    }
    return matched > 0 ? 'applied' : 'stale';
  }
}
