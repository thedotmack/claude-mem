import type { Application, Request, Response } from 'express';
import { readObserverUsageSummary } from '../../../sqlite/observer-usage-store.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isForeignBrowserRead } from './SettingsRoutes.js';

export class ObserverUsageRoutes extends BaseRouteHandler {
  constructor(private dbManager: DatabaseManager, private now: () => number = Date.now) {
    super();
  }

  setupRoutes(app: Application): void {
    app.get('/api/observer/usage', this.wrapHandler((req: Request, res: Response): void => {
      res.setHeader('Cache-Control', 'no-store');
      if (isForeignBrowserRead(req)) {
        res.status(403).json({ error: 'Observer usage is only available to this worker’s origin' });
        return;
      }
      res.json(readObserverUsageSummary(this.dbManager.getSessionStore().db, this.now()));
    }));
  }
}
