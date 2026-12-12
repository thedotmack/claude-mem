import express, { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../../../../utils/logger.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import {
  fetchTeamBrief,
  fetchTeamBrainBoard,
  fetchTeamBrainStatus,
  fetchTeamBrainMemories,
  formatTeamBrief,
  searchTeamBrain,
  teamBrainConnection,
  type TeamBrainConnection,
  type TeamBrainFailure,
  type TeamBrainSettings,
} from '../../../../shared/teambrain.js';
import { workViewLoopbackOnly } from './WorkViewRoutes.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';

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
  if (req.get('sec-fetch-site') === 'cross-site' || isForeignLoopbackBrowserWrite(req)) {
    res.status(403).json({ error: 'TeamBrain is available only from the local viewer, the MCP tools or the CLI.' });
    return;
  }
  next();
}

const teamSearchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(50).optional(),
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
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/teambrain/status', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleStatus.bind(this));
    app.get('/api/teambrain/memories', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleMemories.bind(this));
    app.get('/api/teambrain/board', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleBoard.bind(this));
    app.get('/api/teambrain/brief', requireTeamBrainOrigin, this.handleBrief.bind(this));
    // The origin check runs before validation, so a foreign page gets 403, not 400.
    app.post('/api/teambrain/search', requireTeamBrainOrigin, validateBody(teamSearchSchema), this.handleSearch.bind(this));
  }

  private handleStatus = this.wrapHandler(async (_req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) { res.json({ configured: false, teams: [], startUrl: 'https://cmem.ai/teambrain/start' }); return; }
    const result = await fetchTeamBrainStatus(connection, this.upstreamTimeoutMs);
    if (!result.ok) { this.sendUpstreamFailure(res, 'status', result); return; }
    const appUrl = new URL('/teambrain/app', connection.teambrainUrl).href;
    res.json({ configured: true, selectedTeamId: connection.teamId, teams: result.value, appUrl });
  });

  private handleBoard = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const teamId = BaseRouteHandler.firstString(req.query.team_id)?.trim();
    if (!teamId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(teamId)) {
      this.badRequest(res, 'A valid team_id is required.'); return;
    }
    const connection = this.connectionOrRefuse(res);
    if (!connection) return;
    const result = await fetchTeamBrainBoard(connection, teamId, this.upstreamTimeoutMs);
    if (!result.ok) { this.sendUpstreamFailure(res, 'board', result); return; }
    res.json({ teamId, ...result.value });
  });

  private handleMemories = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const query = new URLSearchParams();
    for (const key of ['team_id', 'author', 'project', 'query', 'id', 'before']) {
      const value = BaseRouteHandler.firstString(req.query[key]);
      if (value) query.set(key, value);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.get('team_id') ?? '')) {
      this.badRequest(res, 'A valid team_id is required.'); return;
    }
    const connection = this.connectionOrRefuse(res);
    if (!connection) return;
    const result = await fetchTeamBrainMemories(connection, query, this.upstreamTimeoutMs);
    if (!result.ok) { this.sendUpstreamFailure(res, 'memories', result); return; }
    res.json(result.value);
  });

  private handleBrief = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const project = BaseRouteHandler.firstString(req.query.project)?.trim();
    if (!project) {
      this.badRequest(res, 'project is required');
      return;
    }
    const connection = this.connectionOrRefuse(res);
    if (!connection) return;

    const result = await fetchTeamBrief(connection, project, this.upstreamTimeoutMs);
    if (!result.ok) {
      this.sendUpstreamFailure(res, 'brief', result);
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(formatTeamBrief(result.value) || `TeamBrain (${result.value.team.name}) has nothing for ${project} right now.`);
  });

  private handleSearch = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const { query, limit } = req.body as z.infer<typeof teamSearchSchema>;
    const connection = this.connectionOrRefuse(res);
    if (!connection) return;

    const result = await searchTeamBrain(connection, query, limit, this.upstreamTimeoutMs);
    if (!result.ok) {
      this.sendUpstreamFailure(res, 'search', result);
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(result.value.text || `TeamBrain found nothing your team shared for "${query}".`);
  });

  private connectionOrRefuse(res: Response): TeamBrainConnection | null {
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) {
      res.status(409).json({
        error: 'TeamBrain is not set up on this install.',
        fix: 'Join a team: npx claude-mem teambrain join <invite-link> (or start one: npx claude-mem teambrain start)',
      });
    }
    return connection;
  }

  /** 504 for a timeout, 404 for no team, 502 for anything else the upstream did. */
  private sendUpstreamFailure(res: Response, what: 'brief' | 'search' | 'status' | 'board' | 'memories', failure: TeamBrainFailure): void {
    logger.warn('HTTP', `TeamBrain ${what} failed`, { kind: failure.kind, status: failure.status });
    const status = failure.kind === 'timeout' ? 504 : failure.kind === 'not_a_member' ? 404
      : failure.kind === 'refused' && ['status', 'board', 'memories'].includes(what) ? (failure.status ?? 403) : 502;
    res.status(status).json({
      error: `TeamBrain ${what} unavailable: ${failure.reason}`,
      ...(failure.kind === 'not_a_member' || failure.kind === 'no_credentials'
        ? { fix: 'Join a team: npx claude-mem teambrain join <invite-link>' }
        : {}),
    });
  }
}
