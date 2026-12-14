// Branch-scoped search runs `git` in the checkout the caller's head names.
// Another browser page must not choose that directory, so search, timeline and
// semantic context drop the head for a foreign browser request, as
// /api/context/inject refuses one. Hooks, the CLI and the MCP tool send no
// browser headers and keep their branch scope.
import { describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';

const WORKER_HOST = '127.0.0.1:37777';
const HEAD = { headRepo: '/some/checkout', headBranch: 'feature', headSha: 'a'.repeat(40), headRefs: '0123456789abcdef' };
const HEAD_KEYS = ['headRepo', 'headBranch', 'headSha', 'headRefs'];

const FOREIGN: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000', host: WORKER_HOST }],
  ['a no-cors fetch from another localhost port', { 'sec-fetch-site': 'same-site', host: WORKER_HOST }],
  ['an <img src> on a public page', { 'sec-fetch-site': 'cross-site', host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/', host: WORKER_HOST }],
];

function captureResponse() {
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const res = {
    headersSent: false,
    locals: {},
    setHeader: () => res,
    status() { return res; },
    json(payload: unknown) { (res as any).body = payload; finish(); return res; },
    send() { finish(); return res; },
    once: () => res,
    on: () => res,
  } as unknown as Response;
  return { res, done };
}

function routesWith(calls: Array<Record<string, any>>) {
  const searchManager = {
    search: mock(async (args: Record<string, any>) => { calls.push(args); return { content: [], observations: [] }; }),
    timeline: mock(async (args: Record<string, any>) => { calls.push(args); return { content: [] }; }),
    getMeaningSearchStatus: mock(async () => ({ state: 'ready', indexed: 0, total: 0 })),
  };
  const handlers = new Map<string, (req: Request, res: Response) => void>();
  const register = (method: string) => mock((path: string, ...fns: Array<(req: Request, res: Response) => void>) => {
    handlers.set(`${method} ${path}`, fns[fns.length - 1]);
  });
  new SearchRoutes(searchManager as any).setupRoutes({
    use: mock(() => {}), get: register('GET'), post: register('POST'), delete: mock(() => {}),
  } as any);
  return handlers;
}

function request(headers: Record<string, string>, query: Record<string, string>, body?: Record<string, unknown>): Request {
  return { query, body, headers, path: '/', get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

async function run(route: string, headers: Record<string, string>): Promise<Record<string, any>> {
  const calls: Array<Record<string, any>> = [];
  const handler = routesWith(calls).get(route);
  if (!handler) throw new Error(`${route} was not registered`);
  const { res, done } = captureResponse();
  const isPost = route.startsWith('POST');
  handler(request(headers, isPost ? {} : { query: 'auth', ...HEAD }, isPost ? { q: 'how does the login session refresh work', ...HEAD } : undefined), res);
  await done;
  if (calls.length !== 1) throw new Error(JSON.stringify((res as any).body));
  return calls[0];
}

describe('branch head from a browser page', () => {
  for (const route of ['GET /api/search', 'GET /api/timeline']) {
    for (const [label, headers] of FOREIGN) {
      it(`${route} ignores the head from ${label}`, async () => {
        const args = await run(route, headers);
        for (const key of HEAD_KEYS) expect(args[key]).toBeUndefined();
      });
    }
    it(`${route} keeps the head from hooks and the MCP tool`, async () => {
      const args = await run(route, {});
      expect(args.headRepo).toBe(HEAD.headRepo);
      expect(args.headBranch).toBe(HEAD.headBranch);
    });
  }

  it('semantic context ignores the head from another browser page', async () => {
    const args = await run('POST /api/context/semantic', FOREIGN[1][1]);
    for (const key of HEAD_KEYS) expect(args[key]).toBeUndefined();
  });

  it('semantic context keeps the head from the hook', async () => {
    const args = await run('POST /api/context/semantic', {});
    expect(args.headRepo).toBe(HEAD.headRepo);
  });
});
