
import express, { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import path from 'path';
import { readFileSync, statSync, existsSync } from 'fs';
import { logger } from '../../../../utils/logger.js';
import { isTrustedMediaRead } from './MediaRoutes.js';
import { isTranscriptArchiveEnabled } from '../../../../shared/archived-turn.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { saveMetaObservation } from '../../../sqlite/transcript-archive.js';
import { getPackageRoot, paths, USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { getWorkerPort } from '../../../../shared/worker-utils.js';
import { PaginationHelper, decodeFeedCursor, type FeedCursorArg } from '../../PaginationHelper.js';
import { DatabaseManager } from '../../DatabaseManager.js';
import { SessionManager } from '../../SessionManager.js';
import { SSEBroadcaster } from '../../SSEBroadcaster.js';
import type { WorkerService } from '../../../worker-service.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { requireLocalhost } from '../middleware.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { parseBranchHead } from '../../../../utils/git-head.js';
import { resolveBranchScope, type BranchScope } from '../../../git/branch-visibility.js';
import { mergeProjectInto } from '../../../infrastructure/ProjectMerge.js';
import { REJECTED_PARENT_REASON, promptHasRejectedParent, rejectedParentSessions } from '../../../../shared/import-session-rejections.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { getObservationsByFilePath } from '../../../sqlite/observations/get.js';
import { withLinkedToolUses } from '../../../sqlite/tool-uses.js';
import { getFirstObservationCreatedAt } from '../../../sqlite/observations/recent.js';
import { getParkedSlotWaiterCount } from '../../../../supervisor/process-registry.js';
import { getUptimeSeconds } from '../../../../shared/uptime.js';
import { readObserverHealth } from '../../../../shared/observer-health.js';
import { readObserverLoss, toObserverLossStatus } from '../../../../shared/observer-loss.js';
import { assertCanonicalDecimal, type ContentKind } from '../../../sync/CanonicalContent.js';
import type { CloudSync } from '../../../sync/CloudSync.js';
import { emitContextInvalidation } from '../../../../shared/context-invalidation.js';
import { parseProjectList } from '../../../../shared/project-list.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { AppError } from '../../../server/ErrorHandler.js';
import { listingOffsetCapMessage, capListingPage } from '../../../../shared/listing-offset-cap.js';
import { parseStringListField } from '../../../sync/string-list-field.js';
import type { DocKind } from '../../../vector/doc-kind.js';
import { projectReadKeysFor } from '../../search/project-where-filter.js';
import { recordTopOfMindOpens } from '../../../top-of-mind/top-of-mind.js';
import { isTopOfMindReference, resolveTopOfMindReferences } from '../../../top-of-mind/observation-bodies.js';
import { readTranscriptSegment } from '../../transcript-segment.js';
import { eraseDeliverableReviews } from '../../../work-view/automatic-deliverable-reviews.js';
import { withObservationMedia } from '../../../media/feed.js';

// The MCP get_observations schema advertises `number | string` ids, so array
// elements may arrive as numeric strings; non-numeric strings stay invalid.
const numericStringToNumber = (item: unknown): unknown =>
  typeof item === 'string' && /^\d+$/.test(item.trim()) ? Number(item.trim()) : item;

const integerArrayLike = z.preprocess((value) => {
  if (Array.isArray(value)) return value.map(numericStringToNumber);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(numericStringToNumber);
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map((part) => Number(part.trim()));
  }
  return value;
}, z.array(z.number().int()));

const stringArrayLike = z.preprocess((value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map((part) => part.trim()).filter(Boolean);
  }
  return value;
}, z.array(z.string()));

// Layer 3 of progressive disclosure: selected records by explicit id. The id
// array is bounded because every id is a full row (narrative, facts, concepts,
// file lists) on the way back — an unbounded list is a way to page the whole
// table in one request. 100 matches the ceiling the adapters already advertise
// (`pi-extension` maxItems, `recall-mcp-server` maxItems) and the server
// `/v1/observations/batch` schema.
const OBSERVATIONS_BATCH_MAX_IDS = 100;

/**
 * Integer ids, plus the two cross-device references top of mind hands out:
 * `observation:<43>` doc ids and `top-of-mind:<node>` links
 * (docs/architecture/top-of-mind.md). Digit strings stay integer ids, also with
 * the `#` that search, timeline and context print in front of them.
 */
const observationReferenceArrayLike = z.preprocess((value) => {
  const split = (input: unknown): unknown => {
    if (typeof input !== 'string') return input;
    const trimmed = input.trim();
    return /^#?\d+$/.test(trimmed) ? Number(trimmed.replace('#', '')) : trimmed;
  };
  if (Array.isArray(value)) return value.map(split);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(split);
    } catch {
      // not JSON, fall through to comma split
    }
    return value.split(',').map(split);
  }
  return value;
}, z.array(z.union([z.number().int(), z.string().refine(isTopOfMindReference, 'an observation:<43> id or a top-of-mind:<node> link')])));

const observationsBatchSchema = z.object({
  ids: observationReferenceArrayLike.pipe(z.array(z.union([z.number().int(), z.string()])).max(OBSERVATIONS_BATCH_MAX_IDS)),
  includeToolUseRefs: z.boolean().optional(),
  orderBy: z.enum(['date_desc', 'date_asc']).optional(),
  limit: z.number().int().positive().optional(),
  project: z.string().optional(),
  projects: stringArrayLike.optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
  // false for reads that aren't an agent opening notes (the Markdown note
  // export); those leave relevance_count and last_accessed_at_epoch alone.
  countAccess: z.boolean().optional(),
  // Who is opening, when the caller knows it. Recorded on each open row
  // (observation_opens) as sent; absent means NULL, never a guess.
  contentSessionId: z.string().max(256).optional(),
  agentId: z.string().max(256).optional(),
}).passthrough();

// Layer 3 of progressive disclosure: the conversation behind one observation.
// One observation id per call; `query` narrows the answer to the chunks of that
// turn that mention it.
const citationIds = z.array(z.number().int().positive()).max(64);
const transcriptMetaSchema = z.object({
  project: z.string().trim().min(1).max(512),
  platformSource: z.string().trim().min(1).max(128).optional(),
  text: z.string().trim().min(1).max(4000),
  question: z.string().trim().max(2000).optional(),
  sourceEventIds: citationIds.min(1),
  sourceObservationIds: citationIds.default([]),
}).strict();

const transcriptSegmentSchema = z.object({
  observation_id: z.coerce.number().int().positive(),
  query: z.string().max(500).optional(),
  project: z.string().optional(),
  projects: stringArrayLike.optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

const sdkSessionsBatchSchema = z.object({
  memorySessionIds: stringArrayLike,
  promptIds: z.array(z.number().int().positive().safe()).optional(),
}).passthrough();

// Layer 4 of progressive disclosure: raw tool bodies, by explicit id only.
// `ids` accepts numeric tool_uses.id AND opaque tool_use_id strings, because a
// caller may hold either (search/list hands back the former, a transcript or an
// observation ref the latter). Required and non-empty on purpose — this route
// must never be a way to page the whole table of raw payloads.
//
// The array is capped for the same reason: each id is a separate lookup, and
// `limit` only trims the rows that come back (`getToolUsesByIds` applies its own
// default when `limit` is omitted). 100 matches the observation batch ceiling
// and the adapters' advertised `maxItems`.
const TOOL_USES_BATCH_MAX_IDS = 100;

// Observations and deep search name a tool call `#T42`: its numeric id. An opaque
// tool_use_id never has that form, and stays as it is.
const toolUseReference = (item: unknown): unknown => {
  const listed = typeof item === 'string' ? /^#?T(\d+)$/.exec(item.trim()) : null;
  return listed ? Number(listed[1]) : item;
};

const toolUsesBatchSchema = z.object({
  ids: z.preprocess((value) => {
    if (Array.isArray(value)) return value.map(toolUseReference);
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed.map(toolUseReference);
      } catch {
        // not JSON, fall through to comma split
      }
      return value.split(',').map((part) => part.trim()).filter(Boolean).map(toolUseReference);
    }
    return value;
  }, z.array(z.union([z.number().int(), z.string()])).max(TOOL_USES_BATCH_MAX_IDS)),
  limit: z.number().int().positive().max(200).optional(),
  project: z.string().optional(),
  projects: stringArrayLike.optional(),
  contentSessionId: z.string().optional(),
  platformSource: z.string().optional(),
  platform_source: z.string().optional(),
}).passthrough();

// The cloud/export shape (CloudSync `toCloud`) carries columns that are stored
// locally as JSON strings — facts, concepts, files_read/modified, metadata — as
// arrays or objects. Re-stringify them at the boundary so downstream consumers
// receive their canonical JSON-string shape. Object metadata otherwise fails the store's
// string-column validation, rejecting an otherwise valid cloud observation.
const OBSERVATION_JSON_FIELDS = ['facts', 'concepts', 'files_read', 'files_modified', 'metadata'] as const;
const SUMMARY_JSON_FIELDS = ['files_read', 'files_edited'] as const;

const jsonStringifyFields = (fields: readonly string[]) =>
  (value: unknown): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    let normalized: Record<string, unknown> | undefined;
    for (const field of fields) {
      const fieldValue = record[field];
      if (fieldValue !== null && typeof fieldValue === 'object') {
        normalized ??= { ...record };
        normalized[field] = JSON.stringify(fieldValue);
      }
    }
    return normalized ?? record;
  };

const projectMergeSchema = z.object({
  from: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  into: z.string().refine(value => value.trim().length > 0, 'Project must not be blank'),
  dryRun: z.boolean().optional(),
});

const importSchema = z.object({
  sessions: z.array(z.unknown()).optional(),
  summaries: z.array(z.preprocess(jsonStringifyFields(SUMMARY_JSON_FIELDS), z.unknown())).optional(),
  observations: z.array(z.preprocess(jsonStringifyFields(OBSERVATION_JSON_FIELDS), z.unknown())).optional(),
  prompts: z.array(z.unknown()).optional(),
  // Local [older, newer] ids a multi-request import links once both rows are in.
  supersededObservations: z.array(z.tuple([z.number().int(), z.number().int()])).optional(),
}).passthrough();

// Per-row checks for /api/import: the columns each table requires (NOT NULL,
// no default), with session ids as non-empty strings. A row that fails is
// rejected with a named reason. Anything else the insert refuses (a foreign
// key to a session that is not in the database, an unbindable value) is caught
// per row in handleImport. Either way one bad row from a legacy or hand-edited
// export is reported instead of aborting the rest of the batch.
const importedSessionIdText = z.string().trim().min(1, 'expected a non-empty string');
const importedRequiredValue = z.custom<unknown>(
  (value) => value !== null && value !== undefined,
  { message: 'required' },
);
const importRowSchemas = {
  sessions: z.object({
    content_session_id: importedSessionIdText,
    project: importedRequiredValue,
    started_at: importedRequiredValue,
    started_at_epoch: importedRequiredValue,
  }).passthrough(),
  summaries: z.object({
    memory_session_id: importedSessionIdText,
    project: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
  observations: z.object({
    memory_session_id: importedSessionIdText,
    project: importedRequiredValue,
    type: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
  prompts: z.object({
    content_session_id: importedSessionIdText,
    prompt_number: importedRequiredValue,
    prompt_text: importedRequiredValue,
    created_at: importedRequiredValue,
    created_at_epoch: importedRequiredValue,
  }).passthrough(),
};

type ImportRowKind = keyof typeof importRowSchemas;

interface ImportRowRejection {
  /** Position of the row in the request's array for its kind. */
  index: number;
  reason: string;
}

function describeImportRowIssues(error: z.ZodError): string {
  return error.issues
    .map(issue => `${issue.path.length > 0 ? issue.path.join('.') : 'row'}: ${issue.message}`)
    .join('; ');
}

/** Epoch milliseconds as a plain decimal, the shape /api/tool-uses always accepted. */
const EPOCH_MS_DECIMAL = /^\d+(\.\d+)?$/;

export class DataRoutes extends BaseRouteHandler {
  constructor(
    private paginationHelper: PaginationHelper,
    private dbManager: DatabaseManager,
    private sessionManager: SessionManager,
    private sseBroadcaster: SSEBroadcaster,
    private workerService: WorkerService,
    private startTime: number
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/observations', this.handleGetObservations.bind(this));
    app.get('/api/summaries', this.handleGetSummaries.bind(this));
    app.get('/api/prompts', this.handleGetPrompts.bind(this));

    app.get('/api/observation/:id', this.handleGetObservationById.bind(this));
    app.get('/api/observations/by-file', this.handleGetObservationsByFile.bind(this));
    app.get('/api/observations/superseded', this.handleListSupersededObservations.bind(this));
    app.post('/api/observation/:id/restore', requireLocalhost, this.handleRestoreObservation.bind(this));
    app.post('/api/observations/batch', validateBody(observationsBatchSchema), this.handleGetObservationsByIds.bind(this));
    app.get('/api/session/:id', this.handleGetSessionById.bind(this));
    app.post('/api/sdk-sessions/batch', validateBody(sdkSessionsBatchSchema), this.handleGetSdkSessionsByIds.bind(this));
    app.get('/api/tool-uses', this.handleListToolUses.bind(this));
    app.post('/api/tool-uses/batch', validateBody(toolUsesBatchSchema), this.handleGetToolUsesByIds.bind(this));
    app.post('/api/transcript/meta', requireLocalhost, validateBody(transcriptMetaSchema), this.handleSaveMeta.bind(this));
    app.post('/api/transcript/segment', validateBody(transcriptSegmentSchema), this.handleGetTranscriptSegment.bind(this));
    app.get('/api/prompt/:id', this.handleGetPromptById.bind(this));
    app.delete('/api/observation/:id', this.handleDeleteObservation.bind(this));
    app.delete('/api/summary/:id', this.handleDeleteSummary.bind(this));
    app.delete('/api/prompt/:id', this.handleDeletePrompt.bind(this));

    app.get('/api/stats', this.handleGetStats.bind(this));
    app.get('/api/projects', this.handleGetProjects.bind(this));
    app.post('/api/projects/merge', requireLocalhost, validateBody(projectMergeSchema), this.handleProjectMerge.bind(this));
    app.get('/api/sessions', this.handleGetSessions.bind(this));
    app.delete('/api/sessions/:platformSource/:contentSessionId', this.handleDeleteSession.bind(this));

    app.get('/api/processing-status', this.handleGetProcessingStatus.bind(this));

    app.post('/api/import', validateBody(importSchema), this.handleImport.bind(this));
  }

  private handleGetObservations = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId, cursor } = page;
    // Keyset cursor pages are not offset-capped: the predicate seeks by
    // (instant, id), so depth costs one index probe instead of a scan.
    const feed = this.paginationHelper.getObservations(offset, limit, project, platformSource, contentSessionId, cursor);
    res.json(cursor === undefined ? capListingPage(feed, offset, limit) : feed);
  });

  private handleGetSummaries = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId, cursor } = page;
    const feed = this.paginationHelper.getSummaries(offset, limit, project, platformSource, contentSessionId, cursor);
    res.json(cursor === undefined ? capListingPage(feed, offset, limit) : feed);
  });

  private handleGetPrompts = this.wrapHandler((req: Request, res: Response): void => {
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { offset, limit, project, platformSource, contentSessionId, cursor } = page;
    const feed = this.paginationHelper.getPrompts(offset, limit, project, platformSource, contentSessionId, cursor);
    res.json(cursor === undefined ? capListingPage(feed, offset, limit) : feed);
  });

  private handleGetObservationById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const observation = store.getObservationById(id, platformSource);

    if (!observation) {
      this.notFound(res, `Observation #${id} not found`);
      return;
    }

    // Same media projection as the paged feed and SSE (media/feed.ts).
    res.json(withObservationMedia(observation, true));
  });

  private handleListSupersededObservations = this.wrapHandler((req: Request, res: Response): void => {
    // This listing always uses OFFSET. Cursor requests skip the feed's offset cap.
    if (req.query.cursor !== undefined || (req.query.project !== undefined && typeof req.query.project !== 'string')) {
      this.badRequest(res, 'Use offset pagination and at most one project');
      return;
    }
    const page = this.parsePaginationParams(req, res);
    if (!page) return;
    const { project, limit, offset } = page;
    const { items, total } = this.dbManager.getSessionStore().listSupersededObservations({ project, limit, offset });
    res.json({ items: items.map(row => withObservationMedia(row, true)), total, limit, offset });
  });

  private handleRestoreObservation = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Observation restores from a different origin are not allowed' });
      return;
    }
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;
    const { found, restored, project } = this.dbManager.getSessionStore().restoreSupersededObservation(id);
    if (!found) {
      this.notFound(res, `Observation #${id} not found`);
      return;
    }
    if (restored && project) {
      emitContextInvalidation({ projects: [project] }, 'restoreObservation', 'removal');
    }
    res.json({ id, restored, alreadyActive: !restored });
  });

  private handleGetObservationsByFile = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // #2691 — `path` may be repeated (?path=abs&path=rel) to carry multiple
    // candidate forms (absolute, project-root-relative, cwd-relative) so the
    // query matches however PostToolUse stored the path. Paths can contain
    // commas, so we rely on repeated query params rather than comma-splitting.
    const rawPath = req.query.path;
    const candidatePaths = (Array.isArray(rawPath) ? rawPath : [rawPath])
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
    if (candidatePaths.length === 0) {
      this.badRequest(res, 'path query parameter is required');
      return;
    }

    const listedProjects = parseProjectList(req.query.projects);
    const projects = listedProjects.length > 0 ? listedProjects : undefined;
    const parsedLimit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
    const limit = Number.isFinite(parsedLimit) && parsedLimit! > 0 ? parsedLimit : undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    // The edit guard asks only for decisions, security records and gotchas.
    const activeGuardOnly = req.query.guard === 'true';

    const db = this.dbManager.getSessionStore().db;
    const lookup = (branchScope: BranchScope | null) =>
      getObservationsByFilePath(db, candidatePaths, { projects, limit, platformSource, branchScope, activeGuardOnly });
    let observations = lookup(null);
    // As in search, another browser page must never choose a directory for git.
    const head = isForeignBrowserRead(req) ? null : parseBranchHead(req.query.headRepo, req.query.headBranch, req.query.headSha);
    // The Read hook asks this for every file it opens. The filter only drops
    // stamped rows, so without one there is nothing to ask git about.
    if (head && observations.some(observation => observation.commit_sha)) {
      const branchScope = await resolveBranchScope(null, {
        head, setting: SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_BRANCH_SCOPED_MEMORY,
      });
      if (branchScope) observations = lookup(branchScope);
    }

    res.json({ observations, count: observations.length });
  });

  private handleGetObservationsByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { ids: requested, orderBy, limit, project, projects, countAccess, contentSessionId, agentId } = req.body as z.infer<typeof observationsBatchSchema>;

    if (requested.length === 0) {
      res.json([]);
      return;
    }

    const store = this.dbManager.getSessionStore();
    // Top-of-mind references open the local row they name; one this device doesn't hold is reported, not an error.
    const references = requested.filter((id): id is string => typeof id === 'string');
    const resolved = references.length > 0
      ? resolveTopOfMindReferences(store.db, references, store.getLocalSyncDeviceId())
      : { ids: new Map<string, number>(), missing: [] as string[] };
    const ids = [...new Set(requested.map(id => typeof id === 'number' ? id : resolved.ids.get(id)).filter((id): id is number => typeof id === 'number'))];
    if (ids.length === 0) {
      res.status(404).json({ error: `Not on this device: ${resolved.missing.join(', ')}` });
      return;
    }
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const readKeys = projectReadKeysFor(store, project, projects);
    const observations = store.getObservationsByIds(ids, { orderBy, limit, project, projects: readKeys, platformSource });

    const selected = req.body.includeToolUseRefs ? withLinkedToolUses(store.db, observations, readKeys) : observations;
    res.json(selected.map(observation => withObservationMedia(observation, true)));

    // Agents open full observations here (MCP get_observations and the agent
    // plugins); the viewer doesn't call this route, and the Markdown note
    // export opts out with countAccess: false. Record each returned
    // observation as one open row (one read id per request) plus the quick
    // totals, on the next turn of the event loop so the answer goes out first.
    // The write never waits for a lock (recordObservationAccess); a failed
    // record is logged and dropped, never failing the read.
    if (countAccess === false) return;
    const openedIds = observations.map(observation => observation.id);
    const requestedProject = project ?? (projects?.length === 1 ? projects[0] : undefined);
    const readId = randomUUID();
    setImmediate(() => {
      try {
        store.recordObservationAccess(openedIds, {
          readId,
          contentSessionId,
          project: requestedProject,
          platformSource,
          agentId,
        });
      } catch (error) {
        logger.debug('HTTP', 'Could not record observation access', { error: error instanceof Error ? error.message : String(error) });
      }
      // An opened observation that is a marked top-of-mind item (status on)
      // also gets an `open` event on the top-of-mind timeline, which syncs.
      try {
        if (recordTopOfMindOpens(store, openedIds, {
          readId, contentSessionId, sourceProject: requestedProject, platformSource, agentId,
        }) > 0) this.dbManager.getCloudSync?.()?.notify();
      } catch (error) {
        logger.debug('HTTP', 'Could not record top-of-mind opens', { error: error instanceof Error ? error.message : String(error) });
      }
    });
  });

  /**
   * Index/tally listing for `tool_uses` — Receipt's read path and the way a
   * caller finds ids worth disclosing. Deliberately projects a CHEAP shape:
   * identity + sizes, never `tool_input` / `tool_response`. Full bodies come
   * only from POST /api/tool-uses/batch with explicit ids.
   */
  private handleListToolUses = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);

    const asString = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    const asNumber = (value: unknown): number | undefined => {
      const parsed = Number(asString(value));
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    // A bound that is not a date answers 400 (resolveDateBound). Read as a
    // plain number it became undefined, so the filter was dropped and the
    // listing returned rows from every date. A repeated parameter arrives as
    // an array and is refused for the same reason. A plain decimal keeps its
    // old meaning of epoch milliseconds, including short ones like 0, which
    // the resolver would otherwise read as a year.
    const asDateBound = (value: unknown, boundary: 'start' | 'end'): number | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string') {
        throw new AppError(`date${boundary === 'start' ? 'Start' : 'End'} must be given once, as a date or epoch milliseconds`, 400, 'INVALID_DATE');
      }
      const text = value.trim();
      if (text.length === 0) return undefined;
      return resolveDateBound(EPOCH_MS_DECIMAL.test(text) ? Number(text) : text, boundary);
    };

    const toolName = asString(req.query.tool_name ?? req.query.toolName);

    const requestedOffset = asNumber(req.query.offset);
    if (requestedOffset !== undefined && (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0)) {
      this.badRequest(res, 'offset must be a non-negative integer');
      return;
    }
    const listingCap = listingOffsetCapMessage(requestedOffset);
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return;
    }

    const rows = store.queryToolUseIndex({
      project: BaseRouteHandler.firstString(req.query.project),
      contentSessionId: asString(req.query.session ?? req.query.contentSessionId),
      memorySessionId: asString(req.query.memorySessionId),
      toolName: toolName ? toolName.split(',').map(part => part.trim()).filter(Boolean) : undefined,
      agentId: asString(req.query.agentId),
      platformSource,
      dateStart: asDateBound(req.query.dateStart, 'start'),
      dateEnd: asDateBound(req.query.dateEnd, 'end'),
      limit: asNumber(req.query.limit),
      offset: requestedOffset,
      orderBy: req.query.orderBy === 'date_asc' ? 'date_asc' : 'date_desc',
    });

    res.json({
      count: rows.length,
      toolUses: rows.map(row => ({
        id: row.id,
        tool_use_id: row.tool_use_id,
        tool_name: row.tool_name,
        project: row.project,
        content_session_id: row.content_session_id,
        memory_session_id: row.memory_session_id,
        platform_source: row.platform_source,
        agent_id: row.agent_id,
        agent_type: row.agent_type,
        observation_id: row.observation_id,
        or_generation_id: row.or_generation_id,
        or_session_id: row.or_session_id,
        prompt_number: row.prompt_number,
        created_at: row.created_at,
        created_at_epoch: row.created_at_epoch,
        // Size hints so a caller can budget tokens before disclosing a body.
        tool_input_bytes: row.tool_input_bytes,
        tool_response_bytes: row.tool_response_bytes,
      })),
    });
  });

  private handleGetToolUsesByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { ids, limit, project, projects, contentSessionId } = req.body as z.infer<typeof toolUsesBatchSchema>;

    if (ids.length === 0) {
      res.json([]);
      return;
    }

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const readKeys = projectReadKeysFor(store, project, projects);
    res.json(store.getToolUsesByIds(ids, { limit, project, ...(readKeys.length ? { projects: readKeys } : {}), contentSessionId, platformSource }));
  });

  /**
   * The words of the turn that produced one observation, kept on this device
   * (transcript-segments.ts). The observation is looked up with the caller's
   * project scope first, so a caller sees the conversation behind only the
   * observations it may read.
   */
  private handleGetTranscriptSegment = this.wrapHandler((req: Request, res: Response): void => {
    // Worker CORS lets any localhost page read replies, so another browser page
    // must not read the turn's words. Unlike the archive routes, this one also
    // answers an MCP server on another computer (remote worker capture), so it
    // checks for a foreign page rather than for a loopback caller.
    if (isForeignBrowserRead(req)) {
      res.status(403).json({ error: 'Reading a transcript from another browser page is not allowed.' });
      return;
    }
    const { observation_id, query, project, projects } = req.body as z.infer<typeof transcriptSegmentSchema>;
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const readKeys = projectReadKeysFor(store, project, projects);
    const [observation] = store.getObservationsByIds([observation_id], { limit: 1, project, projects: readKeys, platformSource });
    if (!observation) {
      this.notFound(res, `Observation #${observation_id} not found`);
      return;
    }
    res.json(readTranscriptSegment(store.db, observation, query));
  });

  private handleSaveMeta = this.wrapHandler((req: Request, res: Response): void => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isTrustedMediaRead(req) || !req.is('application/json') || Object.keys(req.query).length) {
      res.status(403).json({ error: 'Local transcript access required.' });
      return;
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const input = req.body as z.infer<typeof transcriptMetaSchema>;
    if (!isTranscriptArchiveEnabled(settings)) {
      return this.badRequest(res, 'Transcript archive unavailable for this project.');
    }
    try {
      const store = this.dbManager.getSessionStore();
      // SQLite matches citations with NOCASE. Check stored spellings as on transcript reads.
      const projects = projectReadKeysFor(store, input.project, undefined);
      if (projects.some(key => isProjectExcluded(key, settings.CLAUDE_MEM_EXCLUDED_PROJECTS))) {
        return this.badRequest(res, 'Transcript archive unavailable for this project.');
      }
      res.json(saveMetaObservation(store.db, { ...input, projects }));
    } catch {
      this.badRequest(res, 'Cannot save this finding. Check the source events, observations and their project.');
    }
  });

  private handleGetSessionById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const project = DataRoutes.firstString(req.query.project);
    const sessions = store.getSessionSummariesByIds([id], { project, platformSource });

    if (sessions.length === 0) {
      this.notFound(res, `Session #${id} not found`);
      return;
    }

    res.json(sessions[0]);
  });

  private handleGetSdkSessionsByIds = this.wrapHandler((req: Request, res: Response): void => {
    const { memorySessionIds, promptIds } = req.body as z.infer<typeof sdkSessionsBatchSchema>;

    const store = this.dbManager.getSessionStore();
    const sessions = promptIds === undefined
      ? store.getSdkSessionsBySessionIds(memorySessionIds)
      : store.getSdkSessionsBySessionIds(memorySessionIds, promptIds);
    res.json(sessions);
  });

  private handleGetPromptById = this.wrapHandler((req: Request, res: Response): void => {
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;

    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const project = DataRoutes.firstString(req.query.project);
    const prompts = store.getUserPromptsByIds([id], { project, platformSource });

    if (prompts.length === 0) {
      this.notFound(res, `Prompt #${id} not found`);
      return;
    }

    res.json(prompts[0]);
  });

  private handleDeleteObservation = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'observation', 'observations');
  });

  private handleDeleteSummary = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'summary', 'session_summaries');
  });

  private handleDeletePrompt = this.wrapHandler((req: Request, res: Response): void => {
    this.deleteSyncedContent(req, res, 'prompt', 'user_prompts');
  });

  /** Pure safety check: can this row be deleted right now without stranding a replica? No mutation. */
  private assertRowDeletable(
    cloudSync: CloudSync | null,
    store: ReturnType<DatabaseManager['getSessionStore']>,
    kind: ContentKind,
    originLocalId: string,
  ): { ok: true } | { ok: false; status: number; error: string } {
    if (cloudSync?.isConfigured()) {
      if (!cloudSync.status().deviceId) {
        return { ok: false, status: 503, error: 'cloud sync identity unavailable; refusing an unreplicated delete' };
      }
      return { ok: true };
    }
    // A row with an acknowledged entity head must never be silently deleted
    // while its sync identity is unavailable: that would strand replicas.
    const acknowledged = store.db.prepare(`
      SELECT 1 AS found FROM sync_entity_heads
      WHERE kind = ? AND origin_local_id = ? LIMIT 1
    `).get(kind, originLocalId) as { found: number } | undefined;
    if (acknowledged) {
      return { ok: false, status: 503, error: 'cloud sync unavailable; refusing an unreplicated delete' };
    }
    return { ok: true };
  }

  /** Mutation only — caller must have already called assertRowDeletable for this row. */
  private commitRowDelete(
    cloudSync: CloudSync | null,
    store: ReturnType<DatabaseManager['getSessionStore']>,
    kind: ContentKind,
    table: 'observations' | 'session_summaries' | 'user_prompts',
    originLocalId: string,
  ): string | null {
    if (cloudSync?.isConfigured()) {
      return cloudSync.queueDelete(kind, originLocalId);
    }
    store.db.prepare(
      `DELETE FROM ${table} WHERE id = ? AND origin_device_id IS NULL`
    ).run(originLocalId);
    return null;
  }

  /** Production deletion surface: safety check and row delete for a single content row. */
  private deleteSyncedContent(
    req: Request,
    res: Response,
    kind: DocKind,
    table: 'observations' | 'session_summaries' | 'user_prompts',
  ): void {
    let originLocalId: string;
    try {
      originLocalId = assertCanonicalDecimal(req.params.id, { positive: true });
    } catch {
      this.badRequest(res, 'id must be a positive canonical decimal string');
      return;
    }

    const store = this.dbManager.getSessionStore();
    const row = store.db.prepare(`
      SELECT CAST(id AS TEXT) AS id FROM ${table}
      WHERE id = ? AND origin_device_id IS NULL
    `).get(originLocalId) as { id: string } | undefined;
    if (!row) {
      this.notFound(res, `${kind} #${originLocalId} not found`);
      return;
    }

    const cloudSync = this.dbManager.getCloudSync();
    const check = this.assertRowDeletable(cloudSync, store, kind, originLocalId);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    const entityRev = this.commitRowDelete(cloudSync, store, kind, table, originLocalId);

    emitContextInvalidation('all', `delete-${kind}`, 'removal');

    // Only after the delete committed: open viewer tabs drop the row live.
    this.sseBroadcaster.broadcast({ type: 'item_deleted', itemType: kind, id: Number(originLocalId) });
    res.json({ success: true, id: originLocalId, kind, entity_rev: entityRev });
  }

  private handleGetStats = this.wrapHandler((req: Request, res: Response): void => {
    const db = this.dbManager.getSessionStore().db;

    const packageRoot = getPackageRoot();
    const packageJsonPath = path.join(packageRoot, 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
    const version = packageJson.version;

    const totalObservations = db.prepare('SELECT COUNT(*) as count FROM observations').get() as { count: number };
    const totalSessions = db.prepare('SELECT COUNT(*) as count FROM sdk_sessions').get() as { count: number };
    const totalSummaries = db.prepare('SELECT COUNT(*) as count FROM session_summaries').get() as { count: number };
    const firstObservationAt = getFirstObservationCreatedAt(db);

    const dbPath = paths.database();
    let dbSize = 0;
    if (existsSync(dbPath)) {
      dbSize = statSync(dbPath).size;
    }

    const uptime = getUptimeSeconds(this.startTime);
    const activeSessions = this.sessionManager.getActiveSessionCount();
    const sseClients = this.sseBroadcaster.getClientCount();

    res.json({
      worker: {
        version,
        uptime,
        activeSessions,
        sseClients,
        port: getWorkerPort()
      },
      database: {
        // Not the absolute path: /api/stats is reachable by any caller that
        // can reach the worker, and an OS path (home dir, username) is
        // deployment detail no consumer reads - only size and counts.
        size: dbSize,
        observations: totalObservations.count,
        sessions: totalSessions.count,
        summaries: totalSummaries.count,
        firstObservationAt
      }
    });
  });

  private handleGetProjects = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const foldMerged = req.query.foldMerged === 'true';

    if (platformSource) {
      let projects: string[];
      if (foldMerged) {
        const { projectsBySource } = store.getProjectCatalog(false, { foldMerged });
        projects = Object.hasOwn(projectsBySource, platformSource) ? projectsBySource[platformSource].sort() : [];
      } else {
        projects = store.getAllProjects(platformSource);
      }
      res.json({
        projects,
        sources: [platformSource],
        projectsBySource: { [platformSource]: projects }
      });
      return;
    }

    res.json(store.getProjectCatalog(req.query.includeCheckoutPaths === 'true', { foldMerged }));
  });

  private handleGetSessions = this.wrapHandler((req: Request, res: Response): void => {
    const store = this.dbManager.getSessionStore();
    const project = BaseRouteHandler.firstString(req.query.project);
    const requestedLimit = Number(BaseRouteHandler.firstString(req.query.limit));
    const requestedOffset = Number(BaseRouteHandler.firstString(req.query.offset));
    const listingCap = listingOffsetCapMessage(Number.isFinite(requestedOffset) ? requestedOffset : undefined);
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return;
    }
    const offset = Number.isFinite(requestedOffset) && requestedOffset > 0 ? requestedOffset : undefined;
    // { sessions, hasMore }: the viewer pages through older sessions with offset.
    const catalog = store.getSessionCatalog({
      project,
      platformSource: this.getOptionalPlatformSourceFromRequest(req),
      limit: Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : undefined,
      offset,
    });
    // The store clamps the limit; a page with more after it is exactly that long.
    res.json(capListingPage(catalog, offset ?? 0, catalog.sessions.length));
  });

  /**
   * Delete one session and its indexed rows. Bucket copies are retained here:
   * another session may have copied one before its database row is recorded.
   * A session is identified
   * by (platform_source, content_session_id): the same content id can exist
   * under two hosts. Sync-safe like the per-row deletes: every local child row
   * is tombstoned for cloud sync, and the session row is removed only after its
   * children are gone, so the FK cascade never drops a replicated row.
   */
  private handleDeleteSession = this.wrapHandler((req: Request, res: Response): void => {
    const rawPlatformSource = this.toStringParam(req.params.platformSource);
    const contentSessionId = this.toStringParam(req.params.contentSessionId);
    if (!rawPlatformSource || !contentSessionId) {
      this.badRequest(res, 'platformSource and contentSessionId are required');
      return;
    }
    const platformSource = normalizePlatformSource(rawPlatformSource);

    const store = this.dbManager.getSessionStore();
    // Claim the SQLite writer lock before reading children. Otherwise another
    // connection can add a remote child after preflight and the session DELETE
    // would cascade it without a sync tombstone.
    const deleted = store.db.transaction(() => {
      const sessionRow = store.db.prepare(`
        SELECT id, memory_session_id
        FROM sdk_sessions
        WHERE content_session_id = ? AND COALESCE(platform_source, 'claude') = ?
      `).get(contentSessionId, platformSource) as { id: number; memory_session_id: string | null } | undefined;

      if (!sessionRow) {
        this.notFound(res, `Session ${platformSource}/${contentSessionId} not found`);
        return;
      }

      // Deleting a live session would cascade its pending work out from under
      // the running generator.
      if (this.sessionManager.getSession(sessionRow.id)) {
        res.status(409).json({ error: 'session is still active; delete it after it ends' });
        return;
      }

      // Rows synced from another device belong to that device: the FK cascade
      // would drop them here without a tombstone. Refuse instead.
      const remoteChildren = store.db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM observations WHERE memory_session_id = ? AND origin_device_id IS NOT NULL)
          + (SELECT COUNT(*) FROM session_summaries WHERE memory_session_id = ? AND origin_device_id IS NOT NULL)
          + (SELECT COUNT(*) FROM user_prompts WHERE session_db_id = ? AND origin_device_id IS NOT NULL) AS n
      `).get(sessionRow.memory_session_id, sessionRow.memory_session_id, sessionRow.id) as { n: number };
      if (remoteChildren.n > 0) {
        res.status(409).json({
          error: 'session holds memories synced from another device; delete those on that device first',
          remoteItemCount: remoteChildren.n,
        });
        return;
      }

      type ChildRow = { kind: DocKind; table: 'observations' | 'session_summaries' | 'user_prompts'; id: string };
      const childRows: ChildRow[] = [];

      if (sessionRow.memory_session_id) {
        const observations = store.db.prepare(
          `SELECT CAST(id AS TEXT) AS id FROM observations WHERE memory_session_id = ? AND origin_device_id IS NULL`
        ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
        childRows.push(...observations.map(row => ({ kind: 'observation' as const, table: 'observations' as const, id: row.id })));

        const summaries = store.db.prepare(
          `SELECT CAST(id AS TEXT) AS id FROM session_summaries WHERE memory_session_id = ? AND origin_device_id IS NULL`
        ).all(sessionRow.memory_session_id) as Array<{ id: string }>;
        childRows.push(...summaries.map(row => ({ kind: 'summary' as const, table: 'session_summaries' as const, id: row.id })));
      }

      const prompts = store.db.prepare(
        `SELECT CAST(id AS TEXT) AS id FROM user_prompts WHERE session_db_id = ? AND origin_device_id IS NULL`
      ).all(sessionRow.id) as Array<{ id: string }>;
      childRows.push(...prompts.map(row => ({ kind: 'prompt' as const, table: 'user_prompts' as const, id: row.id })));

      const cloudSync = this.dbManager.getCloudSync();

      // Pre-flight: validate every row can be safely deleted BEFORE mutating any of them.
      for (const row of childRows) {
        const check = this.assertRowDeletable(cloudSync, store, row.kind, row.id);
        if (!check.ok) {
          res.status(check.status).json({ error: check.error });
          return;
        }
      }

      const deletedCounts = { observations: 0, summaries: 0, prompts: 0, toolUses: 0 };
      // queueDelete's own transaction nests as a savepoint, so a failure
      // part-way rolls back every tombstone and row delete.
      for (const row of childRows) {
        this.commitRowDelete(cloudSync, store, row.kind, row.table, row.id);
        if (row.kind === 'observation') deletedCounts.observations++;
        else if (row.kind === 'summary') deletedCounts.summaries++;
        else deletedCounts.prompts++;
      }
      // The raw tool I/O backup is device-local (never synced); a deleted
      // session must not leave its captured tool inputs and outputs behind.
      store.db.prepare(
        `DELETE FROM tool_uses WHERE session_db_id = ? OR (content_session_id = ? AND platform_source = ?)`
      ).run(sessionRow.id, contentSessionId, platformSource);
      // Count base rows, excluding FTS shadow writes performed by triggers.
      deletedCounts.toolUses = (store.db.query('SELECT changes() AS n').get() as { n: number }).n;
      const deliverableReferencesRemoved = store.db.prepare(`
        SELECT COUNT(*) AS n FROM deliverables
        WHERE content_session_id = ? AND platform_source = ?
      `).get(contentSessionId, platformSource) as { n: number };
      eraseDeliverableReviews(store, platformSource, contentSessionId);
      store.db.prepare(`
        DELETE FROM deliverables WHERE content_session_id = ? AND platform_source = ?
      `).run(contentSessionId, platformSource);
      store.db.prepare(`
        DELETE FROM committed_observation_tool_uses
        WHERE content_session_id = ? AND platform_source = ?
      `).run(contentSessionId, platformSource);
      store.markSessionDeleted(platformSource, contentSessionId, sessionRow.memory_session_id);
      store.db.prepare(`DELETE FROM sdk_sessions WHERE id = ?`).run(sessionRow.id);
      return { deletedCounts, deliverableReferencesRemoved: deliverableReferencesRemoved.n };
    }).immediate();
    if (!deleted) return;
    emitContextInvalidation('all', 'delete-session', 'removal');

    // Only after the delete committed: open viewer tabs drop the session live.
    this.sseBroadcaster.broadcast({ type: 'session_deleted', platformSource, contentSessionId });
    res.json({ success: true, platformSource, contentSessionId, deletedCounts: deleted.deletedCounts, deliverableReferencesRemoved: deleted.deliverableReferencesRemoved });
  });

  private handleGetProcessingStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const isProcessing = await this.sessionManager.isAnySessionProcessing();
    const queueDepth = await this.sessionManager.getTotalActiveWork();
    // #2756 — additive: sessions currently parked in waitForSlot, never a
    // breaking change to existing isProcessing/queueDepth consumers.
    const parkedSessions = getParkedSlotWaiterCount();
    // #5374 — additive: the observer health ledger's last successful store,
    // so a silently stalled pipeline is visible while isProcessing and
    // /api/health keep reporting green (one installation went 26 h with no
    // saves behind an "ok" health check).
    const lastSuccessfulStoreAt = readObserverHealth()?.lastSuccessAt ?? null;
    // Cumulative live-input losses survive restarts in a dedicated ledger; the
    // existing per-worker counters keep their "this worker's lifetime" meaning.
    const loss = toObserverLossStatus(readObserverLoss());
    // #5405 — additive: sessions the response-stall pacer abandoned, with the
    // messages they hold, so a stuck-looking queue can be told apart from a
    // busy one. Reporting only — nothing here resumes or discards them.
    const abandonedStallSessions = this.sessionManager.getAbandonedStallSessions();
    // #6391 — additive: live inputs discarded by expiry over this worker's
    // lifetime. Expired work is never replayed, so a rising counter is the only
    // signal that a parallel-session burst outran the observer.
    const expiredObserverInputs = this.sessionManager.getExpiredObserverInputCount();
    // Additive: parked inputs (never resent) evicted to keep the buffer's hard
    // caps while new live input arrives.
    const evictedParkedObserverInputs = this.sessionManager.getEvictedParkedObserverInputCount();
    // Additive: live inputs rejected because the buffer was full, and every
    // explicit discard, over this worker's lifetime.
    const skippedFullBufferObserverInputs = this.sessionManager.getSkippedFullBufferObserverInputCount();
    const discardedObserverInputs = this.sessionManager.getDiscardedObserverInputCount();
    res.json({
      isProcessing,
      queueDepth,
      parkedSessions,
      lastSuccessfulStoreAt,
      abandonedStallSessions,
      triageStats: this.sessionManager.getTriageStats(),
      expiredObserverInputs,
      evictedParkedObserverInputs,
      skippedFullBufferObserverInputs,
      discardedObserverInputs,
      ...loss,
    });
  });

  private parsePaginationParams(req: Request, res: Response): { offset: number; limit: number; project?: string; platformSource?: string; contentSessionId?: string; cursor: FeedCursorArg } | null {
    const requestedOffset = parseInt(req.query.offset as string, 10) || 0;
    const requestedLimit = parseInt(req.query.limit as string, 10) || 20;
    const offset = Math.max(Number.isSafeInteger(requestedOffset) ? requestedOffset : 0, 0);
    // ?cursor= switches the feeds to keyset paging (see PaginationHelper);
    // an empty value starts at the newest row. A cursor that does not decode
    // is a client bug, so it gets a 400 rather than a silent restart that a
    // paging loop would repeat forever.
    const rawCursor = req.query.cursor;
    let cursor: FeedCursorArg;
    if (rawCursor !== undefined) {
      cursor = typeof rawCursor === 'string' && rawCursor !== '' ? decodeFeedCursor(rawCursor) : null;
      if (cursor === null && rawCursor !== '') {
        this.badRequest(res, 'cursor is not a valid feed cursor; pass the nextCursor from the previous page, or an empty cursor to start at the newest row');
        return null;
      }
    }
    // Same ceiling as the server plane's feeds and the jobs listing: a deep
    // OFFSET makes SQLite scan and discard every skipped row on the shared
    // connection (#5495 showed how one caller can starve the rest). Cursor
    // requests carry no offset scan, so the cap does not apply to them.
    const listingCap = cursor === undefined ? listingOffsetCapMessage(offset) : null;
    if (listingCap !== null) {
      this.badRequest(res, listingCap);
      return null;
    }
    // SQLite interprets a negative LIMIT as unbounded, including limit + 1
    // used by PaginationHelper to detect whether another page exists.
    const limit = Math.min(Math.max(requestedLimit, 1), 100);
    const project = req.query.project as string | undefined;
    const platformSource = this.getOptionalPlatformSourceFromRequest(req);
    const contentSessionId = req.query.contentSessionId as string | undefined;

    return { offset, limit, project, platformSource, contentSessionId, cursor };
  }

  /** A merge re-keys memory on synced devices, so only the local origin may trigger it. */
  private handleProjectMerge = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Project merges from a different localhost origin are not allowed' });
      return;
    }
    const { from, into, dryRun } = req.body as z.infer<typeof projectMergeSchema>;
    const mergeResult = await mergeProjectInto({ from, into, dryRun: dryRun ?? false });
    if (!dryRun) emitContextInvalidation('all', 'project-merge', 'removal');
    res.json(mergeResult);
  });

  private handleImport = this.wrapHandler((req: Request, res: Response): void => {
    // An import writes arbitrary sessions, summaries, observations and
    // prompts, so other localhost pages may not trigger it. Origin-less
    // clients (the CLI import) keep the existing loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Imports from a different localhost origin are not allowed' });
      return;
    }
    const { sessions, summaries, observations, prompts, supersededObservations } = req.body;

    const stats = {
      sessionsImported: 0,
      sessionsSkipped: 0,
      summariesImported: 0,
      summariesSkipped: 0,
      observationsImported: 0,
      observationsSkipped: 0,
      promptsImported: 0,
      promptsSkipped: 0
    };

    const store = this.dbManager.getSessionStore();
    const importedMemorySessionIds = new Map<string, string>();
    const sessionContextByKey = new Map<string, { id: number; platformSource: string }>();
    const sessionContextsByContentId = new Map<string, Array<{ id: number; platformSource: string }>>();
    const sessionContextKey = (platformSource: string, contentSessionId: string): string =>
      `${platformSource}\0${contentSessionId}`;
    const rememberSessionContext = (session: any, id: number): void => {
      if (!session || typeof session !== 'object' || typeof session.content_session_id !== 'string') {
        return;
      }
      const platformSource = normalizePlatformSource(session.platform_source);
      const context = { id, platformSource };
      sessionContextByKey.set(sessionContextKey(platformSource, session.content_session_id), context);
      const existing = sessionContextsByContentId.get(session.content_session_id) ?? [];
      existing.push(context);
      sessionContextsByContentId.set(session.content_session_id, existing);
    };

    // Rows that could not be imported, by kind. "Skipped" above means the row
    // was already present; "rejected" means it failed validation or the insert
    // refused it. Reported back so a partial import is never silent.
    const rejected: Record<ImportRowKind, ImportRowRejection[]> = {
      sessions: [],
      summaries: [],
      observations: [],
      prompts: [],
    };
    const importEachRow = (kind: ImportRowKind, rows: unknown, importOne: (row: any) => void): void => {
      if (!Array.isArray(rows)) return;
      rows.forEach((row, index) => {
        const checked = importRowSchemas[kind].safeParse(row);
        if (!checked.success) {
          rejected[kind].push({ index, reason: describeImportRowIssues(checked.error) });
          return;
        }
        try {
          importOne(row);
        } catch (error: unknown) {
          rejected[kind].push({ index, reason: error instanceof Error ? error.message : String(error) });
        }
      });
    };

    importEachRow('sessions', sessions, (session) => {
      const result = store.importSdkSession(session);
      if (typeof session.memory_session_id === 'string' && session.memory_session_id.trim() !== '') {
        // An existing content session may already have a different observer id.
        // Keep its registered identity and attach the imported children to it;
        // register the exported id only when the local session has none yet.
        const memorySessionId = store.ensureMemorySessionIdRegistered(result.id, session.memory_session_id);
        importedMemorySessionIds.set(session.memory_session_id, memorySessionId);
      }
      rememberSessionContext(session, result.id);
      if (result.imported) {
        stats.sessionsImported++;
      } else {
        stats.sessionsSkipped++;
      }
    });

    const rejectedParents = rejectedParentSessions(sessions, rejected.sessions, memorySessionId =>
      store.db.query('SELECT content_session_id FROM sdk_sessions WHERE memory_session_id = ?')
        .get(memorySessionId) as { content_session_id: string } | null,
      (contentSessionId, platformSource) => platformSource === undefined
        ? store.db.query('SELECT 1 FROM sdk_sessions WHERE content_session_id = ? LIMIT 1').get(contentSessionId) !== null
        : store.findSessionDbIdByContentSessionId(contentSessionId, platformSource) !== null);
    const remapImportedMemorySession = <T extends { memory_session_id: string }>(row: T): T => {
      if (rejectedParents.memorySessionIds.has(row.memory_session_id)) throw new Error(REJECTED_PARENT_REASON);
      const memorySessionId = importedMemorySessionIds.get(row.memory_session_id);
      return memorySessionId === undefined ? row : { ...row, memory_session_id: memorySessionId };
    };

    importEachRow('summaries', summaries, (summary) => {
      const result = store.importSessionSummary(remapImportedMemorySession(summary));
      if (result.imported) {
        stats.summariesImported++;
      } else {
        stats.summariesSkipped++;
      }
    });

    // An export names a replacement by the source's row id.
    const observationIds = new Map<number, { id: number; imported: boolean }>();
    const supersedes: Array<[older: number, newer: number]> = supersededObservations ?? [];
    if (Array.isArray(observations)) {
      importEachRow('observations', observations, (obs) => {
        const observation = remapImportedMemorySession(obs);
        const result = store.importObservation(observation);
        if (typeof obs.id === 'number') observationIds.set(obs.id, result);
        if (result.imported) {
          stats.observationsImported++;
        } else {
          stats.observationsSkipped++;
        }
      });
    }

    // Only for rows this import created: a local row may have been restored since.
    for (const obs of observations ?? []) {
      const older = observationIds.get(obs?.id);
      const newer = observationIds.get(obs?.superseded_by);
      if (older?.imported && newer) supersedes.push([older.id, newer.id]);
    }
    for (const [older, newer] of supersedes) store.restoreImportedSupersede(older, newer);

    importEachRow('prompts', prompts, (prompt) => {
      if (promptHasRejectedParent(prompt, rejectedParents.contentSessionPlatforms)) throw new Error(REJECTED_PARENT_REASON);
      let promptToImport = prompt;
      if (prompt && typeof prompt === 'object' && !Array.isArray(prompt)) {
        const promptRecord = prompt as Record<string, unknown>;
        const contentSessionId = typeof promptRecord.content_session_id === 'string'
          ? promptRecord.content_session_id
          : undefined;
        const explicitPlatformSource = typeof promptRecord.platform_source === 'string'
          ? normalizePlatformSource(promptRecord.platform_source)
          : undefined;

        if (contentSessionId) {
          let sessionContext: { id: number; platformSource: string } | undefined;
          if (explicitPlatformSource) {
            sessionContext = sessionContextByKey.get(sessionContextKey(explicitPlatformSource, contentSessionId));
          } else {
            const candidates = sessionContextsByContentId.get(contentSessionId) ?? [];
            sessionContext = candidates.length === 1 ? candidates[0] : undefined;
          }

          if (sessionContext) {
            promptToImport = {
              ...promptRecord,
              session_db_id: sessionContext.id,
              platform_source: explicitPlatformSource ?? sessionContext.platformSource,
            };
          } else if (explicitPlatformSource) {
            promptToImport = {
              ...promptRecord,
              platform_source: explicitPlatformSource,
            };
          }
        }
      }

      const result = store.importUserPrompt(promptToImport as any);
      if (result.imported) {
        stats.promptsImported++;
      } else {
        stats.promptsSkipped++;
      }
    });

    const rejectedCounts = {
      sessionsRejected: rejected.sessions.length,
      summariesRejected: rejected.summaries.length,
      observationsRejected: rejected.observations.length,
      promptsRejected: rejected.prompts.length,
    };
    if (Object.values(rejectedCounts).some(count => count > 0)) {
      logger.warn('HTTP', 'Import rejected rows', rejectedCounts);
    }

    // 'removal': an import can re-key or replace rows a cached block shows.
    emitContextInvalidation('all', 'import', 'removal');
    res.json({
      success: true,
      stats: { ...stats, ...rejectedCounts },
      rejected,
      // A multi-request file import must attach later children to these local
      // parents, just as a single-request import does above.
      sessionIdentities: {
        memorySessionIds: [...importedMemorySessionIds],
        contentSessionIds: [...sessionContextsByContentId],
        rejectedMemorySessionIds: [...rejectedParents.memorySessionIds],
        rejectedContentSessionIds: [...rejectedParents.contentSessionPlatforms]
          .map(([contentSessionId, platforms]) => [contentSessionId, [...platforms]]),
      },
      observationIdentities: [...observationIds].map(([sourceId, { id, imported }]) => [sourceId, id, imported]),
    });
  });

}
