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

import type { Database } from 'bun:sqlite';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { isExplicitMemoryWrite, isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../shared/observer-work-policy.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isShellCommandSkipped } from '../../shared/shell-command-skip.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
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
  tool_response: string | null;
  prompt_number: number | null;
  agent_id: string | null;
  agent_type: string | null;
  observation_id: number | null;
  created_at_epoch: number;
  sdk_session_db_id: number | null;
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name) as { found?: number } | null;
  return row?.found === 1;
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
    const legacy = db
      .prepare(`
        SELECT 1 AS found
        FROM tool_uses
        WHERE content_session_id = ? AND tool_use_id = ? AND observation_id IS NOT NULL
        LIMIT 1
      `)
      .get(contentSessionId, toolUseId) as { found?: number } | null;
    if (legacy?.found === 1) return true;
  }
  return false;
}

function loadCommittedSet(db: Database, platformSource: string, contentSessionId: string): Set<string> {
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

function loadPrivateTurns(db: Database, sessionDbIds: number[]): Set<string> {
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

function loadBlankPrompts(db: Database, contentSessionId: string): Set<number> {
  const set = new Set<number>();
  if (!tableExists(db, 'user_prompts')) return set;
  const rows = db
    .prepare(`
      SELECT prompt_number, prompt_text
      FROM user_prompts
      WHERE content_session_id = ?
    `)
    .all(contentSessionId) as Array<{ prompt_number: number; prompt_text: string | null }>;
  for (const row of rows) {
    if (!row.prompt_text || !row.prompt_text.trim()) {
      set.add(row.prompt_number);
    }
  }
  return set;
}

function classifyRow(
  row: RawToolUseRow,
  settings: SettingsDefaults,
  committedIds: ReadonlySet<string>,
  privateTurns: ReadonlySet<string>,
  blankPrompts: ReadonlySet<number>,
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
    if (blankPrompts.has(row.prompt_number)) {
      return 'policy_skipped';
    }
  }

  if (row.project && isProjectExcluded(row.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return 'policy_skipped';
  }
  if (isToolSkipped(row.tool_name, settings.CLAUDE_MEM_SKIP_TOOLS)) {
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
  if (!toolUseId || (!row.tool_input && !row.tool_response)) {
    return 'source_incomplete';
  }

  // Pending: either live in-flight in the worker RAM buffer or within the 5-min live window.
  if ((inFlightToolUseIds && inFlightToolUseIds.has(toolUseId)) || (nowMs - row.created_at_epoch < LIVE_OBSERVER_MAX_AGE_MS)) {
    return 'pending';
  }

  return 'unobserved_gap';
}

export function inspectSessionObserverCoverage(
  db: Database,
  settings: SettingsDefaults,
  query: {
    platformSource: string;
    contentSessionId: string;
    fromPrompt?: number;
    toPrompt?: number;
    project?: string;
    sinceEpochMs?: number;
    limit?: number;
    nowMs?: number;
    inFlightToolUseIds?: ReadonlySet<string>;
  },
): SessionCoverageReport {
  const normalizedSource = normalizePlatformSource(query.platformSource);
  const counts: Record<CoverageClassification, number> = {
    committed: 0,
    pending: 0,
    policy_skipped: 0,
    source_incomplete: 0,
    unobserved_gap: 0,
  };
  if (!tableExists(db, 'tool_uses')) {
    return {
      platformSource: normalizedSource,
      contentSessionId: query.contentSessionId,
      project: '',
      counts,
      gaps: [],
      truncated: false,
      unsupportedReason: 'missing_tool_uses_table',
    };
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
    clauses.push('t.created_at_epoch >= ?');
    params.push(query.sinceEpochMs);
  }

  const sql = hasSdkSessions
    ? `
      SELECT t.id, t.tool_use_id, t.content_session_id, t.session_db_id, t.project,
             t.platform_source, t.tool_name, t.tool_input, t.tool_response,
             t.prompt_number, t.agent_id, t.agent_type, t.observation_id,
             t.created_at_epoch, s.id AS sdk_session_db_id
      FROM tool_uses t
      LEFT JOIN sdk_sessions s ON s.content_session_id = t.content_session_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY t.created_at_epoch ASC, t.id ASC
    `
    : `
      SELECT t.id, t.tool_use_id, t.content_session_id, t.session_db_id, t.project,
             t.platform_source, t.tool_name, t.tool_input, t.tool_response,
             t.prompt_number, t.agent_id, t.agent_type, t.observation_id,
             t.created_at_epoch, NULL AS sdk_session_db_id
      FROM tool_uses t
      WHERE ${clauses.join(' AND ')}
      ORDER BY t.created_at_epoch ASC, t.id ASC
    `;

  const rows = db.prepare(sql).all(...params) as RawToolUseRow[];
  const sessionDbIds = new Set<number>();
  let project = '';
  for (const row of rows) {
    if (!project && row.project) project = row.project;
    if (row.session_db_id !== null) sessionDbIds.add(row.session_db_id);
    if (row.sdk_session_db_id !== null) sessionDbIds.add(row.sdk_session_db_id);
  }

  const committedIds = loadCommittedSet(db, normalizedSource, query.contentSessionId);
  const privateTurns = loadPrivateTurns(db, Array.from(sessionDbIds));
  const blankPrompts = loadBlankPrompts(db, query.contentSessionId);
  const nowMs = query.nowMs ?? Date.now();
  const limit = query.limit !== undefined ? Math.max(0, query.limit) : Number.POSITIVE_INFINITY;

  const gaps: ObserverGapEntry[] = [];
  let truncated = false;

  for (const row of rows) {
    const cls = classifyRow(row, settings, committedIds, privateTurns, blankPrompts, nowMs, query.inFlightToolUseIds);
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
        truncated = true;
      }
    }
  }

  return {
    platformSource: normalizedSource,
    contentSessionId: query.contentSessionId,
    project,
    counts,
    gaps,
    truncated,
  };
}

export function summarizeObserverGaps(
  db: Database,
  settings: SettingsDefaults,
  query: {
    platformSource?: string;
    project?: string;
    sinceEpochMs?: number;
    limit?: number;
    nowMs?: number;
    inFlightToolUseIds?: ReadonlySet<string>;
  } = {},
): ObserverGapsSummary {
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
    clauses.push('created_at_epoch >= ?');
    params.push(query.sinceEpochMs);
  }

  const sessionRows = db
    .prepare(`
      SELECT
        COALESCE(platform_source, 'claude-code') AS platform_source,
        content_session_id
      FROM tool_uses
      WHERE ${clauses.join(' AND ')}
      GROUP BY COALESCE(platform_source, 'claude-code'), content_session_id
      ORDER BY MAX(created_at_epoch) DESC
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
