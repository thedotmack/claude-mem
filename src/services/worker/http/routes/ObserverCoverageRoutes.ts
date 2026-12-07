// SPDX-License-Identifier: Apache-2.0

import type express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { logger } from '../../../../utils/logger.js';
import { inspectSessionObserverCoverage, summarizeObserverGaps } from '../../../sqlite/observer-coverage.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import type { SessionManager } from '../../SessionManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { requireRecoveryLocal } from './SyncRecoveryRoutes.js';

const gapsQuerySchema = z.object({
  platformSource: z.string().min(1).max(64).optional(),
  project: z.string().min(1).max(512).optional(),
  sessionId: z.string().min(1).max(200).optional(),
  sinceEpochMs: z.coerce.number().int().min(0).optional(),
  fromPrompt: z.coerce.number().int().min(0).optional(),
  toPrompt: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
}).strict();

export class ObserverCoverageRoutes extends BaseRouteHandler {
  constructor(
    private readonly dbManager: DatabaseManager,
    private readonly sessionManager?: SessionManager,
    protected readonly recoveryRunner?: unknown,
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/observer/gaps', requireRecoveryLocal, this.wrapHandler(this.handleGetGaps.bind(this)));
  }

  protected collectInFlightToolUseIds(): Set<string> {
    const ids = new Set<string>();
    if (!this.sessionManager) return ids;
    const buffer = this.sessionManager.getMessageBuffer();
    for (const session of this.sessionManager.getActiveSessions()) {
      if (!session.claimedMessageIds?.length) continue;
      for (const msg of buffer.getMessagesByIds(session.sessionDbId, session.claimedMessageIds)) {
        if (msg.toolUseId) ids.add(msg.toolUseId);
      }
    }
    return ids;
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
}
