// POST /api/context/semantic resolves a caller-supplied `cwd` through
// getProjectContext, which runs `git` in that directory (findGitRepoRoot). The
// route stays open to localhost pages that name a project, like /api/search,
// but another browser page must not choose the folder that `git` runs in.
// Hooks, the CLI and the MCP server send no browser headers and keep working.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Request, Response } from 'express';
import * as projectName from '../../../../src/utils/project-name.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';

const WORKER_HOST = '127.0.0.1:37777';
const QUERY = 'Find relevant past work on the context reader retirement path';

/** Browser requests that must not resolve the caller's checkout. */
const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000', host: WORKER_HOST }],
  ['a same-site fetch with no Origin (no-cors from another localhost port)', { 'sec-fetch-site': 'same-site', host: WORKER_HOST }],
  ['a cross-site fetch with no Origin (an <img src> on a public page)', { 'sec-fetch-site': 'cross-site', host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/', host: WORKER_HOST }],
];

/** Callers that must keep resolving their checkout. */
const ALLOWED_HEADERS: Array<[string, Record<string, string>]> = [
  ['no browser headers (hooks, the CLI and the MCP tool)', {}],
  ['the viewer on the same loopback host and port', { origin: 'http://localhost:37777', referer: 'http://localhost:37777/', 'sec-fetch-site': 'same-origin', host: WORKER_HOST }],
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
    locals: {},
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

/** Mounts SearchRoutes on a fake app and runs the full chain for POST /api/context/semantic. */
function capturePostChain(routes: SearchRoutes): Array<(req: Request, res: Response, next: () => void) => void> {
  let chain: Array<(req: Request, res: Response, next: () => void) => void> | undefined;
  routes.setupRoutes({
    use: mock(() => {}),
    get: mock(() => {}),
    delete: mock(() => {}),
    post: mock((registered: string, ...handlers: Array<(req: Request, res: Response, next: () => void) => void>) => {
      if (registered === '/api/context/semantic') chain = handlers;
    }),
  } as any);
  if (!chain) throw new Error('route POST /api/context/semantic was not registered');
  return chain;
}

function runChain(chain: Array<(req: Request, res: Response, next: () => void) => void>, req: Request, res: Response): void {
  let index = 0;
  const next = (): void => {
    const handler = chain[index++];
    if (handler) handler(req, res, next);
  };
  next();
}

function request(body: Record<string, unknown>, headers: Record<string, string>): Request {
  return {
    body,
    query: {},
    headers,
    path: '/api/context/semantic',
    protocol: 'http',
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

let checkoutDir: string;
let projectContextSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  checkoutDir = mkdtempSync(path.join(tmpdir(), 'semantic-guard-'));
  projectContextSpy = spyOn(projectName, 'getProjectContext').mockReturnValue({ primary: 'app', allProjects: ['app'] } as any);
});

afterEach(() => {
  projectContextSpy.mockRestore();
  rmSync(checkoutDir, { recursive: true, force: true });
});

function routesWith(search = mock(async () => ({ observations: [] }))): SearchRoutes {
  return new SearchRoutes({ search } as any);
}

describe('POST /api/context/semantic cwd origin guard', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label} without resolving the checkout`, async () => {
      const search = mock(async () => ({ observations: [] }));
      const chain = capturePostChain(routesWith(search));
      const captured = captureResponse();

      runChain(chain, request({ q: QUERY, cwd: checkoutDir }, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(403);
      expect(captured.body()).toEqual(expect.objectContaining({ error: expect.any(String) }));
      expect(projectContextSpy).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
    });
  }

  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`resolves the checkout for ${label}`, async () => {
      const search = mock(async () => ({ observations: [] }));
      const chain = capturePostChain(routesWith(search));
      const captured = captureResponse();

      runChain(chain, request({ q: QUERY, cwd: checkoutDir }, headers), captured.res);
      await captured.done;

      expect(captured.statusCode()).toBe(200);
      expect(projectContextSpy).toHaveBeenCalledWith(checkoutDir);
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ project: 'app', projects: ['app'] }), undefined, { recencyWindow: true });
      expect(captured.body()).toEqual({ context: '', count: 0 });
    });
  }

  it('still serves a named project to another localhost page without touching the folder', async () => {
    const search = mock(async () => ({ observations: [] }));
    const chain = capturePostChain(routesWith(search));
    const captured = captureResponse();

    runChain(chain, request({ q: QUERY, project: 'app', cwd: checkoutDir }, { origin: 'http://localhost:3000', host: WORKER_HOST }), captured.res);
    await captured.done;

    expect(captured.statusCode()).toBe(200);
    expect(projectContextSpy).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ project: 'app' }), undefined, { recencyWindow: true });
  });
});
