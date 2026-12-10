
import express, { Request, Response } from 'express';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { ChromaMcpManager } from '../../../sync/ChromaMcpManager.js';
import { logger } from '../../../../utils/logger.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import type { ChromaStatus } from '../../../../shared/chroma-status.js';
import { isForeignBrowserRead, isSettingsViewerOrigin } from './SettingsRoutes.js';

export class ChromaRoutes extends BaseRouteHandler {
  constructor(private readonly publicViewerUrl = '') {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/chroma/status', this.handleGetStatus.bind(this));
  }

  private handleGetStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // Read guard like the other worker reads: a foreign page must not read the
    // Chroma status, and `?deep=1` would otherwise let it trigger the upstream
    // semantic-search probe at will (an amplification vector).
    if (isForeignBrowserRead(req, origin => isSettingsViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Chroma status is only available to the worker\'s own viewer' });
      return;
    }
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const chromaEnabled = settings.CLAUDE_MEM_CHROMA_ENABLED !== 'false';

    const deepRaw = req.query.deep;
    const deepEnabled =
      deepRaw !== undefined &&
      deepRaw !== 'false' &&
      deepRaw !== '0';

    if (!chromaEnabled) {
      res.json({
        status: 'disabled' satisfies ChromaStatus,
        connected: false,
        timestamp: new Date().toISOString(),
        details: 'Chroma is disabled via CLAUDE_MEM_CHROMA_ENABLED=false',
        deep: deepEnabled
      });
      return;
    }

    const chromaMcp = ChromaMcpManager.getInstance();
    const isHealthy = await chromaMcp.isHealthy();

    if (!deepEnabled) {
      res.json({
        status: (isHealthy ? 'healthy' : 'unhealthy') satisfies ChromaStatus,
        connected: isHealthy,
        timestamp: new Date().toISOString(),
        details: isHealthy ? 'chroma-mcp is responding to tool calls' : 'chroma-mcp health check failed',
        deep: false
      });
      return;
    }

    const probe = await chromaMcp.probeSemanticSearch();
    const status: ChromaStatus = probe.ok ? 'healthy' : 'unhealthy';

    res.json({
      status,
      connected: isHealthy,
      timestamp: new Date().toISOString(),
      details: probe.ok
        ? 'chroma-mcp semantic search round-trip succeeded'
        : `chroma-mcp deep probe failed at stage '${probe.stage}'`,
      deep: true,
      probe
    });
  });
}
