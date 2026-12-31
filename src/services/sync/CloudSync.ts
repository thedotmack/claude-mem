// Worker-native cloud sync push drain — the database is the queue.
//
// Every memory row carries a `synced_at` column (NULL = not in the hub's log;
// migration v36/v39). Write sites nudge `notify()` after each local write; a
// trailing debounce coalesces bursts into one `flush()`, which drains
// `WHERE synced_at IS NULL AND origin_device_id IS NULL` in batches, POSTs to
// the per-user sync hub (services/sync-hub), and stamps rows on ack. That
// single mechanism handles post-launch live sync, offline catch-up, retry,
// and explicitly selected historical jobs; no second flusher or cursor files.
// Mutation ops (custom title, prompt→session
// repair, project remaps) ride the same flush from the `sync_outbox` table
// (migration v42). Each kind gets one bounded page per sweep, including its
// frozen retry backlog. Mutations retain FIFO order; their old affected
// snapshots precede them and their new affected rows follow their ack.
//
// WIRE CONTRACT: POST {hubUrl}/v1/sync/ops with protocol_version 2 and
// `{body, operation_sha256}` wrappers. `body` is exact canonical JSON: sorted
// object keys, decimal strings for uint64 domains, stable content ids derived
// from (kind, device, local rowid), payload hash, entity revision, and explicit
// tombstone state. The Hub durably appends first, projects to Pro, and returns
// 200 only when its authoritative projection checkpoint covers the commit.
//
// STAMPING: before touching SQLite, the complete 200 response must prove an
// exact multiset match with the pushed (id, kind, rev, operation hash)
// tuples, valid sequence ownership, and a projection checkpoint covering
// every tuple. The hub may return acks in any order. A row is stamped ONLY where its
// CURRENT sync_rev still equals the acked rev, so a mutation site bumping
// sync_rev while a POST is in
// flight (e.g. requeuePromptSync registering a memory id) leaves the row
// unsynced and the same flush loop re-pushes it corrected at the higher rev.
// Acked mutation ops are DELETEd from sync_outbox (queue entries, not data).
//
// SIZE CONTRACT: each canonical body is at most 256,000 UTF-8 bytes and each
// request is packed below 4,000,000 bytes / 500 ops. Invalid queued rows
// are moved to a durable dead-letter with their exact rejection reason so a
// poison row cannot wedge later work. Mutation semantics are never clamped or
// rewritten: all bounded fields are validated in UTF-8 bytes before append.
//
// LIVELOCK GUARD: the drain loops make forward progress ONLY via acks
// (stamp/DELETE). Any malformed or incomplete 200 response is rejected
// before acknowledgment state changes and enters the normal backoff path.

import { syncablePromptSql, workspaceAccountSql } from '../prompt-import/transcript-origin.mjs';
import type { Database } from 'bun:sqlite';
import { hostname } from 'os';
import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { checkCloudSyncHubUrl, isCloudSyncConfigured } from '../../shared/cloud-sync-hub-url.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { readSyncErrorBody, readSyncJson } from './http-body.js';
import { isSharedWorkList, sharedWorkListSql } from '../work-view/shared-records.mjs';
import {
  assertCanonicalDecimal,
  buildContentOperation,
  buildMutationOperation,
  compareCanonicalDecimals,
  incrementCanonicalDecimal,
  parseCanonicalOperation,
  stableDocumentId,
  type CanonicalWireOp,
  type CanonicalMutation,
  type ContentKind,
} from './CanonicalContent.js';
import {
  HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, SYNC_CAPABILITIES, SYNC_CAPABILITIES_HEADER, TOP_OF_MIND_OBSERVATIONS_CAPABILITY,
  topOfMindObservationPushGateSql,
} from './sync-capabilities.js';
import { TOP_OF_MIND_PROJECT } from '../work-view/top-of-mind-lists.mjs';
import { PROMPT_TEXT_COLUMNS_SQL, clampPromptTextForSync } from './prompt-text-clamp.js';
import { decodeLegacyListValue } from './string-list-field.js';
import { SyncHistoryScopeReader } from './SyncHistoryScopeReader.js';
import {
  accountAllowedNativeSql,
  frozenAccountAllowedSql,
  hasSqliteTable,
  ownedByActiveAccountSql,
  parseUploadAfterEpochMs,
  readAccountUploadAfterEpochMs,
  SyncQueueEvidenceReader,
  type SyncQueueEvidenceSnapshot,
  type SyncQueueFlags,
} from './SyncQueueEvidence.js';
import { recordEntityHeadsCleared } from './entity-heads-cleared.js';
import { asMs } from '../telemetry/common.js';
import { SyncRecovery, type RecoveryItem } from './SyncRecovery.js';
import { reservedRepair } from './SyncRepairReservation.js';
import { affectedByMutationSql, FROZEN_SCOPE, HEAD_MUTATION_SQL, mutationPrerequisiteSql, nativeScope, PENDING_MUTATIONS_SQL, type MutationBlockage } from './SyncScheduling.js';
import {
  classifySyncAuthFailure,
  friendlySyncError,
  writeSyncHealth,
  type SyncAuthFailure,
  type SyncHealthState,
} from '../../shared/sync-health.js';

// Page size for drain SELECTs. 200-op content pushes timed out at 30s under
// hub projection_busy (plan-24 #3618 / Alex Mac). 40 stays under one hub
// projection page (PROJECTION_PAGE_MAX_OPS = 100).
export const DEFAULT_CONTENT_BATCH_SIZE = 40;
// Hub projection fetch aborts at 45s and holds a 90s lease
// (services/sync-hub PROJECTION_FETCH_TIMEOUT_MS / PROJECTION_LEASE_MS).
// The previous 30s client timeout was shorter than both, so the client
// aborted mid-lease and retried into projection_busy. Default matches the lease.
export const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
/** Status checks have no projection work and must finish before upload deadlines. */
export const DEFAULT_STATUS_TIMEOUT_MS = 20_000;
export const CONTENT_BATCH_SIZE_MIN = 1;
export const CONTENT_BATCH_SIZE_MAX = 500;
export const REQUEST_TIMEOUT_MS_MIN = 5_000;
export const REQUEST_TIMEOUT_MS_MAX = 180_000;
// Request-body packing budget — well under the hub's 8,000,000-byte cap.
const MAX_BODY_BYTES = 4_000_000;
// Hub cap: ≤500 ops per POST /v1/sync/ops request.
const MAX_OPS_PER_PUSH = 500;
/** Cloudflare HTML 429 (error 1027) means the edge quota is exhausted. */
const HTML_429_MIN_RETRY_MS = 10 * 60 * 1_000;
const RETRY_AFTER_MAX_MS = 60 * 60 * 1_000;
/**
 * 401/403 from the sync server: the same credentials cannot succeed on retry.
 * The flush loop pauses and re-checks once per interval (a renewed trial
 * resumes on its own) instead of climbing the normal 30s..10m ladder forever.
 */
export const DEFAULT_AUTH_RETRY_MS = 60 * 60 * 1_000;
/**
 * #4086: an op the server rejects by name (`invalid_ops: ops[i] …`,
 * `revision_hash_conflict:<id>:<rev>`, `stale_revision:<id>:<rev>…`) is
 * dead-lettered after this many rejections so the rest of the queue drains.
 */
export const POISON_OP_REJECTION_THRESHOLD = 3;
/** Above this many poison quarantines in one flush the failure is systemic: stop and back off. */
const MAX_POISON_QUARANTINES_PER_FLUSH = 25;
/** Failure-streak ledger writes are throttled to one per interval. */
const HEALTH_WRITE_THROTTLE_MS = 60 * 1_000;
/** While work_state waits to sync, the hub's content kinds are re-read this often (shouldProbeContentKinds). */
const CONTENT_KINDS_REPROBE_MS = 60 * 60 * 1_000;

/**
 * Typed hub HTTP failure. Carries Retry-After so scheduleRetry can wait
 * instead of immediately re-arming a 1.5s notify() debounce (#4231).
 */
export class HubHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly retryable: boolean;
  /** Non-null for 401/403: stop retrying and tell the user what to do. */
  readonly authFailure: SyncAuthFailure | null;
  /** Untruncated response body (for poison-op identification). */
  readonly rawBody: string;

  constructor(label: string, status: number, body: string, retryAfterMs: number | null, rawBody: string = body) {
    super(`${label} ${status}: ${body}`);
    this.name = 'HubHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.retryable = status === 429 || (status >= 500 && status <= 599);
    this.authFailure = classifySyncAuthFailure(status, rawBody);
    this.rawBody = rawBody;
  }
}

/** Parse `Retry-After` as delta-seconds or an HTTP-date. */
export function parseRetryAfterMs(header: string | null | undefined, nowMs = Date.now()): number | null {
  if (header == null) return null;
  const trimmed = header.trim();
  if (trimmed.length === 0) return null;
  if (/^[0-9]+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(seconds * 1_000, RETRY_AFTER_MAX_MS);
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.min(date - nowMs, RETRY_AFTER_MAX_MS));
}

export function hubRetryAfterMs(
  status: number,
  body: string,
  retryAfterHeader: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  const parsed = parseRetryAfterMs(retryAfterHeader, nowMs);
  if (status === 429 && /<!DOCTYPE html/i.test(body)) {
    return Math.max(parsed ?? 0, HTML_429_MIN_RETRY_MS);
  }
  return parsed;
}

function applyBackoffJitter(baseMs: number): number {
  if (!Number.isFinite(baseMs) || baseMs <= 0) return 0;
  return Math.round(baseMs * (0.8 + Math.random() * 0.4));
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

/** Settings / env knob for content flush page size. Out-of-range → default 40. */
export function parseContentBatchSize(raw: string | undefined): number {
  return parseBoundedInt(raw, DEFAULT_CONTENT_BATCH_SIZE, CONTENT_BATCH_SIZE_MIN, CONTENT_BATCH_SIZE_MAX);
}

/** Settings / env knob for content-push AbortSignal timeout. Out-of-range → 90s. */
export function parseRequestTimeoutMs(raw: string | undefined): number {
  return parseBoundedInt(raw, DEFAULT_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS_MIN, REQUEST_TIMEOUT_MS_MAX);
}

const EMPTY_PUSH_REQUEST_BYTES = Buffer.byteLength(
  JSON.stringify({ protocol_version: 2, ops: [] }),
  'utf8',
);

/** Exact encoded request bytes from the sum of serialized op wrapper bytes. */
function pushRequestBytes(opBytes: number, opCount: number): number {
  return EMPTY_PUSH_REQUEST_BYTES + opBytes + Math.max(0, opCount - 1);
}
type LocalRow = Record<string, unknown> & { id: string; sync_rev: string };
type OpBody = Record<string, unknown>;

type RowKind = ContentKind;

type WireOp = CanonicalWireOp;

interface MutationOutboxRow {
  id: string;
  op_uuid: string;
  rev: string;
  body: string;
  canonical_body: string | null;
  operation_sha256: string | null;
  created_at_epoch: number;
}

interface ContentOutboxRow {
  id: string;
  entity_id: string;
  kind: string;
  origin_local_id: string;
  entity_rev: string;
  body: string;
  operation_sha256: string;
  deleted: number;
}

interface AckedOp {
  id: string;
  kind: string;
  origin_local_id: string | null;
  entity_rev: string;
  operation_sha256: string;
  seq: string;
}

interface PushResponse {
  acked: AckedOp[];
  head_seq: string;
  projected_seq: string;
}

function operationTupleKey(tuple: {
  id: string;
  kind: string;
  entity_rev: string;
  operation_sha256: string;
}): string {
  // JSON avoids delimiter ambiguity if a future id/kind alphabet expands.
  return JSON.stringify([
    tuple.id,
    tuple.kind,
    tuple.entity_rev,
    tuple.operation_sha256,
  ]);
}

/** Hub 400 that names a frozen origin_device_id ≠ authenticated X-Device-Id. */
function isStaleOriginDeviceIdReject(message: string): boolean {
  return message.includes('sync hub push 400:')
    && message.includes('invalid_ops')
    && message.includes('origin_device_id does not match authenticated X-Device-Id');
}

/**
 * Identify the single op a 400 `invalid_ops` rejection names, if any:
 * `ops[<index>] …` (request-relative index) or `<class>:<entity id>:<rev>`
 * for revision conflicts. Returns null for batch-level 400s (bad protocol
 * version, missing device id) — those are not a poison op and must not
 * dead-letter anything.
 */
export function identifyRejectedOp(
  body: string,
  ops: ReadonlyArray<{ body: string; operation_sha256: string }>,
): number | null {
  if (!body.includes('invalid_ops')) return null;
  const indexMatch = /invalid_ops:\s*ops\[(\d+)\]/.exec(body);
  if (indexMatch) {
    const index = Number(indexMatch[1]);
    return Number.isSafeInteger(index) && index < ops.length ? index : null;
  }
  const conflict = /(?:revision_hash_conflict|stale_revision):([^"\s<]+):(\d+)/.exec(body);
  if (!conflict) return null;
  const [, entityId, entityRev] = conflict;
  for (let i = 0; i < ops.length; i++) {
    try {
      const parsed = JSON.parse(ops[i].body) as { id?: unknown; entity_rev?: unknown };
      if (parsed.id === entityId && parsed.entity_rev === entityRev) return i;
    } catch { /* unparseable op cannot match */ }
  }
  return null;
}

const TABLE_BY_KIND: Record<RowKind, string> = {
  observation: 'observations',
  summary: 'session_summaries',
  prompt: 'user_prompts',
  work_state: 'work_state_entries',
};

const KIND_BY_TABLE: Record<string, RowKind> = {
  observations: 'observation',
  session_summaries: 'summary',
  user_prompts: 'prompt',
  work_state_entries: 'work_state',
};

const ACCOUNT_ISOLATION_TARGETS: ReadonlyArray<{ kind: RowKind; table: string }> = [
  { kind: 'observation', table: 'observations' },
  { kind: 'summary', table: 'session_summaries' },
  { kind: 'prompt', table: 'user_prompts' },
  { kind: 'work_state', table: 'work_state_entries' },
];

export interface AccountBoundaryReconcileInput {
  userId: string;
  uploadAfterEpochMs: number | null;
  detectUserChange?: boolean;
  now?: () => number;
}

export interface AccountBoundaryReconcileResult {
  triggered: boolean;
  userChanged: boolean;
  epochTriggered: boolean;
  excludedRows: number;
}

function maxNativeCreatedAtEpochMs(db: Database): number | null {
  let maxMs: number | null = null;
  for (const { table } of ACCOUNT_ISOLATION_TARGETS) {
    if (!hasSqliteTable(db, table)) continue;
    const row = db.prepare(
      `SELECT MAX(${asMs('created_at_epoch')}) AS max_ms FROM ${table} WHERE origin_device_id IS NULL`
    ).get() as { max_ms: number | null } | undefined;
    if (typeof row?.max_ms === 'number' && Number.isFinite(row.max_ms)) {
      maxMs = maxMs === null ? row.max_ms : Math.max(maxMs, row.max_ms);
    }
  }
  return maxMs;
}

export function reconcileSyncAccountBoundary(
  db: Database,
  input: AccountBoundaryReconcileInput,
): AccountBoundaryReconcileResult {
  const userId = input.userId.trim();
  if (!userId || !hasSqliteTable(db, 'sync_state')) {
    return { triggered: false, userChanged: false, epochTriggered: false, excludedRows: 0 };
  }
  const tx = db.transaction((): AccountBoundaryReconcileResult => {
    const storedUserRow = db.prepare(
      "SELECT v FROM sync_state WHERE k = 'account_user_id'"
    ).get() as { v: string } | undefined;
    const storedUserId = storedUserRow?.v?.trim() || null;

    const storedEpochRow = db.prepare(
      "SELECT v FROM sync_state WHERE k = 'account_upload_after_epoch' AND v GLOB '[0-9]*' AND v NOT GLOB '*[^0-9]*'"
    ).get() as { v: string } | undefined;
    const storedUploadAfterMs = parseUploadAfterEpochMs(storedEpochRow?.v);

    const userChanged = input.detectUserChange === true && storedUserId !== null && storedUserId !== userId;
    const epochTriggered = input.uploadAfterEpochMs !== null
      && (storedUploadAfterMs === null || storedUploadAfterMs < input.uploadAfterEpochMs);

    if (!userChanged && !epochTriggered) {
      if (input.detectUserChange === true && storedUserId === null) {
        db.prepare(`
          INSERT INTO sync_state (k, v) VALUES ('account_user_id', ?)
          ON CONFLICT(k) DO UPDATE SET v = excluded.v
        `).run(userId);
      }
      return { triggered: false, userChanged: false, epochTriggered: false, excludedRows: 0 };
    }

    const now = (input.now ?? Date.now)();
    const epochScopedOnly = !userChanged && input.uploadAfterEpochMs !== null;
    const epochClause = epochScopedOnly ? ` AND ${asMs('created_at_epoch')} <= ?` : '';
    const epochArgs = epochScopedOnly ? [input.uploadAfterEpochMs!] : [];

    // An unsent row is held for the account it was written under. It is stamped meanwhile, so an older
    // worker that does not know this table cannot send it. A row already excluded keeps its owner. A row
    // sent before it was excluded has none, so owners are compared with IS: = NULL would make held NULL.
    let excludedRows = 0;
    for (const { kind, table } of ACCOUNT_ISOLATION_TARGETS) {
      if (!hasSqliteTable(db, table)) continue;
      const inserted = db.prepare(`
        INSERT INTO sync_account_exclusions (kind, origin_local_id, through_rev, owner_user_id, held)
        SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT), CASE WHEN synced_at IS NULL THEN ? END,
          synced_at IS NULL AND ? IS NOT NULL
        FROM ${table}
        WHERE origin_device_id IS NULL${epochClause}
        ON CONFLICT(kind, origin_local_id) DO UPDATE SET
          through_rev = CASE
            WHEN LENGTH(excluded.through_rev) > LENGTH(sync_account_exclusions.through_rev)
              OR (LENGTH(excluded.through_rev) = LENGTH(sync_account_exclusions.through_rev)
                  AND excluded.through_rev > sync_account_exclusions.through_rev)
            THEN excluded.through_rev
            ELSE sync_account_exclusions.through_rev
          END,
          held = sync_account_exclusions.held OR (excluded.held AND excluded.owner_user_id IS sync_account_exclusions.owner_user_id)
      `).run(kind, storedUserId, storedUserId, ...epochArgs);
      excludedRows += inserted.changes;

      db.prepare(`
        UPDATE ${table} SET synced_at = ?
        WHERE origin_device_id IS NULL AND synced_at IS NULL${epochClause}
      `).run(now, ...epochArgs);
    }

    if (hasSqliteTable(db, 'sync_outbox')) {
      if (userChanged) {
        db.prepare('DELETE FROM sync_outbox').run();
      } else {
        db.prepare(`DELETE FROM sync_outbox WHERE ${asMs('created_at_epoch')} <= ?`).run(input.uploadAfterEpochMs!);
      }
    }

    if (hasSqliteTable(db, 'sync_content_outbox')) {
      if (userChanged) {
        db.prepare('DELETE FROM sync_content_outbox').run();
      } else {
        db.prepare(`
          DELETE FROM sync_content_outbox
          WHERE EXISTS (
            SELECT 1 FROM sync_account_exclusions AS acct
            WHERE acct.kind = sync_content_outbox.kind
              AND acct.origin_local_id = sync_content_outbox.origin_local_id
              AND (
                LENGTH(acct.through_rev) > LENGTH(sync_content_outbox.entity_rev)
                OR (
                  LENGTH(acct.through_rev) = LENGTH(sync_content_outbox.entity_rev)
                  AND acct.through_rev >= sync_content_outbox.entity_rev
                )
              )
          )
          OR (deleted = 1 AND ${asMs('created_at_epoch')} <= ?)
        `).run(input.uploadAfterEpochMs!);
      }
    }

    if (hasSqliteTable(db, 'sync_entity_heads')) {
      db.prepare('DELETE FROM sync_entity_heads').run();
      // Rows acknowledged before now keep no head; top-of-mind doc-id lookups hash only those.
      recordEntityHeadsCleared(db, now);
    }

    db.prepare(`
      DELETE FROM sync_state
      WHERE k IN ('epoch', 'cursor', 'restore_catch_up', 'top_of_mind_catch_up', 'work_state_set_aside_replayed')
         OR k LIKE 'parked_title:%'
    `).run();

    if (hasSqliteTable(db, 'sync_recovery_items')) {
      if (userChanged) {
        db.prepare(`
          UPDATE sync_recovery_items
          SET status = 'superseded', detail = 'account_switched', updated_at_epoch = ?
          WHERE status IN ('selected', 'queued')
        `).run(now);
      } else {
        db.prepare(`
          UPDATE sync_recovery_items
          SET status = 'superseded', detail = 'account_switched', updated_at_epoch = ?
          WHERE status IN ('selected', 'queued')
            AND (
              EXISTS (
                SELECT 1 FROM sync_account_exclusions AS acct
                WHERE acct.kind = sync_recovery_items.kind
                  AND acct.origin_local_id = sync_recovery_items.origin_local_id
              )
              ${hasSqliteTable(db, 'sync_recovery_jobs')
                ? 'OR job_id IN (SELECT id FROM sync_recovery_jobs WHERE created_at_epoch <= ?)'
                : ''}
            )
        `).run(...(hasSqliteTable(db, 'sync_recovery_jobs') ? [now, input.uploadAfterEpochMs!] : [now]));
      }
    }

    if (hasSqliteTable(db, 'sync_recovery_jobs')) {
      if (userChanged) {
        db.prepare(`
          UPDATE sync_recovery_jobs
          SET status = 'cancelled', pause_reason = 'account_switched', updated_at_epoch = ?
          WHERE status IN ('paused', 'running')
        `).run(now);
      } else {
        db.prepare(`
          UPDATE sync_recovery_jobs
          SET status = 'cancelled', pause_reason = 'account_switched', updated_at_epoch = ?
          WHERE status IN ('paused', 'running')
            AND (
              created_at_epoch <= ?
              OR NOT EXISTS (
                SELECT 1 FROM sync_recovery_items i
                WHERE i.job_id = sync_recovery_jobs.id AND i.status IN ('selected', 'queued')
              )
            )
        `).run(now, input.uploadAfterEpochMs!);
      }
    }

    if (hasSqliteTable(db, 'sync_conflict_repairs')) {
      if (userChanged) {
        db.prepare('DELETE FROM sync_conflict_repairs').run();
      } else {
        db.prepare('DELETE FROM sync_conflict_repairs WHERE created_at <= ?').run(input.uploadAfterEpochMs!);
      }
    }

    if (hasSqliteTable(db, 'sync_repair_reservations') && userChanged) {
      db.prepare('DELETE FROM sync_repair_reservations').run();
    }

    if (hasSqliteTable(db, 'media_attachments')) {
      const mediaCols = new Set(
        (db.query('PRAGMA table_info(media_attachments)').all() as Array<{ name: string }>).map(col => col.name)
      );
      const originFilter = mediaCols.has('origin') ? "origin = 'native' AND " : '';
      const errorFilter = mediaCols.has('upload_error')
        ? " OR (upload_state = 'failed' AND upload_error IN ('retry_limit', 'account_frozen'))"
        : '';
      const setError = mediaCols.has('upload_error') ? ", upload_error = 'account_switched'" : '';
      const createdFilter = userChanged ? '' : ' AND created_at <= ?';
      const mediaArgs = userChanged ? [] : [input.uploadAfterEpochMs!];
      db.prepare(`
        UPDATE media_attachments
        SET upload_state = 'cancelled'${setError}
        WHERE ${originFilter}(upload_state = 'pending'${errorFilter})${createdFilter}
      `).run(...mediaArgs);
    }

    if (hasSqliteTable(db, 'media_cloud_deletions')) {
      if (userChanged) {
        db.prepare('DELETE FROM media_cloud_deletions').run();
      } else {
        db.prepare('DELETE FROM media_cloud_deletions WHERE queued_at <= ?').run(input.uploadAfterEpochMs!);
      }
    }

    db.prepare(`
      INSERT INTO sync_state (k, v) VALUES ('account_user_id', ?)
      ON CONFLICT(k) DO UPDATE SET v = excluded.v
    `).run(userId);

    // The account that is active now gets back what it had not sent before it was switched away.
    for (const { kind, table } of ACCOUNT_ISOLATION_TARGETS) {
      if (!hasSqliteTable(db, table)) continue;
      db.prepare(`
        UPDATE ${table} SET synced_at = NULL
        WHERE origin_device_id IS NULL AND id IN (
          SELECT CAST(origin_local_id AS INTEGER) FROM sync_account_exclusions
          WHERE kind = ? AND owner_user_id = ? AND held = 1
        )
      `).run(kind, userId);
    }
    db.prepare('UPDATE sync_account_exclusions SET held = 0 WHERE owner_user_id = ? AND held = 1').run(userId);

    let nextUploadAfterMs: number | null = input.uploadAfterEpochMs;
    if (nextUploadAfterMs === null && userChanged) {
      nextUploadAfterMs = maxNativeCreatedAtEpochMs(db);
    }
    if (nextUploadAfterMs !== null) {
      const persisted = storedUploadAfterMs === null
        ? nextUploadAfterMs
        : Math.max(storedUploadAfterMs, nextUploadAfterMs);
      db.prepare(`
        INSERT INTO sync_state (k, v) VALUES ('account_upload_after_epoch', ?)
        ON CONFLICT(k) DO UPDATE SET v = excluded.v
      `).run(String(persisted));
    }

    logger.info('CLOUD_SYNC', 'Reconciled local sync boundary on account switch', {
      userChanged,
      epochTriggered,
      excludedRows,
    });
    return { triggered: true, userChanged, epochTriggered, excludedRows };
  });
  return tx.immediate();
}

interface KindSpec {
  kind: RowKind;
  localTable: string;
  /**
   * Drain SELECT: unsynced NATIVE rows only. Replica rows (origin_device_id
   * NOT NULL) are another device's corpus — pushing them under this device's
   * identity would fork origin attribution, so they are excluded here even
   * if something re-nulls their synced_at.
   */
  selectSql: string;
  /** Exact current-row read used by ack drift reconciliation. */
  selectOneSql: string;
  /** Op body per the SyncApply BODY FIELD MAPPING — values exactly as stored. */
  toBody: (r: LocalRow) => OpBody;
}

function decimalPayload(value: unknown, name: string, nullable = false): string | null {
  if (value === null || value === undefined) {
    if (nullable) return null;
    return '0';
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`cloud sync canonical payload: ${name} must be a non-negative safe integer`);
  }
  return String(value);
}

function jsonPayloadColumn(value: unknown, name: string, expected: 'array' | 'object' | 'observation-list'): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`cloud sync canonical payload: ${name} must be stored JSON text`);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch {
    if (expected === 'observation-list') return decodeLegacyListValue(value);
    throw new Error(`cloud sync canonical payload: ${name} is not valid JSON`);
  }
  if (expected === 'observation-list' && !Array.isArray(parsed)) {
    return decodeLegacyListValue(value, parsed);
  }
  if (expected !== 'object' && !Array.isArray(parsed)) {
    throw new Error(`cloud sync canonical payload: ${name} must decode to an array`);
  }
  if (expected === 'object' && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
    throw new Error(`cloud sync canonical payload: ${name} must decode to an object`);
  }
  return parsed;
}

const contentKindSpecs = (accountSql?: string, exclusions?: Record<RowKind, string>): KindSpec[] => [
  {
    kind: 'observation',
    localTable: 'observations',
    selectSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified, prompt_number,
        discovery_tokens, content_hash, generated_by_model, agent_type, agent_id,
        metadata, merged_into_project, created_at, created_at_epoch
      FROM observations
      WHERE synced_at IS NULL AND origin_device_id IS NULL
        AND ${exclusions?.observation ?? '1'}
      ORDER BY id LIMIT ?`,
    selectOneSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified, prompt_number,
        discovery_tokens, content_hash, generated_by_model, agent_type, agent_id,
        metadata, merged_into_project, created_at, created_at_epoch
      FROM observations
      WHERE id = ? AND origin_device_id IS NULL
        AND ${exclusions?.observation ?? '1'}`,
    toBody: (r) => ({
      memory_session_id: r.memory_session_id ?? null,
      project: r.project ?? 'unknown',
      text: r.text ?? null,
      type: r.type ?? null,
      title: r.title ?? null,
      subtitle: r.subtitle ?? null,
      facts: jsonPayloadColumn(r.facts, 'facts', 'observation-list'),
      narrative: r.narrative ?? null,
      concepts: jsonPayloadColumn(r.concepts, 'concepts', 'observation-list'),
      files_read: jsonPayloadColumn(r.files_read, 'files_read', 'array'),
      files_modified: jsonPayloadColumn(r.files_modified, 'files_modified', 'array'),
      prompt_number: decimalPayload(r.prompt_number, 'prompt_number', true),
      discovery_tokens: decimalPayload(r.discovery_tokens, 'discovery_tokens'),
      content_hash: r.content_hash ?? null,
      generated_by_model: r.generated_by_model ?? null,
      agent_type: r.agent_type ?? null,
      agent_id: r.agent_id ?? null,
      metadata: jsonPayloadColumn(r.metadata, 'metadata', 'object'),
      merged_into_project: r.merged_into_project ?? null,
      created_at: r.created_at ?? null,
      created_at_epoch: decimalPayload(r.created_at_epoch, 'created_at_epoch'),
    }),
  },
  {
    kind: 'summary',
    localTable: 'session_summaries',
    selectSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes, prompt_number,
        discovery_tokens, merged_into_project, created_at, created_at_epoch
      FROM session_summaries
      WHERE synced_at IS NULL AND origin_device_id IS NULL
        AND ${exclusions?.summary ?? '1'}
      ORDER BY id LIMIT ?`,
    selectOneSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes, prompt_number,
        discovery_tokens, merged_into_project, created_at, created_at_epoch
      FROM session_summaries
      WHERE id = ? AND origin_device_id IS NULL
        AND ${exclusions?.summary ?? '1'}`,
    toBody: (r) => ({
      memory_session_id: r.memory_session_id ?? null,
      project: r.project ?? 'unknown',
      request: r.request ?? null,
      investigated: r.investigated ?? null,
      learned: r.learned ?? null,
      completed: r.completed ?? null,
      next_steps: r.next_steps ?? null,
      files_read: jsonPayloadColumn(r.files_read, 'files_read', 'array'),
      files_edited: jsonPayloadColumn(r.files_edited, 'files_edited', 'array'),
      notes: r.notes ?? null,
      prompt_number: decimalPayload(r.prompt_number, 'prompt_number', true),
      discovery_tokens: decimalPayload(r.discovery_tokens, 'discovery_tokens'),
      merged_into_project: r.merged_into_project ?? null,
      created_at: r.created_at ?? null,
      created_at_epoch: decimalPayload(r.created_at_epoch, 'created_at_epoch'),
    }),
  },
  {
    kind: 'prompt',
    localTable: 'user_prompts',
    // memory_session_id/project/platform_source resolve through the same
    // sdk_sessions LEFT JOIN the local viewer uses (SyncApply BODY FIELD
    // MAPPING, kind 'prompt'); memory_session_id may be null — the apply side
    // links orphans later via set_prompt_session. Project uses the explicit
    // `unknown` sentinel because canonical v2 requires it. session_db_id NEVER travels (a
    // device-local rowid, re-resolved on apply).
    //
    // prompt_text is bounded at the SELECT, never after it: a pasted multi-MB
    // prompt must not cross the FFI boundary in full (prompt-text-clamp.ts).
    //
    // ACCEPTED LIMITATION (join-field drift): the body embeds JOINED session
    // fields, but the op's rev covers only the prompt row itself — a later
    // change to the owning session (e.g. a project remap) does not bump
    // prompt revs or re-push prompts, so replicas' embedded copies can lag.
    // Divergence is corrected by the mutation lane (remap_project /
    // set_prompt_session predicates), not the prompt row lane.
    selectSql: `
      SELECT CAST(up.id AS TEXT) AS id, CAST(up.sync_rev AS TEXT) AS sync_rev,
        up.content_session_id AS content_session_id,
        up.prompt_number AS prompt_number,${PROMPT_TEXT_COLUMNS_SQL},
        up.created_at AS created_at, up.created_at_epoch AS created_at_epoch,
        s.memory_session_id AS memory_session_id, s.project AS project,
        s.platform_source AS platform_source
      FROM user_prompts up LEFT JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.synced_at IS NULL AND up.origin_device_id IS NULL AND ${syncablePromptSql('up.native_prompt_id', accountSql)}
        AND ${exclusions?.prompt ?? '1'}
      ORDER BY up.id LIMIT ?`,
    selectOneSql: `
      SELECT CAST(up.id AS TEXT) AS id, CAST(up.sync_rev AS TEXT) AS sync_rev,
        up.content_session_id AS content_session_id,
        up.prompt_number AS prompt_number,${PROMPT_TEXT_COLUMNS_SQL},
        up.created_at AS created_at, up.created_at_epoch AS created_at_epoch,
        s.memory_session_id AS memory_session_id, s.project AS project,
        s.platform_source AS platform_source
      FROM user_prompts up LEFT JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ? AND up.origin_device_id IS NULL AND ${syncablePromptSql('up.native_prompt_id', accountSql)}
        AND ${exclusions?.prompt ?? '1'}`,
    toBody: (r) => ({
      content_session_id: r.content_session_id ?? null,
      prompt_number: decimalPayload(r.prompt_number, 'prompt_number'),
      prompt_text: clampPromptTextForSync(r.prompt_text, r.prompt_text_head),
      created_at: r.created_at ?? null,
      created_at_epoch: decimalPayload(r.created_at_epoch, 'created_at_epoch'),
      memory_session_id: r.memory_session_id ?? null,
      project: r.project ?? 'unknown',
      platform_source: r.platform_source ?? null,
    }),
  },
  {
    kind: 'work_state',
    localTable: 'work_state_entries',
    // The agent's to-do lists and working state (sqlite/work-state.ts): an
    // append-only log, so a row's first revision is normally its whole life.
    // `fields` travels as the object it stores, like observation metadata.
    // Pushed only to a hub whose status lists the kind (hubAcceptsKind).
    selectSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        project, list_name, fields, created_at, created_at_epoch
      FROM work_state_entries
      WHERE synced_at IS NULL AND origin_device_id IS NULL
        AND (? = 1 OR NOT ${sharedWorkListSql('list_name')})
        AND ${exclusions?.work_state ?? '1'}
      ORDER BY id LIMIT ?`,
    selectOneSql: `
      SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev,
        project, list_name, fields, created_at, created_at_epoch
      FROM work_state_entries
      WHERE id = ? AND origin_device_id IS NULL
        AND ${exclusions?.work_state ?? '1'}`,
    toBody: (r) => ({
      project: r.project ?? 'unknown',
      list_name: r.list_name ?? null,
      fields: jsonPayloadColumn(r.fields, 'fields', 'object'),
      created_at: r.created_at ?? null,
      created_at_epoch: decimalPayload(r.created_at_epoch, 'created_at_epoch'),
    }),
  },
];

function accountExclusionsForDb(
  db: Database,
  uploadAfterEpochMs: number | null,
  applyTopOfMindPushGate = true,
): Record<RowKind, string> {
  return {
    observation: accountAllowedNativeSql(db, 'observation', 'observations', uploadAfterEpochMs, applyTopOfMindPushGate),
    summary: accountAllowedNativeSql(db, 'summary', 'session_summaries', uploadAfterEpochMs),
    prompt: accountAllowedNativeSql(db, 'prompt', 'up', uploadAfterEpochMs),
    work_state: accountAllowedNativeSql(db, 'work_state', 'work_state_entries', uploadAfterEpochMs),
  };
}

/**
 * Shared recovery/repair reader uses precisely the normal upload canonical
 * mapping, with the one gate every observation reader carries: top-of-mind
 * observations wait until the hub holds them back from older clients.
 */
export const CONTENT_KIND_SPECS = contentKindSpecs(undefined, {
  observation: topOfMindObservationPushGateSql('observations.project'),
  summary: '1',
  prompt: '1',
  work_state: '1',
});
export function nativeContentSpec(
  db: Database,
  kind: ContentKind,
  account?: string,
  uploadAfterEpochMs?: number | null,
  applyTopOfMindPushGate = true,
) {
  const effectiveUploadAfterMs = readAccountUploadAfterEpochMs(
    db,
    uploadAfterEpochMs == null ? undefined : String(uploadAfterEpochMs),
  );
  const exclusions = accountExclusionsForDb(db, effectiveUploadAfterMs, applyTopOfMindPushGate);
  const specs = contentKindSpecs(kind === 'prompt' ? workspaceAccountSql(db, account) : undefined, exclusions);
  const spec = specs.find(item => item.kind === kind);
  if (!spec) throw new Error('Unsupported content kind');
  return spec;
}

export function getNativeContentOperation(
  db: Database,
  kind: ContentKind,
  id: string,
  deviceId: string,
  revision?: string,
  account?: string,
  uploadAfterEpochMs?: number | null,
) {
  const spec = nativeContentSpec(db, kind, account, uploadAfterEpochMs);
  const row = db.prepare(spec.selectOneSql).get(assertCanonicalDecimal(id)) as LocalRow | undefined;
  if (!row) return null;
  const localRevision = assertCanonicalDecimal(row.sync_rev, { positive: true });
  return { revision: localRevision, operation: buildContentOperation({ kind, originDeviceId: deviceId,
    originLocalId: id, entityRev: revision ?? localRevision, payload: spec.toBody(row) }) };
}

export type CloudSyncSettingKeys = Pick<SettingsDefaults,
  | 'CLAUDE_MEM_CLOUD_SYNC_TOKEN'
  | 'CLAUDE_MEM_CLOUD_SYNC_USER_ID'
  | 'CLAUDE_MEM_CLOUD_SYNC_HUB_URL'
  | 'CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID'
  | 'CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME'
> & Partial<Pick<SettingsDefaults,
  | 'CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE'
  | 'CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS'
  | 'CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH'
  | 'CLAUDE_MEM_WORK_VIEW_SHARED_STATE'
>>;

export interface CloudSyncOptions {
  /** Injectable for tests; defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** settings.json path where a newly resolved device id is persisted. */
  settingsPath?: string;
  /** Override content/mutation drain page size (default 40). */
  contentBatchSize?: number;
  /** Trailing debounce for notify() bursts. */
  debounceMs?: number;
  /**
   * Debounce while the advisory socket is live (plan Phase 4 task 3): with
   * WS fan-out the hub push IS delivery, so the debounce dominates
   * cross-device latency — 1500 ms drops to 250 ms. Toggled via
   * setFastDebounce() by SyncClient's socket-liveness callback.
   */
  fastDebounceMs?: number;
  /** First retry delay after a failed flush; doubles up to backoffMaxMs. */
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  /** Per-request timeout — a hub POST can never hang the drain. Default 90s. */
  requestTimeoutMs?: number;
  /** Deadline for the complete read-only status probe. Default 20s. */
  statusTimeoutMs?: number;
  /** Re-check interval while paused on a 401/403. Default 1h. */
  authRetryMs?: number;
  /** Re-read interval for the hub's content kinds while work_state waits. Default 1h. */
  contentKindsReprobeMs?: number;
  /**
   * sync-health ledger path read by the SessionStart banner. null/omitted =
   * no ledger (tests, out-of-band callers); the worker passes the default.
   */
  healthFilePath?: string | null;
  /** Phase 8 seam: select at most limit durable native identities, never send here.
   * Called only after a complete live sweep makes no progress. One selected page
   * re-enters this same immutable outbox and flush owner before another selection.
   */
  selectBackfillPage?: (limit: number) => ReadonlyArray<{ kind: ContentKind; originLocalId: string }>;
}

export interface CloudSyncStatus {
  configured: boolean;
  deviceId: string;
  pending: { observations: number; summaries: number; prompts: number; workState: number; mutations: number; tombstones: number };
  queue: SyncQueueEvidenceSnapshot & {
    blockedMutation: MutationBlockage | null;
    progress: Record<ContentKind | 'mutation' | 'tombstone', { acknowledged: number; lastAcknowledgedAt: number | null }>;
    backfill: { configured: boolean; pageBudget: number; selected: number };
  };
  quarantine: { count: number; latestReason: string | null };
  /** Pulled hub ops this device set aside because they can never apply here. */
  pullQuarantine: { count: number; latestReason: string | null };
  lastFlushAt: number | null;
  lastError: string | null;
  /** Set while paused on a 401/403; cleared by a successful re-check. */
  authError: { code: SyncAuthFailure['code']; status: number; message: string } | null;
  /** Plain-language summary for UIs: ok / auth_paused / failing. */
  health: { state: SyncHealthState['state']; message: string | null; consecutiveFailures: number; failingSinceAt: number | null };
  hub: {
    checkedAt: number | null;
    reachable: boolean | null;
    epoch: string | null;
    headSeq: string | null;
    projectedSeq: string | null;
    /** Kinds the hub accepts (`content_kinds`); [] for a hub that predates the field; null until probed. */
    contentKinds: string[] | null;
    error: string | null;
  };
}

// The one configured predicate lives beside the hub URL check so the CLI can share it.
export { isCloudSyncConfigured };

/** Checkout authorizes personal prompt history at exactly the cmem.ai SyncHub. */
export function workspaceSyncDestinationAccount(hubUrl: string, userId: string): string {
  return hubUrl.trim().replace(/\/+$/, '') === CANONICAL_CLOUD_SYNC_HUB_URL ? userId : '';
}

/** Scheme and host only: never userinfo, path or query, which can carry secrets. */
function hubUrlForLog(raw: string): { scheme: string | null; host: string | null } {
  try {
    const url = new URL(raw.trim());
    return { scheme: url.protocol.replace(/:$/, ''), host: url.host };
  } catch {
    return { scheme: null, host: null };
  }
}

interface HubStatusProbeResult {
  reachable: boolean;
  error: Error | null;
  authFailure: SyncAuthFailure | null;
  syncMode: string | null;
}

export class CloudSync {
  readonly recovery: SyncRecovery;
  private readonly db: Database;
  private readonly token: string;
  private readonly userId: string;
  private readonly accountSql: string | undefined;
  private readonly settingsUploadAfterEpochRaw: string | undefined;
  private readonly contentKinds: KindSpec[];
  /** Validated request URL; '' when the setting is empty or refused. */
  private readonly hubUrl: string;
  /** The setting is non-empty (sync is configured), even if it was refused. */
  private readonly hubUrlSet: boolean;
  /** Why a non-empty hub URL was refused; null when it is usable or empty. */
  private readonly hubUrlRefusal: string | null;
  private readonly deviceName: string;
  private readonly sharedWorkWritesEnabled: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly settingsPath: string;
  private readonly debounceMs: number;
  private readonly fastDebounceMs: number;
  private readonly backoffInitialMs: number;
  private readonly backoffMaxMs: number;
  private readonly contentBatchSize: number;
  private readonly requestTimeoutMs: number;
  private readonly statusTimeoutMs: number;
  private statusProbePromise: Promise<HubStatusProbeResult> | null = null;
  private contentKindsCheckedAt: number | null = null;
  private historyScopeCache: { at: number; count: number | null } | null = null;
  private historyScopeReader: SyncHistoryScopeReader | null = null;
  private historyScopePending: Promise<number | null> | null = null;
  private queueEvidenceReader: SyncQueueEvidenceReader | null = null;
  private blockedMutation: MutationBlockage | null = null;
  private blockedMutationScope: { mutation: CanonicalMutation; rev: string } | null = null;
  private readonly selectBackfillPage: CloudSyncOptions['selectBackfillPage'];
  private backfillSelected = 0;
  private readonly queueProgress = Object.fromEntries(['observation', 'summary', 'prompt', 'work_state', 'mutation', 'tombstone']
    .map(kind => [kind, { acknowledged: 0, lastAcknowledgedAt: null }])) as CloudSyncStatus['queue']['progress'];
  private readonly authRetryMs: number;
  private readonly contentKindsReprobeMs: number;
  private readonly healthFilePath: string | null;

  /** '' when unconfigured or when device-id resolution failed closed. */
  private deviceId = '';
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private nextBackoffMs: number;
  /**
   * Ops the hub acked during the current flush, counted where acks are
   * stamped, so a page split across several requests still counts.
   */
  private ackedOpsThisFlush = 0;
  private flushing = false;
  private flushAgainRequested = false;
  /** The running flush, so a caller can wait for it instead of only marking a re-run. */
  private flushRun: Promise<void> | null = null;
  private stopped = false;
  private lastFlushAt: number | null = null;
  private lastError: string | null = null;
  private authFailure: SyncAuthFailure | null = null;
  private consecutiveFailures = 0;
  private failingSinceAt: number | null = null;
  private lastHealthWrite: { state: SyncHealthState['state']; code: string | null; at: number } | null = null;
  /** #4086: rejections per operation_sha256 (in-memory; restart re-counts). */
  private readonly poisonRejections = new Map<string, number>();
  private poisonQuarantinesThisFlush = 0;
  private hubStatus: CloudSyncStatus['hub'] = {
    checkedAt: null,
    reachable: null,
    epoch: null,
    headSeq: null,
    projectedSeq: null,
    contentKinds: null,
    error: null,
  };
  /** True while SyncClient's advisory socket is live (setFastDebounce). */
  private fastDebounce = false;
  /**
   * head_seq piggyback (plan Phase 3 task 3): every push response carries the
   * hub's head_seq; SyncClient registers here so a push that reveals unseen
   * remote ops triggers a pull without waiting for the poll timer.
   */
  private headSeqListener: ((headSeq: string) => void) | null = null;
  /**
   * X-Sync-Mode piggyback (plan Phase 5 task 2 — the kill switch): while the
   * hub's kill switch is tripped, EVERY HTTP sync response carries
   * `X-Sync-Mode: poll`. Pushes are CloudSync's fetches, so this listener
   * (wired to SyncClient.onSyncModeHint, same thin-callback shape as
   * head_seq) is how the push surface reports the mode — 'poll' drops the
   * advisory socket; the header disappearing restores it.
   */
  private syncModeListener: ((mode: string | null) => void) | null = null;

  constructor(db: Database, settings: CloudSyncSettingKeys, options: CloudSyncOptions = {}) {
    this.db = db;
    this.token = settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '';
    this.userId = settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID ?? '';
    // Launch contract: the Hub URL has no default. Empty means sync is off;
    // there is no application-API or per-kind fallback lane. A value that
    // cannot carry the bearer token safely stays configured (the outbox is
    // kept and the device id resolved) but sends nothing, and says why.
    const hub = checkCloudSyncHubUrl(settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);
    this.hubUrl = hub.url;
    this.hubUrlSet = (settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL ?? '').trim() !== '';
    this.hubUrlRefusal = this.isConfigured() ? hub.refusal : null;
    this.settingsUploadAfterEpochRaw = settings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH;
    if (this.isConfigured()) {
      reconcileSyncAccountBoundary(db, {
        userId: this.userId,
        uploadAfterEpochMs: parseUploadAfterEpochMs(this.settingsUploadAfterEpochRaw),
        detectUserChange: true,
      });
    }
    this.accountSql = workspaceAccountSql(db, this.workspaceSyncAccount());
    this.contentKinds = this.getContentKinds();
    // What a hub said about holding back top-of-mind observations is learned
    // again from this hub's status, before any of them is pushed.
    this.recordHubHoldsBackTopOfMindObservations(false);
    // Human-readable device label for the dashboard's Devices panel.
    this.deviceName = (settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME || hostname() || '').slice(0, 80);
    this.sharedWorkWritesEnabled = settings.CLAUDE_MEM_WORK_VIEW_SHARED_STATE === 'true';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.settingsPath = options.settingsPath ?? USER_SETTINGS_PATH;
    this.debounceMs = options.debounceMs ?? 1_500;
    this.fastDebounceMs = options.fastDebounceMs ?? 250;
    this.backoffInitialMs = options.backoffInitialMs ?? 30_000;
    this.backoffMaxMs = options.backoffMaxMs ?? 600_000;
    this.contentBatchSize = options.contentBatchSize ?? parseContentBatchSize(
      settings.CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE,
    );
    this.requestTimeoutMs = options.requestTimeoutMs ?? parseRequestTimeoutMs(
      settings.CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS,
    );
    this.statusTimeoutMs = options.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;
    this.authRetryMs = options.authRetryMs ?? DEFAULT_AUTH_RETRY_MS;
    this.contentKindsReprobeMs = options.contentKindsReprobeMs ?? CONTENT_KINDS_REPROBE_MS;
    this.healthFilePath = options.healthFilePath ?? null;
    this.selectBackfillPage = options.selectBackfillPage;
    this.nextBackoffMs = this.backoffInitialMs;

    if (this.isConfigured()) {
      this.deviceId = this.resolveDeviceId(settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID ?? '');
    }
    if (this.hubUrlRefusal) {
      this.lastError = this.hubUrlRefusal;
      this.hubStatus.error = this.hubUrlRefusal;
      logger.warn('CLOUD_SYNC', `${this.hubUrlRefusal}; nothing is sent until CLAUDE_MEM_CLOUD_SYNC_HUB_URL is fixed, and queued uploads stay on this device`,
        hubUrlForLog(settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL ?? ''));
    }
    this.recovery = new SyncRecovery(db, this.deviceId, {
      snapshotNative: (kind, id) => getNativeContentOperation(
        db, kind, id, this.deviceId, undefined, this.workspaceSyncAccount(), this.effectiveUploadAfterEpochMs(),
      ),
      flags: () => this.recoveryFlags(),
    });
  }

  private effectiveUploadAfterEpochMs(): number | null {
    return readAccountUploadAfterEpochMs(this.db, this.settingsUploadAfterEpochRaw);
  }

  private getContentKinds(applyTopOfMindPushGate = true): KindSpec[] {
    return contentKindSpecs(this.accountSql, accountExclusionsForDb(this.db, this.effectiveUploadAfterEpochMs(), applyTopOfMindPushGate));
  }

  /** Configured ⇔ token AND user id AND hub URL are all non-empty (isCloudSyncConfigured). */
  isConfigured(): boolean {
    return this.token !== '' && this.userId !== '' && this.hubUrlSet;
  }

  /** The validated hub URL for token-bearing clients, or null when it is refused or empty. */
  requestHubUrl(): string | null {
    return this.isConfigured() && this.hubUrl !== '' ? this.hubUrl : null;
  }

  workspaceSyncAccount(): string { return workspaceSyncDestinationAccount(this.hubUrl, this.userId); }

  recoveryFlags(): SyncQueueFlags {
    return {
      deviceId: this.deviceId,
      workspaceAccount: this.workspaceSyncAccount(),
      sharedWorkWritesEnabled: this.sharedWorkWritesEnabled,
      workStateSupported: this.hubAcceptsKind('work_state'),
      uploadAfterEpochMs: this.effectiveUploadAfterEpochMs(),
    };
  }

  /** Configured AND holding a usable device id (resolution can fail closed). */
  private hasIdentity(): boolean {
    return this.isConfigured() && this.deviceId !== '';
  }

  /** Holding an identity AND a hub URL that may carry the token: the only state that sends. */
  private isActive(): boolean {
    return this.hasIdentity() && this.hubUrl !== '';
  }

  /** SyncClient wiring: called with head_seq after every successful push. */
  setHeadSeqListener(listener: ((headSeq: string) => void) | null): void {
    this.headSeqListener = listener;
  }

  /**
   * SyncClient wiring (plan Phase 5 task 2): called with the raw
   * `X-Sync-Mode` header value. A present header is reported from ANY
   * response status; null ("cleared") is reported only from OK responses —
   * header absence on an error response is ambiguous and suppressed at
   * this source (SyncClient.onSyncModeHint contract). Never called on
   * network failure (no response, no signal).
   */
  setSyncModeListener(listener: ((mode: string | null) => void) | null): void {
    this.syncModeListener = listener;
  }

  /**
   * SyncClient wiring (plan Phase 4 task 3): while the advisory socket is
   * live the push debounce drops to fastDebounceMs (250 ms) — fan-out makes
   * the push itself the delivery, so the debounce dominates latency. Wrong
   * in either direction is harmless: it only changes WHEN a flush runs.
   */
  setFastDebounce(fast: boolean): void {
    this.fastDebounce = fast === true;
  }

  /**
   * Kick one non-blocking catch-up flush for eligible post-launch writes.
   * The v47 launch baseline is deliberately stamped/excluded and is not a
   * historical corpus to upload.
   */
  start(): void {
    if (!this.isActive()) {
      logger.debug('CLOUD_SYNC', 'Cloud sync inactive; start() skipped', {
        configured: this.isConfigured(),
        tokenLength: this.token.length, // never the token itself
      });
      return;
    }
    logger.info('CLOUD_SYNC', 'Cloud sync active — kicking post-launch catch-up drain', {
      hubUrl: this.hubUrl,
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      tokenLength: this.token.length, // never the token itself
    });
    // flush() drops reminted-device stale outbox snapshots before drain.
    void this.flush();
  }

  /**
   * Write-site nudge. Trailing debounce coalesces write bursts into one
   * flush. Must never block or throw into the caller's write path.
   */
  notify(): void {
    try {
      if (this.stopped || !this.isActive()) return;
      // #4231: write-site nudges must not bypass an in-flight 429/5xx backoff.
      // The retry timer owns the next flush; mark a follow-up so a success
      // path (or the timer itself) still drains rows written during the wait.
      if (this.retryTimer) {
        this.flushAgainRequested = true;
        return;
      }
      this.armFlushTimer(this.fastDebounce ? this.fastDebounceMs : this.debounceMs);
    } catch (error) {
      // notify() is called from write paths — swallow everything.
      try {
        logger.debug('CLOUD_SYNC', 'notify() failed (non-blocking)', {}, error instanceof Error ? error : new Error(String(error)));
      } catch { /* logging must never propagate into a write path */ }
    }
  }

  /**
   * Drain eligible unsynced work in bounded per-kind turns. Deletes lead their
   * kind; old affected snapshots precede a mutation and new affected rows wait
   * for its ack. Unrelated work can advance while that prerequisite drains.
   * Single-flight: a flush arriving while one is running marks a re-run
   * instead of overlapping, so rows written mid-flush are still picked up.
   * Never rejects.
   */
  async flush(): Promise<void> {
    if (this.stopped || !this.isActive()) return;
    if (this.flushing) {
      this.flushAgainRequested = true;
      return;
    }
    const run = this.runFlush();
    this.flushRun = run;
    try {
      await run;
    } finally {
      if (this.flushRun === run) this.flushRun = null;
    }
  }

  /**
   * Flush and wait until the drain that covers rows written before this call
   * has finished. flush() returns at once while another flush runs (it only
   * marks a re-run), so a caller reporting what the hub acknowledged would read
   * the counts too early. The running flush re-runs its drain loop for that
   * mark before it settles, so awaiting it covers the rows. Returns false when
   * `deadlineMs` passed first; the flush keeps going and the rows stay queued.
   */
  async flushUntilIdle(deadlineMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), deadlineMs); });
    try {
      const running = this.flushRun;
      if (running) this.flushAgainRequested = true;
      const drained = running ?? this.flush();
      return await Promise.race([drained.then(() => true as const), deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async runFlush(): Promise<void> {
    this.flushing = true;
    // A hub draining a backlog under contention (projection_busy) acks some
    // requests and refuses the next. That is progress, not a failing hub, so
    // a flush that got any op acked retries from the initial delay instead of
    // doubling toward the maximum.
    this.ackedOpsThisFlush = 0;
    try {
      if (this.authFailure) {
        // Paused on 401/403: one cheap authenticated status GET decides
        // whether to resume (renewed plan) or keep waiting. No op pushes.
        await this.probeHubStatus();
        if (this.stopped) return;
        if (this.authFailure) {
          this.scheduleRetry(this.authRetryMs);
          return;
        }
      }
      this.poisonQuarantinesThisFlush = 0;
      this.dropStaleOriginDeviceIdSnapshots();
      this.discardPrivatePromptRetries();
      let backfillPageSelected = false;
      let backfillMadeProgress = false;
      let capabilityProbeError: Error | null = null;
      do {
        this.flushAgainRequested = false;
        capabilityProbeError = null;
        // One status GET learns which kinds this hub accepts (hubAcceptsKind)
        // before anything work_state is sent, saved snapshots included.
        if ((this.hasPendingWorkState() || this.hasWaitingTopOfMindObservations()) && this.shouldProbeContentKinds()) {
          const probe = await this.probeHubStatus();
          if (this.stopped) return;
          if (this.authFailure) return;
          // The kinds every hub accepts still drain below, so a broken status
          // route alone never holds them back. The flush then fails and retries.
          capabilityProbeError = probe.error;
        }
        let progressed: boolean;
        do {
          progressed = await this.drainMutationPage();
          for (const kind of this.getContentKinds()) {
            if (this.stopped) return;
            if (this.hubAcceptsKind(kind.kind)) progressed = await this.drainContentPage(kind) || progressed;
          }
          // Only one historical page may enter the outbox, and only when live
          // work has yielded. The next sweep always gives every live lane a turn.
          if (!progressed && !this.blockedMutation && !backfillPageSelected) {
            backfillPageSelected = true;
            const page = this.snapshotBackfillPage();
            progressed = page.selected > 0;
            // A page of changed items sends nothing but frees the items behind
            // it, so it still arms the continuation below.
            backfillMadeProgress = progressed || page.settled > 0;
          }
        } while (progressed && !this.stopped);
      } while (this.flushAgainRequested && !this.stopped);
      if (this.stopped) return; // shutdown mid-flush — skip success bookkeeping
      if (capabilityProbeError) throw capabilityProbeError;
      this.lastFlushAt = Date.now();
      this.lastError = null;
      this.recordFlushSuccess();
      this.resetBackoff();
      // Keep selected jobs progressing on otherwise idle devices. This timer
      // re-enters the same flush owner and live sweep; it never sends directly.
      if (backfillMadeProgress && this.recovery.hasPendingSelection()) this.armFlushTimer(1000);
      this.scheduleContentKindsRecheck();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.lastError = friendlySyncError(err.message);
      if (err instanceof HubHttpError && err.authFailure) {
        this.lastError = err.authFailure.message;
        this.enterAuthPause(err.authFailure, err);
        this.scheduleRetry(this.authRetryMs);
        return;
      }
      // Rows stay NULL — retried by the backoff timer below and on next notify().
      const retryAfterMs = err instanceof HubHttpError ? err.retryAfterMs : null;
      if (this.ackedOpsThisFlush > 0) this.resetBackoff();
      this.recordFlushFailure(err);
      logger.warn('CLOUD_SYNC', 'Cloud sync flush failed; unsynced rows remain queued', {
        retryInMs: Math.max(this.nextBackoffMs, retryAfterMs ?? 0),
        status: err instanceof HubHttpError ? err.status : undefined,
        consecutiveFailures: this.consecutiveFailures,
      }, err);
      this.scheduleRetry(retryAfterMs ?? 0);
    } finally {
      this.flushing = false;
    }
  }

  belongsToAccount(userId: string): boolean {
    return !!userId && this.userId === userId;
  }

  status(): CloudSyncStatus {
    this.queueEvidenceReader ??= new SyncQueueEvidenceReader(this.db.filename);
    return {
      configured: this.isConfigured(),
      deviceId: this.deviceId,
      pending: {
        observations: this.countPending('observations'),
        summaries: this.countPending('session_summaries'),
        prompts: this.countPending('user_prompts'),
        workState: this.countPending('work_state_entries'),
        mutations: this.countPendingMutations(),
        tombstones: this.countPendingTombstones(),
      },
      queue: {
        ...this.queueEvidenceReader.getSnapshot(this.recoveryFlags()),
        blockedMutation: this.blockedMutation ? { ...this.blockedMutation } : null,
        progress: structuredClone(this.queueProgress),
        backfill: { configured: this.recovery.available || !!this.selectBackfillPage, pageBudget: this.contentBatchSize, selected: this.backfillSelected },
      },
      quarantine: this.quarantineStatus(),
      pullQuarantine: this.pullQuarantineStatus(),
      lastFlushAt: this.lastFlushAt,
      lastError: this.lastError,
      authError: this.authFailure
        ? { code: this.authFailure.code, status: this.authFailure.status, message: this.authFailure.message }
        : null,
      health: {
        state: this.healthStateName(),
        message: this.authFailure?.message ?? this.hubUrlRefusal ?? (this.consecutiveFailures > 0 ? this.lastError : null),
        consecutiveFailures: this.consecutiveFailures,
        failingSinceAt: this.failingSinceAt,
      },
      hub: { ...this.hubStatus },
    };
  }

  private healthStateName(): SyncHealthState['state'] {
    if (this.authFailure) return 'auth_paused';
    return this.consecutiveFailures > 0 || this.hubUrlRefusal ? 'failing' : 'ok';
  }

  /** 401/403: stop the retry ladder, keep one clear status, log once per cause. */
  private enterAuthPause(failure: SyncAuthFailure, err?: Error): void {
    const changed = this.authFailure?.code !== failure.code;
    this.authFailure = failure;
    // The ladder is irrelevant while paused; start fresh after recovery.
    this.nextBackoffMs = this.backoffInitialMs;
    // warn, not error: a rejected token or lapsed plan is an expected server
    // answer, and logger.error would ship it to error tracking on every start.
    if (changed) {
      logger.warn('CLOUD_SYNC', 'Cloud sync paused: the sync server rejected this device\'s credentials', {
        code: failure.code,
        status: failure.status,
        recheckInMs: this.authRetryMs,
        action: failure.message,
      }, err);
    }
    this.writeHealth(true);
  }

  private exitAuthPause(): void {
    if (!this.authFailure) return;
    logger.info('CLOUD_SYNC', 'Cloud sync credentials accepted again; resuming uploads', {
      previousCode: this.authFailure.code,
    });
    this.authFailure = null;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.writeHealth(true);
    // Drain whatever queued up while paused (outside the probe's call stack).
    if (!this.flushing && !this.stopped) {
      const timer = setTimeout(() => { void this.flush(); }, 0);
      (timer as { unref?: () => void }).unref?.();
    }
  }

  private recordFlushSuccess(): void {
    const wasUnhealthy = this.consecutiveFailures > 0 || this.authFailure !== null;
    this.consecutiveFailures = 0;
    this.failingSinceAt = null;
    this.authFailure = null;
    this.poisonRejections.clear();
    if (wasUnhealthy || this.lastHealthWrite === null || this.lastHealthWrite.state !== 'ok') {
      this.writeHealth(true);
    }
  }

  private recordFlushFailure(err: Error): void {
    const now = Date.now();
    this.consecutiveFailures++;
    this.failingSinceAt ??= now;
    if (this.consecutiveFailures === 1 || this.consecutiveFailures % 20 === 0) {
      // A failure streak is otherwise a stream of warn lines nobody reads;
      // make the start (and every 20th) an error with the plain cause.
      logger.error('CLOUD_SYNC', 'Cloud sync is failing; memories stay queued locally', {
        consecutiveFailures: this.consecutiveFailures,
        status: err instanceof HubHttpError ? err.status : undefined,
        error: this.lastError,
      });
    }
    this.writeHealth(false);
  }

  /** Persist the ledger on state/code transitions, throttled while a streak continues. */
  private writeHealth(force: boolean): void {
    if (!this.healthFilePath) return;
    const now = Date.now();
    const state = this.healthStateName();
    const code = this.authFailure?.code ?? null;
    const last = this.lastHealthWrite;
    if (
      !force && last && last.state === state && last.code === code
      && now - last.at < HEALTH_WRITE_THROTTLE_MS
    ) {
      return;
    }
    this.lastHealthWrite = { state, code, at: now };
    writeSyncHealth({
      state,
      code,
      message: this.authFailure?.message ?? (state === 'failing' ? this.lastError : null),
      consecutiveFailures: this.consecutiveFailures,
      failingSinceAt: this.failingSinceAt,
      lastErrorAt: state === 'ok' ? null : now,
      lastSuccessAt: this.lastFlushAt,
      updatedAt: now,
    }, this.healthFilePath);
  }

  /**
   * Status for the local `/api/sync/status` route. Even with an empty queue,
   * authenticate directly against SyncHub so "nothing to upload" cannot be
   * mistaken for a working connection. This is a read-only Hub status GET:
   * it never appends an operation or advances a client cursor.
   */
  async statusWithHubProbe(): Promise<CloudSyncStatus> {
    if (!this.stopped && this.isActive()) {
      await this.probeHubStatus(false);
    }
    return this.status();
  }

  /**
   * Content kinds the hub advertises in GET /v1/sync/status (`content_kinds`).
   * A kind the hub has not listed is never pushed: its rows wait, unsynced, for
   * a hub that accepts them. Without this an older hub would refuse the op by
   * name and the poison-op threshold (#4086) would dead-letter the row for
   * good. The three launch kinds predate the field and are always accepted.
   */
  private hubAcceptsKind(kind: ContentKind): boolean {
    if (kind !== 'work_state') return true;
    return this.hubStatus.contentKinds?.includes(kind) ?? false;
  }

  /**
   * Ask the hub which kinds it accepts before pushing one it may not: when it
   * has never been asked, and again once an hour whichever way it answered,
   * since a hub can start or stop listing work_state at any time (a hub
   * upgrade, a per-account server setting). Callers ask only while work_state
   * is pending (hasPendingWorkState).
   */
  private shouldProbeContentKinds(): boolean {
    if (this.hubStatus.contentKinds === null || this.contentKindsCheckedAt === null) return true;
    return Date.now() - this.contentKindsCheckedAt >= this.contentKindsReprobeMs;
  }

  /**
   * Top-of-mind observations wait, unpushed, until the hub's status lists
   * `top-of-mind-observations` in `capabilities` (it holds them back from
   * older clients). While any wait, the status is re-read like work_state's.
   * A saved snapshot or a selected recovery item waits too, though its native
   * row can already be stamped synced.
   */
  private hasWaitingTopOfMindObservations(): boolean {
    try {
      return this.db.prepare(`SELECT 1 FROM observations
        WHERE project = '${TOP_OF_MIND_PROJECT}' AND origin_device_id IS NULL
          AND (synced_at IS NULL OR CAST(id AS TEXT) IN
            (SELECT origin_local_id FROM sync_content_outbox WHERE kind = 'observation' AND deleted = 0))
          AND NOT EXISTS (SELECT 1 FROM sync_state WHERE k = ? AND v = '1')
        LIMIT 1`).get(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY) !== null
        || this.recovery.hasSelectedWaitingTopOfMindObservation();
    } catch {
      // [ANTI-PATTERN IGNORED]: a database without these tables has nothing waiting.
      return false;
    }
  }

  /** The hub's word on the top-of-mind holdback, kept where every upload reader's SQL reads it. */
  private recordHubHoldsBackTopOfMindObservations(holds: boolean): void {
    try {
      if (holds) {
        this.db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
          .run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY, '1');
      } else {
        this.db.prepare('DELETE FROM sync_state WHERE k = ?').run(HUB_HOLDS_BACK_TOP_OF_MIND_OBSERVATIONS_KEY);
      }
    } catch (error) {
      logger.debug('CLOUD_SYNC', 'Could not record the hub top-of-mind holdback', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Native, frozen, and explicitly selected historical work-state all need capability discovery. */
  private hasPendingWorkState(): boolean {
    return this.countPending('work_state_entries') > 0
      || this.recovery.hasSelectedWorkState()
      || this.db.prepare(`SELECT 1 FROM sync_content_outbox o WHERE o.kind = 'work_state'
        AND ${this.sharedWorkAllowedSql("json_extract(o.body, '$.payload.list_name')")}
        AND ${frozenAccountAllowedSql(this.db, 'work_state', 'work_state_entries', 'o', this.effectiveUploadAfterEpochMs())}
        LIMIT 1`).get() !== null;
  }

  /** Consumer-first rollout: keep previously queued internal records durable but unsent while disabled. */
  private sharedWorkAllowedSql(listExpression: string): string {
    return this.sharedWorkWritesEnabled ? '1' : `NOT ${sharedWorkListSql(listExpression)}`;
  }

  /**
   * An idle device runs no flush, so work_state waiting on a hub that does not
   * list the kind, or top-of-mind observations waiting on one that does not hold
   * them back, would never be re-checked. After a successful flush that leaves
   * either waiting, arm the flush timer for the next hourly
   * re-check; a write's notify() replaces it with its short debounce, and that
   * flush arms it again.
   */
  private scheduleContentKindsRecheck(): void {
    if (this.stopped || this.debounceTimer || this.retryTimer
      || !(this.hasPendingWorkState() || this.hasWaitingTopOfMindObservations())) return;
    const sinceCheckMs = this.contentKindsCheckedAt === null
      ? this.contentKindsReprobeMs
      : Date.now() - this.contentKindsCheckedAt;
    this.armFlushTimer(Math.max(this.contentKindsReprobeMs - sinceCheckMs, 0));
  }

  /** The one pending-flush timer: notify()'s debounce or the hourly content-kinds re-check. */
  private armFlushTimer(delayMs: number): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    const timer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush();
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    this.debounceTimer = timer;
  }

  private async probeHubStatus(recover = true): Promise<HubStatusProbeResult> {
    if (!this.statusProbePromise) {
      this.statusProbePromise = this.runHubStatusProbe().finally(() => {
        this.statusProbePromise = null;
      });
    }
    const result = await this.statusProbePromise;
    // The public status route is observational. Lifecycle callers own recovery.
    if (recover && !this.stopped) {
      if (result.syncMode !== null || result.reachable) this.emitSyncMode(result.syncMode);
      if (result.reachable) this.exitAuthPause();
      else if (result.authFailure) {
        this.lastError = result.authFailure.message;
        this.enterAuthPause(result.authFailure, result.error ?? undefined);
        this.scheduleRetry(this.authRetryMs);
      }
    }
    return result;
  }

  /** Historical eligibility only; no row is marked or queued by this cached inventory. */
  historicalExcludedCount(now = Date.now()): Promise<number | null> {
    if (this.stopped) return Promise.resolve(null);
    if (this.historyScopeCache && now >= this.historyScopeCache.at && now - this.historyScopeCache.at < 300_000) return Promise.resolve(this.historyScopeCache.count);
    if (this.historyScopePending) return this.historyScopePending;
    this.historyScopeReader ??= new SyncHistoryScopeReader(this.db.filename);
    this.historyScopePending = this.historyScopeReader.read().then(count => {
      if (!this.stopped) this.historyScopeCache = { at: now, count };
      return count;
    }).finally(() => { this.historyScopePending = null; });
    return this.historyScopePending;
  }

  private async runHubStatusProbe(): Promise<HubStatusProbeResult> {
    let checkedAt = Date.now();
    let syncMode: string | null = null;
    try {
      const signal = AbortSignal.timeout(this.statusTimeoutMs);
      const response = await this.fetchImpl(`${this.hubUrl}/v1/sync/status`, {
        method: 'GET',
        redirect: 'error',
        headers: {
          'Authorization': `Bearer ${this.token}`,
          'X-User-Id': this.userId,
          'X-Device-Id': this.deviceId,
          ...(this.deviceName ? { 'X-Device-Name': this.deviceName } : {}),
          [SYNC_CAPABILITIES_HEADER]: SYNC_CAPABILITIES,
        },
        signal,
      });
      checkedAt = Date.now();
      syncMode = response.headers.get('X-Sync-Mode');
      if (!response.ok) {
        const rawBody = await readSyncErrorBody(response).catch(() => '');
        const body = rawBody.slice(0, 200);
        throw new HubHttpError(
          'sync hub status',
          response.status,
          body,
          hubRetryAfterMs(response.status, body, response.headers.get('Retry-After')),
          rawBody,
        );
      }

      let parsed: unknown;
      try {
        parsed = await readSyncJson<unknown>(response);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (!(error instanceof SyntaxError)) throw error;
        throw new Error('sync hub status: response is not JSON');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('sync hub status: response must be an object');
      }
      const record = parsed as Record<string, unknown>;
      if (record.protocol_version !== 2) {
        throw new Error('sync hub status: response requires protocol_version 2');
      }
      if (
        typeof record.epoch !== 'string'
        || typeof record.head_seq !== 'string'
        || typeof record.projected_seq !== 'string'
      ) {
        throw new Error('sync hub status: response requires decimal-string epoch/head_seq/projected_seq');
      }
      const epoch = assertCanonicalDecimal(record.epoch, { positive: true });
      const headSeq = assertCanonicalDecimal(record.head_seq);
      const projectedSeq = assertCanonicalDecimal(record.projected_seq);
      if (compareCanonicalDecimals(projectedSeq, headSeq) > 0) {
        throw new Error('sync hub status: projected_seq exceeds head_seq');
      }
      // A hub that predates `content_kinds` accepts only the launch kinds.
      const contentKinds = Array.isArray(record.content_kinds)
        ? record.content_kinds.filter((kind): kind is string => typeof kind === 'string')
        : [];
      // A hub without `capabilities` holds back nothing, so top-of-mind observations stay local.
      const capabilities = Array.isArray(record.capabilities)
        ? record.capabilities.filter((value): value is string => typeof value === 'string')
        : [];
      if (!this.stopped) {
        this.recordHubHoldsBackTopOfMindObservations(capabilities.includes(TOP_OF_MIND_OBSERVATIONS_CAPABILITY));
      }
      this.contentKindsCheckedAt = checkedAt;
      this.hubStatus = {
        checkedAt,
        reachable: true,
        epoch,
        headSeq,
        projectedSeq,
        contentKinds,
        error: null,
      };
      return { reachable: true, error: null, authFailure: null, syncMode };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const authFailure = err instanceof HubHttpError ? err.authFailure : null;
      const raw = error instanceof Error ? friendlySyncError(error.message) : String(error);
      const safe = this.token === '' ? raw : raw.split(this.token).join('[REDACTED]');
      this.hubStatus = {
        checkedAt: Date.now(),
        reachable: false,
        epoch: null,
        headSeq: null,
        projectedSeq: null,
        // What the hub accepted last time still holds; an outage changes nothing.
        contentKinds: this.hubStatus.contentKinds,
        error: safe,
      };
      return { reachable: false, error: err, authFailure, syncMode };
    }
  }

  /**
   * Queue and apply a local content deletion atomically. The tombstone stays
   * durable in sync_content_outbox until Hub projection acknowledges it.
   */
  queueDelete(kind: RowKind, originLocalId: string, deletedAt = new Date().toISOString()): string {
    if (!this.hasIdentity()) throw new Error('cloud sync must be configured before queueDelete');
    assertCanonicalDecimal(originLocalId);
    const entityId = stableDocumentId(kind, this.deviceId, originLocalId);
    const table = TABLE_BY_KIND[kind];
    const effectiveUploadAfterMs = this.effectiveUploadAfterEpochMs();
    let entityRev = '0';
    let localOnlyDelete = false;
    const tx = this.db.transaction(() => {
      const local = this.db.prepare(
        `SELECT CAST(sync_rev AS TEXT) AS entity_rev, ${asMs('created_at_epoch')} AS created_at_ms
         FROM ${table} WHERE id = ? AND origin_device_id IS NULL`
      ).get(originLocalId) as { entity_rev: string; created_at_ms: number } | null | undefined;

      const acctExclusion = hasSqliteTable(this.db, 'sync_account_exclusions')
        ? (this.db.prepare(
            'SELECT through_rev FROM sync_account_exclusions WHERE kind = ? AND origin_local_id = ?'
          ).get(kind, originLocalId) as { through_rev: string } | null | undefined)
        : null;

      const excludedByLedger = acctExclusion != null && (
        !local
        || compareCanonicalDecimals(
          acctExclusion.through_rev,
          assertCanonicalDecimal(local.entity_rev, { positive: true }),
        ) >= 0
      );
      const excludedByEpoch = effectiveUploadAfterMs !== null
        && local != null
        && local.created_at_ms <= effectiveUploadAfterMs;

      const ownedByActiveAccount = acctExclusion != null && this.db.prepare(
        `SELECT 1 WHERE ${ownedByActiveAccountSql('?', '?')}`
      ).get(kind, originLocalId) != null;

      if ((excludedByLedger || excludedByEpoch) && !ownedByActiveAccount) {
        localOnlyDelete = true;
        entityRev = local?.entity_rev ?? acctExclusion?.through_rev ?? '0';
        this.db.prepare('DELETE FROM sync_content_outbox WHERE entity_id = ?').run(entityId);
        this.db.prepare(`DELETE FROM ${table} WHERE id = ? AND origin_device_id IS NULL`).run(originLocalId);
        if (hasSqliteTable(this.db, 'sync_account_exclusions')) {
          this.db.prepare('DELETE FROM sync_account_exclusions WHERE kind = ? AND origin_local_id = ?')
            .run(kind, originLocalId);
        }
        this.recovery.recordDeletion(entityId);
        return;
      }

      const revisions: string[] = [];
      if (local) revisions.push(local.entity_rev);
      const head = this.db.prepare(
        'SELECT entity_rev FROM sync_entity_heads WHERE entity_id = ?'
      ).get(entityId) as { entity_rev: string } | undefined;
      if (head) revisions.push(head.entity_rev);
      const repair = reservedRepair(this.db, entityId);
      if (repair) revisions.push(repair.entity_rev);
      const pending = this.db.prepare(
        'SELECT entity_rev FROM sync_content_outbox WHERE entity_id = ?'
      ).all(entityId) as Array<{ entity_rev: string }>;
      revisions.push(...pending.map(row => row.entity_rev));
      entityRev = incrementCanonicalDecimal(this.maxDecimal(revisions));

      const op = buildContentOperation({
        kind,
        originDeviceId: this.deviceId,
        originLocalId,
        entityRev,
        payload: null,
        deleted: true,
        deletedAt,
      });
      // A delete supersedes any not-yet-sent/sent-but-unacked live snapshot.
      // The immutable bytes may already exist at the Hub; the higher-rev
      // tombstone is the only safe way to supersede them there.
      this.db.prepare(
        'DELETE FROM sync_content_outbox WHERE entity_id = ? AND deleted = 0'
      ).run(entityId);
      this.db.prepare(`
        INSERT INTO sync_content_outbox
          (entity_id, kind, origin_local_id, entity_rev, body, operation_sha256, deleted, created_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(entity_id, entity_rev) DO NOTHING
      `).run(entityId, kind, originLocalId, entityRev, op.body, op.operation_sha256, Date.now());
      this.db.prepare(
        `DELETE FROM ${table} WHERE id = ? AND origin_device_id IS NULL`
      ).run(originLocalId);
      this.recovery.recordDeletion(entityId);
    });
    tx();
    if (!localOnlyDelete) this.notify();
    return entityRev;
  }

  /**
   * Halt permanently: clears timers AND makes any in-flight flush bail before
   * its next DB touch, so a closing worker never SELECTs or stamps against a
   * closed database — and scheduleRetry() cannot re-arm a timer after stop.
   */
  stop(): void {
    this.stopped = true;
    this.historyScopeReader?.close();
    this.queueEvidenceReader?.close();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Drain internals
  // -------------------------------------------------------------------------

  /**
   * Drain immutable live/delete/revive snapshots exactly as persisted. A saved
   * work_state snapshot (a push that failed after it was saved) waits like its
   * row while the hub does not list the kind: sent anyway, a hub that refuses
   * it by name would dead-letter it, and the append-only row with it.
   */
  private deviceSql(): string {
    return `'${this.deviceId.replace(/'/g, "''")}'`;
  }

  private frozenPage(kind: RowKind): CanonicalWireOp[] {
    const device = this.deviceSql();
    // A later snapshot of a repaired entity waits for the mutation; only
    // older frozen prerequisites may pass it. Other entities remain eligible.
    const eligible = `(EXISTS (SELECT 1 FROM ${HEAD_MUTATION_SQL} m WHERE ${mutationPrerequisiteSql(FROZEN_SCOPE, device)})
      OR NOT EXISTS (SELECT 1 FROM ${PENDING_MUTATIONS_SQL} m
      WHERE ${affectedByMutationSql(FROZEN_SCOPE, device)}
        AND NOT ${mutationPrerequisiteSql(FROZEN_SCOPE, device)}))`;
    const prerequisite = this.blockedMutationScope
      ? `CASE WHEN EXISTS (SELECT 1 FROM (SELECT ? AS mutation, ? AS rev) m
          WHERE ${mutationPrerequisiteSql(FROZEN_SCOPE, device)}) THEN 0 ELSE 1 END,` : '';
    const accountFrozenAllowed = frozenAccountAllowedSql(
      this.db,
      kind,
      TABLE_BY_KIND[kind],
      'o',
      this.effectiveUploadAfterEpochMs(),
    );
    return this.db.prepare(`
      SELECT o.body, o.operation_sha256 FROM sync_content_outbox o
      WHERE o.kind = ? AND ${eligible}
        AND ${accountFrozenAllowed}
        ${kind === 'prompt' ? `AND (o.deleted = 1 OR EXISTS (SELECT 1 FROM user_prompts p WHERE p.id = o.origin_local_id
          AND p.origin_device_id IS NULL AND ${syncablePromptSql('p.native_prompt_id', this.accountSql)}))` : ''}
        AND (o.kind != 'work_state' OR ${this.sharedWorkAllowedSql("CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.list_name') END")})
      ORDER BY o.deleted DESC, ${prerequisite} o.id LIMIT ?
    `).all(kind, ...(this.blockedMutationScope
      ? [JSON.stringify(this.blockedMutationScope.mutation), this.blockedMutationScope.rev] : []),
    this.contentBatchSize) as CanonicalWireOp[];
  }

  private async sendContentPage(rows: CanonicalWireOp[]): Promise<void> {
    let batch: WireOp[] = [];
    let bytes = 0;
    for (const row of rows) {
      const size = Buffer.byteLength(JSON.stringify(row), 'utf8');
      if (batch.length > 0 && (
        batch.length >= MAX_OPS_PER_PUSH
        || pushRequestBytes(bytes + size, batch.length + 1) > MAX_BODY_BYTES
      )) {
        await this.sendOps(batch);
        if (this.stopped) return;
        batch = [];
        bytes = 0;
      }
      batch.push(row);
      bytes += size;
    }
    if (batch.length > 0) await this.sendOps(batch);
  }

  /**
   * Drain the sync_outbox (migration v42). Acked ops are DELETEd — the
   * outbox is a queue, not data — so the page SELECT naturally advances.
   * set_prompt_session bodies store target.origin_device_id = NULL ("this
   * device"); the resolved id is substituted here, at push time, keeping
   * device identity single-sourced (SyncApply DEVICE IDENTITY note).
   */
  private async drainMutationPage(): Promise<boolean> {
    if (this.stopped) return false;
    this.blockedMutation = null;
    this.blockedMutationScope = null;
    const effectiveUploadAfterMs = this.effectiveUploadAfterEpochMs();
    const mutationWhere = effectiveUploadAfterMs === null ? '' : `WHERE ${asMs('created_at_epoch')} > ${effectiveUploadAfterMs}`;
    const rows = this.db.prepare(
      `SELECT CAST(id AS TEXT) AS id, op_uuid, CAST(rev AS TEXT) AS rev,
              body, canonical_body, operation_sha256, created_at_epoch
       FROM sync_outbox ${mutationWhere} ORDER BY sync_outbox.id LIMIT ?`
    ).all(this.contentBatchSize) as MutationOutboxRow[];
    if (rows.length === 0) return false;
    let progressed = false;

    // Same size-bounded packing as content pages: mutation bodies are usually
    // tiny, but every page still stays within the request budget.
    let buf: WireOp[] = [];
    let bufBytes = 0;
    const send = async (): Promise<void> => {
      if (this.stopped || buf.length === 0) return;
      await this.sendOps(buf);
      buf = [];
      bufBytes = 0;
    };
    for (const row of rows) {
      let op: WireOp;
      let isProjectRemap = false;
      let mutation: CanonicalMutation;
      try {
        if (row.canonical_body !== null || row.operation_sha256 !== null) {
          if (row.canonical_body === null || row.operation_sha256 === null) {
            throw new Error('partial canonical mutation snapshot');
          }
          op = { body: row.canonical_body, operation_sha256: row.operation_sha256 };
          mutation = parseCanonicalOperation(op).mutation!;
          isProjectRemap = mutation.op === 'remap_project';
        } else {
          let parsed: unknown;
          try {
            parsed = JSON.parse(row.body);
          } catch {
            throw new Error('mutation body is not JSON');
          }
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('mutation body must be an object');
          }
          const body = parsed as OpBody;
          isProjectRemap = body.op === 'remap_project';
          if (body.op === 'set_prompt_session' && typeof body.target === 'object' && body.target !== null) {
            const target = body.target as Record<string, unknown>;
            if (target.origin_device_id == null) target.origin_device_id = this.deviceId;
          }
          op = buildMutationOperation({
            originDeviceId: this.deviceId,
            mutationId: row.op_uuid,
            entityRev: row.rev,
            mutation: body as unknown as Parameters<typeof buildMutationOperation>[0]['mutation'],
          });
          mutation = parseCanonicalOperation(op).mutation!;
          // First accepted serialization is frozen before its first send.
          this.db.prepare(`
            UPDATE sync_outbox
            SET canonical_body = ?, operation_sha256 = ?
            WHERE id = ? AND canonical_body IS NULL AND operation_sha256 IS NULL
          `).run(op.body, op.operation_sha256, row.id);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.quarantineMutation(row, reason);
        progressed = true;
        continue;
      }
      const prerequisites = this.mutationPrerequisites(mutation, row.rev);
      if (prerequisites) {
        await send();
        if (this.stopped) return progressed;
        this.blockedMutationScope = { mutation, rev: row.rev };
        this.blockedMutation = { id: row.id, op: mutation.op, pendingPrerequisites: prerequisites.count,
          oldestPrerequisiteQueuedAt: prerequisites.oldest, queuedAt: row.created_at_epoch, observedAt: Date.now() };
        return progressed;
      }
      const size = Buffer.byteLength(JSON.stringify(op), 'utf8');
      // One project remap can rewrite thousands of server rows. Preserve
      // queue order, but give each remap its own transaction/timeout budget.
      if (buf.length > 0 && (
        isProjectRemap
        || pushRequestBytes(bufBytes + size, buf.length + 1) > MAX_BODY_BYTES
        || buf.length >= MAX_OPS_PER_PUSH
      )) {
        await send();
        if (this.stopped) return progressed;
      }
      buf.push(op);
      progressed = true;
      bufBytes += size;
      if (isProjectRemap) {
        await send();
        if (this.stopped) return progressed;
      }
    }
    await send();
    return progressed;
  }

  private mutationPrerequisites(mutation: CanonicalMutation, rev: string): { count: number; oldest: number | null } | null {
    // Titles deliberately park before content arrives, so they have no frozen
    // prerequisite. Never scan an unrelated history backlog for each title.
    if (mutation.op === 'set_title') return null;
    let scopeSql: string;
    const params: string[] = [JSON.stringify(mutation), rev];
    if (mutation.op === 'set_prompt_session') {
      if (mutation.target!.origin_device_id !== this.deviceId) return null;
      // entity_id is the leading column of the existing UNIQUE(entity_id,
      // entity_rev) index: one prompt repair need not scan all other kinds.
      scopeSql = 'o.entity_id = ?';
      params.push(stableDocumentId('prompt', this.deviceId, String(mutation.target!.origin_local_id)));
    } else {
      // Prompt payloads matter only for the existing session-project side
      // effect. Other remaps affect observations/summaries, never work_state.
      scopeSql = mutation.fields.project !== undefined && mutation.where?.memory_session_id !== undefined
        ? "o.kind IN ('observation', 'summary', 'prompt')" : "o.kind IN ('observation', 'summary')";
    }
    const result = this.db.prepare(`
      SELECT COUNT(*) AS count, MIN(o.created_at_epoch) AS oldest
      FROM sync_content_outbox o, (SELECT ? AS mutation, ? AS rev) m
      WHERE ${scopeSql} AND o.deleted = 0 AND ${mutationPrerequisiteSql(FROZEN_SCOPE, this.deviceSql())}
    `).get(...params) as { count: number; oldest: number | null };
    return result.count > 0 ? result : null;
  }

  /** Older clients could freeze setup imports before an interrupted push.
   * Keep their local prompt and any deletion operation, and settle queued
   * recovery selections before mutation prerequisites inspect this outbox. */
  private discardPrivatePromptRetries(): void {
    this.db.transaction(() => {
      const discarded = this.db.prepare(`
        DELETE FROM sync_content_outbox AS o WHERE kind = 'prompt' AND deleted = 0
          AND NOT EXISTS (SELECT 1 FROM user_prompts p WHERE p.id = o.origin_local_id
            AND p.origin_device_id IS NULL AND ${syncablePromptSql('p.native_prompt_id', this.accountSql)})
        RETURNING entity_id, origin_local_id, entity_rev
      `).all() as Array<{ entity_id: string; origin_local_id: string; entity_rev: string }>;
      for (const row of discarded) {
        if (!this.db.prepare('SELECT 1 FROM user_prompts WHERE id = ? AND origin_device_id IS NULL').get(row.origin_local_id)) {
          // No live row can prove this replay eligible. Supersede its highest
          // attempted revision even if an earlier client already sent it.
          this.ensureMissingRowTombstone('prompt', { id: row.entity_id, entity_rev: row.entity_rev, origin_local_id: row.origin_local_id }, Date.now());
        }
        this.recovery.recordLocalOnly(row.entity_id);
      }
    })();
  }

  private async drainContentPage(kind: KindSpec): Promise<boolean> {
    // Materialize each mutable SQLite row into an immutable canonical outbox
    // snapshot, then send only those stored bytes. Later local writes cannot
    // change a retry's body/hash; ack reconciliation queues a higher revision.
    if (this.stopped) return false;
    let frozen = this.frozenPage(kind.kind);
    if (frozen.length > 0) {
      await this.sendContentPage(frozen);
      return true;
    }
    const scope = nativeScope(kind.kind);
    const eligible = `NOT EXISTS (SELECT 1 FROM ${PENDING_MUTATIONS_SQL} m
      WHERE ${affectedByMutationSql(scope, this.deviceSql())})`;
    const sql = kind.selectSql.replace(/ORDER BY/, `AND ${eligible} ORDER BY`);
    const rows = this.db.prepare(sql).all(...(kind.kind === 'work_state'
      ? [Number(this.sharedWorkWritesEnabled), this.contentBatchSize] : [this.contentBatchSize])) as LocalRow[];
    if (rows.length === 0) return false;
    for (const r of rows) {
      this.snapshotContentRow(kind, r);
    }
    frozen = this.frozenPage(kind.kind);
    if (frozen.length > 0) await this.sendContentPage(frozen);
    return true;
  }

  private snapshotBackfillPage(): { selected: number; settled: number } {
    const selections = this.selectBackfillPage?.(this.contentBatchSize) ?? this.recovery.selectPage(this.contentBatchSize);
    if (selections.length > this.contentBatchSize) throw new Error('backfill page exceeds scheduler budget');
    let selected = 0;
    let settled = this.recovery.itemsSettledByLastPage;
    const contentKinds = this.getContentKinds();
    for (const selection of selections) {
      const kind = contentKinds.find(item => item.kind === selection.kind);
      if (!kind || !this.hubAcceptsKind(kind.kind)) continue;
      this.db.transaction(() => {
        const row = this.db.prepare(kind.selectOneSql).get(assertCanonicalDecimal(selection.originLocalId)) as LocalRow | undefined;
        if (!row) {
          if ('revision' in selection) { this.recovery.recordSelectionChanged(selection as RecoveryItem, true); settled++; }
          return;
        }
        if (kind.kind === 'work_state' && !this.sharedWorkWritesEnabled
          && isSharedWorkList(row.list_name)) return;
        if ('revision' in selection) {
          const expected = selection as RecoveryItem;
          try {
            const current = buildContentOperation({ kind: kind.kind, originDeviceId: this.deviceId,
              originLocalId: expected.originLocalId, entityRev: assertCanonicalDecimal(row.sync_rev, { positive: true }), payload: kind.toBody(row) });
            if (row.sync_rev !== expected.revision || current.operation_sha256 !== expected.operationSha256) {
              this.recovery.recordSelectionChanged(expected, false); settled++; return;
            }
          } catch { this.recovery.recordSelectionFailure(expected); settled++; return; }
        }
        // Enqueue and manifest receipt are one commit. A crash cannot leave
        // admitted bytes without the selected revision's durable linkage.
        const snapshot = this.snapshotContentRow(kind, row);
        if (snapshot) {
          if ('revision' in selection) this.recovery.recordSnapshot(selection as RecoveryItem, snapshot.revision, snapshot.hash);
          selected++;
        } else if ('revision' in selection) {
          this.recovery.recordSelectionFailure(selection as RecoveryItem);
          settled++;
        }
      }).immediate();
    }
    this.backfillSelected += selected;
    return { selected, settled };
  }

  private snapshotContentRow(kind: KindSpec, row: LocalRow): { revision: string; hash: string } | null {
    let entityId = `${kind.kind}:invalid:${row.id}`;
    try {
      const originLocalId = assertCanonicalDecimal(row.id);
      const localRev = assertCanonicalDecimal(row.sync_rev, { positive: true });
      entityId = stableDocumentId(kind.kind, this.deviceId, originLocalId);
      const head = this.db.prepare(
        'SELECT entity_rev, operation_sha256 FROM sync_entity_heads WHERE entity_id = ?'
      ).get(entityId) as { entity_rev: string; operation_sha256: string } | undefined;
      const pending = this.db.prepare(`
        SELECT entity_rev, operation_sha256
        FROM sync_content_outbox WHERE entity_id = ?
      `).all(entityId) as Array<{ entity_rev: string; operation_sha256: string }>;
      const repair = reservedRepair(this.db, entityId);
      const maxRev = this.maxDecimal([
        localRev,
        ...(head ? [head.entity_rev] : []),
        ...pending.map(item => item.entity_rev),
        ...(repair ? [repair.entity_rev] : []),
      ]);

      let entityRev = localRev;
      let op = buildContentOperation({
        kind: kind.kind,
        originDeviceId: this.deviceId,
        originLocalId,
        entityRev,
        payload: kind.toBody(row),
      });
      const pendingSameRev = pending.find(item => item.entity_rev === entityRev);
      const headSameRev = head?.entity_rev === entityRev ? head : undefined;
      if (
        compareCanonicalDecimals(entityRev, maxRev) < 0
        || (pendingSameRev && pendingSameRev.operation_sha256 !== op.operation_sha256)
        || (headSameRev && headSameRev.operation_sha256 !== op.operation_sha256)
        || (repair?.entity_rev === entityRev && repair.operation_sha256 !== op.operation_sha256)
      ) {
        entityRev = incrementCanonicalDecimal(maxRev);
        op = buildContentOperation({
          kind: kind.kind,
          originDeviceId: this.deviceId,
          originLocalId,
          entityRev,
          payload: kind.toBody(row),
        });
      } else if (pendingSameRev?.operation_sha256 === op.operation_sha256) {
        return { revision: entityRev, hash: op.operation_sha256 }; // exact immutable retry exists
      }

      const tx = this.db.transaction(() => {
        if (entityRev !== localRev) {
          this.db.prepare(`
            UPDATE ${kind.localTable} SET sync_rev = ?, synced_at = NULL
            WHERE id = ? AND origin_device_id IS NULL
          `).run(entityRev, originLocalId);
        }
        this.db.prepare(`
          INSERT INTO sync_content_outbox
            (entity_id, kind, origin_local_id, entity_rev, body,
             operation_sha256, deleted, created_at_epoch)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?)
          ON CONFLICT(entity_id, entity_rev) DO NOTHING
        `).run(
          entityId, kind.kind, originLocalId, entityRev,
          op.body, op.operation_sha256, Date.now(),
        );
      });
      tx();
      return { revision: entityRev, hash: op.operation_sha256 };
    } catch (error) {
      this.quarantineContent(kind, row, entityId, error);
      return null;
    }
  }

  /** POST one batch to the hub and stamp/delete on ack. */
  private async sendOps(ops: WireOp[]): Promise<void> {
    let remaining = ops;
    for (;;) {
      try {
        const acknowledgementEpoch = this.recovery.currentEpoch();
        const response = await this.pushOps(remaining);
        // stop() while the POST was in flight: the DB may already be closing, so
        // skip the stamp. The hub dedupes on (origin_device, kind, origin_id,
        // rev), so re-pushing these ops on next start is harmless.
        if (this.stopped) return;
        // The hub's log may have been reset while this POST was in flight. Its
        // 200 acknowledges the old log, not the rebuilt one; stamping it would
        // mark the rows synced and delete the outbox entries that still need
        // to reach the new epoch. Leave everything pending and re-send.
        if (this.recovery.currentEpoch() !== acknowledgementEpoch) {
          logger.warn('CLOUD_SYNC', 'sync hub epoch changed during push; keeping the acknowledged batch pending', {
            dispatchedEpoch: acknowledgementEpoch,
            currentEpoch: this.recovery.currentEpoch(),
          });
          return;
        }
        this.validatePushResponse(response, remaining);
        this.stampAcked(response.acked, remaining, acknowledgementEpoch);
        this.ackedOpsThisFlush += response.acked.length;
        const acknowledgedAt = Date.now();
        const deleted = new Set(remaining.filter(op => JSON.parse(op.body).deleted).map(op => JSON.parse(op.body).id));
        for (const ack of response.acked) {
          const progress = this.queueProgress[ack.kind as keyof typeof this.queueProgress];
          if (progress) {
            progress.acknowledged++;
            progress.lastAcknowledgedAt = acknowledgedAt;
          }
          if (deleted.has(ack.id)) {
            this.queueProgress.tombstone.acknowledged++;
            this.queueProgress.tombstone.lastAcknowledgedAt = acknowledgedAt;
          }
        }
        // A long catch-up drain can keep running for minutes after transport
        // recovers. Its validated, committed page is current connection
        // evidence even though lastFlushAt still waits for the whole drain.
        // Keep poison accounting and the retry ladder unchanged, and never
        // let an in-flight response clear an independent auth pause.
        if (!this.authFailure && this.consecutiveFailures > 0) {
          this.lastError = null;
          this.consecutiveFailures = 0;
          this.failingSinceAt = null;
          this.writeHealth(true);
        }
        this.emitHeadSeq(response.head_seq);
        return;
      } catch (error) {
        // A rejected POST can settle after shutdown just like an accepted
        // one. The stopped drain no longer owns SQLite or its outbox.
        if (this.stopped) return;
        const next = this.dropStaleOriginDeviceIdOps(remaining, error)
          ?? this.dropPoisonOp(remaining, error);
        if (next === null) throw error;
        if (next.length === 0 || this.stopped) return;
        remaining = next;
      }
    }
  }

  /**
   * #4086: one op the server keeps rejecting by name (e.g.
   * `revision_hash_conflict`) used to abort every batch forever. Count
   * rejections per op; below the threshold rethrow (normal backoff, the
   * conflict may be transient), at the threshold dead-letter just that op and
   * return the rest of the batch so the queue keeps draining. Returns null
   * when the error names no single op in this batch.
   */
  private dropPoisonOp(ops: WireOp[], error: unknown): WireOp[] | null {
    if (!(error instanceof HubHttpError) || error.status !== 400) return null;
    const index = identifyRejectedOp(error.rawBody, ops);
    if (index === null) return null;
    const op = ops[index];
    const count = (this.poisonRejections.get(op.operation_sha256) ?? 0) + 1;
    this.poisonRejections.set(op.operation_sha256, count);
    if (count < POISON_OP_REJECTION_THRESHOLD) return null;
    if (this.poisonQuarantinesThisFlush >= MAX_POISON_QUARANTINES_PER_FLUSH) return null;
    const reason = friendlySyncError(error.rawBody).slice(0, 500);
    // Only drop the op from the batch once no outbox row can resend it;
    // otherwise keep the count and let the normal backoff path rethrow.
    if (!this.quarantineRejectedOp(op, `rejected by sync server ${count}x: ${reason}`)) return null;
    this.poisonQuarantinesThisFlush++;
    this.poisonRejections.delete(op.operation_sha256);
    return ops.filter((_, i) => i !== index);
  }

  /**
   * Dead-letter one rejected wire op from whichever outbox holds it. True when
   * no outbox row can resend it any more (quarantined now, or already gone);
   * false when the op could not be matched to its lane, so the caller must
   * leave it in the batch.
   */
  private quarantineRejectedOp(op: WireOp, reason: string): boolean {
    let body: { kind?: unknown; id?: unknown; entity_rev?: unknown };
    try {
      body = JSON.parse(op.body) as typeof body;
    } catch {
      return false;
    }
    if (body.kind === 'mutation' && typeof body.id === 'string' && body.id.startsWith('mutation:')) {
      const row = this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, op_uuid, CAST(rev AS TEXT) AS rev,
               body, canonical_body, operation_sha256
        FROM sync_outbox
        WHERE op_uuid = ? AND (operation_sha256 IS NULL OR operation_sha256 = ?)
      `).get(body.id.slice('mutation:'.length), op.operation_sha256) as MutationOutboxRow | undefined;
      if (row) this.quarantineMutation(row, reason);
      return true;
    }
    if (typeof body.id !== 'string' || typeof body.entity_rev !== 'string') return false;
    const row = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id, entity_id, kind, origin_local_id, entity_rev,
             body, operation_sha256, deleted
      FROM sync_content_outbox
      WHERE entity_id = ? AND entity_rev = ? AND operation_sha256 = ?
    `).get(body.id, body.entity_rev, op.operation_sha256) as ContentOutboxRow | undefined;
    if (!row) return true;
    const table = TABLE_BY_KIND[row.kind as RowKind];
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO sync_dead_letter
          (lane, queue_key, kind, origin_local_id, entity_rev, reason, raw_body, created_at_epoch)
        VALUES ('content', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(lane, queue_key, entity_rev, reason) DO NOTHING
      `).run(row.entity_id, row.kind, row.origin_local_id, row.entity_rev, reason, row.body, Date.now());
      this.db.prepare('DELETE FROM sync_content_outbox WHERE id = ?').run(row.id);
      this.recovery.recordFailure(row.entity_id, row.entity_rev, row.operation_sha256);
      if (row.deleted === 0 && table) {
        // -1 = visible quarantine sentinel (same as writeContentQuarantine):
        // drainKind must not resnapshot the identical rejected revision. A
        // later local write re-nulls synced_at and ships a higher revision.
        this.db.prepare(`
          UPDATE ${table} SET synced_at = -1
          WHERE id = ? AND origin_device_id IS NULL AND CAST(sync_rev AS TEXT) = ?
            AND (synced_at IS NULL OR synced_at < 0)
        `).run(row.origin_local_id, row.entity_rev);
      }
    });
    tx();
    logger.error('CLOUD_SYNC', 'Quarantined an op the sync server keeps rejecting; the rest of the queue continues', {
      kind: row.kind,
      originLocalId: row.origin_local_id,
      entityRev: row.entity_rev,
      reason,
    });    return true;
  }

  /**
   * After a device-id mint, hash-locked sync_outbox / sync_content_outbox
   * rows still carry the old origin_device_id. The hub 400s the whole batch
   * and nothing else removes those poison heads, so healthy ops behind them
   * never drain. Dead-letter the mismatched ops (content rows are dropped so
   * drainKind can resnapshot under this.deviceId) and return the rest of the
   * batch (or null when this is not that failure class / no matching rows
   * were found).
   */
  private dropStaleOriginDeviceIdOps(ops: WireOp[], error: unknown): WireOp[] | null {
    const reason = error instanceof Error ? error.message : String(error);
    if (!isStaleOriginDeviceIdReject(reason)) return null;
    const kept: WireOp[] = [];
    let quarantined = 0;
    for (const op of ops) {
      if (
        this.quarantineStaleOriginDeviceIdMutation(op, reason)
        || this.quarantineStaleOriginDeviceIdContent(op, reason)
      ) {
        quarantined++;
        continue;
      }
      kept.push(op);
    }
    return quarantined === 0 ? null : kept;
  }

  /**
   * Client-side outbox hygiene after a device-id remint. Frozen content
   * snapshots (and mutation canonical bodies) whose origin_device_id is not
   * this.deviceId can never pass hub auth; drop them before the first POST
   * so drainContentOutbox cannot wedge the flush.
   */
  private dropStaleOriginDeviceIdSnapshots(): void {
    if (!this.deviceId) return;
    const contentRows = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id, entity_id, kind, origin_local_id, entity_rev,
             body, operation_sha256, deleted
      FROM sync_content_outbox
      WHERE json_extract(body, '$.origin_device_id') IS NOT NULL
        AND json_extract(body, '$.origin_device_id') != ?
    `).all(this.deviceId) as ContentOutboxRow[];
    const reason = 'stale origin_device_id does not match authenticated X-Device-Id';
    for (const row of contentRows) {
      this.quarantineStaleContentOutbox(row, reason);
    }

    const mutationRows = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id, op_uuid, CAST(rev AS TEXT) AS rev,
             body, canonical_body, operation_sha256
      FROM sync_outbox
      WHERE canonical_body IS NOT NULL
        AND json_extract(canonical_body, '$.origin_device_id') IS NOT NULL
        AND json_extract(canonical_body, '$.origin_device_id') != ?
    `).all(this.deviceId) as MutationOutboxRow[];
    for (const row of mutationRows) {
      this.quarantineMutation(row, reason);
    }
  }

  private quarantineStaleOriginDeviceIdMutation(op: WireOp, reason: string): boolean {
    let originDeviceId: string | undefined;
    let mutationId: string | undefined;
    try {
      const body = JSON.parse(op.body) as {
        origin_device_id?: unknown;
        kind?: unknown;
        id?: unknown;
      };
      if (typeof body.origin_device_id === 'string') originDeviceId = body.origin_device_id;
      if (body.kind === 'mutation' && typeof body.id === 'string' && body.id.startsWith('mutation:')) {
        mutationId = body.id.slice('mutation:'.length);
      }
    } catch {
      return false;
    }
    if (!originDeviceId || originDeviceId === this.deviceId || !mutationId) return false;
    const row = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id, op_uuid, CAST(rev AS TEXT) AS rev,
             body, canonical_body, operation_sha256
      FROM sync_outbox
      WHERE op_uuid = ? AND (operation_sha256 IS NULL OR operation_sha256 = ?)
    `).get(mutationId, op.operation_sha256) as MutationOutboxRow | undefined;
    if (!row) return false;
    this.quarantineMutation(row, reason);
    return true;
  }

  private quarantineStaleOriginDeviceIdContent(op: WireOp, reason: string): boolean {
    let originDeviceId: string | undefined;
    let entityId: string | undefined;
    let entityRev: string | undefined;
    let kind: string | undefined;
    try {
      const body = JSON.parse(op.body) as {
        origin_device_id?: unknown;
        kind?: unknown;
        id?: unknown;
        entity_rev?: unknown;
      };
      if (typeof body.origin_device_id === 'string') originDeviceId = body.origin_device_id;
      if (typeof body.id === 'string') entityId = body.id;
      if (typeof body.entity_rev === 'string') entityRev = body.entity_rev;
      if (typeof body.kind === 'string') kind = body.kind;
    } catch {
      return false;
    }
    if (!originDeviceId || originDeviceId === this.deviceId) return false;
    if (!kind || !(kind in TABLE_BY_KIND) || !entityId || !entityRev) return false;
    const row = this.db.prepare(`
      SELECT CAST(id AS TEXT) AS id, entity_id, kind, origin_local_id, entity_rev,
             body, operation_sha256, deleted
      FROM sync_content_outbox
      WHERE entity_id = ? AND entity_rev = ? AND operation_sha256 = ?
    `).get(entityId, entityRev, op.operation_sha256) as ContentOutboxRow | undefined;
    if (!row) return false;
    this.quarantineStaleContentOutbox(row, reason);
    return true;
  }

  /**
   * Dead-letter a frozen content snapshot whose origin_device_id cannot pass
   * hub auth, then delete it. Native local rows stay at synced_at NULL /
   * origin_device_id NULL so drainKind resnapshots under this.deviceId.
   * Tombstones have no local row left; dropping them is the only safe move
   * (the old identity cannot be rewritten without forking attribution).
   */
  private quarantineStaleContentOutbox(row: ContentOutboxRow, reason: string): void {
    const table = TABLE_BY_KIND[row.kind as RowKind];
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO sync_dead_letter
          (lane, queue_key, kind, origin_local_id, entity_rev, reason, raw_body, created_at_epoch)
        VALUES ('content', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(lane, queue_key, entity_rev, reason) DO NOTHING
      `).run(row.entity_id, row.kind, row.origin_local_id, row.entity_rev, reason, row.body, Date.now());
      this.db.prepare('DELETE FROM sync_content_outbox WHERE id = ?').run(row.id);
      if (row.deleted === 0 && table) {
        // Re-queue native rows that were never successfully stamped. Do not
        // unstamp a current-device ack (synced_at > 0) — that would loop
        // drainKind against an already-projected head.
        this.db.prepare(`
          UPDATE ${table} SET synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL AND (synced_at IS NULL OR synced_at < 0)
        `).run(row.origin_local_id);
      }
    });
    tx();
    logger.error('CLOUD_SYNC', 'Dropped stale content outbox snapshot; local row left unsynced for resnapshot', {
      kind: row.kind,
      originLocalId: row.origin_local_id,
      entityRev: row.entity_rev,
      reason,
    });
  }

  private async pushOps(ops: WireOp[]): Promise<PushResponse> {
    const requestBody = JSON.stringify({ protocol_version: 2, ops });
    if (Buffer.byteLength(requestBody, 'utf8') > MAX_BODY_BYTES) {
      throw new Error(`sync hub push invariant: request exceeds ${MAX_BODY_BYTES} encoded bytes`);
    }
    const res = await this.fetchImpl(`${this.hubUrl}/v1/sync/ops`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.token}`,
        'X-User-Id': this.userId,
        'X-Device-Id': this.deviceId,
        ...(this.deviceName ? { 'X-Device-Name': this.deviceName } : {}),
        [SYNC_CAPABILITIES_HEADER]: SYNC_CAPABILITIES,
      },
      body: requestBody,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    // Mode hint BEFORE the ok-check: the kill-switch header rides error
    // responses too, and a client that only learned the mode from happy
    // paths would keep hammering the socket through an incident.
    // Asymmetric on purpose (SyncClient.onSyncModeHint contract): header
    // PRESENCE is emitted regardless of status; header ABSENCE is only
    // emitted (as null = "cleared") from an OK response — absence on an
    // error response is ambiguous (a degraded auth upstream 503s without
    // the funnel) and must not read as "switch cleared".
    const syncMode = res.headers.get('X-Sync-Mode');
    if (syncMode !== null || res.ok) {
      this.emitSyncMode(syncMode);
    }
    if (!res.ok) {
      const rawBody = await readSyncErrorBody(res).catch(() => '');
      const body = rawBody.slice(0, 200);
      throw new HubHttpError(
        'sync hub push',
        res.status,
        body,
        hubRetryAfterMs(res.status, body, res.headers.get('Retry-After')),
        rawBody,
      );
    }
    let parsed: unknown;
    try {
      parsed = await readSyncJson<unknown>(res);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error('sync hub push: response is not JSON');
    }
    const acked = (parsed as { acked?: unknown } | null)?.acked;
    if (!Array.isArray(acked)) {
      throw new Error('sync hub push: response missing acked array');
    }
    const headSeq = (parsed as { head_seq?: unknown }).head_seq;
    const projectedSeq = (parsed as { projected_seq?: unknown }).projected_seq;
    if (typeof headSeq !== 'string' || typeof projectedSeq !== 'string') {
      throw new Error('sync hub push: response requires decimal-string head_seq/projected_seq');
    }
    assertCanonicalDecimal(headSeq);
    assertCanonicalDecimal(projectedSeq);
    const validatedAcked = acked.map((value, index): AckedOp => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`sync hub push: acked[${index}] must be an object`);
      }
      const item = value as Record<string, unknown>;
      if (
        typeof item.id !== 'string'
        || typeof item.kind !== 'string'
        || (item.origin_local_id !== null && typeof item.origin_local_id !== 'string')
        || typeof item.entity_rev !== 'string'
        || typeof item.operation_sha256 !== 'string'
        || typeof item.seq !== 'string'
      ) {
        throw new Error(`sync hub push: malformed acked[${index}]`);
      }
      assertCanonicalDecimal(item.entity_rev, { positive: true });
      assertCanonicalDecimal(item.seq, { positive: true });
      if (typeof item.origin_local_id === 'string') assertCanonicalDecimal(item.origin_local_id);
      return item as unknown as AckedOp;
    });
    return {
      acked: validatedAcked,
      head_seq: headSeq,
      projected_seq: projectedSeq,
    };
  }

  /**
   * Treat a successful push response as one atomic acknowledgment proof.
   * Nothing in this method mutates SQLite. stampAcked() runs only after every
   * tuple, multiplicity, sequence, and checkpoint invariant has passed.
   */
  private validatePushResponse(response: PushResponse, pushed: WireOp[]): void {
    const sentCounts = new Map<string, number>();
    for (const op of pushed) {
      const body = parseCanonicalOperation(op);
      const key = operationTupleKey({
        id: body.id,
        kind: body.kind,
        entity_rev: body.entity_rev,
        operation_sha256: op.operation_sha256,
      });
      sentCounts.set(key, (sentCounts.get(key) ?? 0) + 1);
    }

    const ackCounts = new Map<string, number>();
    const tupleSeq = new Map<string, string>();
    const seqTuple = new Map<string, string>();
    for (const ack of response.acked) {
      const key = operationTupleKey(ack);
      if (!sentCounts.has(key)) {
        throw new Error('sync hub push: 200 response contains an extra or mismatched acknowledgment tuple');
      }
      ackCounts.set(key, (ackCounts.get(key) ?? 0) + 1);

      const priorTupleSeq = tupleSeq.get(key);
      if (priorTupleSeq !== undefined && priorTupleSeq !== ack.seq) {
        throw new Error('sync hub push: duplicate operation tuple claimed different sequences');
      }
      tupleSeq.set(key, ack.seq);

      const priorSeqTuple = seqTuple.get(ack.seq);
      if (priorSeqTuple !== undefined && priorSeqTuple !== key) {
        throw new Error('sync hub push: distinct operation tuples claimed the same sequence');
      }
      seqTuple.set(ack.seq, key);
    }

    for (const [key, expected] of sentCounts) {
      const actual = ackCounts.get(key) ?? 0;
      if (actual !== expected) {
        throw new Error(
          `sync hub push: 200 response acknowledgment multiplicity mismatch (expected ${expected}, received ${actual})`
        );
      }
    }
    if (ackCounts.size !== sentCounts.size) {
      // Defensive: the unknown-tuple branch above should make this impossible.
      throw new Error('sync hub push: 200 response acknowledgment multiset mismatch');
    }

    // Do not require head_seq <= projected_seq on the whole checkpoint
    // (#4191 / #4198). A lagging projector, or an empty push while the
    // durable head is ahead of the client, is not an inconsistency in this
    // batch. Reject only when a sent ack is actually uncovered.
    for (const ack of response.acked) {
      if (compareCanonicalDecimals(ack.seq, response.head_seq) > 0) {
        throw new Error('sync hub push: acknowledgment seq exceeds head_seq');
      }
      if (compareCanonicalDecimals(ack.seq, response.projected_seq) > 0) {
        throw new Error('sync hub push: sent operation is not covered by projected_seq');
      }
    }
  }

  /**
   * Stamp rows / delete outbox entries for a fully validated acknowledgment
   * multiset. The hub may return entries in any order.
   */
  private stampAcked(acked: AckedOp[], pushed: WireOp[], acknowledgementEpoch = this.recovery.currentEpoch()): void {
    const now = Date.now();
    const bodies = new Map(pushed.map(op => {
      const body = parseCanonicalOperation(op);
      return [operationTupleKey({
        id: body.id,
        kind: body.kind,
        entity_rev: body.entity_rev,
        operation_sha256: op.operation_sha256,
      }), { body, operationSha256: op.operation_sha256 }] as const;
    }));
    const tx = this.db.transaction(() => {
      for (const ack of acked) {
        const pushedOp = bodies.get(operationTupleKey(ack));
        // validatePushResponse proved this lookup before the transaction.
        if (!pushedOp) throw new Error('sync hub push: validated acknowledgment tuple disappeared');
        if (ack.kind === 'mutation') {
          const mutationId = ack.id.startsWith('mutation:') ? ack.id.slice('mutation:'.length) : '';
          if (mutationId) {
            this.db.prepare(`
              DELETE FROM sync_outbox
              WHERE op_uuid = ? AND operation_sha256 = ?
            `).run(mutationId, pushedOp.operationSha256);
          }
          continue;
        }
        const body = pushedOp.body;
        if (body.origin_local_id === null) continue;
        this.advanceEntityHead(body, pushedOp.operationSha256, now);
        this.db.prepare(`
          DELETE FROM sync_content_outbox
          WHERE entity_id = ? AND entity_rev = ? AND operation_sha256 = ?
        `).run(body.id, body.entity_rev, pushedOp.operationSha256);
        this.reconcileAckedContent(body, pushedOp.operationSha256, now);
        this.recovery.recordAcknowledgement(body.id, body.entity_rev, pushedOp.operationSha256, acknowledgementEpoch);
      }
    });
    tx();
  }

  private advanceEntityHead(
    body: ReturnType<typeof parseCanonicalOperation>,
    operationSha256: string,
    now: number,
  ): void {
    const current = this.db.prepare(`
      SELECT entity_rev, operation_sha256 FROM sync_entity_heads WHERE entity_id = ?
    `).get(body.id) as { entity_rev: string; operation_sha256: string } | undefined;
    if (current) {
      const order = compareCanonicalDecimals(body.entity_rev, current.entity_rev);
      if (order < 0) return;
      if (order === 0 && current.operation_sha256 !== operationSha256) {
        throw new Error(`cloud sync ack conflict for ${body.id} rev ${body.entity_rev}`);
      }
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
      body.id, body.kind, body.origin_device_id, body.origin_local_id,
      body.entity_rev, operationSha256, body.deleted ? 1 : 0, now,
    );
  }

  /**
   * Acking immutable bytes must not stamp away a write that happened while
   * the request was in flight. Compare the current row's complete canonical
   * operation, including prompt JOIN fields, and mint a higher follow-up on
   * any revision or payload drift.
   */
  private reconcileAckedContent(
    body: ReturnType<typeof parseCanonicalOperation>,
    operationSha256: string,
    now: number,
  ): void {
    if (body.kind === 'mutation' || body.origin_local_id === null) return;
    // Without the push gate: a status probe can close it while the push is in
    // flight, and a gated row would read as deleted and be tombstoned everywhere.
    const spec = this.getContentKinds(false).find(item => item.kind === body.kind);
    if (!spec) return;
    const current = this.db.prepare(spec.selectOneSql).get(body.origin_local_id) as LocalRow | undefined;

    if (!current) {
      if (!body.deleted) this.ensureMissingRowTombstone(spec.kind, body, now);
      return;
    }

    let currentRev: string;
    let currentAtAckRev: WireOp;
    try {
      currentRev = assertCanonicalDecimal(current.sync_rev, { positive: true });
      currentAtAckRev = buildContentOperation({
        kind: spec.kind,
        originDeviceId: this.deviceId,
        originLocalId: body.origin_local_id,
        entityRev: body.entity_rev,
        payload: spec.toBody(current),
      });
    } catch (error) {
      // stampAcked already owns the transaction here. Persist quarantine in
      // that same transaction so bad local drift cannot roll back the valid
      // frozen snapshot's head advance and outbox acknowledgement.
      const reason = this.writeContentQuarantine(spec, current, body.id, error);
      this.logContentQuarantine(spec, current, reason);
      return;
    }
    const repair = reservedRepair(this.db, body.id);
    if (
      !body.deleted
      && currentRev === body.entity_rev
      && currentAtAckRev.operation_sha256 === operationSha256
      && (!repair || compareCanonicalDecimals(repair.entity_rev, body.entity_rev) < 0
        || (repair.entity_rev === body.entity_rev && repair.operation_sha256 === operationSha256))
    ) {
      this.db.prepare(`
        UPDATE ${spec.localTable} SET synced_at = ?
        WHERE id = ? AND origin_device_id IS NULL AND CAST(sync_rev AS TEXT) = ?
      `).run(now, body.origin_local_id, body.entity_rev);
      return;
    }

    const pending = this.db.prepare(
      'SELECT entity_rev FROM sync_content_outbox WHERE entity_id = ?'
    ).all(body.id) as Array<{ entity_rev: string }>;
    const maxRev = this.maxDecimal([
      currentRev,
      body.entity_rev,
      ...pending.map(item => item.entity_rev),
      ...(repair ? [repair.entity_rev] : []),
    ]);
    const currentAlreadyHigher = compareCanonicalDecimals(currentRev, body.entity_rev) > 0
      && pending.every(item => compareCanonicalDecimals(currentRev, item.entity_rev) > 0)
      && (!repair || compareCanonicalDecimals(currentRev, repair.entity_rev) > 0);
    const nextRev = currentAlreadyHigher ? currentRev : incrementCanonicalDecimal(maxRev);
    this.db.prepare(`
      UPDATE ${spec.localTable} SET sync_rev = ?, synced_at = NULL
      WHERE id = ? AND origin_device_id IS NULL
    `).run(nextRev, body.origin_local_id);
  }

  /** Defensive tombstone for an out-of-band DELETE that bypassed DataRoutes. */
  private ensureMissingRowTombstone(
    kind: ContentKind,
    body: Pick<ReturnType<typeof parseCanonicalOperation>, 'id' | 'entity_rev' | 'origin_local_id'>,
    now: number,
  ): void {
    const pending = this.db.prepare(
      'SELECT entity_rev, deleted FROM sync_content_outbox WHERE entity_id = ?'
    ).all(body.id) as Array<{ entity_rev: string; deleted: number }>;
    const repair = reservedRepair(this.db, body.id);
    const acceptedFloor = this.maxDecimal([body.entity_rev, ...(repair ? [repair.entity_rev] : [])]);
    if (pending.some(item => item.deleted === 1 && compareCanonicalDecimals(item.entity_rev, acceptedFloor) > 0)) {
      return;
    }
    const entityRev = incrementCanonicalDecimal(this.maxDecimal([
      body.entity_rev,
      ...pending.map(item => item.entity_rev),
      ...(repair ? [repair.entity_rev] : []),
    ]));
    const tombstone = buildContentOperation({
      kind,
      originDeviceId: this.deviceId,
      originLocalId: body.origin_local_id!,
      entityRev,
      payload: null,
      deleted: true,
      deletedAt: new Date(now).toISOString(),
    });
    this.db.prepare(`
      INSERT INTO sync_content_outbox
        (entity_id, kind, origin_local_id, entity_rev, body,
         operation_sha256, deleted, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(entity_id, entity_rev) DO NOTHING
    `).run(
      body.id, kind, body.origin_local_id, entityRev,
      tombstone.body, tombstone.operation_sha256, now,
    );
  }

  /** Never let a listener failure fail the flush. */
  private emitHeadSeq(headSeq: string): void {
    if (!this.headSeqListener) return;
    try {
      this.headSeqListener(assertCanonicalDecimal(headSeq));
    } catch (error) {
      logger.debug('CLOUD_SYNC', 'head_seq listener threw (ignored)', {},
        error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Never let a listener failure fail the push. */
  private emitSyncMode(mode: string | null): void {
    if (!this.syncModeListener) return;
    try {
      this.syncModeListener(mode);
    } catch (error) {
      logger.debug('CLOUD_SYNC', 'sync-mode listener threw (ignored)', {},
        error instanceof Error ? error : new Error(String(error)));
    }
  }

  private countPending(table: string): number {
    const kind = KIND_BY_TABLE[table];
    const accountAllowed = kind
      ? accountAllowedNativeSql(this.db, kind, table, this.effectiveUploadAfterEpochMs())
      : '1';
    const row = this.db.prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE synced_at IS NULL AND origin_device_id IS NULL
      AND ${accountAllowed}
      ${table === 'user_prompts' ? `AND ${syncablePromptSql('native_prompt_id', this.accountSql)}` : ''}
      ${table === 'work_state_entries' ? `AND ${this.sharedWorkAllowedSql('list_name')}` : ''}`
    ).get() as { n: number };
    return row.n;
  }

  private countPendingMutations(): number {
    try {
      const effectiveUploadAfterMs = this.effectiveUploadAfterEpochMs();
      const whereSql = effectiveUploadAfterMs === null
        ? ''
        : `WHERE ${asMs('created_at_epoch')} > ${effectiveUploadAfterMs}`;
      const row = this.db.prepare(`SELECT COUNT(*) AS n FROM sync_outbox ${whereSql}`).get() as { n: number };
      return row.n;
    } catch {
      return 0; // pre-v42 DB (possible only for out-of-band callers)
    }
  }

  private countPendingTombstones(): number {
    try {
      const effectiveUploadAfterMs = this.effectiveUploadAfterEpochMs();
      const clauses: string[] = [];
      if (hasSqliteTable(this.db, 'sync_account_exclusions')) {
        clauses.push(`NOT EXISTS (
          SELECT 1 FROM sync_account_exclusions AS acct
          WHERE acct.kind = o.kind
            AND acct.origin_local_id = o.origin_local_id
            AND (
              LENGTH(acct.through_rev) > LENGTH(o.entity_rev)
              OR (LENGTH(acct.through_rev) = LENGTH(o.entity_rev) AND acct.through_rev >= o.entity_rev)
            )
        )`);
      }
      if (effectiveUploadAfterMs !== null) {
        clauses.push(`${asMs('o.created_at_epoch')} > ${effectiveUploadAfterMs}`);
      }
      const allowed = clauses.length === 0 ? '1' : clauses.join(' AND ');
      const owned = hasSqliteTable(this.db, 'sync_account_exclusions') ? ownedByActiveAccountSql('o.kind', 'o.origin_local_id') : '0';
      return (this.db.prepare(
        `SELECT COUNT(*) AS n FROM sync_content_outbox o WHERE o.deleted = 1 AND (${owned} OR (${allowed}))`
      ).get() as { n: number }).n;
    } catch {
      return 0;
    }
  }

  private quarantineStatus(): { count: number; latestReason: string | null } {
    try {
      const count = (this.db.prepare(
        'SELECT COUNT(*) AS n FROM sync_dead_letter'
      ).get() as { n: number }).n;
      const latest = this.db.prepare(
        'SELECT reason FROM sync_dead_letter ORDER BY id DESC LIMIT 1'
      ).get() as { reason: string } | undefined;
      return { count, latestReason: latest?.reason ?? null };
    } catch {
      return { count: 0, latestReason: null };
    }
  }

  private pullQuarantineStatus(): { count: number; latestReason: string | null } {
    try {
      const count = (this.db.prepare(
        'SELECT COUNT(*) AS n FROM sync_pull_quarantine'
      ).get() as { n: number }).n;
      const latest = this.db.prepare(
        'SELECT reason FROM sync_pull_quarantine ORDER BY id DESC LIMIT 1'
      ).get() as { reason: string } | undefined;
      return { count, latestReason: latest?.reason ?? null };
    } catch {
      return { count: 0, latestReason: null }; // DB opened without SessionStore migrations
    }
  }

  private maxDecimal(values: string[]): string {
    let max = '0';
    for (const value of values) {
      const canonical = assertCanonicalDecimal(value);
      if (compareCanonicalDecimals(canonical, max) > 0) max = canonical;
    }
    return max;
  }

  private quarantineContent(kind: KindSpec, row: LocalRow, entityId: string, error: unknown): void {
    let reason = '';
    const tx = this.db.transaction(() => {
      reason = this.writeContentQuarantine(kind, row, entityId, error);
    });
    tx();
    this.logContentQuarantine(kind, row, reason);
  }

  /** Write quarantine state without opening a transaction (ack reconciliation already owns one). */
  private writeContentQuarantine(
    kind: KindSpec,
    row: LocalRow,
    entityId: string,
    error: unknown,
  ): string {
    const reason = error instanceof Error ? error.message : String(error);
    let rawBody: string | null = null;
    try { rawBody = JSON.stringify(kind.toBody(row)); } catch { /* row remains the durable source */ }
    this.db.prepare(`
      INSERT INTO sync_dead_letter
        (lane, queue_key, kind, origin_local_id, entity_rev, reason, raw_body, created_at_epoch)
      VALUES ('content', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(lane, queue_key, entity_rev, reason) DO NOTHING
    `).run(entityId, kind.kind, row.id, row.sync_rev, reason, rawBody, Date.now());
    // -1 is a visible quarantine sentinel, not a successful sync stamp.
    // A later legitimate write re-nulls synced_at and is retried.
    this.db.prepare(`
      UPDATE ${kind.localTable} SET synced_at = -1
      WHERE id = ? AND origin_device_id IS NULL AND CAST(sync_rev AS TEXT) = ?
    `).run(row.id, row.sync_rev);
    return reason;
  }

  private logContentQuarantine(kind: KindSpec, row: LocalRow, reason: string): void {
    logger.error('CLOUD_SYNC', 'Quarantined invalid content row; later rows will continue', {
      kind: kind.kind,
      originLocalId: row.id,
      entityRev: row.sync_rev,
      reason,
    });
  }

  private quarantineMutation(row: MutationOutboxRow, reason: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO sync_dead_letter
          (lane, queue_key, kind, origin_local_id, entity_rev, reason, raw_body, created_at_epoch)
        VALUES ('mutation', ?, 'mutation', NULL, ?, ?, ?, ?)
        ON CONFLICT(lane, queue_key, entity_rev, reason) DO NOTHING
      `).run(row.op_uuid, row.rev, reason, row.canonical_body ?? row.body, Date.now());
      this.db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(row.id);
    });
    tx();
    logger.error('CLOUD_SYNC', 'Quarantined invalid mutation; later rows will continue', {
      opUuid: row.op_uuid,
      entityRev: row.rev,
      reason,
    });
  }

  private scheduleRetry(minDelayMs = 0): void {
    if (this.stopped || this.retryTimer) return;
    // Jitter the local ladder, never the minimum requested by the hub.
    const delay = Math.max(applyBackoffJitter(this.nextBackoffMs), minDelayMs);
    this.nextBackoffMs = Math.min(this.nextBackoffMs * 2, this.backoffMaxMs);
    const timer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    this.retryTimer = timer;
  }

  private resetBackoff(): void {
    this.nextBackoffMs = this.backoffInitialMs;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Device identity
  // -------------------------------------------------------------------------

  /**
   * Resolve this launch client's stable device id from settings, or mint and
   * immediately persist one. There is no standalone-client state to adopt.
   */
  private resolveDeviceId(configuredId: string): string {
    if (configuredId) return configuredId;

    // First run: mint and persist immediately, so a later
    // transient failure can't mint a different one and fork device identity.
    const minted = randomUUID();
    try {
      this.persistDeviceId(minted);
    } catch (error) {
      this.lastError = 'failed to persist minted device id — sync disabled this session';
      logger.error('CLOUD_SYNC', 'Could not persist a freshly minted device id; disabling sync rather than uploading under an unstable identity', {
        settingsPath: this.settingsPath,
      }, error instanceof Error ? error : new Error(String(error)));
      return '';
    }
    logger.info('CLOUD_SYNC', 'Minted new cloud sync device id', { deviceId: minted });
    return minted;
  }

  // Same read-mutate-write pattern as SettingsRoutes.handleUpdateSettings.
  private persistDeviceId(deviceId: string): void {
    const result = updateSettingsDocument(
      this.settingsPath,
      { CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: deviceId },
      SettingsDefaultsManager.getAllDefaults(),
    );
    if (result.status === 'refused') throw result.error instanceof Error ? result.error : new Error(String(result.error));
  }
}
