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

function reqRes(body: unknown, headers: Record<string, string> = { host: '127.0.0.1:37777' }, remoteAddress = '127.0.0.1') {
  const json = mock(() => {});
  const status = mock(() => ({ json }));
  return {
    req: {
      body,
      path: '/api/transcript/segment',
      query: {},
      headers,
      protocol: 'http',
      socket: { remoteAddress },
    } as unknown as Request,
    res: { json, status } as unknown as Response,
    json,
    status,
  };
}

describe('POST /api/transcript/segment (Layer 3)', () => {
  let store: SessionStore;
  let handler: (req: Request, res: Response) => void;
  let observationId: number;
  let sessionDbId: number;
  let spies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    spies = (['info', 'debug', 'warn', 'error', 'failure'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
    store = new SessionStore(':memory:');
    sessionDbId = store.createSDKSession('route-session', 'route-project', 'first prompt');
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

  it('scopes a single Han character without broadening ordinary one-letter queries', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: '怎么解锁？' });
    const querySegment = (query: string) => {
      const { req, res, json } = reqRes({ observation_id: observationId, query });
      handler(req, res);
      return (json.mock.calls[0] as unknown[])[0];
    };

    expect(querySegment('锁')).toMatchObject({ mode: 'scoped', chunks: [{ role: 'user', text: '怎么解锁？' }], omitted_chunks: 1 });
    expect(querySegment('锚')).toMatchObject({ mode: 'scoped', chunks: [], omitted_chunks: 2 });
    expect(querySegment('x')).toMatchObject({ mode: 'full', omitted_chunks: 0 });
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

  for (const [label, headers] of [
    ['another localhost page', { origin: 'http://localhost:3000', host: '127.0.0.1:37777' }],
    ['a cross-site fetch with no Origin', { 'sec-fetch-site': 'cross-site', host: '127.0.0.1:37777' }],
    ['a foreign Referer', { referer: 'http://localhost:3000/', host: '127.0.0.1:37777' }],
  ] as Array<[string, Record<string, string>]>) {
    it(`refuses the transcript to ${label}`, () => {
      const { req, res, status, json } = reqRes({ observation_id: observationId }, headers);
      handler(req, res);
      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({ error: 'Reading a transcript from another browser page is not allowed.' });
    });
  }

  for (const [label, headers] of [
    ['over the network', { host: 'worker.example.com:37777' }],
    ['through an https proxy', { host: 'worker.example.com', 'x-forwarded-for': '192.0.2.1', 'x-forwarded-proto': 'https' }],
  ] as Array<[string, Record<string, string>]>) {
    it(`answers an MCP server on another computer ${label}`, () => {
      const { req, res, json } = reqRes({ observation_id: observationId }, headers, '192.0.2.1');
      handler(req, res);
      const body = (json.mock.calls[0] as unknown[])[0] as { available: boolean };
      expect(body.available).toBe(true);
    });
  }

  it('serves the viewer on the same loopback host and port', () => {
    const { req, res, json } = reqRes({ observation_id: observationId }, {
      origin: 'http://localhost:37777', referer: 'http://localhost:37777/', 'sec-fetch-site': 'same-origin', host: '127.0.0.1:37777',
    });
    handler(req, res);
    const body = (json.mock.calls[0] as unknown[])[0] as { available: boolean };
    expect(body.available).toBe(true);
  });
});
