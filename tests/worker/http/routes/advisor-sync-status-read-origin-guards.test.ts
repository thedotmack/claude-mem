// GET /api/advisor-calls, GET /api/advisor-call/:id and GET /api/sync/status
// answer stored conversation data (advisor advice and the originating prompt,
// sync diagnostics) without the read-origin guard their siblings carry
// (e.g. GET /api/sync/bar: "No browser page may read it"). Worker CORS admits
// every http://localhost:* page, so another local page (a dev server, an npm
// postinstall page) could read them. They refuse a foreign browser page now;
// origin-less callers (hooks, the CLI, the MCP server) keep working.
import { describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { AdvisorRoutes } from '../../../../src/services/worker/http/routes/AdvisorRoutes.js';
import { CloudSyncRoutes } from '../../../../src/services/worker/http/routes/CloudSyncRoutes.js';

const WORKER_HOST = '127.0.0.1:37777';

const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000', host: WORKER_HOST }],
  ['a same-site fetch with no Origin', { 'sec-fetch-site': 'same-site', host: WORKER_HOST }],
  ['a cross-site fetch with no Origin', { 'sec-fetch-site': 'cross-site', host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/', host: WORKER_HOST }],
];

const ALLOWED_HEADERS: Array<[string, Record<string, string>]> = [
  ['no browser headers', { host: WORKER_HOST }],
  ['the viewer on the same loopback host and port', { origin: 'http://localhost:37777', referer: 'http://localhost:37777/', 'sec-fetch-site': 'same-origin', host: WORKER_HOST }],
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

function captureHandler(routes: { setupRoutes: (app: any) => void }, method: 'get' | 'post', path: string): (req: Request, res: Response) => void {
  let handler: any;
  const mockApp: any = {
    get: mock((p: string, ...fns: any[]) => { if (method === 'get' && p === path) handler = fns[fns.length - 1]; }),
    post: mock((p: string, ...fns: any[]) => { if (method === 'post' && p === path) handler = fns[fns.length - 1]; }),
    delete: mock(() => {}),
    use: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  if (!handler) throw new Error(`route ${method.toUpperCase()} ${path} was not registered`);
  return handler;
}

function request(headers: Record<string, string>, query: Record<string, string> = {}, params: Record<string, string> = {}): Request {
  return { query, params, headers, path: '/', protocol: 'http', get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

describe('GET /api/sync/status origin guard', () => {
  function statusHandler() {
    const routes = new CloudSyncRoutes({
      getCloudSync: () => ({ statusWithHubProbe: async () => ({ configured: true, deviceId: 'private-device', hub: { reachable: true, error: 'private' } }) }),
    } as any);
    return captureHandler(routes, 'get', '/api/sync/status');
  }

  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`refuses ${label}`, async () => {
      const handler = statusHandler();
      const captured = captureResponse();
      handler(request(headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(403);
    });
  }

  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves ${label}`, async () => {
      const handler = statusHandler();
      const captured = captureResponse();
      handler(request(headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(200);
    });
  }
});

describe('GET /api/advisor-calls and /api/advisor-call/:id origin guards', () => {
  let store: SessionStore;

  function advisorHandler(path: string) {
    store = new SessionStore(':memory:');
    const routes = new AdvisorRoutes({ getSessionStore: () => store } as any);
    return captureHandler(routes, 'get', path);
  }

  for (const path of ['/api/advisor-calls', '/api/advisor-call/:id']) {
    for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
      it(`${path} refuses ${label}`, async () => {
        const handler = advisorHandler(path);
        const captured = captureResponse();
        handler(request(headers, {}, path === '/api/advisor-call/:id' ? { id: '1' } : {}), captured.res);
        await captured.done;
        expect(captured.statusCode()).toBe(403);
        store.close();
      });
    }

    for (const [label, headers] of ALLOWED_HEADERS) {
      it(`${path} serves ${label}`, async () => {
        const handler = advisorHandler(path);
        const captured = captureResponse();
        handler(request(headers, {}, path === '/api/advisor-call/:id' ? { id: '1' } : {}), captured.res);
        await captured.done;
        expect(captured.statusCode()).not.toBe(403);
        store.close();
      });
    }
  }
});
