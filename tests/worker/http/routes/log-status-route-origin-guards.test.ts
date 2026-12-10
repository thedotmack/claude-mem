// Two worker reads that a co-resident browser page must not reach:
//
//   GET /api/logs            — returns up to 10k log lines plus the absolute
//                              log-file path.
//   GET /api/chroma/status   — Chroma connectivity/paths; `?deep=1` also runs
//                              an upstream semantic-search probe.
//
// Both have a write sibling that already applies a foreign-page guard
// (POST /api/logs/clear uses isForeignLoopbackBrowserWrite), and other reads in
// the same worker already apply isForeignBrowserRead. These two were left open,
// so any http://localhost:* page CORS admits can read them; the Chroma deep
// probe is also an amplification vector. Hooks, the CLI and the MCP server send
// no browser headers and keep working. (/api/observer/usage is left alone here:
// its existing route test deliberately blesses an allowlisted cross-origin read.)
import { afterAll, describe, expect, it, mock } from 'bun:test';
import type { Application, Request, Response } from 'express';

// The route handlers read a live Chroma sidecar. The guard is decided before it
// is touched, so the allowed cases only need the handler to answer without
// reaching a real dependency. Spread the real module first: other code in the
// graph imports its sibling exports, so a wholesale replacement would break it.
const realChromaMcp = await import('../../../../src/services/sync/ChromaMcpManager.js');
// mock.module is process-wide and the namespace is a live binding, so snapshot
// the real exports before mocking and restore them after this file; otherwise
// the stub leaks into later suites (the Chroma semantic-search tests).
const realChromaMcpSnapshot = { ...realChromaMcp };
afterAll(() => {
  mock.module('../../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpSnapshot);
});

mock.module('../../../../src/services/sync/ChromaMcpManager.js', () => ({
  ...realChromaMcpSnapshot,
  ChromaMcpManager: {
    getInstance: () => ({
      isHealthy: async () => true,
      probeSemanticSearch: async () => ({ ok: true, stage: 'search' }),
    }),
  },
}));

const { ChromaRoutes } = await import('../../../../src/services/worker/http/routes/ChromaRoutes.js');
const { LogsRoutes } = await import('../../../../src/services/worker/http/routes/LogsRoutes.js');

const WORKER_HOST = '127.0.0.1:37777';

/** Browser requests that must not reach the logs, observer-usage or Chroma read. */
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

describe('GET /api/chroma/status origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label}`, async () => {
      const handler = captureGetHandler(new ChromaRoutes(), '/api/chroma/status');
      const captured = captureResponse();

      handler(request({}, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(403);
    });
  }
  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves the status for ${label}`, async () => {
      const handler = captureGetHandler(new ChromaRoutes(), '/api/chroma/status');
      const captured = captureResponse();

      handler(request({}, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(200);
    });
  }
});
