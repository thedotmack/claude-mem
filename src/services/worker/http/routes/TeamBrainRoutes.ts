import { activityTeamId, managesTeam } from '../../../../shared/team-activity.js';
import { fetchDefaultTeamBrief, recoverTeamDefault } from '../../../../shared/teambrain-default.js';
import express, { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../../../../utils/logger.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { ACCESS_REQUEST_ANSWERS, ACCESS_REQUEST_STATE_WORDS, formatAccessRequests } from '../../../../shared/access-requests.js';
import { forgetAccessRequest } from '../../../teambrain/access-requests.js';
import {
  answerAccessRequest,
  backfillTeamBrain,
  saveTeamGuardrails,
  fetchAccessRequests,
  fetchTeamBrief,
  fetchTeamActivity,
  fetchTeamBrainBoard,
  fetchTeamBrainStatus,
  fetchTeamBrainMemories,
  formatTeamBrief,
  searchTeamBrain,
  saveTeamFolders,
  teamBrainConnection,
  TEAM_BRIEF_HEADER,
  TEAM_BRIEF_SCOPED,
  TEAM_ID_HEADER,
  type TeamBrainFailure,
  type TeamBrainMembership,
  type TeamBrainSettings,
} from '../../../../shared/teambrain.js';
import { acknowledgeTeamViewer, sameTeamViewer, TEAM_VIEWER_HEADER } from './teambrain-viewer.js';
import { folderCatalogSchema, type FolderCatalog } from '../../../../shared/team-folder-catalog.js';
import { guardrailSource } from '../../../teambrain/automatic-filing.js';
import { previewId, legacySuggestion } from '../../../teambrain/guardrails.js';
import { matchesGuardrails, ruleSchema, activeRule } from '../../../../shared/team-guardrails.js';
import { backfillDays, readTeamApps } from '../../../../shared/team-apps.js';
import { teamCategories } from '../../../../shared/team-categories.js';
import { requireWorkViewOrigin, workViewLoopbackOnly } from './WorkViewRoutes.js';
import { isForeignBrowserRead } from './SettingsRoutes.js';

/** An agent's tool call can wait longer than SessionStart's 2 s, but not indefinitely. */
export const TEAMBRAIN_PROXY_TIMEOUT_MS = 10_000;

/**
 * Every TeamBrain route signs an upstream call with this install's cloud sync
 * token and returns team data. Worker CORS lets any localhost page read the
 * response, so a browser request must come from this worker's own page (the
 * viewer). Origin-less callers (the team_search / team_brief MCP tools, curl)
 * keep the loopback-trust model. Same check as the work view's share reads.
 */
export function requireTeamBrainOrigin(req: Request, res: Response, next: NextFunction): void {
  if (req.get('sec-fetch-site') === 'cross-site' || isForeignBrowserRead(req)) {
    res.status(403).json({ error: 'TeamBrain is available only from the local viewer, the MCP tools or the CLI.' });
    return;
  }
  next();
}

const teamFoldersSchema = z.object({
  teamId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  catalog: folderCatalogSchema,
}).strict();

const teamId = z.string().trim().min(1).max(128);
const days = z.number().int().min(1).max(90);
const guardrailBackfill = z.object({
  team_id: teamId, days, preview_id: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const guardrailPreview = z.object({
  cwd: z.string().max(4096), team_id: teamId.optional(), rule: ruleSchema.optional(),
}).strict().refine(input => !input.rule || input.team_id, 'Choose a team before previewing a rule.');
const guardrailSave = z.object({
  cwd: z.string().max(4096), team_id: teamId, rule: ruleSchema, preview_id: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const accessRequestAnswer = z.object({ id: z.string().uuid(), outcome: z.enum(ACCESS_REQUEST_ANSWERS) }).strict();

const teamSearchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(50).optional(),
  project: z.string().trim().min(1).max(200).optional(),
});

/**
 * TeamBrain for the team_brief / team_search MCP tools: each route signs its
 * request with this install's cloud sync token and answers in plain text for
 * the agent, like the work-state routes. Registered unconditionally (the
 * CloudSyncRoutes pattern): an install that has not joined a team gets a 409
 * that says so, not a 404 that looks like an old worker.
 */
export class TeamBrainRoutes extends BaseRouteHandler {
  constructor(
    private readSettings: () => Partial<TeamBrainSettings>,
    private upstreamTimeoutMs: number = TEAMBRAIN_PROXY_TIMEOUT_MS,
    private readDiskSettings?: () => Partial<TeamBrainSettings>,
    private connections?: (user: string, includeAccounts: boolean) => Promise<unknown>,
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/teambrain/connections', workViewLoopbackOnly, requireTeamBrainOrigin, requireWorkViewOrigin,
      validateBody(z.object({ include_accounts: z.boolean().optional() }).strict()), this.handleConnections);
    app.post('/api/teambrain/folders', workViewLoopbackOnly, requireWorkViewOrigin,
      validateBody(teamFoldersSchema), this.handleFolders);
    app.post('/api/teambrain/guardrails/backfill', workViewLoopbackOnly, requireTeamBrainOrigin, requireWorkViewOrigin,
      validateBody(guardrailBackfill), this.handleGuardrails);
    app.post('/api/teambrain/guardrails', workViewLoopbackOnly, requireTeamBrainOrigin, requireWorkViewOrigin,
      validateBody(guardrailPreview), this.handleGuardrails);
    app.post('/api/teambrain/guardrails/save', workViewLoopbackOnly, requireTeamBrainOrigin, requireWorkViewOrigin,
      validateBody(guardrailSave), this.handleGuardrails);
    app.get('/api/teambrain/status', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleStatus.bind(this));
    app.get('/api/teambrain/memories', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleMemories.bind(this));
    app.get('/api/teambrain/board', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleBoard.bind(this));
    app.get('/api/teambrain/brief/scoped', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleScopedBrief.bind(this));
    app.get('/api/teambrain/activity', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleActivity);
    app.get('/api/teambrain/brief', requireTeamBrainOrigin, this.handleBrief.bind(this));
    app.get('/api/teambrain/requests', requireTeamBrainOrigin, this.handleAccessRequests);
    // The origin check runs before validation, so a foreign page gets 403, not 400.
    app.post('/api/teambrain/requests/answer', requireTeamBrainOrigin, validateBody(accessRequestAnswer), this.handleAccessAnswer);
    app.post('/api/teambrain/search', requireTeamBrainOrigin, validateBody(teamSearchSchema), this.handleSearch.bind(this));
  }

  // Resolve exactly one connection for the upstream call. Re-read only to
  // decide whether its result may still be returned to the requesting app.
  private beginRead(req: Request, res: Response, status = false) {
    res.setHeader('Cache-Control', 'no-store');
    const deny = () => {
      res.status(403).json({ error: 'TeamBrain account could not be verified.' });
      return null;
    };
    const value = req.get(TEAM_VIEWER_HEADER);
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) {
      if (value !== undefined) return deny();
      if (status) res.json({ configured: false, teams: [], startUrl: 'https://cmem.ai/teambrain/start' });
      else this.notConfigured(res);
      return null;
    }
    const reply = value === undefined ? null : acknowledgeTeamViewer(value, connection);
    if (value !== undefined && !reply) return deny();
    const requested = reply ? req.get(TEAM_BRIEF_HEADER) : undefined;
    if (requested !== undefined && requested !== TEAM_BRIEF_SCOPED) return deny();
    // Older app versions send no proof. A configured on-disk account
    // must agree with the worker before returning any of its private data.
    // An env-only CLI installation still has no persisted viewer.
    const diskViewer = () => {
      if (reply || !this.readDiskSettings) return null;
      const saved = teamBrainConnection(this.readDiskSettings());
      // An installation may keep its URL on disk and its credentials
      // entirely in the service environment (e.g. an MCP-only install).
      if (saved && !saved.syncUserId && !saved.syncToken) return null;
      return saved;
    };
    const disk = diskViewer();
    if (disk && !sameTeamViewer(connection, disk)) return deny();
    return {
      connection,
      bound: reply !== null,
      scoped: requested === TEAM_BRIEF_SCOPED,
      finish: (success: boolean) => {
        const current = teamBrainConnection(this.readSettings());
        const latest = diskViewer();
        if (!sameTeamViewer(connection, current) || connection.teamId !== current?.teamId ||
            (disk ? !sameTeamViewer(disk, latest) : latest !== null)) {
          deny();
          return false;
        }
        if (success && reply) res.setHeader(TEAM_VIEWER_HEADER, reply);
        return true;
      },
    };
  }

  private handleGuardrails = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const read = this.beginRead(req, res);
    if (!read) return;
    const { connection } = read;
    const input = req.body as z.infer<typeof guardrailPreview> | z.infer<typeof guardrailSave> | z.infer<typeof guardrailBackfill>;
    const status = await fetchTeamBrainStatus(connection, this.upstreamTimeoutMs, true);
    if (!read.finish(status.ok)) return;
    if (!status.ok) { this.sendUpstreamFailure(res, 'status', status); return; }
    if (!input.team_id) {
      res.json({ teams: status.value.map(({ id, name }) => ({ id, name })) });
      return;
    }
    const team = status.value.find(t => t.id === input.team_id);
    if (!team) { res.status(403).json({ error: 'Choose a current TeamBrain membership.' }); return; }
    const apps = readTeamApps();
    const enrollment = apps?.categoryEnrollment?.[team.id];
    const destinations = teamCategories(connection.teambrainUrl, team);
    const enrolled = enrollment?.user === connection.syncUserId && enrollment.origin === connection.teambrainUrl
      && team.broadcasting && !!team.projects?.some(key => destinations.includes(key));
    const directSharing = team.broadcasting && (team.projects === null || team.projects.some(key => !destinations.includes(key)));
    const saved = team.guardrails;
    if (saved === undefined) {
      res.status(409).json({ error: 'This host did not confirm cross-device guardrails. Filing and backfill are paused.' });
      return;
    }
    const info = { team: { id: team.id, name: team.name }, enrolled, directSharing };
    if ('days' in input) {
      const allowedDays = backfillDays(apps, status.value, input.days);
      if (!team.broadcasting || !activeRule(saved) || !allowedDays) {
        res.status(409).json({ error: 'Backfill requires sharing, an active rule and a whole day allowed by app choices.' });
        return;
      }
      const id = previewId(connection, team.id, saved, { days: input.days, allowedDays, projects: team.projects });
      const plan = { ...info, days: input.days, allowedDays, rule: saved.rule, revision: saved.revision };
      if (!input.preview_id) {
        res.json({ ...plan, preview_id: id, applied: false });
        return;
      }
      if (input.preview_id !== id) {
        res.status(409).json({ error: 'Backfill scope changed. Preview again.' });
        return;
      }
      const run = await backfillTeamBrain(connection, { teamId: team.id, days: allowedDays, guardrails: saved }, 120_000);
      if (!read.finish(run.ok)) return;
      if (!run.ok) { this.sendUpstreamFailure(res, 'backfill', run); return; }
      res.json({ ...plan, applied: true, ...run.value });
      return;
    }
    const current = saved?.rule ?? null;
    const rule = input.rule ?? current;
    const source = guardrailSource(input.cwd, this.readSettings());
    const matches = !!rule && !!source && matchesGuardrails(rule, source.project, source.repository);
    const saving = 'preview_id' in input;
    let revision = saved?.revision ?? 0;
    if (saving) {
      if (input.preview_id !== previewId(connection, team.id, saved, { rule: input.rule })) {
        res.status(409).json({ error: 'The team, rule or saved settings changed. Preview again.' });
        return;
      }
      const result = await saveTeamGuardrails(connection, team.id, saved, input.rule, this.upstreamTimeoutMs);
      if (!read.finish(result.ok)) return;
      if (!result.ok) { this.sendUpstreamFailure(res, 'guardrails', result); return; }
      revision = result.value.revision;
    }
    res.json({
      ...info, revision, current: saving ? rule : current, checkout: source, matches, saved: saving,
      ...(!saved && !saving ? { previous_local_suggestion: legacySuggestion(connection, team.id) } : {}),
      ...(input.rule && !saving ? { proposed: input.rule, preview_id: previewId(connection, team.id, saved, { rule: input.rule }) } : {}),
      scope: 'Automatic filing and explicit backfills across devices for this membership. Both nonempty lists must match. Two empty lists pause both. Direct sharing is separate.',
    });
  });

  private handleConnections = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const read = this.beginRead(req, res);
    if (!read) return;
    if (!this.connections || !read.connection.syncUserId || !read.connection.syncToken) {
      res.status(409).json({ error: 'Connect this worker to Cloud Sync first.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const report = await this.connections(read.connection.syncUserId, req.body.include_accounts === true);
    if (read.finish(true)) res.json(report);
  });

  private handleStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const read = this.beginRead(req, res, true);
    if (!read) return;
    const { connection } = read;
    const result = await fetchTeamBrainStatus(connection, this.upstreamTimeoutMs, read.bound);
    if (!read.finish(result.ok)) return;
    if (!result.ok) { this.sendUpstreamFailure(res, 'status', result, read.bound); return; }
    const appUrl = new URL('/teambrain/app', connection.teambrainUrl).href;
    if (result.scopedBrief) res.setHeader(TEAM_BRIEF_HEADER, TEAM_BRIEF_SCOPED);
    res.json({ configured: true, selectedTeamId: recoverTeamDefault(connection, result.value), teams: result.value, appUrl,
      scopedBrief: !read.bound || result.scopedBrief === true });
  });

  private handleFolders = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const read = this.beginRead(req, res);
    if (!read) return;
    const { teamId, catalog } = req.body as { teamId: string; catalog: FolderCatalog };
    const status = await fetchTeamBrainStatus(read.connection, this.upstreamTimeoutMs, true);
    if (!read.finish(status.ok)) return;
    if (!status.ok) {
      this.sendUpstreamFailure(res, 'folders', status, read.bound);
      return;
    }
    const team = status.value.find(t => t.id === teamId);
    if (!team || !team.folderCatalog || team.folderCatalogReadOnly || !['admin', 'owner'].includes(team.role)) {
      res.status(403).json({ error: 'Only an owner or admin of this team can edit its folders.' });
      return;
    }
    const saved = await saveTeamFolders(read.connection, teamId, catalog, this.upstreamTimeoutMs);
    if (!read.finish(saved.ok)) return;
    if (!saved.ok) {
      if (saved.status === 400 || saved.status === 401 || saved.status === 403 || saved.status === 404 || saved.status === 409) {
        const message = saved.status === 409
          ? 'Could not confirm the folder changes. Reload before editing again.'
          : saved.status === 403
            ? 'Only an owner or admin of this team can edit its folders.'
            : saved.status === 401
              ? 'TeamBrain credentials were refused.'
              : saved.status === 400
                ? 'Invalid folder catalog.'
                : 'Team not found.';
        res.status(saved.status).json({ error: message });
        return;
      }
      this.sendUpstreamFailure(res, 'folders', saved, read.bound);
      return;
    }
    res.json(saved.value);
  });

  private handleBoard = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const teamId = typeof req.query.team_id === 'string' ? req.query.team_id.trim() : undefined;
    if (!teamId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(teamId)) {
      this.badRequest(res, 'A valid team_id is required.'); return;
    }
    const read = this.beginRead(req, res);
    if (!read) return;
    // The host echoes its own lowercase ID and the reply is matched against it, so
    // ask in lowercase (Swift's UUID.uuidString is uppercase). Echo it as requested.
    const result = await fetchTeamBrainBoard(read.connection, teamId.toLowerCase(), this.upstreamTimeoutMs, read.scoped);
    if (!read.finish(result.ok)) return;
    if (!result.ok) { this.sendUpstreamFailure(res, 'board', result, read.bound); return; }
    if (read.scoped) res.setHeader(TEAM_ID_HEADER, teamId);
    res.json({ teamId, ...result.value });
  });

  private handleMemories = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const query = new URLSearchParams();
    for (const key of ['team_id', 'author', 'project', 'query', 'id', 'before']) {
      const value = req.query[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') {
        this.badRequest(res, 'Expected one value per memory filter.'); return;
      }
      if (value) query.set(key, value);
    }
    const teamId = query.get('team_id');
    if (!teamId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(teamId)) {
      this.badRequest(res, 'A valid team_id is required.'); return;
    }
    query.set('team_id', teamId.toLowerCase()); // as in handleBoard
    const read = this.beginRead(req, res);
    if (!read) return;
    const result = await fetchTeamBrainMemories(read.connection, query, this.upstreamTimeoutMs, read.scoped);
    if (!read.finish(result.ok)) return;
    if (!result.ok) {
      // A previously visible source can be withdrawn. Preserve the denial so
      // the client clears its cached detail, without relaying any upstream text.
      if (query.has('id') && result.status === 404) {
        res.status(404).json({ error: 'Shared memory not found.' }); return;
      }
      this.sendUpstreamFailure(res, 'memories', result, read.bound); return;
    }
    if (read.scoped) res.setHeader(TEAM_ID_HEADER, teamId);
    res.json(result.value);
  });

  private handleActivity = this.wrapHandler(async (req: Request, res: Response) => {
    const id = activityTeamId.optional().safeParse(req.query.team_id);
    if (!id.success) { this.badRequest(res, 'Invalid team.'); return; }
    const read = this.beginRead(req, res);
    if (!read) return;
    const status = await fetchTeamBrainStatus(read.connection, this.upstreamTimeoutMs, true);
    if (!read.finish(false)) return;
    if (!status.ok) { this.sendUpstreamFailure(res, 'status', status, read.bound); return; }
    const teams = status.value.filter(t => managesTeam(t.role)).map(({ id, name }) => ({ id, name }));
    if (!id.data) {
      if (read.finish(true)) res.json({ teams });
      return;
    }
    if (!teams.some(t => t.id === id.data)) { res.sendStatus(403); return; }
    const result = await fetchTeamActivity(
      read.connection,
      id.data,
      this.upstreamTimeoutMs,
      status.scopedBrief === true,
    );
    if (!read.finish(result.ok)) return;
    if (!result.ok) {
      if (result.status === 403) { res.sendStatus(403); return; }
      this.sendUpstreamFailure(res, 'activity', result, read.bound);
      return;
    }
    res.setHeader(TEAM_ID_HEADER, id.data);
    res.json(result.value);
  });

  private handleScopedBrief = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { team_id: rawTeamId, project } = req.query;
    if (typeof rawTeamId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawTeamId)
        || typeof project !== 'string' || !project.trim() || project.trim().length > 200) {
      this.badRequest(res, 'One valid team_id and one project are required.'); return;
    }
    const read = this.beginRead(req, res);
    if (!read) return;
    const result = await fetchTeamBrief(read.connection, project.trim(), this.upstreamTimeoutMs, rawTeamId.toLowerCase(), read.bound);
    if (!read.finish(result.ok)) return;
    if (!result.ok) { this.sendUpstreamFailure(res, 'scoped brief', result, read.bound); return; }
    res.json(result.value);
  });

  private handleBrief = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const project = BaseRouteHandler.firstString(req.query.project)?.trim();
    if (!project) {
      this.badRequest(res, 'project is required');
      return;
    }
    const read = this.beginRead(req, res);
    if (!read) return;
    let recovered: TeamBrainMembership[] | undefined;
    const result = await fetchDefaultTeamBrief(read.connection, project, this.upstreamTimeoutMs, teams => { recovered = teams; });
    if (!read.finish(result.ok)) return;
    if (recovered) recoverTeamDefault(read.connection, recovered);
    if (!result.ok) {
      this.sendUpstreamFailure(res, 'brief', result, read.bound);
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(formatTeamBrief(result.value) || `TeamBrain (${result.value.team.name}) has nothing for ${project} right now.`);
  });

  private handleAccessRequests = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const read = this.beginRead(req, res);
    if (!read) return;
    const result = await fetchAccessRequests(read.connection, this.upstreamTimeoutMs);
    if (!read.finish(result.ok)) return;
    if (!result.ok) { this.sendUpstreamFailure(res, 'access requests', result, read.bound); return; }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(formatAccessRequests(result.value) || 'No TeamBrain access requests are waiting on you.');
  });

  /** Records what the person decided. It gives nobody access. */
  private handleAccessAnswer = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { id, outcome } = req.body as z.infer<typeof accessRequestAnswer>;
    const read = this.beginRead(req, res);
    if (!read) return;
    const result = await answerAccessRequest(read.connection, id, outcome, this.upstreamTimeoutMs);
    if (!read.finish(result.ok)) return;
    if (!result.ok) {
      if (result.status === 404) { res.status(404).json({ error: 'No open access request of yours has that id.' }); return; }
      this.sendUpstreamFailure(res, 'access requests', result, read.bound);
      return;
    }
    forgetAccessRequest(id);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(`Closed: ${ACCESS_REQUEST_STATE_WORDS[outcome]}. This only records the answer.`);
  });

  private handleSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { query, limit, project } = req.body as z.infer<typeof teamSearchSchema>;
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) { this.notConfigured(res); return; }

    const result = await searchTeamBrain(connection, query, limit, this.upstreamTimeoutMs, project);
    if (!result.ok) {
      this.sendUpstreamFailure(res, 'search', result);
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(result.value.text || `TeamBrain found nothing your team shared for "${query}".`);
  });

  private notConfigured(res: Response): void {
    res.status(409).json({
      error: 'TeamBrain is not set up on this install.',
      fix: 'Join a team: npx claude-mem teambrain join <invite-link> (or start one: npx claude-mem teambrain start)',
    });
  }

  /** Native readers must see denials, even on a single-team brief. Preserve headerless tool behavior. */
  private sendUpstreamFailure(res: Response, what: 'brief' | 'scoped brief' | 'search' | 'status' | 'board' | 'memories' | 'folders' | 'activity' | 'access requests' | 'guardrails' | 'backfill', failure: TeamBrainFailure, bound = false): void {
    logger.warn('HTTP', `TeamBrain ${what} failed`, { kind: failure.kind, status: failure.status });
    if (failure.kind === 'scope_mismatch') {
      res.status(bound ? 403 : 502).json({ error: failure.reason });
      return;
    }
    if ((what === 'guardrails' || what === 'backfill') && failure.status === 409) {
      res.status(409).json({ error: 'Sharing or guardrails changed. Preview again.' });
      return;
    }
    if (what === 'backfill' && failure.kind === 'timeout') {
      res.status(504).json({ error: 'Backfill timed out and may still finish. Check the team feed before retrying.' });
      return;
    }
    const preserveDenial = ['status', 'board', 'memories', 'scoped brief', 'folders', 'activity'].includes(what)
      || (what === 'brief' && bound);
    const status = failure.kind === 'timeout' ? 504
      : failure.kind === 'not_a_member' ? (preserveDenial ? (failure.status ?? 404) : 404)
      : failure.kind === 'refused' && preserveDenial ? (failure.status ?? 403)
      : what === 'folders' && failure.status === 503 ? 503
      : 502;
    res.status(status).json({
      error: bound ? `TeamBrain ${what} unavailable.` : `TeamBrain ${what} unavailable: ${failure.reason}`,
      ...(failure.kind === 'not_a_member' || failure.kind === 'no_credentials'
        ? { fix: 'Join a team: npx claude-mem teambrain join <invite-link>' }
        : {}),
    });
  }
}
