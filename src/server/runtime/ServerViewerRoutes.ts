// SPDX-License-Identifier: Apache-2.0
//
// #2552 — Viewer UI on the server runtime.
//
// The Viewer UI (plugin/ui/viewer.html) is served by the in-plugin worker via
// ViewerRoutes, but the server-beta runtime never mounted any static handler,
// so the viewer was unreachable. This handler mirrors the worker's static
// serving: it caches viewer.html at boot and serves it at `/` plus any static
// assets under the package `ui` directory.
//
// The viewer reads its feed from worker-shaped endpoints (`/stream`,
// `/api/projects`, `/api/observations`, `/api/summaries`, `/api/sessions`, ...)
// that the server runtime never had, so the page loaded but stayed empty. When
// a Postgres pool is supplied, this handler also serves those endpoints from
// the server's own tables, in the shapes the viewer expects.
//
// Access: every data endpoint requires an API key with `memories:read` (Bearer
// or X-Api-Key) and is scoped to that key's team, and to its project when the
// key is project-bound, exactly like /v1.
//
// The daily log (`/api/logs`, `POST /api/logs/clear`) is one file for the
// whole server, not a per-team resource: the worker serves it loopback-only,
// and here no tenant key may read or wipe it, so both answer 404.

import express, { type Application, type Request, type Response } from 'express';
import path from 'path';
import { existsSync, readFileSync } from 'fs';
import type { RouteHandler } from '../../services/server/Server.js';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { requirePostgresServerAuth } from '../middleware/postgres-auth.js';
import { getPackageRoot } from '../../shared/paths.js';
import { listingOffsetCapMessage, capListingPage } from '../../shared/listing-offset-cap.js';
import { sessionFirstPrompt } from '../../shared/session-first-prompt.js';
import { MAX_STORED_PROMPT_CHARS } from '../../services/sqlite/prompt-storage.js';
import { logger } from '../../utils/logger.js';
import { ServerProcessingStatusEvents } from './ServerProcessingStatusEvents.js';
import { createCachedUpdateChecker, type CachedUpdateChecker } from '../../services/auto-update/manual-update-check.js';

const VIEWER_HTML_CANDIDATE_PATHS: readonly string[] = (() => {
  const packageRoot = getPackageRoot();
  return [
    path.join(packageRoot, 'ui', 'viewer.html'),
    path.join(packageRoot, 'plugin', 'ui', 'viewer.html'),
  ];
})();

const resolvedViewerHtmlPath: string | null =
  VIEWER_HTML_CANDIDATE_PATHS.find(candidate => existsSync(candidate)) ?? null;

const viewerHtmlBytes: Buffer | null = resolvedViewerHtmlPath
  ? readFileSync(resolvedViewerHtmlPath)
  : null;

if (resolvedViewerHtmlPath) {
  logger.info('SYSTEM', 'Cached viewer.html at boot (server runtime)', {
    path: resolvedViewerHtmlPath,
    bytes: viewerHtmlBytes!.byteLength,
  });
} else {
  logger.warn('SYSTEM', 'viewer.html not found for server runtime', {
    candidates: VIEWER_HTML_CANDIDATE_PATHS,
  });
}

// Page sizes. The defaults are what the viewer itself asks for, so a call
// without `limit` pages exactly like the viewer: 50 is PAGINATION_PAGE_SIZE in
// src/ui/viewer/constants/ui.ts, 100 is SESSION_CATALOG_PAGE_SIZE in
// src/ui/viewer/hooks/useSessionCatalog.ts. The ceiling is the worker's cap on
// the same feed routes (parsePaginationParams in
// src/services/worker/http/routes/DataRoutes.ts). A `limit` past it answers
// 400 naming the ceiling; it is never clamped silently.
const FEED_PAGE_SIZE = 50;
const SESSION_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
// Reverse proxies end an upstream response that stays silent past their read
// timeout; nginx's proxy_read_timeout defaults to 60 s. A comment every 15 s
// keeps the stream open through that with three missed keepalives to spare.
export const STREAM_KEEPALIVE_MS = 15_000;

// The viewer groups by the folder label hooks attach (`metadata.project`), not
// by the server's project row. Rows written without a label (manual memories,
// imports) fall back to the server project's name.
const OBSERVATION_PROJECT_LABEL =
  "COALESCE(NULLIF(o.metadata->>'project', ''), NULLIF(s.metadata->>'project', ''), p.name)";
const SESSION_PROJECT_LABEL = "COALESCE(NULLIF(s.metadata->>'project', ''), p.name)";
const PLATFORM_SOURCE = "COALESCE(NULLIF(s.platform_source, ''), 'claude')";
// Rows without a session have no adapter of their own. Canonical event ingest
// accepts events without a session, and their generated memories still carry
// the captured platform through observation_sources. Direct memory writes keep
// the platform they were given in metadata. A linked session stays
// authoritative; unlabelled rows keep the viewer's default 'claude'.
const OBSERVATION_PLATFORM_SOURCE = `COALESCE(NULLIF(s.platform_source, ''), (
  SELECT e.platform_source
    FROM observation_sources source
    JOIN agent_events e ON e.id = source.agent_event_id
   WHERE o.server_session_id IS NULL AND source.observation_id = o.id
     AND e.project_id = o.project_id AND e.team_id = o.team_id
     AND NULLIF(e.platform_source, '') IS NOT NULL
   ORDER BY source.created_at, source.id
   LIMIT 1
), CASE WHEN o.server_session_id IS NULL THEN NULLIF(o.metadata->>'platformSource', '') END, 'claude')`;

export interface ServerViewerRoutesOptions {
  /** Without a pool only the static viewer is mounted. */
  pool?: PostgresPool;
  /** Same value the /v1 routes use. */
  authMode?: string;
  /** Same loopback bypass the /v1 routes accept in local-dev mode. */
  allowLocalDevBypass?: boolean;
  /**
   * Team a bypassed local-dev request reads as. Without one the request is
   * bound to no team and every data route answers 403, exactly as /v1 does;
   * the bypass never reads across teams.
   */
  localDevTeamId?: string | null;
}

/** Team, and optionally project, a request may read. */
interface ViewerScope {
  teamId: string;
  projectId: string | null;
}

/** Collects positional parameters for a dynamically filtered query. */
class SqlParams {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

export class ServerViewerRoutes implements RouteHandler {
  constructor(private readonly options: ServerViewerRoutesOptions = {}) {}

  setupRoutes(app: Application): void {
    const packageRoot = getPackageRoot();
    // Serve static assets from BOTH the npm-package `ui` dir and the plugin
    // `plugin/ui` dir, matching the worker's resolution order so the viewer
    // loads regardless of which layout the server image ships.
    app.use(express.static(path.join(packageRoot, 'ui')));
    app.use(express.static(path.join(packageRoot, 'plugin', 'ui')));

    app.get('/', (_req: Request, res: Response) => {
      if (!viewerHtmlBytes) {
        res.status(503).json({ error: 'ViewerUnavailable', message: 'Viewer UI not found at any expected location' });
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(viewerHtmlBytes);
    });

    if (this.options.pool) {
      this.setupDataRoutes(app, this.options.pool);
    }
  }

  // Exposed for tests: did the build ship a viewer.html the server can serve?
  static hasViewerHtml(): boolean {
    return viewerHtmlBytes !== null;
  }

  private setupDataRoutes(app: Application, pool: PostgresPool): void {
    const read = requirePostgresServerAuth(pool, {
      authMode: this.options.authMode,
      allowLocalDevBypass: this.options.allowLocalDevBypass,
      localDevTeamId: this.options.localDevTeamId,
      requiredScopes: ['memories:read'],
    });

    const processingEvents = new ServerProcessingStatusEvents(pool);
    app.get('/stream', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;

      // Registered before the first await: a client that disconnects while
      // the opening queries run must not leave the keepalive timer behind.
      // Listening on the response and its socket, as SSEBroadcaster does,
      // because Bun's node:http reports a streaming client's disconnect on
      // the socket.
      let closed = false;
      let keepalive: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | undefined;
      const onClose = () => {
        closed = true;
        unsubscribe?.();
        if (keepalive) clearInterval(keepalive);
        keepalive = null;
        res.off('close', onClose);
        res.off('error', onClose);
        res.socket?.off('close', onClose);
      };
      res.on('close', onClose);
      res.on('error', onClose);
      res.socket?.on('close', onClose);

      const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
      let initialized = false;
      let refreshing = false;
      let dirty = false;
      let lastDepth: number | undefined;
      const sendStatus = (status: { isProcessing: boolean; queueDepth: number }) => {
        if (closed || status.queueDepth === lastDepth) return;
        lastDepth = status.queueDepth;
        send({ type: 'processing_status', ...status });
      };
      const disconnect = () => {
        onClose();
        res.destroy();
      };
      const refresh = async () => {
        if (closed || refreshing || !initialized) return;
        refreshing = true;
        try {
          while (dirty && !closed) {
            dirty = false;
            sendStatus(await fetchProcessingStatus(pool, scope));
          }
        } catch {
          // A new connection establishes a new subscription and snapshot.
          disconnect();
        } finally {
          refreshing = false;
        }
      };
      const subscription = processingEvents.subscribe({
        scope,
        changed: () => { dirty = true; void refresh(); },
        disconnected: disconnect,
      });
      unsubscribe = subscription.unsubscribe;
      try {
        // LISTEN must be committed before the snapshot; an event received
        // during the opening queries marks the snapshot for another read.
        await subscription.ready;
        if (closed) return;
        const [catalog, status] = await Promise.all([
          fetchProjectCatalog(pool, scope),
          fetchProcessingStatus(pool, scope),
        ]);
        if (closed) return;

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();
        send({ type: 'initial_load', ...catalog, timestamp: Date.now() });
        sendStatus(status);
        initialized = true;
        void refresh();
      } catch (error) {
        onClose();
        if (!res.destroyed) throw error;
        return;
      }

      // Transport keepalive only: never reads the database.
      keepalive = setInterval(() => res.write(': keepalive\n\n'), STREAM_KEEPALIVE_MS);
    }));

    app.get('/api/projects', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;
      res.json(await fetchProjectCatalog(pool, scope));
    }));

    app.get('/api/observations', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;
      const page = parsePage(req, res, FEED_PAGE_SIZE);
      if (!page) return;
      const rows = await queryFeed(pool, scope, req, page, { summaries: false });
      res.json(toFeedPage(rows, page, toViewerObservation));
    }));

    app.get('/api/summaries', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;
      const page = parsePage(req, res, FEED_PAGE_SIZE);
      if (!page) return;
      const rows = await queryFeed(pool, scope, req, page, { summaries: true });
      res.json(toFeedPage(rows, page, toViewerSummary));
    }));

    app.get('/api/sessions', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;
      const page = parsePage(req, res, SESSION_PAGE_SIZE);
      if (!page) return;
      const rows = await querySessions(pool, scope, req, page);
      const { items, ...paging } = toFeedPage(rows, page, toViewerSession);
      res.json({ sessions: items, ...paging });
    }));

    app.get('/api/processing-status', read, this.handle(async (req, res) => {
      const scope = this.scopeOf(req, res);
      if (!scope) return;
      res.json(await fetchProcessingStatus(pool, scope));
    }));

    // The server stores prompts only inside raw agent events and has no
    // viewer settings or local backups; answer with empty values so those
    // panels render instead of erroring.
    app.get('/api/prompts', read, (_req: Request, res: Response) => {
      res.json({ items: [], hasMore: false });
    });
    app.get('/api/settings', read, (_req: Request, res: Response) => {
      res.json({});
    });
    app.get('/api/backup/status', read, (_req: Request, res: Response) => {
      res.json({ configured: false });
    });

    const versionChecker: CachedUpdateChecker = createCachedUpdateChecker();
    app.get('/api/version/check', read, this.handle(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const outcome = await versionChecker(req.query.force === 'true');
      if (!outcome.ok) {
        res.status(502).json({ error: outcome.error, currentVersion: outcome.currentVersion });
        return;
      }
      res.json(outcome.result);
    }));

    // The log is server-wide, so a tenant key gets neither its content nor a
    // way to clear it. Answered after auth so the 401 contract matches the
    // other viewer routes; the viewer's log panel shows the 404 as an error.
    const logUnavailable = (_req: Request, res: Response) => {
      res.status(404).json({
        error: 'NotFound',
        message: 'The server log is shared across teams and is not served per API key; read it on the host',
      });
    };
    app.get('/api/logs', read, logUnavailable);
    app.get('/api/logs/events', read, logUnavailable);
    app.post('/api/logs/clear', read, logUnavailable);
  }

  /**
   * Resolves the read scope, or answers 403 for a request bound to no team
   * (the /v1 routes' requireTeamId). A local-dev bypass request carries only
   * the configured `localDevTeamId`, so it is scoped like any key.
   */
  private scopeOf(req: Request, res: Response): ViewerScope | null {
    const ctx = req.authContext;
    if (!ctx?.teamId) {
      res.status(403).json({ error: 'Forbidden', message: 'API key is not bound to a team' });
      return null;
    }
    return { teamId: ctx.teamId, projectId: ctx.projectId ?? null };
  }

  private handle(
    fn: (req: Request, res: Response) => Promise<void>,
  ): (req: Request, res: Response) => void {
    return (req, res) => {
      fn(req, res).catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('HTTP', 'Viewer data route failed (server runtime)', { path: req.path }, err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'InternalError', message: 'Viewer query failed' });
        } else {
          res.end();
        }
      });
    };
  }
}

export interface Page {
  limit: number;
  offset: number;
}

/** Reads `limit`/`offset`, or answers 400 and returns null when `limit` is outside 1..MAX_PAGE_SIZE
 * or `offset` exceeds MAX_LISTING_OFFSET. Exported for unit tests. */
export function parsePage(req: Request, res: Response, defaultLimit: number): Page | null {
  const limit = req.query.limit === undefined ? defaultLimit : parseNonNegativeInt(req.query.limit);
  if (limit === null || limit < 1 || limit > MAX_PAGE_SIZE) {
    res.status(400).json({ error: 'BadRequest', message: `limit must be an integer from 1 to ${MAX_PAGE_SIZE}` });
    return null;
  }
  const offset = parseNonNegativeInt(req.query.offset) ?? 0;
  // The shared listing bound: one request must not drive an arbitrarily deep
  // Postgres skip-scan.
  const listingCap = listingOffsetCapMessage(offset);
  if (listingCap !== null) {
    res.status(400).json({ error: 'BadRequest', message: listingCap });
    return null;
  }
  return { limit, offset };
}

function parseNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function queryString(req: Request, name: string): string | null {
  const value = req.query[name];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Fetches one extra row so the caller can report hasMore without a COUNT. */
function toPage<Row, Item>(rows: Row[], limit: number, map: (row: Row) => Item): { items: Item[]; hasMore: boolean } {
  return { items: rows.slice(0, limit).map(map), hasMore: rows.length > limit };
}

/** toPage with the shared offset cap applied (capListingPage). Exported for unit tests. */
export function toFeedPage<Row, Item>(rows: Row[], page: Page, map: (row: Row) => Item) {
  return capListingPage(toPage(rows, page.limit, map), page.offset, page.limit);
}

function scopeClause(scope: ViewerScope, params: SqlParams, alias: string): string {
  let clause = ` AND ${alias}.team_id = ${params.add(scope.teamId)}`;
  if (scope.projectId) clause += ` AND ${alias}.project_id = ${params.add(scope.projectId)}`;
  return clause;
}

async function fetchProjectCatalog(
  pool: PostgresPool,
  scope: ViewerScope,
): Promise<{ projects: string[]; sources: string[]; projectsBySource: Record<string, string[]> }> {
  const params = new SqlParams();
  const observationScope = scopeClause(scope, params, 'o');
  const sessionScope = scopeClause(scope, params, 's');
  const result = await pool.query<{ platform_source: string; project: string; last_seen: Date }>(
    `SELECT platform_source, project, max(last_seen) AS last_seen FROM (
       SELECT ${OBSERVATION_PLATFORM_SOURCE} AS platform_source, ${OBSERVATION_PROJECT_LABEL} AS project, max(o.created_at) AS last_seen
         FROM observations o
         JOIN projects p ON p.id = o.project_id
         LEFT JOIN server_sessions s ON s.id = o.server_session_id
        WHERE TRUE${observationScope}
        GROUP BY 1, 2
       UNION ALL
       SELECT ${PLATFORM_SOURCE} AS platform_source, ${SESSION_PROJECT_LABEL} AS project, max(s.created_at) AS last_seen
         FROM server_sessions s
         JOIN projects p ON p.id = s.project_id
        WHERE TRUE${sessionScope}
        GROUP BY 1, 2
     ) labels
     WHERE project IS NOT NULL
     GROUP BY platform_source, project
     ORDER BY last_seen DESC`,
    params.values,
  );

  // Most recently active first, which is the order the viewer's project
  // picker shows.
  const projects: string[] = [];
  const projectsBySource: Record<string, string[]> = Object.create(null);
  for (const row of result.rows) {
    if (!projects.includes(row.project)) projects.push(row.project);
    (projectsBySource[row.platform_source] ??= []).push(row.project);
  }
  return { projects, sources: Object.keys(projectsBySource), projectsBySource };
}

async function fetchProcessingStatus(
  pool: PostgresPool,
  scope: ViewerScope,
): Promise<{ isProcessing: boolean; queueDepth: number }> {
  const params = new SqlParams();
  const result = await pool.query<{ depth: string }>(
    `SELECT count(*) AS depth
       FROM observation_generation_jobs j
      WHERE j.status IN ('queued', 'processing')${scopeClause(scope, params, 'j')}`,
    params.values,
  );
  const queueDepth = Number(result.rows[0]?.depth ?? 0);
  return { isProcessing: queueDepth > 0, queueDepth };
}

interface FeedRow {
  id: string;
  server_session_id: string | null;
  content_session_id: string | null;
  project: string;
  platform_source: string;
  kind: string;
  content: string;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

async function queryFeed(
  pool: PostgresPool,
  scope: ViewerScope,
  req: Request,
  page: Page,
  options: { summaries: boolean },
): Promise<FeedRow[]> {
  const params = new SqlParams();
  let where = options.summaries ? "o.kind = 'summary'" : "o.kind <> 'summary'";
  where += scopeClause(scope, params, 'o');
  const project = queryString(req, 'project');
  if (project) where += ` AND ${OBSERVATION_PROJECT_LABEL} = ${params.add(project)}`;
  const platformSource = queryString(req, 'platformSource');
  if (platformSource) where += ` AND ${OBSERVATION_PLATFORM_SOURCE} = ${params.add(platformSource)}`;
  const contentSessionId = queryString(req, 'contentSessionId');
  if (contentSessionId) {
    const id = params.add(contentSessionId);
    where += ` AND (s.content_session_id = ${id} OR o.server_session_id = ${id})`;
  }

  const result = await pool.query<FeedRow>(
    `SELECT o.id, o.server_session_id, s.content_session_id,
            ${OBSERVATION_PROJECT_LABEL} AS project, ${OBSERVATION_PLATFORM_SOURCE} AS platform_source,
            o.kind, o.content, o.metadata, o.created_at
       FROM observations o
       JOIN projects p ON p.id = o.project_id
       LEFT JOIN server_sessions s ON s.id = o.server_session_id
      WHERE ${where}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT ${params.add(page.limit + 1)} OFFSET ${params.add(page.offset)}`,
    params.values,
  );
  return result.rows;
}

interface SessionRow {
  id: string;
  content_session_id: string | null;
  project: string;
  platform_source: string;
  custom_title: string | null;
  /** The opening prompt session-init stored, up to MAX_STORED_PROMPT_CHARS, for sessionFirstPrompt (which strips and cuts it). */
  first_prompt: string | null;
  created_at: Date;
  item_count: string;
}

async function querySessions(
  pool: PostgresPool,
  scope: ViewerScope,
  req: Request,
  page: Page,
): Promise<SessionRow[]> {
  const params = new SqlParams();
  let where = `TRUE${scopeClause(scope, params, 's')}`;
  const project = queryString(req, 'project');
  if (project) where += ` AND ${SESSION_PROJECT_LABEL} = ${params.add(project)}`;
  const platformSource = queryString(req, 'platformSource');
  if (platformSource) where += ` AND ${PLATFORM_SOURCE} = ${params.add(platformSource)}`;

  const result = await pool.query<SessionRow>(
    `SELECT s.id, s.content_session_id,
            ${SESSION_PROJECT_LABEL} AS project, ${PLATFORM_SOURCE} AS platform_source,
            NULLIF(s.metadata->>'title', '') AS custom_title,
            -- session-init stores the opening prompt. Served apart from the title, so the viewer labels it as the
            -- session's first prompt. The metadata is the client's and the Postgres write sets no length, so the read
            -- stops at MAX_STORED_PROMPT_CHARS, the SQLite store's own cap on a stored prompt (reused, not a new limit):
            -- the most sessionFirstPrompt strips of memory tags (a block the cut leaves open is dropped) before it cuts
            -- the prompt to a row's 120 characters, so a 100-row page never pulls whole prompts.
            LEFT(s.metadata->>'prompt', ${params.add(MAX_STORED_PROMPT_CHARS)}) AS first_prompt,
            s.created_at,
            (SELECT count(*) FROM observations o WHERE o.server_session_id = s.id) AS item_count
       FROM server_sessions s
       JOIN projects p ON p.id = s.project_id
      WHERE ${where}
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ${params.add(page.limit + 1)} OFFSET ${params.add(page.offset)}`,
    params.values,
  );
  return result.rows;
}

function metadataOf(row: { metadata: Record<string, unknown> | null }): Record<string, unknown> {
  return row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

// The worker stores facts/concepts/files as JSON-encoded strings, and the
// viewer parses them as such; the server stores real arrays.
function jsonListOrNull(value: unknown): string | null {
  if (Array.isArray(value)) return value.length > 0 ? JSON.stringify(value) : null;
  return stringOrNull(value);
}

function toViewerObservation(row: FeedRow) {
  const meta = metadataOf(row);
  const createdAt = new Date(row.created_at);
  const promptNumber = Number(meta.prompt_number);
  return {
    id: row.id,
    memory_session_id: row.server_session_id ?? '',
    content_session_id: row.content_session_id ?? '',
    project: row.project,
    platform_source: row.platform_source,
    type: row.kind,
    title: stringOrNull(meta.title),
    subtitle: stringOrNull(meta.subtitle),
    narrative: stringOrNull(meta.narrative),
    text: row.content || null,
    facts: jsonListOrNull(meta.facts),
    concepts: jsonListOrNull(meta.concepts),
    files_read: jsonListOrNull(meta.files_read),
    files_modified: jsonListOrNull(meta.files_modified),
    prompt_number: Number.isSafeInteger(promptNumber) ? promptNumber : null,
    created_at: createdAt.toISOString(),
    created_at_epoch: createdAt.getTime(),
  };
}

function toViewerSummary(row: FeedRow) {
  const meta = metadataOf(row);
  const hasStructuredContent = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes']
    .some(field => stringOrNull(meta[field]) !== null);
  return {
    id: row.id,
    session_id: row.server_session_id ?? '',
    content_session_id: row.content_session_id ?? '',
    project: row.project,
    platform_source: row.platform_source,
    request: stringOrNull(meta.request) ?? undefined,
    investigated: stringOrNull(meta.investigated) ?? undefined,
    learned: stringOrNull(meta.learned) ?? undefined,
    completed: stringOrNull(meta.completed) ?? undefined,
    next_steps: stringOrNull(meta.next_steps) ?? undefined,
    // Salvaged observation-shaped replies keep their body in content and have
    // no summary fields. Expose that body instead of rendering an empty card.
    notes: stringOrNull(meta.notes) ?? (hasStructuredContent ? null : stringOrNull(row.content)),
    created_at_epoch: new Date(row.created_at).getTime(),
  };
}

function toViewerSession(row: SessionRow) {
  return {
    content_session_id: row.content_session_id ?? row.id,
    project: row.project,
    platform_source: row.platform_source,
    custom_title: row.custom_title,
    // This read has no summary title. Said as none (null), never left out: a row without the field reads as an older
    // worker's to the viewer, which then names it by its project (src/ui/viewer/utils/sessions.ts sessionName).
    summary_title: null,
    first_prompt: sessionFirstPrompt(row.first_prompt),
    started_at_epoch: new Date(row.created_at).getTime(),
    item_count: Number(row.item_count),
  };
}
