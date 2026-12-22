import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { logger } from '../../../../utils/logger.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import {
  DEDUP_CANDIDATE_STATUSES, DEDUP_CANDIDATE_VERDICTS, type DedupCandidateStatus,
} from '../../../sqlite/dedup-store.js';

const resolveCandidateSchema = z.object({ status: z.enum(DEDUP_CANDIDATE_VERDICTS) });

/**
 * #3038 near-duplicate dedup surfaces:
 *  - GET  /api/dedup/candidates?project=&limit=&status=  — read-only list of Tier-1
 *    review-only near-dup candidates (joined to both observation titles).
 *  - POST /api/dedup/candidates/:id/resolve  {status: distinct|dismissed}  — record
 *    a reviewer's verdict; a rescan never resets it (UNIQUE pair + INSERT OR IGNORE).
 *  - POST /api/dedup/scan  — opt-in idempotent backfill of the IDF model +
 *    full-corpus candidate sweep across all projects.
 * All are thin wrappers over tested SessionStore methods.
 *
 * Trust model: like every other worker route, these are guarded only by the
 * worker's 127.0.0.1 binding + localhost CORS — any local process can reach
 * them. GET candidates exposes observation titles project-wide; no per-route
 * auth, consistent with DataRoutes/SearchRoutes/MemoryRoutes.
 */
export class DedupRoutes extends BaseRouteHandler {
  // Single-flight guard: the scan is an expensive full-corpus, event-loop-blocking
  // operation; reject overlapping runs instead of compounding CPU/memory pressure.
  // Instance-scoped so two WorkerService instances (or tests) never block each
  // other's scans through a shared static flag.
  private scanInProgress = false;

  constructor(private dbManager: DatabaseManager) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/dedup/candidates', this.handleListCandidates.bind(this));
    app.post('/api/dedup/candidates/:id/resolve', validateBody(resolveCandidateSchema), this.handleResolveCandidate.bind(this));
    app.post('/api/dedup/scan', this.handleScan.bind(this));
  }

  private handleListCandidates = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const project = typeof req.query.project === 'string' && req.query.project.trim() ? req.query.project.trim() : undefined;
    // An absent limit keeps the store's default. A present one must be a whole
    // number like the other bounded reads (#4787): `?limit=2.5` used to reach
    // `LIMIT ?` as a float and SQLite answered 500 "datatype mismatch", which
    // names neither the parameter nor the endpoint. An empty value still counts
    // as absent, and an explicit zero still keeps the default of 100 rather than
    // asking for no rows.
    const requested = BaseRouteHandler.firstString(req.query.limit);
    if (requested !== undefined && !/^\d+$/.test(requested.trim())) {
      this.badRequest(res, 'limit must be a whole number');
      return;
    }
    const parsed = requested === undefined ? 0 : Number(requested.trim());
    const limit = parsed > 0 ? Math.min(parsed, 500) : 100;
    const status = BaseRouteHandler.firstString(req.query.status);
    if (status !== undefined && !(DEDUP_CANDIDATE_STATUSES as readonly string[]).includes(status)) {
      this.badRequest(res, `status must be one of ${DEDUP_CANDIDATE_STATUSES.join(', ')}`);
      return;
    }
    const candidates = this.dbManager.getSessionStore().listDedupCandidates(project, limit, status as DedupCandidateStatus | undefined);
    res.json({ candidates });
  });

  private handleResolveCandidate = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // A reviewer verdict is durable state, so other localhost pages may not
    // record one. Origin-less callers (CLI, tests) keep the loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Dedup requests from a different localhost origin are not allowed' });
      return;
    }
    const id = this.parseIntParam(req, res, 'id');
    if (id === null) return;
    const store = this.dbManager.getSessionStore();
    if (!store.isDedupEnabled()) {
      res.status(409).json({ error: 'dedup_disabled', message: 'Set CLAUDE_MEM_DEDUP_ENABLED=true before resolving dedup candidates.' });
      return;
    }
    const { status } = req.body as z.infer<typeof resolveCandidateSchema>;
    if (!store.resolveDedupCandidate(id, status)) {
      this.notFound(res, 'Dedup candidate not found');
      return;
    }
    res.json({ candidate: { id, status } });
  });

  private handleScan = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // Scan MUTATES observation rows (title_norm_key) and blocks the event loop
    // for its whole run, so other localhost pages may not trigger it.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Dedup requests from a different localhost origin are not allowed' });
      return;
    }
    // Gate on the feature flag so a disabled install stays byte-identical to
    // legacy behavior.
    if (!this.dbManager.getSessionStore().isDedupEnabled()) {
      res.status(409).json({ error: 'dedup_disabled', message: 'Set CLAUDE_MEM_DEDUP_ENABLED=true before running a dedup scan.' });
      return;
    }
    if (this.scanInProgress) {
      res.status(409).json({ error: 'scan_in_progress', message: 'A dedup scan is already running.' });
      return;
    }
    this.scanInProgress = true;
    try {
      const startedAt = Date.now();
      const scanned = this.dbManager.getSessionStore().runDedupScan();
      logger.info('DEDUP', 'Dedup scan finished', {
        projects: scanned.length,
        candidates: scanned.reduce((sum, project) => sum + project.candidates, 0),
        durationMs: Date.now() - startedAt,
      });
      res.json({ scanned });
    } finally {
      this.scanInProgress = false;
    }
  });
}
