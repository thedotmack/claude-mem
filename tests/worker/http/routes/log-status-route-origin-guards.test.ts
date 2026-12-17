// Two worker reads that a co-resident browser page must not reach:
//
//   GET /api/logs            — returns up to 10k log lines plus the absolute
//                              log-file path.
//   GET /api/search/status   — the search model's state, and the reason text
//                              of a failure, which can name local paths.
//
// Both have a write sibling that already applies a foreign-page guard
// (POST /api/logs/clear uses isForeignLoopbackBrowserWrite), and other reads in
// the same worker already apply isForeignBrowserRead. These two were left open,
// so any http://localhost:* page CORS admits can read them. POST
// /api/search/backfill can start a model download, so it has the write guard. Hooks, the CLI and the MCP server send
// no browser headers and keep working. (/api/observer/usage is left alone here:
// its existing route test deliberately blesses an allowlisted cross-origin read.)
import { describe, expect, it, mock } from 'bun:test';
import type { Application, Request, Response } from 'express';

import { LogsRoutes } from '../../../../src/services/worker/http/routes/LogsRoutes.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

const WORKER_HOST = '127.0.0.1:37777';

/** Browser requests that must not reach the logs, observer-usage or search status read. */
const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000', host: WORKER_HOST }],
  ['a same-site fetch with no Origin (no-cors from another localhost port)', { 'sec-fetch-site': 'same-site', host: WORKER_HOST }],
  ['a cross-site fetch with no Origin (an <img src> on a public page)', { 'sec-fetch-site': 'cross-site', host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/', host: WORKER_HOST }],
];

/** Callers that must keep working: hooks/CLI/MCP send no browser headers; the viewer is same-origin or on the LAN. */
const ALLOWED_HEADERS: Array<[string, Record<string, string>]> = [
  ['no browser headers (hooks, the CLI and the MCP tool)', {}],
  ['the viewer on the same loopback host and port', { origin: 'http://localhost:37777', referer: 'http://localhost:37777/', 'sec-fetch-site': 'same-origin', host: WORKER_HOST }],
  ['the viewer reached on the LAN (Host + Referer name the same address)', { host: '192.0.2.10:43100', referer: 'http://192.0.2.10:43100/viewer.html' }],
];

interface CapturedResponse {
  res: Response;
  done: Promise<void>;
  statusCode: () => number;
}

function captureResponse(): CapturedResponse {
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

/** Mounts a route class on a fake express app and returns the GET handler for a path. */
function captureGetHandler(routes: { setupRoutes: (app: Application) => void }, routePath: string): (req: Request, res: Response) => void {
  let handler: ((req: Request, res: Response) => void) | undefined;
  routes.setupRoutes({
    use: mock(() => {}),
    get: mock((registered: string, routeHandler: (req: Request, res: Response) => void) => {
      if (registered === routePath) handler = routeHandler;
    }),
    post: mock(() => {}),
    delete: mock(() => {}),
  } as unknown as Application);
  if (!handler) throw new Error(`route GET ${routePath} was not registered`);
  return handler;
}

function request(query: Record<string, string>, headers: Record<string, string>): Request {
  return { query, headers, path: '/', protocol: 'http', get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

describe('GET /api/logs origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label}`, async () => {
      const handler = captureGetHandler(new LogsRoutes(), '/api/logs');
      const captured = captureResponse();

      handler(request({}, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(403);
    });
  }
  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves the log tail for ${label}`, async () => {
      const handler = captureGetHandler(new LogsRoutes(), '/api/logs');
      const captured = captureResponse();

      handler(request({}, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(200);
    });
  }
});

describe('GET /api/logs/events origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`refuses log subscriptions from ${label}`, async () => {
      const captured = captureResponse();
      captureGetHandler(new LogsRoutes(), '/api/logs/events')(request({}, headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(403);
    });
  }
});

const searchRoutes = () => new SearchRoutes({
  getMeaningSearchStatus: async () => ({ state: 'off', model: null, indexed: 0, total: 0 }),
} as any);

describe('GET /api/search/status origin guard', () => {
  for (const [label, headers, status] of [
    ...FOREIGN_BROWSER_HEADERS.map(([label, headers]) => [label, headers, 403] as const),
    ...ALLOWED_HEADERS.map(([label, headers]) => [label, headers, 200] as const),
  ]) {
    it(`answers ${status} to ${label}`, async () => {
      const captured = captureResponse();
      captureGetHandler(searchRoutes(), '/api/search/status')(request({}, headers), captured.res);
      await captured.done;
      expect(captured.statusCode()).toBe(status);
    });
  }
});

it('refuses an index build started from another localhost page', async () => {
  const startMeaningSearchBackfill = mock(async () => ({ state: 'off', model: null, indexed: 0, total: 0 }));
  let handler: ((req: Request, res: Response) => void) | undefined;
  new SearchRoutes({ startMeaningSearchBackfill } as any).setupRoutes({
    use: () => {}, get: () => {}, delete: () => {},
    post: (path: string, routeHandler: typeof handler) => { if (path === '/api/search/backfill') handler = routeHandler; },
  } as unknown as Application);
  for (const [headers, status] of [[{ origin: 'http://localhost:3000', host: WORKER_HOST }, 403], [{}, 200]] as const) {
    const captured = captureResponse();
    handler!(request({}, headers), captured.res);
    await captured.done;
    expect(captured.statusCode()).toBe(status);
  }
  expect(startMeaningSearchBackfill).toHaveBeenCalledTimes(1);
});
