
import { isAbsolute, win32 } from 'node:path';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import type { DatabaseManager } from './DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../shared/paths.js';
import { withObservationMedia } from '../media/feed.js';
import { projectToolErrorQualification } from '../../shared/tool-error-qualification.js';
import { projectScopeSql } from '../sqlite/project-read-keys.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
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
 * epoch) and id of the last row served. Opaque to clients (base64url JSON).
 * The route rejects a cursor that does not decode (`decodeFeedCursor` returns
 * null), so a corrupted cursor fails loudly instead of silently restarting.
 */
export interface FeedCursor { t: number; id: number }

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf-8').toString('base64url');
}

export function decodeFeedCursor(value: string): FeedCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf-8')) as { t?: unknown; id?: unknown };
    if (typeof parsed?.t !== 'number' || !Number.isFinite(parsed.t) || typeof parsed?.id !== 'number' || !Number.isSafeInteger(parsed.id)) return null;
    return { t: parsed.t, id: parsed.id };
  } catch {
    return null;
  }
}

/**
 * Feed paging mode: `undefined` pages by OFFSET (capped by the route), `null`
 * starts keyset paging at the newest row, a FeedCursor continues after it.
 */
export type FeedCursorArg = FeedCursor | null | undefined;

/**
 * Rows strictly after the cursor in the `(asMs(col) DESC, id DESC)` order.
 * The leading `asMs(col) <= ?` is what lets SQLite seek into the
 * `idx_<table>_created_ms` index; the OR alone plans as a full index scan.
 */
function feedCursorCondition(epochColumn: string, idColumn: string, cursor: FeedCursorArg): { sql: string; params: number[] } | null {
  if (!cursor) return null;
  const ms = asMs(epochColumn);
  return {
    sql: `${ms} <= ? AND (${ms} < ? OR (${ms} = ? AND ${idColumn} < ?))`,
    params: [cursor.t, cursor.t, cursor.t, cursor.id],
  };
}

/** The same normalization `asMs` applies in SQL, so a cursor names the instant the ORDER BY sorts on. */
function epochMs(epoch: number): number {
  return epoch < MILLIS_EPOCH_FLOOR ? epoch * 1000 : epoch;
}

function feedPage<T extends { id: number; created_at_epoch?: number }>(
  rows: T[], limit: number, offset: number, cursor: FeedCursorArg,
): PaginatedResult<T> {
  const items = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  if (cursor === undefined) return { items, hasMore, offset, limit };
  const last = items[items.length - 1];
  return {
    items,
    hasMore,
    offset: 0,
    limit,
    nextCursor: hasMore && last ? encodeFeedCursor({ t: epochMs(Number(last.created_at_epoch)), id: last.id }) : null,
  };
}

export class PaginationHelper {
  private dbManager: DatabaseManager;

  constructor(dbManager: DatabaseManager) {
    this.dbManager = dbManager;
  }

  getObservations(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string, cursor?: FeedCursorArg): PaginatedResult<Observation> {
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
    const keyset = feedCursorCondition('o.created_at_epoch', 'o.id', cursor);
    if (keyset) { conditions.push(keyset.sql); params.push(...keyset.params); }
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    // Mixed units: a legacy row stores seconds, an imported one milliseconds, and
    // the feed pages by the instant both name. `ensureViewerDateIndexes` keeps the
    // matching (asMs(created_at_epoch) DESC, id DESC) index for this order.
    query += ` ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC LIMIT ?${cursor === undefined ? ' OFFSET ?' : ''}`;
    params.push(limit + 1);
    if (cursor === undefined) params.push(offset);

    const results = db.prepare<Observation & { metadata?: unknown }, SQLQueryBindings[]>(query).all(...params);
    return feedPage(results.map(observationFeedRow), limit, offset, cursor);
  }

  getSummaries(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string, cursor?: FeedCursorArg): PaginatedResult<Summary> {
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

    const keyset = feedCursorCondition('ss.created_at_epoch', 'ss.id', cursor);
    if (keyset) { conditions.push(keyset.sql); params.push(...keyset.params); }
    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ` ORDER BY ${asMs('ss.created_at_epoch')} DESC, ss.id DESC LIMIT ?${cursor === undefined ? ' OFFSET ?' : ''}`;
    params.push(limit + 1);
    if (cursor === undefined) params.push(offset);

    const results = db.prepare(query).all(...params) as Summary[];
    return feedPage(results, limit, offset, cursor);
  }

  getPrompts(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string, cursor?: FeedCursorArg): PaginatedResult<UserPrompt> {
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
    const keyset = feedCursorCondition('up.created_at_epoch', 'up.id', cursor);
    if (keyset) { conditions.push(keyset.sql); params.push(...keyset.params); }

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')}`;
    }

    query += ` ORDER BY ${asMs('up.created_at_epoch')} DESC, up.id DESC LIMIT ?${cursor === undefined ? ' OFFSET ?' : ''}`;
    params.push(limit + 1);
    if (cursor === undefined) params.push(offset);

    const results = db.prepare(query).all(...params) as UserPrompt[];
    return feedPage(results, limit, offset, cursor);
  }
}
