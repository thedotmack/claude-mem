import type { Application, Response } from 'express';
import { readObserverUsageSummary } from '../../../sqlite/observer-usage-store.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';

export class ObserverUsageRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager, private now: () => number = Date.now) {
    super();
  }

  setupRoutes(app: Application): void {
    // Use the worker's Host, CORS and token middleware like other viewer reads.
    app.get('/api/observer/usage', this.wrapHandler((_req, res: Response): void => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(readObserverUsageSummary(this.dbManager.getSessionStore().db, this.now()));
    }));
  }
}
