import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { MESSAGES_EVENTS, MESSAGES_TELEMETRY_ROUTE } from '../../../telemetry/usage.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';

const messagesEventBody = z.object({
  event: z.enum(MESSAGES_EVENTS),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
}).strict();

/**
 * Messages usage events from the Mac app's helper. The app starts the helper
 * without the user's environment, so the helper cannot see DO_NOT_TRACK,
 * CLAUDE_MEM_TELEMETRY or a custom data directory. captureEvent here applies
 * the worker's consent gate, scrubber and daily rollups, like any worker event.
 */
export class MessagesTelemetryRoutes extends BaseRouteHandler {
  setupRoutes(app: express.Application): void {
    app.post(MESSAGES_TELEMETRY_ROUTE, validateBody(messagesEventBody), this.record);
  }

  private record = (req: Request, res: Response): void => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Telemetry from a different localhost origin is not accepted' });
      return;
    }
    const { event, properties } = req.body as z.infer<typeof messagesEventBody>;
    captureEvent(event, properties);
    res.status(204).end();
  };
}
