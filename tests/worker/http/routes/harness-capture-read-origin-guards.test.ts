import { describe, expect, it, mock } from 'bun:test';
import type { Application, Request, Response } from 'express';
import { Database } from 'bun:sqlite';

import { HarnessCaptureRoutes } from '../../../../src/services/worker/http/routes/HarnessCaptureRoutes.js';

const WORKER_HOST = '127.0.0.1:37777';

const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000', host: WORKER_HOST }],
  ['a same-site fetch with no Origin', { 'sec-fetch-site': 'same-site', host: WORKER_HOST }],
  ['a cross-site fetch with no Origin', { 'sec-fetch-site': 'cross-site', host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/', host: WORKER_HOST }],
];

const ALLOWED_HEADERS: Array<[string, Record<string, string>]> = [
  ['no browser headers', {}],
  ['the viewer on the same loopback host and port', { origin: 'http://localhost:37777', referer: 'http://localhost:37777/', 'sec-fetch-site': 'same-origin', host: WORKER_HOST }],
  ['the viewer reached on the LAN', { host: '192.0.2.10:43100', referer: 'http://192.0.2.10:43100/viewer.html' }],
];

function captureResponse(): { res: Response; done: Promise<void>; statusCode: () => number } {
  let statusCode = 200;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const res = {
    headersSent: false,
    setHeader: () => res,
    status(code: number) { statusCode = code; return res; },
    json() { finish(); return res; },
    send() { finish(); return res; },
    end() { finish(); return res; },
    on: () => res,
    off: () => res,
  } as unknown as Response;
  return { res, done, statusCode: () => statusCode };
}

function captureGetHandler(): (req: Request, res: Response) => void {
  const db = new Database(':memory:');
  db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, project TEXT, platform_source TEXT, started_at_epoch INTEGER, content_session_id TEXT, memory_session_id TEXT)');
  const routes = new HarnessCaptureRoutes(
    { getSessionStore: () => ({ db }) } as any,
    { getPendingMessageCount: () => 0 } as any,
  );
  let handler: ((req: Request, res: Response) => void) | undefined;
  routes.setupRoutes({
    use: () => {},
    get: (registered: string, routeHandler: (req: Request, res: Response) => void) => {
      if (registered === '/api/connections/capture') handler = routeHandler;
    },
    post: () => {},
    delete: () => {},
  } as unknown as Application);
  if (!handler) throw new Error('route GET /api/connections/capture was not registered');
  return handler;
}

function request(headers: Record<string, string>): Request {
  return {
    query: { project: 'p', platformSource: 'claude-code', since: '0' },
    headers,
    path: '/',
    protocol: 'http',
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

describe('GET /api/connections/capture origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label}`, async () => {
      const handler = captureGetHandler();
      const captured = captureResponse();
      handler(request(headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(403);
    });
  }
  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves ${label}`, async () => {
      const handler = captureGetHandler();
      const captured = captureResponse();
      handler(request(headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(200);
    });
  }
});