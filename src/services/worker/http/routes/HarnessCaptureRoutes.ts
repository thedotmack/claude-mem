import type { Application } from 'express';
import { z } from 'zod';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { readHarnessCaptureReceipt } from '../../../sqlite/harness-capture-receipt.js';
import type { SessionManager } from '../../SessionManager.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';

const receiptQuery = z.object({
  project: z.string().trim().min(1).max(1024),
  platformSource: z.string().trim().min(1).max(64),
  since: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().safe()),
  contentSessionId: z.string().min(1).max(512).optional(),
});

export class HarnessCaptureRoutes extends BaseRouteHandler {
  constructor(
    private dbManager: DatabaseManager,
    private sessionManager: SessionManager,
  ) {
    super();
  }

  setupRoutes(app: Application): void {
    app.get('/api/connections/capture', this.wrapHandler((req, res) => {
      const query = receiptQuery.safeParse(req.query);
      if (!query.success) {
        this.badRequest(res, 'Expected project, platformSource and since (epoch milliseconds), and optional contentSessionId');
        return;
      }

      const { project, platformSource, since, contentSessionId } = query.data;
      res.setHeader('Cache-Control', 'no-store');
      const receipt = readHarnessCaptureReceipt(
        this.dbManager.getSessionStore().db, project, normalizePlatformSource(platformSource), since, contentSessionId,
      );
      res.json({
        ...receipt,
        pendingMessages: receipt.session ? this.sessionManager.getPendingMessageCount(receipt.session.id) : null,
      });
    }));
  }
}
