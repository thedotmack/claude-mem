
import { isAbsolute, win32 } from 'node:path';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import type { DatabaseManager } from './DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../shared/paths.js';
import { withObservationMedia } from '../media/feed.js';
import { projectToolErrorQualification } from '../../shared/tool-error-qualification.js';
import { projectScopeSql } from '../sqlite/project-read-keys.js';
import { asMs } from '../telemetry/common.js';
import { VISIBLE_USER_PROMPT_SQL } from '../sqlite/user-prompt-visibility.js';
import type { PaginatedResult, Observation, Summary, UserPrompt } from '../worker-types.js';
import { projectReadKeysFor } from './search/project-where-filter.js';

const OBSERVATION_FEED_SELECT = `
  SELECT
    o.id,
    o.memory_session_id,
    s.content_session_id,
    o.project,
    o.merged_into_project,
    COALESCE(s.platform_source, 'claude') as platform_source,
    o.type,
    o.title,
    o.subtitle,
    o.narrative,
    o.text,
    o.facts,
    o.concepts,
    o.files_read,
    o.files_modified,
    o.prompt_number,
    o.created_at,
    o.created_at_epoch,
    o.metadata,
    o.branch
  FROM observations o
  LEFT JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id
`;

const SUMMARY_FEED_SELECT = `
  SELECT
    ss.id,
    s.content_session_id as session_id,
    COALESCE(s.platform_source, 'claude') as platform_source,
    ss.request,
    ss.investigated,
    ss.learned,
    ss.completed,
    ss.next_steps,
    ss.notes,
    ss.project,
    ss.merged_into_project,
    ss.created_at,
    ss.created_at_epoch,
    ss.branch
  FROM session_summaries ss
  JOIN sdk_sessions s ON ss.memory_session_id = s.memory_session_id
`;

const PROMPT_FEED_SELECT = `
  SELECT
    up.id,
    up.content_session_id,
    s.project,
    COALESCE(s.platform_source, 'claude') as platform_source,
    up.prompt_number,
    up.prompt_text,
    up.created_at,
    up.created_at_epoch
  FROM user_prompts up
  JOIN sdk_sessions s ON up.session_db_id = s.id
`;

function stripProjectPath(filePath: string, projectName: string): string {
  if (!isAbsolute(filePath) && !win32.isAbsolute(filePath)) return filePath;
  const leaf = projectName.includes('/') ? projectName.split('/').pop()! : projectName;
  // Match the project marker under either separator: POSIX paths use
  // `/leaf/`, Windows paths use `\leaf\`. Without the backslash form a
  // Windows path is never stripped and the feed shows the full absolute
  // path while the POSIX twin is correctly relativised.
  for (const marker of [`/${leaf}/`, `\\${leaf}\\`]) {
    const index = filePath.indexOf(marker);
    if (index !== -1) {
      return filePath.substring(index + marker.length);
    }
  }

  return filePath;
}

function stripProjectPaths(filePathsStr: string | null, projectName: string): string | null {
  if (!filePathsStr) return filePathsStr;

  try {
    const paths = JSON.parse(filePathsStr) as string[];

    const strippedPaths = paths.map(p => stripProjectPath(p, projectName));

    return JSON.stringify(strippedPaths);
  } catch (err) {
    if (err instanceof Error) {
      logger.debug('WORKER', 'File paths is plain string, using as-is', {}, err);
    } else {
      logger.debug('WORKER', 'File paths is plain string, using as-is', { rawError: String(err) });
    }
    return filePathsStr;
  }
}

function observationFeedRow(row: Observation & { metadata?: unknown }): Observation {
  // Only the validated media refs and privacy-safe tool-error summary belong in the feed.
  const qualification = projectToolErrorQualification(row.metadata);
  const obs = withObservationMedia(row, false);
  return {
    ...obs,
    files_read: stripProjectPaths(obs.files_read, obs.project),
    files_modified: stripProjectPaths(obs.files_modified, obs.project),
    ...qualification,
  };
}

function feedRowsById<Row extends { id: number }>(
  db: Database, select: string, idColumn: string, hits: readonly { id: number }[],
): Row[] {
  if (!hits.length) return [];
  const rows = db.query<Row, [string]>(`${select} WHERE ${idColumn} IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(hits.map(hit => hit.id)));
  const byId = new Map(rows.map(row => [row.id, row]));
  return hits.flatMap(hit => {
    const row = byId.get(hit.id);
    return row ? [row] : [];
  });
}

/** Use the timeline's row shape for the selected hits in search order. */
export function hydrateViewerSearchRows(db: Database, hits: {
  observations: readonly { id: number }[];
  sessions: readonly { id: number }[];
  prompts: readonly { id: number }[];
}) {
  return db.transaction(() => ({
    observations: feedRowsById<Observation & { metadata?: unknown }>(db, OBSERVATION_FEED_SELECT, 'o.id', hits.observations)
      .map(observationFeedRow),
    sessions: feedRowsById<Summary>(db, SUMMARY_FEED_SELECT, 'ss.id', hits.sessions),
    prompts: feedRowsById<UserPrompt>(db, PROMPT_FEED_SELECT, 'up.id', hits.prompts),
  }))();
}

/**
 * Keyset cursor for the DESC feeds below: the normalized instant (`asMs`
 * epoch) and id of the last row served. Opaque to clients (base64url JSON);
 * a malformed cursor decodes to null and the feed restarts from the newest
 * row instead of erroring - a stored cursor is a paging hint, not a contract.
 */
export interface FeedCursor { t: number; id: number }

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf-8').toString('base64url');
}

export function decodeFeedCursor(value: string | null | undefined): FeedCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf-8')) as { t?: unknown; id?: unknown };
    if (typeof parsed?.t !== 'number' || !Number.isFinite(parsed.t) || typeof parsed?.id !== 'number' || !Number.isSafeInteger(parsed.id)) return null;
    return { t: parsed.t, id: parsed.id };
  } catch {
    return null;
  }
}

/** SQL predicate for rows strictly after (`<`) the cursor in the DESC feed order. */
function feedCursorCondition(column: string, cursor: FeedCursor | null): { sql: string; params: number[] } {
  if (!cursor) return { sql: '', params: [] };
  const ms = asMs(column);
  return { sql: `(${ms} < ? OR (${ms} = ? AND ${column.split('.')[0]}.id < ?))`, params: [cursor.t, cursor.t, cursor.id] };
}

export class PaginationHelper {
  private dbManager: DatabaseManager;

  constructor(dbManager: DatabaseManager) {
    this.dbManager = dbManager;
  }

  getObservations(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<Observation> {
    const db = this.dbManager.getSessionStore().db;
    let query = OBSERVATION_FEED_SELECT;
    const params: SQLQueryBindings[] = [];
    const conditions: string[] = [];

    if (project) {
      conditions.push('(o.project COLLATE NOCASE = ? OR o.merged_into_project COLLATE NOCASE = ?)');
      params.push(project, project);
    } else {
      conditions.push('o.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }
    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }
    if (contentSessionId) {
      conditions.push('s.content_session_id = ?');
      params.push(contentSessionId);
    }
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    // Mixed units: a legacy row stores seconds, an imported one milliseconds, and
    // the feed pages by the instant both name. `ensureViewerDateIndexes` keeps the
    // matching (asMs(created_at_epoch) DESC, id DESC) index for this order.
    query += ` ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC LIMIT ? OFFSET ?`;
    params.push(limit + 1, offset);

    const results = db.prepare<Observation & { metadata?: unknown }, SQLQueryBindings[]>(query).all(...params);
    return {
      items: results.slice(0, limit).map(observationFeedRow),
      hasMore: results.length > limit,
      offset,
      limit
    };
  }

  getSummaries(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<Summary> {
    const db = this.dbManager.getSessionStore().db;

    let query = SUMMARY_FEED_SELECT;
    const params: any[] = [];

    const conditions: string[] = [];

    if (project) {
      conditions.push('(ss.project COLLATE NOCASE = ? OR ss.merged_into_project COLLATE NOCASE = ?)');
      params.push(project, project);
    } else {
      conditions.push('ss.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }

    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }

    if (contentSessionId) {
      conditions.push('s.content_session_id = ?');
      params.push(contentSessionId);
    }

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ` ORDER BY ${asMs('ss.created_at_epoch')} DESC, ss.id DESC LIMIT ? OFFSET ?`;
    params.push(limit + 1, offset);

    const stmt = db.prepare(query);
    const results = stmt.all(...params) as Summary[];

    return {
      items: results.slice(0, limit),
      hasMore: results.length > limit,
      offset,
      limit
    };
  }

  getPrompts(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<UserPrompt> {
    const store = this.dbManager.getSessionStore();
    const db = store.db;

    let query = PROMPT_FEED_SELECT;
    const params: any[] = [];

    const conditions: string[] = [];

    if (project) {
      const scope = projectScopeSql('s', projectReadKeysFor(store, project, undefined), { includeMerged: false });
      conditions.push(scope.sql);
      params.push(...scope.params);
    } else {
      conditions.push('s.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }

    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }

    if (contentSessionId) {
      conditions.push('up.content_session_id = ?');
      params.push(contentSessionId);
    }

    conditions.push(VISIBLE_USER_PROMPT_SQL);

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ` ORDER BY ${asMs('up.created_at_epoch')} DESC, up.id DESC LIMIT ? OFFSET ?`;
    params.push(limit + 1, offset);

    const stmt = db.prepare(query);
    const results = stmt.all(...params) as UserPrompt[];

    return {
      items: results.slice(0, limit),
      hasMore: results.length > limit,
      offset,
      limit
    };
  }

  /**
   * Cursor pages for the same three feeds. Unlike OFFSET these are not capped
   * by MAX_LISTING_OFFSET: the predicate seeks by (instant, id), so depth
   * costs one index probe per page. Offset methods above stay for existing
   * callers; `nextCursor` is null exactly when no older rows remain.
   */
  getObservationsAfter(cursor: string | null, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<Observation> {
    const db = this.dbManager.getSessionStore().db;
    let query = OBSERVATION_FEED_SELECT;
    const params: SQLQueryBindings[] = [];
    const conditions: string[] = [];
    if (project) {
      conditions.push('(o.project COLLATE NOCASE = ? OR o.merged_into_project COLLATE NOCASE = ?)');
      params.push(project, project);
    } else {
      conditions.push('o.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }
    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }
    if (contentSessionId) {
      conditions.push('s.content_session_id = ?');
      params.push(contentSessionId);
    }
    const cursorCond = feedCursorCondition('o.created_at_epoch', decodeFeedCursor(cursor));
    if (cursorCond.sql) { conditions.push(cursorCond.sql); params.push(...cursorCond.params); }
    if (conditions.length > 0) query += ` WHERE ${conditions.join(' AND ')}`;
    query += ` ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC LIMIT ?`;
    params.push(limit + 1);
    const results = db.prepare<Observation & { metadata?: unknown }, SQLQueryBindings[]>(query).all(...params);
    const items = results.slice(0, limit).map(observationFeedRow);
    const last = items[items.length - 1] as (Observation & { created_at_epoch?: number }) | undefined;
    const hasMore = results.length > limit;
    return {
      items,
      hasMore,
      offset: 0,
      limit,
      nextCursor: hasMore && last ? encodeFeedCursor({ t: Number(last.created_at_epoch) < 1_000_000_000_000 ? Number(last.created_at_epoch) * 1000 : Number(last.created_at_epoch), id: last.id }) : null,
    };
  }

  getSummariesAfter(cursor: string | null, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<Summary> {
    const db = this.dbManager.getSessionStore().db;
    let query = SUMMARY_FEED_SELECT;
    const params: any[] = [];
    const conditions: string[] = [];
    if (project) {
      conditions.push('(ss.project COLLATE NOCASE = ? OR ss.merged_into_project COLLATE NOCASE = ?)');
      params.push(project, project);
    } else {
      conditions.push('ss.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }
    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }
    if (contentSessionId) {
      conditions.push('s.content_session_id = ?');
      params.push(contentSessionId);
    }
    const cursorCond = feedCursorCondition('ss.created_at_epoch', decodeFeedCursor(cursor));
    if (cursorCond.sql) { conditions.push(cursorCond.sql); params.push(...cursorCond.params); }
    if (conditions.length > 0) query += ` WHERE ${conditions.join(' AND ')}`;
    query += ` ORDER BY ${asMs('ss.created_at_epoch')} DESC, ss.id DESC LIMIT ?`;
    params.push(limit + 1);
    const results = db.prepare(query).all(...params) as Summary[];
    const items = results.slice(0, limit);
    const last = items[items.length - 1] as (Summary & { created_at_epoch?: number }) | undefined;
    const hasMore = results.length > limit;
    return {
      items,
      hasMore,
      offset: 0,
      limit,
      nextCursor: hasMore && last ? encodeFeedCursor({ t: Number(last.created_at_epoch) < 1_000_000_000_000 ? Number(last.created_at_epoch) * 1000 : Number(last.created_at_epoch), id: last.id }) : null,
    };
  }

  getPromptsAfter(cursor: string | null, limit: number, project?: string, platformSource?: string, contentSessionId?: string): PaginatedResult<UserPrompt> {
    const store = this.dbManager.getSessionStore();
    const db = store.db;
    let query = PROMPT_FEED_SELECT;
    const params: any[] = [];
    const conditions: string[] = [];
    if (project) {
      const scope = projectScopeSql('s', projectReadKeysFor(store, project, undefined), { includeMerged: false });
      conditions.push(scope.sql);
      params.push(...scope.params);
    } else {
      conditions.push('s.project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }
    if (platformSource) {
      conditions.push(`COALESCE(s.platform_source, 'claude') = ?`);
      params.push(platformSource);
    }
    if (contentSessionId) {
      conditions.push('up.content_session_id = ?');
      params.push(contentSessionId);
    }
    conditions.push(VISIBLE_USER_PROMPT_SQL);
    const cursorCond = feedCursorCondition('up.created_at_epoch', decodeFeedCursor(cursor));
    if (cursorCond.sql) { conditions.push(cursorCond.sql); params.push(...cursorCond.params); }
    if (conditions.length > 0) query += ` WHERE ${conditions.join(' AND ')}`;
    query += ` ORDER BY ${asMs('up.created_at_epoch')} DESC, up.id DESC LIMIT ?`;
    params.push(limit + 1);
    const results = db.prepare(query).all(...params) as UserPrompt[];
    const items = results.slice(0, limit);
    const last = items[items.length - 1] as (UserPrompt & { created_at_epoch?: number }) | undefined;
    const hasMore = results.length > limit;
    return {
      items,
      hasMore,
      offset: 0,
      limit,
      nextCursor: hasMore && last ? encodeFeedCursor({ t: Number(last.created_at_epoch) < 1_000_000_000_000 ? Number(last.created_at_epoch) * 1000 : Number(last.created_at_epoch), id: last.id }) : null,
    };
  }
}
