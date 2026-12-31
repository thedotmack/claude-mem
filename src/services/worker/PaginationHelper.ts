
import { isAbsolute, win32 } from 'node:path';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import type { DatabaseManager } from './DatabaseManager.js';
import { parseJsonArray } from '../../shared/timeline-formatting.js';
import { hiddenDisplayProjectsSql } from '../../shared/hidden-projects.js';
import { withObservationMedia } from '../media/feed.js';
import { projectObservationProvenance } from '../../shared/observation-provenance.js';
import { projectToolErrorQualification } from '../../shared/tool-error-qualification.js';
import { projectRowScopeSql, projectScopeSql } from '../sqlite/project-read-keys.js';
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
    s.platform_source,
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
    o.generated_by_model,
    o.agent_type,
    o.agent_id,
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
  // Match the first project directory even when a Windows path mixes separators.
  // Backslashes can be literal on POSIX. Slice the original to keep the suffix as stored.
  const posixPath = filePath.startsWith('/') && !filePath.startsWith('//');
  const comparable = posixPath ? filePath : filePath.replaceAll('\\', '/');
  const marker = `/${leaf}/`;
  const index = comparable.indexOf(marker);
  return index === -1 ? filePath : filePath.slice(index + marker.length);
}

function stripProjectPaths(filePathsStr: string | null, projectName: string): string | null {
  if (!filePathsStr) return filePathsStr;
  return JSON.stringify(parseJsonArray(filePathsStr).map(p => stripProjectPath(p, projectName)));
}

type ObservationFeedRow = Omit<Observation, 'platform_source'> & {
  platform_source: string | null;
  metadata: unknown;
  generated_by_model: string | null;
  agent_type: string | null;
  agent_id: string | null;
};

function observationFeedRow(row: ObservationFeedRow): Observation {
  // Only validated labels, media refs and the tool-error summary belong in the feed.
  const { generated_by_model, agent_type, agent_id, ...record } = row;
  const obs = withObservationMedia(record, false);
  const labels = projectObservationProvenance(row);
  return {
    ...obs,
    // Retain the session key for navigation. A missing join provides no source evidence.
    platform_source: row.platform_source?.trim() || labels.provenance?.platformSource || '',
    files_read: stripProjectPaths(obs.files_read, obs.project),
    files_modified: stripProjectPaths(obs.files_modified, obs.project),
    ...projectToolErrorQualification(row.metadata),
    ...labels,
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
    observations: feedRowsById<ObservationFeedRow>(db, OBSERVATION_FEED_SELECT, 'o.id', hits.observations)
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

/** From this many sessions on, a project's newest prompts turn up soon in date order. */
const LARGE_PROJECT_SESSIONS = 500;

/**
 * SQLite starts from a project's sessions, so for the project someone works in
 * most it reads and sorts every prompt they ever wrote there to show one page.
 * CROSS JOIN keeps user_prompts outside: the feed then follows the date index
 * and stops when the page is full. A session or platform filter can match few of
 * the project's prompts, so those keep starting from its sessions.
 */
function promptFeedSelect(db: Database, projects: string[]): string {
  const { total } = db.query<{ total: number }, [string]>(`
    SELECT COUNT(*) AS total FROM (
      SELECT 1 FROM sdk_sessions WHERE project COLLATE NOCASE IN (SELECT value FROM json_each(?)) LIMIT ${LARGE_PROJECT_SESSIONS}
    )`).get(JSON.stringify(projects))!;
  return total < LARGE_PROJECT_SESSIONS ? PROMPT_FEED_SELECT : PROMPT_FEED_SELECT.replace('JOIN sdk_sessions', 'CROSS JOIN sdk_sessions');
}

export class PaginationHelper {
  private dbManager: DatabaseManager;

  constructor(dbManager: DatabaseManager) {
    this.dbManager = dbManager;
  }

  getObservations(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string, cursor?: FeedCursorArg): PaginatedResult<Observation> {
    const store = this.dbManager.getSessionStore();
    const db = store.db;
    let query = OBSERVATION_FEED_SELECT;
    const params: SQLQueryBindings[] = [];
    const conditions: string[] = [];

    if (project) {
      const scope = projectRowScopeSql(db, 'observations', 'o', projectReadKeysFor(store, project, undefined));
      conditions.push(scope.sql);
      params.push(...scope.params);
    } else {
      const hidden = hiddenDisplayProjectsSql('o.project');
      conditions.push(hidden.sql);
      params.push(...hidden.params);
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

    const results = db.prepare<ObservationFeedRow, SQLQueryBindings[]>(query).all(...params);
    return feedPage(results.map(observationFeedRow), limit, offset, cursor);
  }

  getSummaries(offset: number, limit: number, project?: string, platformSource?: string, contentSessionId?: string, cursor?: FeedCursorArg): PaginatedResult<Summary> {
    const store = this.dbManager.getSessionStore();
    const db = store.db;

    let query = SUMMARY_FEED_SELECT;
    const params: any[] = [];

    const conditions: string[] = [];

    if (project) {
      const scope = projectRowScopeSql(db, 'session_summaries', 'ss', projectReadKeysFor(store, project, undefined));
      conditions.push(scope.sql);
      params.push(...scope.params);
    } else {
      const hidden = hiddenDisplayProjectsSql('ss.project');
      conditions.push(hidden.sql);
      params.push(...hidden.params);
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
      const readKeys = projectReadKeysFor(store, project, undefined);
      if (!contentSessionId && !platformSource) query = promptFeedSelect(db, readKeys);
      const scope = projectScopeSql('s', readKeys, { includeMerged: false });
      conditions.push(scope.sql);
      params.push(...scope.params);
    } else {
      const hidden = hiddenDisplayProjectsSql('s.project');
      conditions.push(hidden.sql);
      params.push(...hidden.params);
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
