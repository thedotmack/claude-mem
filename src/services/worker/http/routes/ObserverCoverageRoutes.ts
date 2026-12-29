// SPDX-License-Identifier: Apache-2.0

import type express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { logger } from '../../../../utils/logger.js';
import {
  buildRecoveryManifest,
  coverageSessionKey,
  HARD_CAP_RECOVERY_MAX_PAID_SENDS,
  inspectSessionObserverCoverage,
  summarizeObserverGaps,
} from '../../../sqlite/observer-coverage.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import type { SessionManager } from '../../SessionManager.js';
import type { ObserverRecoveryRunner } from '../../observer-recovery.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { gapsQuerySchema } from '../../observer-gaps-query.js';
import { backfillOptions, type TitansBackfill } from '../../../history-import/titans-backfill.js';
import { applyHistoricalChatImport, ChatImportError } from '../../../history-import/import-apply.js';
import { DreamError } from '../../../history-import/dynamic-observation.js';
import { readObserverHealth } from '../../../../shared/observer-health.js';
import { requireRecoveryLocal } from './SyncRecoveryRoutes.js';

// Request fields are length-bounded so a malformed body cannot allocate
// unbounded strings; recovery run ids are worker-generated UUIDs.
const recoveryPreviewSchema = z.object({
  session: z.string().min(1).max(200),
  platform: z.string().min(1).max(64).default('claude-code'),
  fromPrompt: z.number().int().min(0).optional(),
  toPrompt: z.number().int().min(0).optional(),
  maxPaidSends: z.number().int().min(1).max(HARD_CAP_RECOVERY_MAX_PAID_SENDS).optional(),
}).strict();

const recoveryStartSchema = recoveryPreviewSchema.extend({
  previewToken: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const recoveryRunIdSchema = z.string().min(1).max(128);

// `claude-mem import chats --apply`: the CLI's own arguments and working directory,
// checked again by import-apply.ts, so the worker applies them with the configured observer.
const importChatsSchema = z.object({
  args: z.array(z.string().max(4_096)).min(1).max(16),
  cwd: z.string().min(1).max(4_096),
}).strict();

export class ObserverCoverageRoutes extends BaseRouteHandler {
  constructor(
    private readonly dbManager: DatabaseManager,
    private readonly sessionManager?: SessionManager,
    protected readonly recoveryRunner?: ObserverRecoveryRunner,
    private readonly titans?: TitansBackfill,
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    // Register static routes BEFORE parameterized /:id route.
    app.post('/api/observer/backfill-titans', requireRecoveryLocal, this.wrapHandler(this.handleTitans.bind(this)));
    app.post('/api/observer/import-chats', requireRecoveryLocal, this.wrapHandler(this.handleImportChats.bind(this)));
    app.get('/api/observer/gaps', requireRecoveryLocal, this.wrapHandler(this.handleGetGaps.bind(this)));
    app.post('/api/observer/recovery/preview', requireRecoveryLocal, this.wrapHandler(this.handleRecoveryPreview.bind(this)));
    app.post('/api/observer/recovery/start', requireRecoveryLocal, this.wrapHandler(this.handleRecoveryStart.bind(this)));
    app.get('/api/observer/recovery/:id', requireRecoveryLocal, this.wrapHandler(this.handleGetRecoveryRun.bind(this)));
  }

  private async handleTitans(req: Request, res: Response): Promise<void> {
    const parsed = backfillOptions.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid TITANS backfill options.' }); return; }
    if (!this.titans) { res.status(503).json({ error: 'TITANS backfill unavailable.' }); return; }
    res.type('application/x-ndjson');
    res.flushHeaders();
    try {
      const result = await this.titans.run(parsed.data, () => res.destroyed, progress => {
        res.write(JSON.stringify({ progress }) + '\n');
      });
      res.end(JSON.stringify({ result }) + '\n');
    } catch {
      // Provider errors can contain transcript text. Do not echo them.
      res.end(JSON.stringify({ error: 'TITANS stopped. Check capture settings, concurrent runs and model availability.' }) + '\n');
    }
  }

  /** One applied chat import at a time. It runs on the person's own configured observer. */
  private importingChats = false;
  private async handleImportChats(req: Request, res: Response): Promise<void> {
    const parsed = importChatsSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid chat import request.' }); return; }
    if (this.importingChats) { res.status(409).json({ error: 'A chat import is already running on your observer.' }); return; }
    this.importingChats = true;
    res.type('application/x-ndjson');
    res.flushHeaders();
    try {
      const exitCode = await applyHistoricalChatImport(parsed.data, {
        store: this.dbManager.getSessionStore(),
        settings: () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH),
        configured: () => this.sessionManager?.getConversationObserver() ?? null,
        readHealth: () => readObserverHealth(),
        emit: line => { if (!res.destroyed) res.write(JSON.stringify({ line }) + '\n'); },
        cancelled: () => res.destroyed,
      });
      res.end(JSON.stringify({ result: { exitCode } }) + '\n');
    } catch (error) {
      // Our own messages hold no transcript or provider text; anything else might.
      const message = error instanceof ChatImportError || error instanceof DreamError ? error.message
        : 'Chat import stopped. Completed turns are kept. Check the chats, capture settings and your Claude-Mem observer.';
      res.end(JSON.stringify({ error: message }) + '\n');
    } finally {
      this.importingChats = false;
    }
  }

  protected collectInFlightToolUseIds(): Map<string, Set<string>> {
    const bySession = new Map<string, Set<string>>();
    if (!this.sessionManager) return bySession;
    const buffer = this.sessionManager.getMessageBuffer();
    for (const session of this.sessionManager.getActiveSessions()) {
      if (!session.claimedMessageIds?.length) continue;
      const key = coverageSessionKey(session.platformSource, session.contentSessionId);
      const ids = bySession.get(key) ?? new Set<string>();
      for (const msg of buffer.getMessagesByIds(session.sessionDbId, session.claimedMessageIds)) {
        if (msg.toolUseId) ids.add(msg.toolUseId);
      }
      if (ids.size) bySession.set(key, ids);
    }
    return bySession;
  }

  private handleGetGaps(req: Request, res: Response): void {
    const parsed = gapsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_query' });
      return;
    }

    try {
      const store = this.dbManager.getSessionStore();
      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
      const inFlightToolUseIds = this.collectInFlightToolUseIds();
      const q = parsed.data;

      if (q.sessionId) {
        const report = inspectSessionObserverCoverage(store.db, settings, {
          platformSource: q.platformSource ?? 'claude-code',
          contentSessionId: q.sessionId,
          ...(q.project ? { project: q.project } : {}),
          ...(q.sinceEpochMs !== undefined ? { sinceEpochMs: q.sinceEpochMs } : {}),
          ...(q.fromPrompt !== undefined ? { fromPrompt: q.fromPrompt } : {}),
          ...(q.toPrompt !== undefined ? { toPrompt: q.toPrompt } : {}),
          ...(q.limit !== undefined ? { limit: q.limit } : {}),
          inFlightToolUseIds,
        });
        res.status(200).json(report);
        return;
      }

      const summary = summarizeObserverGaps(store.db, settings, {
        ...(q.platformSource ? { platformSource: q.platformSource } : {}),
        ...(q.project ? { project: q.project } : {}),
        ...(q.sinceEpochMs !== undefined ? { sinceEpochMs: q.sinceEpochMs } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        inFlightToolUseIds,
      });
      res.status(200).json(summary);
    } catch (err) {
      logger.error('HTTP', 'Failed to compute observer coverage gaps', {}, err as Error);
      res.status(500).json({ code: 'observer_gaps_failed' });
    }
  }

  private handleRecoveryPreview(req: Request, res: Response): void {
    const parsed = recoveryPreviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_request' });
      return;
    }

    try {
      const store = this.dbManager.getSessionStore();
      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
      const body = parsed.data;
      const manifest = buildRecoveryManifest(store.db, settings, {
        platformSource: body.platform,
        contentSessionId: body.session,
        ...(body.fromPrompt !== undefined ? { fromPrompt: body.fromPrompt } : {}),
        ...(body.toPrompt !== undefined ? { toPrompt: body.toPrompt } : {}),
        ...(body.maxPaidSends !== undefined ? { maxPaidSends: body.maxPaidSends } : {}),
      });
      res.status(200).json(manifest);
    } catch (err) {
      logger.error('HTTP', 'Failed to build observer recovery preview', {}, err as Error);
      res.status(500).json({ code: 'observer_recovery_preview_failed' });
    }
  }

  private async handleRecoveryStart(req: Request, res: Response): Promise<void> {
    if (!this.recoveryRunner) {
      res.status(503).json({ code: 'recovery_unavailable' });
      return;
    }
    const parsed = recoveryStartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'invalid_request' });
      return;
    }

    try {
      const body = parsed.data;
      const result = await this.recoveryRunner.start({
        platformSource: body.platform,
        contentSessionId: body.session,
        ...(body.fromPrompt !== undefined ? { fromPrompt: body.fromPrompt } : {}),
        ...(body.toPrompt !== undefined ? { toPrompt: body.toPrompt } : {}),
        ...(body.maxPaidSends !== undefined ? { maxPaidSends: body.maxPaidSends } : {}),
        previewToken: body.previewToken,
      });
      if (!result.ok) {
        const status = result.code === 'unknown_session'
          ? 404
          : result.code === 'no_servable_provider'
            ? 503
            : 409;
        res.status(status).json({ code: result.code });
        return;
      }
      res.status(202).json(result.run);
    } catch (err) {
      logger.error('HTTP', 'Failed to start observer recovery run', {}, err as Error);
      res.status(500).json({ code: 'observer_recovery_start_failed' });
    }
  }

  private handleGetRecoveryRun(req: Request, res: Response): void {
    const parsedId = recoveryRunIdSchema.safeParse(req.params?.id);
    if (!parsedId.success) {
      res.status(400).json({ code: 'invalid_request' });
      return;
    }
    if (!this.recoveryRunner) {
      res.status(404).json({ code: 'recovery_run_not_found' });
      return;
    }
    const run = this.recoveryRunner.getRun(parsedId.data);
    if (!run) {
      res.status(404).json({ code: 'recovery_run_not_found' });
      return;
    }
    res.status(200).json(run);
  }
}
