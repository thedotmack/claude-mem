import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';
import {
  previewRepoIndexRecall,
  readRepoIndexState,
  saveRepoIndexDecision,
} from '../../../../shared/repository-recall.js';

/** Test seam: home directory defaults to the process owner's home. */
export interface RepoIndexRoutesOptions {
  homeDir?: string;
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
 * Read-only state refuses foreign browser origins (`isForeignBrowserRead`) so
 * other localhost pages cannot read repository paths or local-only notes, and
 * surfaces runner failures as HTTP 503 instead of pretending the workspace is empty.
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
