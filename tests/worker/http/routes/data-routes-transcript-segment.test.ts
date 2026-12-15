import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { saveTranscriptText } from '../../../../src/services/sqlite/transcript-segments.js';

function captureChain(mockApp: any, targetPath: string): (req: Request, res: Response) => void {
  let middleware: ((req: Request, res: Response, next: () => void) => void) | undefined;
  let handler!: (req: Request, res: Response) => void;
  mockApp.post = mock((path: string, ...rest: any[]) => {
    if (path !== targetPath) return;
    if (rest.length === 1) handler = rest[0];
    else [middleware, handler] = rest;
  });
  return (req, res) => {
    if (!middleware) return handler(req, res);
    let next = false;
    middleware(req, res, () => { next = true; });
    if (next) handler(req, res);
  };
}

function reqRes(body: unknown) {
  const json = mock(() => {});
  const status = mock(() => ({ json }));
  return {
    req: { body, path: '/api/transcript/segment', query: {}, headers: {} } as unknown as Request,
    res: { json, status } as unknown as Response,
    json,
    status,
  };
}

describe('POST /api/transcript/segment (Layer 3)', () => {
  let store: SessionStore;
  let handler: (req: Request, res: Response) => void;
  let observationId: number;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    spies = (['info', 'debug', 'warn', 'error', 'failure'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
    store = new SessionStore(':memory:');
    const sessionDbId = store.createSDKSession('route-session', 'route-project', 'first prompt');
    store.updateMemorySessionId(sessionDbId, 'mem-route');
    store.saveUserPrompt('route-session', 1, 'why is the build slow', sessionDbId);
    const stored = store.storeObservations('mem-route', 'route-project', [{
      type: 'discovery', title: 'Build slowness traced', subtitle: null, facts: [], narrative: 'n', concepts: ['gotcha'], files_read: [], files_modified: [],
    }], null, 1);
    observationId = stored.observationIds[0]!;
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'why is the build slow' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'the cache was cold' });

    const routes = new DataRoutes({} as any, { getSessionStore: () => store } as any, {} as any, {} as any, {} as any, Date.now());
    const app: any = { get: mock(() => {}), delete: mock(() => {}), use: mock(() => {}) };
    handler = captureChain(app, '/api/transcript/segment');
    routes.setupRoutes(app);
  });

  afterEach(() => {
    store.close();
    spies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  it('returns the turn behind an observation', () => {
    const { req, res, json } = reqRes({ observation_id: observationId });
    handler(req, res);
    const body = (json.mock.calls[0] as unknown[])[0] as { available: boolean; chunks: Array<{ role: string; text: string }> };
    expect(body.available).toBe(true);
    expect(body.chunks.map(chunk => chunk.text)).toEqual(['why is the build slow', 'the cache was cold']);
  });

  it('answers 404 for an observation outside the requested project', () => {
    const { req, res, status } = reqRes({ observation_id: observationId, project: 'another-project' });
    handler(req, res);
    expect(status).toHaveBeenCalledWith(404);
  });

  it('rejects a missing observation id', () => {
    const { req, res, status } = reqRes({});
    handler(req, res);
    expect(status).toHaveBeenCalledWith(400);
  });
});
