// SPDX-License-Identifier: Apache-2.0

/**
 * Pure read-only SQLite coverage gap classifier for captured `tool_uses`.
 *
 * Compares raw `tool_uses` against `committed_observation_tool_uses` (and legacy
 * `tool_uses.observation_id IS NOT NULL`), applying the same skip/privacy gates
 * as live ingest so operators can inspect unobserved gaps without mutating the
 * database or leaking payloads.
 *
 * Limitations:
 * - `tool_uses.created_at_epoch` reflects ingest time; rows deleted or never
 *   written at ingest time are outside SQLite visibility.
 * - `nativeToolName` is not stored separately in `tool_uses`, so `isToolSkipped`
 *   matches on `tool_name`.
 * - Offline readonly CLI callers cannot see live worker `inFlightToolUseIds`, so
 *   requests in flight longer than `LIVE_OBSERVER_MAX_AGE_MS` (5 min) are only
 *   classified as `pending` by the live HTTP route (`ObserverCoverageRoutes`).
 */

import { createHash } from 'crypto';
import type { Database, Statement } from 'bun:sqlite';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { observationFieldMaxChars } from '../worker/context-window.js';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { mcpAppFromTool } from '../../shared/mcp-app.js';
import { readTeamApps, teamAppHold } from '../../shared/team-apps.js';
import { teamBrainConnection } from '../../shared/teambrain.js';
import { mcpNames } from '../teambrain/team-app-gate.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { isExplicitMemoryWrite, isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../shared/observer-work-policy.js';
import { normalizePlatformSource, DEFAULT_PLATFORM_SOURCE } from '../../shared/platform-source.js';
import { isShellCommandSkipped } from '../../shared/shell-command-skip.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logger } from '../../utils/logger.js';
import { isProjectExcluded } from '../../utils/project-filter.js';

export type CoverageClassification =
  | 'committed'
  | 'pending'
  | 'policy_skipped'
  | 'source_incomplete'
  | 'unobserved_gap';

export interface ObserverGapEntry {
  id: number;
  toolUseId: string;
  promptNumber: number | null;
  toolName: string;
  createdAtEpoch: number;
}

export interface SessionCoverageReport {
  platformSource: string;
  contentSessionId: string;
  project: string;
  counts: Record<CoverageClassification, number>;
  gaps: ObserverGapEntry[];
  truncated: boolean;
  unsupportedReason?: 'missing_tool_uses_table';
}

export interface ObserverGapsSessionSummary {
  platformSource: string;
  contentSessionId: string;
  project: string;
  gapCount: number;
  policySkippedCount: number;
  pendingCount: number;
  sourceIncompleteCount: number;
  earliestGapEpochMs: number | null;
  latestGapEpochMs: number | null;
}

export interface ObserverGapsSummary {
  totalGapCount: number;
  sessions: ObserverGapsSessionSummary[];
  truncated: boolean;
  unsupportedReason?: 'missing_tool_uses_table';
}

interface RawToolUseRow {
  id: number;
  tool_use_id: string | null;
  content_session_id: string;
  session_db_id: number | null;
  project: string | null;
  platform_source: string | null;
  tool_name: string;
  tool_input: string | null;
  has_tool_response: number;
  prompt_number: number | null;
  agent_id: string | null;
  agent_type: string | null;
  observation_id: number | null;
  created_at_epoch: number;
  sdk_session_db_id: number | null;
  /** Which connected app a bare-named call belongs to (tool-uses.ts); null on databases without the column. */
  mcp_tool_name: string | null;
}

interface CoverageReader {
  prepare(sql: string): Statement;
  schemaChecks?: Map<string, boolean>;
}

function readCached<T>(cache: Map<string, T> | undefined, key: string, read: () => T): T {
  const cached = cache?.get(key);
  if (cached !== undefined) return cached;
  const value = read();
  cache?.set(key, value);
  return value;
}

function tableExists(db: CoverageReader, name: string): boolean {
  return readCached(db.schemaChecks, name, () => {
    const row = db
      .prepare(`SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(name) as { found?: number } | null;
    return row?.found === 1;
  });
}

function columnExists(db: CoverageReader, table: string, column: string): boolean {
  return readCached(db.schemaChecks, `${table}.${column}`, () =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column)
  );
}

function parseToolInputForSkip(raw: string | null): unknown {
  if (!raw || !raw.trim()) return undefined;
  try {
    return parseJsonWithBom<unknown>(raw);
  } catch (err) {
    logger.debug('DB', 'Skipping JSON parse for non-JSON tool_input during coverage check', {}, err as Error);
    return undefined;
  }
}

export function isToolUseCommitted(
  db: Database,
  platformSource: string,
  contentSessionId: string,
  toolUseId: string,
): boolean {
  if (!toolUseId.trim()) return false;
  const normalized = normalizePlatformSource(platformSource);
  if (tableExists(db, 'committed_observation_tool_uses')) {
    const committed = db
      .prepare(`
        SELECT 1 AS found
        FROM committed_observation_tool_uses
        WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
        LIMIT 1
      `)
      .get(normalized, contentSessionId, toolUseId) as { found?: number } | null;
    if (committed?.found === 1) return true;
  }
  if (tableExists(db, 'tool_uses')) {
    // Tool IDs can repeat across platforms. Older rows can store an alias
    // (e.g. claude-code) even though the recovery manifest uses the canonical name.
    const legacy = db
      .prepare(`
        SELECT platform_source
        FROM tool_uses
        WHERE content_session_id = ? AND tool_use_id = ? AND observation_id IS NOT NULL
      `)
      .all(contentSessionId, toolUseId) as Array<{ platform_source: string | null }>;
    return legacy.some(row => normalizePlatformSource(row.platform_source) === normalized);
  }
  return false;
}

function loadCommittedSet(db: CoverageReader, platformSource: string, contentSessionId: string): Set<string> {
  const set = new Set<string>();
  if (!tableExists(db, 'committed_observation_tool_uses')) return set;
  const normalized = normalizePlatformSource(platformSource);
  const rows = db
    .prepare(`
      SELECT tool_use_id
      FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ?
    `)
    .all(normalized, contentSessionId) as Array<{ tool_use_id: string }>;
  for (const row of rows) {
    if (row.tool_use_id) set.add(row.tool_use_id);
  }
  return set;
}

function loadPrivateTurns(db: CoverageReader, sessionDbIds: number[]): Set<string> {
  const set = new Set<string>();
  if (sessionDbIds.length === 0 || !tableExists(db, 'private_prompt_turns')) return set;
  const placeholders = sessionDbIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`
      SELECT session_db_id, prompt_number
      FROM private_prompt_turns
      WHERE session_db_id IN (${placeholders})
    `)
    .all(...sessionDbIds) as Array<{ session_db_id: number; prompt_number: number }>;
  for (const row of rows) {
    set.add(`${row.session_db_id}:${row.prompt_number}`);
  }
  return set;
}

function loadSessionPrompts(db: CoverageReader, platformSource: string, contentSessionId: string) {
  const prompts = new Map<number, string>();
  if (!tableExists(db, 'user_prompts')) return prompts;

  const sessions = tableExists(db, 'sdk_sessions')
    ? db.prepare('SELECT id, platform_source FROM sdk_sessions WHERE content_session_id = ?')
      .all(contentSessionId) as Array<{ id: number; platform_source: string | null }>
    : [];
  const target = sessions.find(session => (session.platform_source || DEFAULT_PLATFORM_SOURCE) === platformSource);
  const owner = columnExists(db, 'user_prompts', 'session_db_id') ? 'session_db_id' : 'NULL';
  const rows = db.prepare(`
    SELECT prompt_number, prompt_text, ${owner} AS session_db_id
    FROM user_prompts
    WHERE content_session_id = ? AND (${owner} = ? OR ${owner} IS NULL)
    ORDER BY prompt_number, ${owner} IS NOT NULL
  `).all(contentSessionId, target?.id ?? null) as Array<{
    prompt_number: number; prompt_text: string | null; session_db_id: number | null;
  }>;
  let allowLegacyText: boolean | undefined;
  for (const row of rows) {
    const text = row.prompt_text?.trim() ?? '';
    if (text && row.session_db_id === null) {
      // Unlinked prompts can outlive a deleted session on another platform.
      // They stay ambiguous even when only one session remains.
      allowLegacyText ??= target !== undefined && sessions.length === 1 && !hasSessionDeletion(db, contentSessionId);
      if (!allowLegacyText) continue;
    }
    if (prompts.get(row.prompt_number) === '') continue;
    prompts.set(row.prompt_number, text);
  }
  return prompts;
}

function heldFromTeam(row: RawToolUseRow, settings: SettingsDefaults): boolean {
  const apps = row.tool_name && teamBrainConnection(settings) ? readTeamApps() : null;
  // Cursor keeps an MCP tool's bare name in tool_name; mcp_tool_name says which app it was.
  const app = apps && mcpAppFromTool(row.mcp_tool_name ?? row.tool_name!, mcpNames(), row.platform_source ?? undefined);
  return app ? teamAppHold(apps, row.project ?? 'unknown', app) !== null : false;
}

function classifyRow(
  row: RawToolUseRow,
  settings: SettingsDefaults,
  committedIds: ReadonlySet<string>,
  privateTurns: ReadonlySet<string>,
  prompts: ReadonlyMap<number, string>,
  nowMs: number,
  inFlightToolUseIds?: ReadonlySet<string>,
): CoverageClassification {
  const toolUseId = row.tool_use_id?.trim() ?? '';
  if (row.observation_id !== null || (toolUseId && committedIds.has(toolUseId))) {
    return 'committed';
  }

  // Policy / privacy gates checked before source_incomplete or pending.
  if (row.prompt_number !== null) {
    if (
      (row.session_db_id !== null && privateTurns.has(`${row.session_db_id}:${row.prompt_number}`))
      || (row.sdk_session_db_id !== null && privateTurns.has(`${row.sdk_session_db_id}:${row.prompt_number}`))
    ) {
      return 'policy_skipped';
    }
    if (prompts.get(row.prompt_number) === '') {
      return 'policy_skipped';
    }
  }

  if (row.project && isProjectExcluded(row.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return 'policy_skipped';
  }
  if (isToolSkipped(row.tool_name, settings.CLAUDE_MEM_SKIP_TOOLS)) {
    return 'policy_skipped';
  }
  // Recovery must not write memories from an app left out of a shared folder after this row was kept.
  if (heldFromTeam(row, settings)) {
    return 'policy_skipped';
  }
  if (isExplicitMemoryWrite(row.tool_name) || isRecursiveMemoryTool(row.tool_name)) {
    return 'policy_skipped';
  }
  if (shouldSkipAgentObservation(row.agent_id, row.agent_type, settings).skip) {
    return 'policy_skipped';
  }
  const parsedInput = parseToolInputForSkip(row.tool_input);
  if (isShellCommandSkipped(row.tool_name, parsedInput, settings)) {
    return 'policy_skipped';
  }

  // Deterministic source_incomplete: missing tool_use_id OR missing both payloads.
  if (!toolUseId || (!row.tool_input && !row.has_tool_response)) {
    return 'source_incomplete';
  }

  // Pending: either live in-flight in the worker RAM buffer or within the 5-min live window.
  if ((inFlightToolUseIds && inFlightToolUseIds.has(toolUseId)) || (nowMs - row.created_at_epoch < LIVE_OBSERVER_MAX_AGE_MS)) {
    return 'pending';
  }

  return 'unobserved_gap';
}

export function coverageSessionKey(platformSource: string, contentSessionId: string): string {
  return JSON.stringify([normalizePlatformSource(platformSource), contentSessionId]);
}

type InFlightToolUseIds = ReadonlyMap<string, ReadonlySet<string>>;

interface SessionCoverageQuery {
  platformSource: string;
  contentSessionId: string;
  fromPrompt?: number;
  toPrompt?: number;
  project?: string;
  sinceEpochMs?: number;
  limit?: number;
  nowMs?: number;
  inFlightToolUseIds?: InFlightToolUseIds;
}

export function inspectSessionObserverCoverage(
  db: CoverageReader,
  settings: SettingsDefaults,
  query: SessionCoverageQuery,
): SessionCoverageReport {
  return readSessionCoverage(db, settings, query).report;
}

function readSessionCoverage(db: CoverageReader, settings: SettingsDefaults, query: SessionCoverageQuery) {
  const normalizedSource = normalizePlatformSource(query.platformSource);
  const report: SessionCoverageReport = {
    platformSource: normalizedSource,
    contentSessionId: query.contentSessionId,
    project: '',
    counts: { committed: 0, pending: 0, policy_skipped: 0, source_incomplete: 0, unobserved_gap: 0 },
    gaps: [],
    truncated: false,
  };
  if (!tableExists(db, 'tool_uses')) {
    report.unsupportedReason = 'missing_tool_uses_table';
    return { report, prompts: new Map<number, string>() };
  }

  const hasSdkSessions = tableExists(db, 'sdk_sessions');
  const clauses: string[] = ['t.content_session_id = ?'];
  const params: Array<string | number> = [query.contentSessionId];
  clauses.push('(t.platform_source = ? OR t.platform_source = ? OR t.platform_source IS NULL)');
  params.push(normalizedSource, query.platformSource);
  if (query.fromPrompt !== undefined) {
    clauses.push('t.prompt_number >= ?');
    params.push(query.fromPrompt);
  }
  if (query.toPrompt !== undefined) {
    clauses.push('t.prompt_number <= ?');
    params.push(query.toPrompt);
  }
  if (query.project) {
    clauses.push('t.project = ?');
    params.push(query.project);
  }
  if (query.sinceEpochMs !== undefined) {
    clauses.push(`${asMs('t.created_at_epoch')} >= ?`);
    params.push(query.sinceEpochMs);
  }

  const mcpToolName = columnExists(db, 'tool_uses', 'mcp_tool_name') ? 't.mcp_tool_name' : 'NULL AS mcp_tool_name';
  const sql = hasSdkSessions
    ? `
      SELECT t.id, t.tool_use_id, t.content_session_id, t.session_db_id, t.project,
             t.platform_source, t.tool_name, t.tool_input,
             (t.tool_response IS NOT NULL AND t.tool_response != '') AS has_tool_response,
             t.prompt_number, t.agent_id, t.agent_type, t.observation_id,
             ${asMs('t.created_at_epoch')} AS created_at_epoch, s.id AS sdk_session_db_id, ${mcpToolName}
      FROM tool_uses t
      LEFT JOIN sdk_sessions s
        ON s.content_session_id = t.content_session_id
        AND COALESCE(NULLIF(s.platform_source, ''), ?) = ?
      WHERE ${clauses.join(' AND ')}
      ORDER BY ${asMs('t.created_at_epoch')} ASC, t.id ASC
    `
    : `
      SELECT t.id, t.tool_use_id, t.content_session_id, t.session_db_id, t.project,
             t.platform_source, t.tool_name, t.tool_input,
             (t.tool_response IS NOT NULL AND t.tool_response != '') AS has_tool_response,
             t.prompt_number, t.agent_id, t.agent_type, t.observation_id,
             ${asMs('t.created_at_epoch')} AS created_at_epoch, NULL AS sdk_session_db_id, ${mcpToolName}
      FROM tool_uses t
      WHERE ${clauses.join(' AND ')}
      ORDER BY ${asMs('t.created_at_epoch')} ASC, t.id ASC
    `;

  const rows = (hasSdkSessions
    ? db.prepare(sql).all(DEFAULT_PLATFORM_SOURCE, normalizedSource, ...params)
    : db.prepare(sql).all(...params)) as RawToolUseRow[];
  const sessionDbIds = new Set<number>();
  for (const row of rows) {
    if (!report.project && row.project) report.project = row.project;
    if (row.session_db_id !== null) sessionDbIds.add(row.session_db_id);
    if (row.sdk_session_db_id !== null) sessionDbIds.add(row.sdk_session_db_id);
  }

  const committedIds = loadCommittedSet(db, normalizedSource, query.contentSessionId);
  const inFlightIds = query.inFlightToolUseIds?.get(coverageSessionKey(query.platformSource, query.contentSessionId));
  const privateTurns = loadPrivateTurns(db, Array.from(sessionDbIds));
  const prompts = loadSessionPrompts(db, normalizedSource, query.contentSessionId);
  const nowMs = query.nowMs ?? Date.now();
  const limit = query.limit !== undefined ? Math.max(0, query.limit) : Number.POSITIVE_INFINITY;

  const { counts, gaps } = report;
  for (const row of rows) {
    const cls = classifyRow(row, settings, committedIds, privateTurns, prompts, nowMs, inFlightIds);
    counts[cls] = Math.min(counts[cls] + 1, Number.MAX_SAFE_INTEGER);
    if (cls === 'unobserved_gap') {
      if (gaps.length < limit) {
        gaps.push({
          id: row.id,
          toolUseId: row.tool_use_id?.trim() ?? '',
          promptNumber: row.prompt_number,
          toolName: row.tool_name,
          createdAtEpoch: row.created_at_epoch,
        });
      } else {
        report.truncated = true;
      }
    }
  }

  return { report, prompts };
}

export function summarizeObserverGaps(
  database: Database,
  settings: SettingsDefaults,
  query: {
    platformSource?: string;
    project?: string;
    sinceEpochMs?: number;
    limit?: number;
    nowMs?: number;
    inFlightToolUseIds?: InFlightToolUseIds;
  } = {},
): ObserverGapsSummary {
  const statements = new Map<string, Statement>();
  using db = {
    schemaChecks: new Map<string, boolean>(),
    prepare(sql: string) {
      return readCached(statements, sql, () => database.prepare(sql));
    },
    [Symbol.dispose]() {
      for (const statement of statements.values()) statement.finalize();
    },
  };

  if (!tableExists(db, 'tool_uses')) {
    return {
      totalGapCount: 0,
      sessions: [],
      truncated: false,
      unsupportedReason: 'missing_tool_uses_table',
    };
  }

  const clauses: string[] = ['1 = 1'];
  const params: Array<string | number> = [];
  if (query.platformSource) {
    clauses.push('(platform_source = ? OR platform_source = ?)');
    params.push(normalizePlatformSource(query.platformSource), query.platformSource);
  }
  if (query.project) {
    clauses.push('project = ?');
    params.push(query.project);
  }
  if (query.sinceEpochMs !== undefined) {
    // One range per unit, not asMs(): this can read every session, and a bare column keeps the epoch index usable.
    clauses.push(`(created_at_epoch >= ? OR (created_at_epoch < ${MILLIS_EPOCH_FLOOR} AND created_at_epoch >= ?))`);
    params.push(query.sinceEpochMs, query.sinceEpochMs / 1000);
  }

  const sessionRows = db
    .prepare(`
      SELECT
        COALESCE(platform_source, 'claude-code') AS platform_source,
        content_session_id
      FROM tool_uses
      WHERE ${clauses.join(' AND ')}
      GROUP BY COALESCE(platform_source, 'claude-code'), content_session_id
      ORDER BY MAX(${asMs('created_at_epoch')}) DESC
    `)
    .all(...params) as Array<{ platform_source: string; content_session_id: string }>;

  const nowMs = query.nowMs ?? Date.now();
  const limit = query.limit !== undefined ? Math.max(0, query.limit) : Number.POSITIVE_INFINITY;
  const sessions: ObserverGapsSessionSummary[] = [];
  let totalGapCount = 0;
  let truncated = false;

  for (const s of sessionRows) {
    // The filters that chose this session also choose the rows counted in it.
    const report = inspectSessionObserverCoverage(db, settings, {
      platformSource: s.platform_source,
      contentSessionId: s.content_session_id,
      ...(query.project ? { project: query.project } : {}),
      ...(query.sinceEpochMs !== undefined ? { sinceEpochMs: query.sinceEpochMs } : {}),
      nowMs,
      inFlightToolUseIds: query.inFlightToolUseIds,
    });
    if (report.counts.unobserved_gap === 0) continue;
    totalGapCount += report.counts.unobserved_gap;
    if (sessions.length < limit) {
      const earliestGapEpochMs = report.gaps.length > 0 ? report.gaps[0].createdAtEpoch : null;
      const latestGapEpochMs = report.gaps.length > 0 ? report.gaps[report.gaps.length - 1].createdAtEpoch : null;
      sessions.push({
        platformSource: report.platformSource,
        contentSessionId: report.contentSessionId,
        project: report.project,
        gapCount: report.counts.unobserved_gap,
        policySkippedCount: report.counts.policy_skipped,
        pendingCount: report.counts.pending,
        sourceIncompleteCount: report.counts.source_incomplete,
        earliestGapEpochMs,
        latestGapEpochMs,
      });
    } else {
      truncated = true;
    }
  }

  return {
    totalGapCount,
    sessions,
    truncated,
  };
}

export const RECOVERY_PRIOR_CONTEXT_MAX_BYTES = 4096; // Bounds reconstruction prompt size; excess truncates at a UTF-8 boundary.
/** Bounds bind parameters per IN query below SQLite's legacy 999-variable limit; larger candidate sets are queried in stable chunks. */
export const RECOVERY_SQL_VARIABLE_CHUNK = 500;
/** Caps default spend per manual recovery invocation to 10 observer requests; callers may override up to HARD_CAP_RECOVERY_MAX_PAID_SENDS. */
export const DEFAULT_RECOVERY_MAX_PAID_SENDS = 10;
/** Hard per-run ceiling preventing runaway spend from mistyped flags; values above 50 are clamped to 50 (or rejected by the HTTP schema). */
export const HARD_CAP_RECOVERY_MAX_PAID_SENDS = 50;

export interface RecoveryManifest {
  version: 1;
  platformSource: string;
  contentSessionId: string;
  project: string;
  promptRange: { min: number | null; max: number | null };
  counts: Record<CoverageClassification | 'boundary_missing', number>;
  candidateCount: number;
  candidateIds: number[];
  toolNames: string[];
  estimatedPaidSends: { min: number; max: number };
  boundary: {
    firstPromptNumber: number | null;
    priorSummaryId: number | null;
    priorObservationIds: number[];
  };
  maxPaidSends: number;
  previewToken: string;
}

export interface RecoveryTurnBatch {
  promptNumber: number;
  promptText: string;
  toolUses: Array<{
    id: number;
    toolUseId: string;
    toolName: string;
    toolInput: string | null;
    toolResponse: string | null;
    cwd: string | null;
    captureProject?: string;
    agentId?: string;
    agentType?: string;
    createdAtEpoch: number;
  }>;
}

function clampMaxPaidSends(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_RECOVERY_MAX_PAID_SENDS;
  return Math.min(HARD_CAP_RECOVERY_MAX_PAID_SENDS, Math.max(1, Math.floor(raw)));
}

function hasSessionDeletion(db: CoverageReader, contentSessionId: string, platformSource?: string): boolean {
  if (!tableExists(db, 'deleted_content_sessions')) return false;
  const rows = db.prepare('SELECT platform_source FROM deleted_content_sessions WHERE content_session_id = ?')
    .all(contentSessionId) as Array<{ platform_source: string | null }>;
  return rows.some(row =>
    !platformSource || !row.platform_source?.trim() || normalizePlatformSource(row.platform_source) === platformSource
  );
}

function loadPriorBoundaryIds(
  db: Database,
  contentSessionId: string,
  firstPromptNumber: number | null,
  platformSource: string,
): { priorSummaryId: number | null; priorObservationIds: number[] } {
  if (firstPromptNumber === null || !tableExists(db, 'sdk_sessions')) {
    return { priorSummaryId: null, priorObservationIds: [] };
  }
  const sess = db
    .prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `)
    .get(DEFAULT_PLATFORM_SOURCE, normalizePlatformSource(platformSource), contentSessionId) as { memory_session_id: string | null } | null;
  const memId = sess?.memory_session_id;
  if (!memId) return { priorSummaryId: null, priorObservationIds: [] };

  let priorSummaryId: number | null = null;
  if (tableExists(db, 'session_summaries')) {
    const sumRow = db
      .prepare('SELECT id FROM session_summaries WHERE memory_session_id = ? AND prompt_number < ? ORDER BY prompt_number DESC, id DESC LIMIT 1')
      .get(memId, firstPromptNumber) as { id?: number } | null;
    priorSummaryId = sumRow?.id ?? null;
  }

  const priorObservationIds: number[] = [];
  if (tableExists(db, 'observations')) {
    // Three prior observations bound reconstruction context without turning
    // the recovery prompt into a replay of the whole session.
    const obsRows = db
      .prepare('SELECT id FROM observations WHERE memory_session_id = ? AND prompt_number < ? ORDER BY prompt_number DESC, id DESC LIMIT 3')
      .all(memId, firstPromptNumber) as Array<{ id: number }>;
    for (const r of obsRows) priorObservationIds.push(r.id);
    priorObservationIds.reverse();
  }

  return { priorSummaryId, priorObservationIds };
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + characterBytes > maxBytes) break;
    bytes += characterBytes;
    end += character.length;
  }
  return text.slice(0, end);
}

function boundField(raw: string | null, maxChars: number): string | null {
  if (raw === null) return null;
  return raw.length > maxChars ? retainTextHeadTail(raw, maxChars, 0).head : raw;
}

interface RecoverySource {
  project: string | null;
  cwd: string | null;
  agent_id: string | null;
  agent_type: string | null;
}

function recoverySourceColumns(db: Database): string {
  return ['project', 'cwd', 'agent_id', 'agent_type']
    .map(name => columnExists(db, 'tool_uses', name) ? name : 'NULL AS ' + name)
    .join(', ');
}

// Mirror live Codex capture. Resolving the path again can name a different checkout.
function recoveryCaptureProject(platformSource: string, row: RecoverySource): string | undefined {
  return platformSource === 'codex' && row.cwd?.trim() && row.project ? row.project : undefined;
}

export function buildRecoveryManifest(
  db: Database,
  settings: SettingsDefaults,
  query: {
    platformSource: string;
    contentSessionId: string;
    fromPrompt?: number;
    toPrompt?: number;
    maxPaidSends?: number;
    nowMs?: number;
  },
): RecoveryManifest {
  const maxPaidSends = clampMaxPaidSends(query.maxPaidSends);
  const { report, prompts } = readSessionCoverage(db, settings, {
    platformSource: query.platformSource,
    contentSessionId: query.contentSessionId,
    ...(query.fromPrompt !== undefined ? { fromPrompt: query.fromPrompt } : {}),
    ...(query.toPrompt !== undefined ? { toPrompt: query.toPrompt } : {}),
    ...(query.nowMs !== undefined ? { nowMs: query.nowMs } : {}),
  });
  const normalizedSource = report.platformSource;

  const counts: Record<CoverageClassification | 'boundary_missing', number> = {
    ...report.counts,
    boundary_missing: 0,
  };

  if (hasSessionDeletion(db, query.contentSessionId, normalizedSource) || report.unsupportedReason) {
    const previewToken = createHash('sha256')
      .update(JSON.stringify({ v: 1, platformSource: normalizedSource, contentSessionId: query.contentSessionId, candidates: [], maxPaidSends }))
      .digest('hex');
    return {
      version: 1,
      platformSource: normalizedSource,
      contentSessionId: query.contentSessionId,
      project: report.project,
      promptRange: { min: null, max: null },
      counts,
      candidateCount: 0,
      candidateIds: [],
      toolNames: [],
      estimatedPaidSends: { min: 0, max: 0 },
      boundary: { firstPromptNumber: null, priorSummaryId: null, priorObservationIds: [] },
      maxPaidSends,
      previewToken,
    };
  }

  const candidates: ObserverGapEntry[] = [];
  const seenCandidateIds = new Set<number>();
  for (const gap of report.gaps) {
    // The shared inspect query joins sdk_sessions by content id; a duplicate
    // platform row must not inflate the manifest or make a completed run
    // report a remaining gap it already processed.
    if (seenCandidateIds.has(gap.id)) continue;
    seenCandidateIds.add(gap.id);
    if (gap.promptNumber === null || !prompts.get(gap.promptNumber)) {
      counts.unobserved_gap = Math.max(0, counts.unobserved_gap - 1);
      counts.boundary_missing = Math.min(counts.boundary_missing + 1, Number.MAX_SAFE_INTEGER);
      continue;
    }
    candidates.push(gap);
  }

  const candidateIds = candidates.map((c) => c.id);
  const toolNames = Array.from(new Set(candidates.map((c) => c.toolName)));
  const promptNumbers = candidates
    .map((c) => c.promptNumber)
    .filter((n): n is number => n !== null);
  const minPrompt = promptNumbers.length > 0 ? Math.min(...promptNumbers) : null;
  const maxPrompt = promptNumbers.length > 0 ? Math.max(...promptNumbers) : null;
  const selectedPrompts = Array.from(new Set(promptNumbers), n => [n, prompts.get(n)]);
  const distinctTurns = selectedPrompts.length;
  const boundary = {
    firstPromptNumber: minPrompt,
    ...loadPriorBoundaryIds(db, query.contentSessionId, minPrompt, normalizedSource),
  };

  const payloadDigests: Array<{ id: number; toolUseId: string; digest: string }> = [];
  if (candidateIds.length > 0 && tableExists(db, 'tool_uses')) {
    const payloadRows: Array<RecoverySource & {
      id: number;
      tool_use_id: string | null;
      prompt_number: number;
      tool_name: string;
      tool_input: string | null;
      tool_response: string | null;
    }> = [];
    for (let offset = 0; offset < candidateIds.length; offset += RECOVERY_SQL_VARIABLE_CHUNK) {
      const chunk = candidateIds.slice(offset, offset + RECOVERY_SQL_VARIABLE_CHUNK);
      const placeholders = chunk.map(() => '?').join(', ');
      payloadRows.push(...db
        .prepare(`SELECT id, tool_use_id, prompt_number, tool_name, tool_input, tool_response, ${recoverySourceColumns(db)} FROM tool_uses WHERE id IN (${placeholders}) ORDER BY id ASC`)
        .all(...chunk) as typeof payloadRows);
    }
    payloadRows.sort((a, b) => a.id - b.id);
    for (const row of payloadRows) {
      const fields = [row.prompt_number, row.tool_name, row.tool_input, row.tool_response, row.cwd, row.agent_id, row.agent_type];
      const captureProject = recoveryCaptureProject(normalizedSource, row);
      if (captureProject) fields.push(captureProject);
      const digest = createHash('sha256')
        .update(JSON.stringify(fields))
        .digest('hex');
      payloadDigests.push({ id: row.id, toolUseId: row.tool_use_id ?? '', digest });
    }
  }

  const committedIds = Array.from(loadCommittedSet(db, normalizedSource, query.contentSessionId)).sort();
  const previewToken = createHash('sha256')
    .update(JSON.stringify({
      version: 1,
      platformSource: normalizedSource,
      contentSessionId: query.contentSessionId,
      payloadDigests,
      committedIds,
      boundary,
      // Sync can revise these rows in place. Bind only the text used for
      // reconstruction, once per selected turn, and keep it out of the response.
      selectedPrompts,
      priorContextText: loadRecoveryPriorContext(db, boundary),
      maxPaidSends,
    }))
    .digest('hex');

  return {
    version: 1,
    platformSource: normalizedSource,
    contentSessionId: query.contentSessionId,
    project: report.project,
    promptRange: { min: minPrompt, max: maxPrompt },
    counts,
    candidateCount: candidates.length,
    candidateIds,
    toolNames,
    estimatedPaidSends: {
      min: Math.min(distinctTurns, maxPaidSends),
      max: Math.min(maxPaidSends, Math.max(distinctTurns, candidates.length)),
    },
    boundary,
    maxPaidSends,
    previewToken,
  };
}

function loadRecoveryPriorContext(db: Database, boundary: RecoveryManifest['boundary']): string {
  const priorParts: string[] = [];
  if (boundary.priorSummaryId !== null && tableExists(db, 'session_summaries')) {
    const sum = db
      .prepare('SELECT request, completed, learned FROM session_summaries WHERE id = ? LIMIT 1')
      .get(boundary.priorSummaryId) as { request?: string | null; completed?: string | null; learned?: string | null } | null;
    if (sum) {
      const line = [sum.request, sum.completed, sum.learned].filter(Boolean).join(' | ');
      if (line) priorParts.push(`Summary: ${line}`);
    }
  }
  if (boundary.priorObservationIds.length > 0 && tableExists(db, 'observations')) {
    const placeholders = boundary.priorObservationIds.map(() => '?').join(', ');
    const obsRows = db
      .prepare(`SELECT title, narrative FROM observations WHERE id IN (${placeholders}) ORDER BY id ASC`)
      .all(...boundary.priorObservationIds) as Array<{ title?: string | null; narrative?: string | null }>;
    for (const obs of obsRows) {
      const line = [obs.title, obs.narrative].filter(Boolean).join(': ');
      if (line) priorParts.push(`Observation: ${line}`);
    }
  }
  return truncateUtf8Bytes(priorParts.join('\n'), RECOVERY_PRIOR_CONTEXT_MAX_BYTES);
}

export function loadRecoveryReconstructionContext(
  db: Database,
  manifest: RecoveryManifest,
): { priorContextText: string; turns: RecoveryTurnBatch[] } {
  const priorContextText = loadRecoveryPriorContext(db, manifest.boundary);
  if (manifest.candidateIds.length === 0 || !tableExists(db, 'tool_uses')) {
    return { priorContextText, turns: [] };
  }

  const maxChars = observationFieldMaxChars(undefined);
  const prompts = loadSessionPrompts(db, manifest.platformSource, manifest.contentSessionId);
  const rows: Array<RecoverySource & {
    id: number;
    tool_use_id: string | null;
    tool_name: string;
    tool_input: string | null;
    tool_response: string | null;
    prompt_number: number | null;
    created_at_epoch: number;
  }> = [];
  for (let offset = 0; offset < manifest.candidateIds.length; offset += RECOVERY_SQL_VARIABLE_CHUNK) {
    const chunk = manifest.candidateIds.slice(offset, offset + RECOVERY_SQL_VARIABLE_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    rows.push(...db
      .prepare(`
        SELECT id, tool_use_id, tool_name, tool_input, tool_response, prompt_number,
               ${recoverySourceColumns(db)}, ${asMs('created_at_epoch')} AS created_at_epoch
        FROM tool_uses
        WHERE id IN (${placeholders})
        ORDER BY prompt_number ASC, ${asMs('created_at_epoch')} ASC, id ASC
      `)
      .all(...chunk) as typeof rows);
  }
  rows.sort((a, b) =>
    (a.prompt_number ?? 0) - (b.prompt_number ?? 0)
    || a.created_at_epoch - b.created_at_epoch
    || a.id - b.id);

  const byTurn = new Map<number, RecoveryTurnBatch>();
  for (const row of rows) {
    if (row.prompt_number === null) continue;
    const promptText = prompts.get(row.prompt_number);
    if (!promptText) continue;
    let batch = byTurn.get(row.prompt_number);
    if (!batch) {
      batch = { promptNumber: row.prompt_number, promptText, toolUses: [] };
      byTurn.set(row.prompt_number, batch);
    }
    batch.toolUses.push({
      id: row.id,
      toolUseId: row.tool_use_id?.trim() ?? '',
      toolName: row.tool_name,
      toolInput: boundField(row.tool_input, maxChars),
      toolResponse: boundField(row.tool_response, maxChars),
      cwd: row.cwd,
      captureProject: recoveryCaptureProject(manifest.platformSource, row),
      ...(row.agent_id ? { agentId: row.agent_id } : {}),
      ...(row.agent_type ? { agentType: row.agent_type } : {}),
      createdAtEpoch: row.created_at_epoch,
    });
  }

  return {
    priorContextText,
    turns: Array.from(byTurn.values()).sort((a, b) => a.promptNumber - b.promptNumber),
  };
}
