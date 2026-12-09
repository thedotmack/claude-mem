import { describe, it, expect, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { Request, Response } from 'express';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';

type Handler = (req: Request, res: Response) => void;

function captureGetHandlers(routes: SearchRoutes): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const app = {
    use: mock(() => {}),
    get: mock((path: string, handler: Handler) => {
      handlers.set(path, handler);
    }),
    post: mock(() => {}),
  };

  routes.setupRoutes(app as any);
  return handlers;
}

function makeResponse(): { res: Response; json: ReturnType<typeof mock>; status: ReturnType<typeof mock> } {
  const json = mock(() => {});
  const res = {
    headersSent: false,
    locals: {},
    json,
    status: mock((code: number) => {
      (res as any).statusCode = code;
      return res;
    }),
  } as any;
  return { res: res as Response, json, status: res.status };
}

function makeRequest(input: {
  path: string;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
}): Request {
  const headers = Object.fromEntries(
    Object.entries(input.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    path: input.path,
    query: input.query ?? {},
    body: {},
    get: (name: string) => headers[name.toLowerCase()],
  } as any;
}

function flushAsyncHandlers(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

function callHandler(handlers: Map<string, Handler>, path: string, req: Request, res: Response): void {
  const handler = handlers.get(path);
  if (!handler) throw new Error(`Handler not registered for ${path}`);
  handler(req, res);
}

describe('SearchRoutes platform-source headers', () => {
  it('forwards x-platform-source into representative search and timeline route options', async () => {
    const search = mock(async () => ({ route: 'search' }));
    const timeline = mock(async () => ({ route: 'timeline' }));
    const searchObservations = mock(async () => ({ route: 'observations' }));
    const getRecentContext = mock(async () => ({ route: 'recent-context' }));
    const getTimelineByQuery = mock(async () => ({ route: 'timeline-by-query' }));
    const findByFile = mock(async () => ({ observations: [], sessions: [], usedChroma: false }));

    const routes = new SearchRoutes({
      search,
      timeline,
      searchObservations,
      getRecentContext,
      getTimelineByQuery,
      getOrchestrator: () => ({ findByFile }),
      getFormatter: () => ({}),
    } as any);
    const handlers = captureGetHandlers(routes);

    const directRoutes: Array<[string, ReturnType<typeof mock>, Record<string, unknown>]> = [
      ['/api/search', search, { query: 'needle' }],
      ['/api/timeline', timeline, { query: 'needle' }],
      ['/api/search/observations', searchObservations, { query: 'needle' }],
      ['/api/context/recent', getRecentContext, { project: 'worktree', limit: '3' }],
      ['/api/timeline/by-query', getTimelineByQuery, { query: 'needle' }],
    ];

    for (const [path, targetMock, query] of directRoutes) {
      const response = makeResponse();
      callHandler(handlers, path, makeRequest({
        path,
        query,
        headers: { 'x-platform-source': 'Cursor' },
      }), response.res);
      await flushAsyncHandlers();

      expect(targetMock).toHaveBeenCalledWith(
        // The route passes a validated limit on as a number.
        expect.objectContaining({ ...query, ...(query.limit !== undefined && { limit: Number(query.limit) }), platformSource: 'cursor' }),
        ...(path === '/api/search' ? [expect.any(Object)] : [])
      );
    }

    const byFileResponse = makeResponse();
    callHandler(handlers, '/api/search/by-file', makeRequest({
      path: '/api/search/by-file',
      query: { filePath: 'src/search.ts' },
      headers: { 'x-platform-source': 'Cursor' },
    }), byFileResponse.res);
    await flushAsyncHandlers();

    expect(findByFile).toHaveBeenCalledWith(
      'src/search.ts',
      expect.objectContaining({ filePath: 'src/search.ts', platformSource: 'cursor' })
    );
  });

  it('keeps query platform source precedence over platform-source headers', async () => {
    const search = mock(async () => ({ route: 'search' }));
    const routes = new SearchRoutes({ search } as any);
    const handlers = captureGetHandlers(routes);
    const response = makeResponse();

    callHandler(handlers, '/api/search', makeRequest({
      path: '/api/search',
      query: { query: 'needle', platform_source: 'Codex' },
      headers: { 'x-claude-mem-platform-source': 'cursor' },
    }), response.res);
    await flushAsyncHandlers();

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'needle',
        platform_source: 'Codex',
        platformSource: 'codex',
      }),
      expect.any(Object)
    );
  });

  it('uses header and query platform source to scope rendered recent context rows', async () => {
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    const search = new SessionSearch(db);
    const project = 'recent-route-platform-scope';

    try {
      const claudeSessionDbId = store.createSDKSession('recent-claude-content', project, 'CLAUDE_RECENT_PROMPT', undefined, 'claude');
      store.ensureMemorySessionIdRegistered(claudeSessionDbId, 'recent-claude-memory');
      store.storeObservation('recent-claude-memory', project, {
        type: 'discovery',
        title: 'CLAUDE_RECENT_OBS',
        subtitle: null,
        facts: [],
        narrative: 'claude-only recent context',
        concepts: [],
        files_read: [],
        files_modified: [],
      }, 1);

      const cursorSessionDbId = store.createSDKSession('recent-cursor-content', project, 'CURSOR_RECENT_PROMPT', undefined, 'cursor');
      store.ensureMemorySessionIdRegistered(cursorSessionDbId, 'recent-cursor-memory');
      store.storeObservation('recent-cursor-memory', project, {
        type: 'discovery',
        title: 'CURSOR_RECENT_OBS',
        subtitle: null,
        facts: [],
        narrative: 'cursor-only recent context',
        concepts: [],
        files_read: [],
        files_modified: [],
      }, 1);

      const routes = new SearchRoutes(new SearchManager(
        search,
        store,
        null,
        new FormattingService(),
        new TimelineService(),
      ));
      const handlers = captureGetHandlers(routes);

      const requests = [
        makeRequest({
          path: '/api/context/recent',
          query: { project, limit: '10' },
          headers: { 'x-platform-source': 'Cursor' },
        }),
        makeRequest({
          path: '/api/context/recent',
          query: { project, limit: '10', platform_source: 'Cursor' },
        }),
      ];

      for (const req of requests) {
        const response = makeResponse();
        callHandler(handlers, '/api/context/recent', req, response.res);
        await flushAsyncHandlers();

        const payload = response.json.mock.calls[0][0] as any;
        const text = payload.content[0].text as string;
        expect(text).toContain('CURSOR_RECENT_PROMPT');
        expect(text).toContain('CURSOR_RECENT_OBS');
        expect(text).not.toContain('CLAUDE_RECENT_PROMPT');
        expect(text).not.toContain('CLAUDE_RECENT_OBS');
      }
    } finally {
      store.close();
    }
  });

  it('does not crash on a hostile deeply-nested or self-referential platformSource', async () => {
    const search = mock(async () => ({ route: 'search' }));
    const routes = new SearchRoutes({ search } as any);
    const handlers = captureGetHandlers(routes);

    // Untrusted query input: a nested array past the coercion depth cap and a
    // self-referential one. The old recursive platform-source coercion
    // (BaseRouteHandler.firstString) recursed on value[0] with no bound — the
    // cyclic case looped forever and overflowed the stack ("RangeError: Maximum
    // call stack size exceeded"). The request must instead coerce to the default
    // source and reach the handler, never throwing.
    let nested: unknown = 'cursor';
    for (let i = 0; i < 12; i++) nested = [nested];
    const cyclic: unknown[] = [];
    cyclic[0] = cyclic;

    for (const platformSource of [nested, cyclic]) {
      const response = makeResponse();
      expect(() => callHandler(handlers, '/api/search', makeRequest({
        path: '/api/search',
        query: { query: 'needle', platformSource },
      }), response.res)).not.toThrow();
      await flushAsyncHandlers();
    }

    // Both requests reached the search handler. With the old recursive
    // coercion the cyclic input overflowed the stack inside platform-source
    // parsing — before search() was ever called — so this would be 1, not 2.
    expect(search).toHaveBeenCalledTimes(2);
  });
});
