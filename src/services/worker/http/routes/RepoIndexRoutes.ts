import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import {
  previewRepoIndexRecall,
  readRepoIndexState,
  saveRepoIndexDecision,
} from '../../../../shared/repository-recall.js';

/** Test seam: home directory defaults to the process owner's home. */
export interface RepoIndexRoutesOptions {
  homeDir?: string;
}

const saveDecisionSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  path: z.string().trim().min(1).max(400),
  approach: z.string().trim().min(8).max(220),
  reason: z.string().trim().min(8).max(220),
  evidence: z.string().trim().min(8).max(220),
  kind: z.enum(['decision', 'success', 'failure']).optional(),
  share: z.boolean().optional(),
}).strict();

const previewSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  prompt: z.string().trim().min(1).max(2000),
}).strict();

/**
 * Local repository index and reviewed-decision endpoints for the localhost viewer.
 *
 * Read-only state is always safe to call (returns `{enabled: false}` when nothing
 * is enrolled). Writes and previews refuse cross-origin loopback browser requests.
 */
export class RepoIndexRoutes extends BaseRouteHandler {
  constructor(private options: RepoIndexRoutesOptions = {}) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/repo-index/state', this.handleGetState.bind(this));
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

  private handleGetState = this.wrapHandler(async (_req: Request, res: Response): Promise<void> => {
    const state = await readRepoIndexState(this.options.homeDir);
    res.json(state);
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
