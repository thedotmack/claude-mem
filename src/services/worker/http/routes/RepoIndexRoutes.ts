import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';
import {
  filterRepoIndexCandidates,
  previewRepoIndexRecall,
  readRepoIndexState,
  saveRepoIndexDecision,
} from '../../../../shared/repository-recall.js';
import { getProjectContext } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';

/** Test seam: home directory and database manager default to process/worker instances. */
export interface RepoIndexRoutesOptions {
  homeDir?: string;
  dbManager?: DatabaseManager;
}

/** Matches lab/repo/lessons.py `eligible(" | ".join([approach, reason, evidence]))` (max 220 chars including two " | " separators). */
export const MAX_COMBINED_DECISION_CHARS = 220;
const SEPARATOR_CHARS = 6; // two " | " separators

export function combinedDecisionLength(fields: { approach: string; reason: string; evidence: string }): number {
  return fields.approach.length + fields.reason.length + fields.evidence.length + SEPARATOR_CHARS;
}

const saveDecisionSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  path: z.string().trim().min(1).max(400),
  approach: z.string().trim().min(8).max(220),
  reason: z.string().trim().min(8).max(220),
  evidence: z.string().trim().min(8).max(220),
  kind: z.enum(['decision', 'success', 'failure']).optional(),
  share: z.boolean().optional(),
}).strict().refine(
  data => combinedDecisionLength(data) <= MAX_COMBINED_DECISION_CHARS,
  {
    message: `Combined approach, reason, and evidence must be at most ${MAX_COMBINED_DECISION_CHARS} characters including separators.`,
  },
);

const previewSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  prompt: z.string().trim().min(1).max(2000),
}).strict();

/**
 * Local repository index and reviewed-decision endpoints for the localhost viewer.
 *
 * Read-only state and candidates refuse foreign browser origins (`isForeignBrowserRead`)
 * so other localhost pages cannot read repository paths or private notes, and surface
 * runner failures as HTTP 503 instead of pretending the workspace is empty.
 */
export class RepoIndexRoutes extends BaseRouteHandler {
  constructor(private options: RepoIndexRoutesOptions = {}) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/repo-index/state', this.handleGetState.bind(this));
    app.get('/api/repo-index/candidates', this.handleGetCandidates.bind(this));
    app.post(
      '/api/repo-index/decisions',
      validateBody(saveDecisionSchema),
      this.handleSaveDecision.bind(this),
    );
    app.post(
      '/api/repo-index/preview',
      validateBody(previewSchema),
      this.handlePreview.bind(this),
    );
  }

  private handleGetState = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, ''))) {
      res.status(403).json({ error: "Repository index state is only available to the worker's own viewer" });
      return;
    }
    const result = await readRepoIndexState(this.options.homeDir);
    if (!result.ok) {
      res.status(503).json({ error: result.error });
      return;
    }
    res.json(result.state);
  });

  private handleGetCandidates = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, ''))) {
      res.status(403).json({ error: "Repository decision candidates are only available to the worker's own viewer" });
      return;
    }
    const rawRoot = typeof req.query.root === 'string' ? req.query.root.trim() : '';
    if (!rawRoot || rawRoot.length > 1024) {
      res.status(400).json({ error: 'Choose an enrolled checkout root' });
      return;
    }
    const stateResult = await readRepoIndexState(this.options.homeDir);
    if (!stateResult.ok) {
      res.status(503).json({ error: stateResult.error });
      return;
    }
    const checkout = stateResult.state.checkouts.find(c => c.root === rawRoot);
    if (!checkout) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const excluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
      ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_EXCLUDED_PROJECTS
      ?? '';
    if (excluded && isProjectExcluded(checkout.root, excluded)) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    if (!this.options.dbManager) {
      res.json({ candidates: [] });
      return;
    }
    const ctx = getProjectContext(checkout.root);
    if (excluded && ctx.primary && isProjectExcluded(ctx.primary, excluded)) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const projects = [...new Set([ctx.primary, ...ctx.allProjects].filter(Boolean))]
      .filter(project => !(excluded && isProjectExcluded(project, excluded)));
    if (projects.length === 0) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const placeholders = projects.map(() => '?').join(', ');
    const db = this.options.dbManager.getSessionStore().db;
    const rows = db.prepare(`
      SELECT id, title, subtitle, facts, files_modified, files_read, created_at_epoch
      FROM observations
      WHERE type = 'decision' AND project IN (${placeholders})
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 40
    `).all(...projects);
    const filtered = await filterRepoIndexCandidates(
      { root: checkout.root, observations: rows },
      this.options.homeDir,
    );
    if (!filtered.ok) {
      res.status(503).json({ error: filtered.error });
      return;
    }
    res.json({
      candidates: filtered.candidates,
      upgradeRequired: Boolean(filtered.unsupported),
    });
  });

  private handleSaveDecision = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository decision saves from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof saveDecisionSchema>;
    const result = await saveRepoIndexDecision(body, this.options.homeDir);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  private handlePreview = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository previews from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof previewSchema>;
    const result = await previewRepoIndexRecall(body, this.options.homeDir);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ text: result.text });
  });
}
