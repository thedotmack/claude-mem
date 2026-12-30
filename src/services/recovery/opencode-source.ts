import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { WORK_STATE_WRITE_TOOL } from '../../shared/work-state-tool.js';
import { openCodeHistoryLayout, resolveOpenCodeDbPath } from '../prompt-import/readers.js';
import { streamRows } from '../sqlite/stream-rows.js';
import type {
  RecoveryCandidateCall,
  RecoverySourceScanOptions,
  RecoveryToolStatus,
  SourceScanResult,
  WorkStateRecoverySkip,
  WorkStateRecoverySkipReason,
  WorkStateRecoverySource,
} from './types.js';

const CODE_MODE_EXECUTE_TOOL = /(?:^|[_.-])execute$/;
const DEFAULT_STATUSES: ReadonlyArray<RecoveryToolStatus> = ['error'];
const WORKER_CLIENT_HTTP_4XX = /(?:HTTP\s+|Worker API error \()4\d\d\b/i;
const WORKER_REFUSAL_PREFIX = /^\s*Not saved:/m;

/** Returns true when a tool failure text indicates a 4xx client/guard refusal
 *  (see workerFailureText in src/servers/mcp-text-format.ts) rather than a
 *  transport/connection outage or 5xx error. */
export function isWorkerClientRefusal(failureText: string): boolean {
  if (!failureText) return false;
  return WORKER_CLIENT_HTTP_4XX.test(failureText) || WORKER_REFUSAL_PREFIX.test(failureText);
}

function readFailureText(state: Record<string, unknown> | null): string {
  if (!state) return '';
  const error = state.error;
  const message = error && typeof error === 'object' && 'message' in error ? error.message : error;
  if (typeof message === 'string' && message.trim().length > 0) return message;
  if (typeof state.output === 'string' && state.output.trim().length > 0) return state.output;
  return '';
}

function incrementCountedSkip(
  counts: Partial<Record<WorkStateRecoverySkipReason, number>>,
  reason: WorkStateRecoverySkipReason,
): void {
  counts[reason] = Math.min((counts[reason] ?? 0) + 1, Number.MAX_SAFE_INTEGER);
}

interface RawOpenCodeToolPart {
  messageId: string;
  sessionId: string;
  createdAt: number;
  directory: string;
  forkInherited: number;
  storageOrder: number;
  ordinal: number;
  data: string;
  startedAt: number | null;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function describeLayout(layout: ReturnType<typeof openCodeHistoryLayout>): string {
  const parts: string[] = [];
  if (layout.legacy) parts.push('v1');
  if (layout.current) parts.push(layout.splitParts ? 'v2-split+inline' : 'v2-inline');
  if (layout.forkBoundary) parts.push('fork-boundary');
  return parts.join(',');
}

export function scanOpenCodeWorkStateCalls(options: RecoverySourceScanOptions = {}): SourceScanResult {
  const dbPath = options.dbPath ?? resolveOpenCodeDbPath(homedir());
  if (!existsSync(dbPath)) {
    throw new Error(`OpenCode database not found at ${dbPath}`);
  }

  const allowedStatuses = new Set<string>(options.statuses && options.statuses.length > 0 ? options.statuses : DEFAULT_STATUSES);
  const candidates: RecoveryCandidateCall[] = [];
  const skips: WorkStateRecoverySkip[] = [];
  const countedSkips: Partial<Record<WorkStateRecoverySkipReason, number>> = {};
  let scannedParts = 0;
  let earliestEpochMs: number | null = null;
  let latestEpochMs: number | null = null;

  const database = new Database(dbPath, { readonly: true });
  try {
    const layout = openCodeHistoryLayout(database);
    const queries: string[] = [];
    const params: Array<string | number> = [];

    if (layout.legacy) {
      queries.push(`
        SELECT p.message_id AS messageId, m.session_id AS sessionId,
          m.time_created AS createdAt, s.directory, 0 AS forkInherited,
          0 AS storageOrder,
          CASE WHEN p.id GLOB '[0-9]*' AND p.id NOT GLOB '*[^0-9]*' THEN CAST(p.id AS INTEGER) ELSE p.rowid END AS ordinal,
          p.data,
          json_extract(p.data, '$.state.time.start') AS startedAt
        FROM part p
        JOIN message m ON m.id = p.message_id
        JOIN session s ON s.id = m.session_id
        WHERE json_extract(m.data, '$.role') = 'assistant'
          AND json_extract(p.data, '$.type') = 'tool'
          ${layout.current ? 'AND NOT EXISTS (SELECT 1 FROM session_message current WHERE current.id = m.id)' : ''}
      `);
    }

    if (layout.current) {
      const forkExpr = layout.forkBoundary
        ? 'CASE WHEN s.fork_session_id IS NOT NULL AND m.time_created < s.time_created THEN 1 ELSE 0 END'
        : '0';

      if (layout.splitParts) {
        queries.push(`
          SELECT m.id AS messageId, m.session_id AS sessionId,
            m.time_created AS createdAt, s.directory, ${forkExpr} AS forkInherited,
            0 AS storageOrder, p.ordinal AS ordinal,
            p.data,
            json_extract(p.data, '$.time.ran') AS startedAt
          FROM session_message m
          JOIN session_v2 s ON s.id = m.session_id
          JOIN session_part p ON p.message_id = m.id
          WHERE m.type = 'assistant' AND p.type = 'tool'
        `);
      }

      queries.push(`
        SELECT m.id AS messageId, m.session_id AS sessionId,
          m.time_created AS createdAt, s.directory, ${forkExpr} AS forkInherited,
          1 AS storageOrder, CAST(p.key AS INTEGER) AS ordinal,
          p.value AS data,
          json_extract(p.value, '$.time.ran') AS startedAt
        FROM session_message m
        JOIN session_v2 s ON s.id = m.session_id,
        json_each(m.data, '$.content') p
        WHERE m.type = 'assistant' AND json_extract(p.value, '$.type') = 'tool'
      `);
    }

    const whereClauses: string[] = [];
    if (options.sessionId) {
      whereClauses.push('sessionId = ?');
      params.push(options.sessionId);
    }
    if (options.messageId) {
      whereClauses.push('messageId = ?');
      params.push(options.messageId);
    }

    const outerWhere = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const statement = database.prepare(`
      SELECT messageId, sessionId, createdAt, directory, forkInherited, storageOrder, ordinal, data, startedAt
      FROM (${queries.join('\nUNION ALL\n')})
      ${outerWhere}
      ORDER BY createdAt, messageId, storageOrder, ordinal
    `);

    try {
      for (const row of streamRows(statement, ...params) as Iterable<RawOpenCodeToolPart>) {
        scannedParts = Math.min(scannedParts + 1, Number.MAX_SAFE_INTEGER);
        const eventEpoch = typeof row.startedAt === 'number' && Number.isFinite(row.startedAt) && row.startedAt >= 0
          ? row.startedAt
          : row.createdAt;

        if (options.sinceEpochMs !== undefined && eventEpoch < options.sinceEpochMs) continue;
        if (options.untilEpochMs !== undefined && eventEpoch > options.untilEpochMs) continue;

        earliestEpochMs = earliestEpochMs === null ? eventEpoch : Math.min(earliestEpochMs, eventEpoch);
        latestEpochMs = latestEpochMs === null ? eventEpoch : Math.max(latestEpochMs, eventEpoch);

        // Only direct work_state_write parts may produce a per-part skip object.
        // Everything else (unrelated tools, Code Mode execute scripts, and parts
        // whose JSON cannot be read, so no tool name is known) is only counted,
        // so a long or forked session cannot grow the report one object per part.
        const parsed = parseJsonObject(row.data);
        if (!parsed) {
          incrementCountedSkip(countedSkips, 'empty_input');
          continue;
        }

        // OpenCode 2 records the tool in name, both inline and in session_part.
        const name = 'tool' in parsed ? parsed.tool : parsed.name;
        const toolName = typeof name === 'string' ? name : '';
        if (!WORK_STATE_WRITE_TOOL.test(toolName)) {
          incrementCountedSkip(
            countedSkips,
            CODE_MODE_EXECUTE_TOOL.test(toolName) ? 'codemode_execute_unsupported' : 'non_work_state_tool',
          );
          continue;
        }

        if (row.forkInherited) {
          skips.push({
            source: 'opencode',
            sessionId: row.sessionId,
            messageId: row.messageId,
            storageOrder: row.storageOrder,
            ordinal: row.ordinal,
            reason: 'fork_inherited',
            detail: 'Assistant part belongs to inherited fork history before fork creation time',
          });
          continue;
        }

        const state = parsed.state && typeof parsed.state === 'object' && !Array.isArray(parsed.state)
          ? (parsed.state as Record<string, unknown>)
          : null;
        const status = typeof state?.status === 'string' ? state.status : '';
        const input = state?.input;

        if (!allowedStatuses.has(status)) {
          incrementCountedSkip(countedSkips, 'status_filtered');
          continue;
        }

        if (status === 'error') {
          const failureText = readFailureText(state);
          if (isWorkerClientRefusal(failureText)) {
            skips.push({
              source: 'opencode',
              sessionId: row.sessionId,
              messageId: row.messageId,
              storageOrder: row.storageOrder,
              ordinal: row.ordinal,
              reason: 'refused_at_write',
              detail: 'Write was refused by the worker with a 4xx client error',
            });
            continue;
          }
        }

        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length === 0) {
          skips.push({
            source: 'opencode',
            sessionId: row.sessionId,
            messageId: row.messageId,
            storageOrder: row.storageOrder,
            ordinal: row.ordinal,
            reason: 'empty_input',
            detail: 'Tool input is missing, empty, or not an object',
          });
          continue;
        }

        const inputObj = input as Record<string, unknown>;
        candidates.push({
          source: 'opencode',
          sessionId: row.sessionId,
          messageId: row.messageId,
          storageOrder: row.storageOrder,
          ordinal: row.ordinal,
          callIndex: 0,
          toolName,
          rawArgs: inputObj,
          sourceEventEpoch: eventEpoch,
          directory: row.directory ?? '',
        });
      }
    } finally {
      statement.finalize();
    }

    // Overlapping sessions can call tools in a different order than their messages started.
    // Keep the query's message and part order for writes at the same instant.
    candidates.sort((a, b) => a.sourceEventEpoch - b.sourceEventEpoch);

    return {
      source: 'opencode',
      dbPath,
      layout: describeLayout(layout),
      scannedParts,
      earliestEpochMs,
      latestEpochMs,
      candidates,
      skips,
      countedSkips,
    };
  } finally {
    database.close();
  }
}

export const openCodeRecoverySource: WorkStateRecoverySource = {
  id: 'opencode',
  label: 'OpenCode SQLite host history',
  resolveDefaultDbPath(homeDirectory?: string): string {
    return resolveOpenCodeDbPath(homeDirectory);
  },
  scan(options: RecoverySourceScanOptions): SourceScanResult {
    return scanOpenCodeWorkStateCalls(options);
  },
};
