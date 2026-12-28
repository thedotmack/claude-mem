// Two ways a browser page can reach the worker's rendered memory context:
//
//   GET /api/context/preview — renders the same human context preview the
//                              viewer's ContextPreviewPage shows (observation
//                              text, summaries, timeline).
//   GET /api/search/status   — the search model's state (already guarded, kept
//                              here as the in-file reference).
//
// Worker CORS admits every http://localhost:* page, so a co-resident page on
// another localhost port could fetch the preview without any header and read
// stored memory. The sibling read /api/context/inject already applies
// isForeignBrowserRead; the preview did not. Hooks, the CLI, the MCP server and
// the viewer's own same-origin fetch send no foreign browser headers and must
// keep working.
import { beforeAll, describe, expect, it, mock } from 'bun:test';
import type { Application, Request, Response } from 'express';

import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';

const WORKER_HOST = '127.0.0.1:37777';

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

/** Browser requests that must not reach the context preview. */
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
  body: () => unknown;
}

function captureResponse(): CapturedResponse {
  let statusCode = 200;
  let body: unknown;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const res = {
    headersSent: false,
    setHeader: () => res,
    status(code: number) { statusCode = code; return res; },
    json(payload: unknown) { body = payload; finish(); return res; },
    send(payload: unknown) { body = payload; finish(); return res; },
    end() { finish(); return res; },
    on: () => res,
    off: () => res,
  } as unknown as Response;
  return { res, done, statusCode: () => statusCode, body: () => body };
}

/** Mounts the route class on a fake express app and returns the GET handler for a path. */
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

/** A context reader whose render answers a fixed preview text, so the test never touches SQLite. */
function previewRoutes(rendered: Array<Record<string, unknown>> = []): SearchRoutes {
  const reader = {
    render: mock(async (req: { context: Record<string, unknown> }) => {
      rendered.push(req.context);
      return { text: 'PREVIEW_BODY', stats: {} };
    }),
  };
  return new SearchRoutes({} as any, null, null, reader as any);
}

describe('GET /api/context/preview origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label} and never renders`, async () => {
      const rendered: Array<Record<string, unknown>> = [];
      const captured = captureResponse();
      captureGetHandler(previewRoutes(rendered), '/api/context/preview')(request({ project: 'app' }, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(403);
      expect(rendered).toHaveLength(0);
    });
  }
  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves the preview to ${label}`, async () => {
      const rendered: Array<Record<string, unknown>> = [];
      const captured = captureResponse();
      captureGetHandler(previewRoutes(rendered), '/api/context/preview')(request({ project: 'app' }, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(200);
      expect(rendered).toHaveLength(1);
      expect(captured.body()).toBe('PREVIEW_BODY');
    });
  }
});
