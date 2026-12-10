import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import express, { type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { HOOK_TIMEOUTS } from '../../../../src/shared/hook-constants.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';

type SemanticHandler = (req: Request, res: Response) => void;

function captureSemanticHandler(routes: SearchRoutes): SemanticHandler {
  let middleware: ((req: Request, res: Response, next: () => void) => void) | undefined;
  let handler: SemanticHandler | undefined;
  const app = {
    use: mock(() => {}),
    get: mock(() => {}),
    post: mock((path: string, ...rest: any[]) => {
      if (path !== '/api/context/semantic') return;
      if (rest.length === 1) {
        handler = rest[0];
      } else {
        middleware = rest[0];
        handler = rest[1];
      }
    }),
  };

  routes.setupRoutes(app as any);
  if (!handler) throw new Error('Failed to capture /api/context/semantic handler');

  return (req: Request, res: Response): void => {
    if (!middleware) {
      handler!(req, res);
      return;
    }

    let nextCalled = false;
    middleware(req, res, () => { nextCalled = true; });
    if (nextCalled) handler!(req, res);
  };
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
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
}): Request {
  const headers = Object.fromEntries(
    Object.entries(input.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    path: '/api/context/semantic',
    body: input.body ?? {},
    query: input.query ?? {},
    get: (name: string) => headers[name.toLowerCase()],
  } as any;
}

function flushAsyncHandlers(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

const LONG_QUERY = 'Find relevant platform scoped semantic context memories for this project';

describe('/api/context/semantic platform scoping', () => {
  const cases: Array<[string, {
    body?: Record<string, unknown>;
    query?: Record<string, unknown>;
    headers?: Record<string, string>;
  }]> = [
    ['body platformSource', { body: { platformSource: 'Cursor' } }],
    ['body platform_source', { body: { platform_source: 'cursor' } }],
    ['query platform_source', { query: { platform_source: 'cursor' } }],
    ['x-platform-source header', { headers: { 'x-platform-source': 'cursor' } }],
  ];

  for (const [label, request] of cases) {
    it(`forwards ${label} into SearchManager.search`, async () => {
      const search = mock(async (options: Record<string, unknown>) => {
        if (options.platformSource !== 'cursor') {
          return {
            observations: [{
              title: 'CLAUDE_CROSS_PLATFORM_OBS',
              narrative: 'wrong platform',
              created_at: '2026-06-01T00:00:00.000Z',
            }],
          };
        }

        return {
          observations: [{
            title: 'CURSOR_SCOPED_OBS',
            narrative: 'cursor platform result',
            created_at: '2026-06-02T00:00:00.000Z',
          }],
        };
      });
      const routes = new SearchRoutes({ search } as any);
      const handler = captureSemanticHandler(routes);
      const response = makeResponse();

      handler(makeRequest({
        ...request,
        body: { q: LONG_QUERY, project: 'semantic-platform-project', ...(request.body ?? {}) },
      }), response.res);
      await flushAsyncHandlers();

      expect(search).toHaveBeenCalledWith(expect.objectContaining({
        query: LONG_QUERY,
        type: 'observations',
        project: 'semantic-platform-project',
        platformSource: 'cursor',
        format: 'json',
      }), undefined, { recencyWindow: true });
      expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));
      const body = (response.json as any).mock.calls[0][0] as { context: string };
      expect(body.context).toContain('CURSOR_SCOPED_OBS');
      expect(body.context).not.toContain('CLAUDE_CROSS_PLATFORM_OBS');
    });
  }
});

describe('/api/context/semantic format', () => {
  const LONG_QUERY = 'Find relevant semantic context memories to inject for this prompt';
  const observation = {
    id: 4118,
    title: 'Semantic injection renders narratives',
    subtitle: 'Index format is opt-in',
    narrative: 'NARRATIVE_BODY',
    created_at: '2026-10-04T00:00:00.000Z',
  };

  async function render(body: Record<string, unknown>, obs: typeof observation = observation): Promise<string> {
    const routes = new SearchRoutes({ search: mock(async () => ({ observations: [obs] })) } as any);
    const handler = captureSemanticHandler(routes);
    const response = makeResponse();
    handler(makeRequest({ body: { q: LONG_QUERY, ...body } }), response.res);
    await flushAsyncHandlers();
    return ((response.json as any).mock.calls[0][0] as { context: string }).context;
  }

  it('renders full narratives when no format is given', async () => {
    const context = await render({});
    expect(context).toContain('### Semantic injection renders narratives (2026-10-04)');
    expect(context).toContain('NARRATIVE_BODY');
  });

  it('renders id, title and subtitle with a get_observations pointer for format=index', async () => {
    const context = await render({ format: 'index' });
    expect(context).toContain('- #4118 Semantic injection renders narratives — Index format is opt-in (2026-10-04)');
    expect(context).toContain('get_observations');
    expect(context).not.toContain('NARRATIVE_BODY');
  });

  it('strips echoed field labels from stored titles and subtitles for format=index', async () => {
    const context = await render({ format: 'index' }, {
      ...observation,
      title: '**title**: Legacy title',
      subtitle: '**subtitle**: Legacy subtitle',
    });
    expect(context).toContain('- #4118 Legacy title — Legacy subtitle (2026-10-04)');
    expect(context).not.toContain('**title**:');
    expect(context).not.toContain('**subtitle**:');
  });

  it('falls back to Observation for a null stored title in format=index', async () => {
    const context = await render({ format: 'index' }, {
      ...observation,
      title: null,
      subtitle: null,
    } as any);
    expect(context).toContain('- #4118 Observation (2026-10-04)');
  });
});

describe('/api/context/semantic observation filters', () => {
  const typesKey = 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES';
  const conceptsKey = 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS';
  const capKey = 'CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION';
  const envKeys = [typesKey, conceptsKey, capKey];
  const query = 'semanticfiltertarget';
  const readSettingsFile = SettingsDefaultsManager.loadFromFile.bind(SettingsDefaultsManager);
  let store: SessionStore;
  let manager: SearchManager;
  let settingsSpy: ReturnType<typeof spyOn>;
  let modeSpy: ReturnType<typeof spyOn>;
  let oldEnv: Array<string | undefined>;

  beforeEach(() => {
    oldEnv = envKeys.map(key => process.env[key]);
    for (const key of envKeys) delete process.env[key];
    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    settingsSpy.mockReturnValue(SettingsDefaultsManager.getAllDefaults());
    modeSpy = spyOn(ModeManager.getInstance(), 'getActiveMode').mockReturnValue({
      observation_types: [{ id: 'discovery' }, { id: 'bugfix' }],
      observation_concepts: [{ id: 'how-it-works' }, { id: 'problem-solution' }],
    } as any);
    store = new SessionStore(':memory:');
    const otherSessionsByRank = new Map([[5, 'filter-second'], [8, 'filter-third']]);
    for (const memoryId of ['filter-memory', ...otherSessionsByRank.values()]) {
      const sessionId = store.createSDKSession(`content-${memoryId}`, 'filter-project', 'filter test');
      store.ensureMemorySessionIdRegistered(sessionId, memoryId);
    }
    const ids: number[] = [];
    const now = Date.now();
    for (let index = 0; index < 24; index++) {
      const name = index === 0 ? 'legacy' : index < 21 ? `decoy${index}` : `allowed${index}`;
      ids.push(store.storeObservation(otherSessionsByRank.get(index) ?? 'filter-memory', 'filter-project', {
        type: index === 0 ? 'legacy-type' : index < 21 ? 'discovery' : 'bugfix',
        title: `${query} ${name}`, subtitle: null, narrative: `Details for ${name}`,
        facts: [], concepts: [index === 0 ? 'old-concept' : index < 21 ? 'how-it-works' : 'problem-solution'],
        files_read: [], files_modified: [],
      }, index + 1, 0, now - index * 1000, undefined, { skipTitleDedup: true }).id);
    }
    const chroma = {
      async queryChroma(_query: string, limit: number) {
        const ranked = ids.slice(0, limit);
        return {
          ids: ranked, distances: ranked.map(() => 0.1),
          metadatas: ranked.map(id => ({ sqlite_id: id, doc_type: 'observation',
            project: 'filter-project', created_at_epoch: now })),
        };
      },
    };
    manager = new SearchManager(new SessionSearch(store.db), store, chroma as any, {} as any, {} as any);
  });

  afterEach(() => {
    store.close();
    settingsSpy.mockRestore();
    modeSpy.mockRestore();
    envKeys.forEach((key, index) => {
      if (oldEnv[index] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[index];
    });
  });

  async function render(settings: Record<string, string>, format = 'index', limit = 3): Promise<{ context: string; count: number }> {
    const directory = mkdtempSync(join(tmpdir(), 'semantic-filters-'));
    try {
      const file = join(directory, 'settings.json');
      writeFileSync(file, JSON.stringify(settings));
      settingsSpy.mockReturnValue(readSettingsFile(file, false));
      const handler = captureSemanticHandler(new SearchRoutes(manager));
      const response = makeResponse();
      handler(makeRequest({ body: { q: query, project: 'filter-project', limit, format } }), response.res);
      await flushAsyncHandlers();
      expect(response.json).toHaveBeenCalledTimes(1);
      return (response.json as any).mock.calls[0][0];
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  function expectAllowedRows(result: { context: string; count: number }): void {
    expect(result.count).toBe(3);
    for (const index of [21, 22, 23]) expect(result.context).toContain(`allowed${index}`);
    expect(result.context).not.toContain('decoy');
    expect(result.context).not.toContain('legacy');
  }

  it.each(['index', 'narrative'])('keeps empty filter settings byte-identical in %s format', async format => {
    const unconfigured = await render({}, format);
    expect(unconfigured.context).toContain('legacy');
    expect(await render({ [typesKey]: '', [conceptsKey]: '' }, format)).toEqual(unconfigured);
  });

  it('refills the limit after a type filter removes the leading semantic and keyword matches', async () => {
    expectAllowedRows(await render({ [typesKey]: 'bugfix' }));
  });

  it('applies concept selection before the narrative result limit', async () => {
    expectAllowedRows(await render({ [conceptsKey]: 'problem-solution' }, 'narrative'));
  });

  it('discards configured ids outside the active mode while retaining valid selections', async () => {
    expectAllowedRows(await render({ [typesKey]: 'legacy-type, bugfix', [conceptsKey]: 'old-concept, problem-solution' }));
  });

  it('uses the active mode when every configured id is obsolete', async () => {
    const result = await render({ [typesKey]: 'legacy-type' });
    expect(result.count).toBe(3);
    expect(result.context).toContain('decoy');
    expect(result.context).not.toContain('legacy');
  });

  it('gives environment filters precedence over persisted settings', async () => {
    process.env[typesKey] = 'bugfix';
    expectAllowedRows(await render({ [typesKey]: 'discovery' }));
  });

  it.each(['index', 'narrative'])('keeps the default ranking and exact output when the per-session cap is zero in %s format', async format => {
    const search = spyOn(manager, 'search');
    const unconfigured = await render({}, format, 5);
    expect(unconfigured.context).toContain('decoy4');
    expect(unconfigured.context).not.toContain('decoy5');
    expect(await render({ [capKey]: '0' }, format, 5)).toEqual(unconfigured);
    expect(search.mock.calls.map(([options]) => options.limit)).toEqual(['5', '5']);
  });

  function renderedTitles(context: string): Array<string | undefined> {
    return context.split('\n')
      .filter(line => line.startsWith('- #') || line.startsWith('### '))
      .map(line => line.match(/\b(legacy|decoy\d+)\b/)?.[1]);
  }

  it.each(['index', 'narrative'])('selects from more sessions in rank order with a per-session cap of one in %s format', async format => {
    const search = spyOn(manager, 'search');
    const result = await render({ [capKey]: '1' }, format);
    expect(renderedTitles(result.context)).toEqual(['legacy', 'decoy5', 'decoy8']);
    expect(result.count).toBe(3);
    expect(search.mock.calls.map(([options]) => options.limit)).toEqual(['9']);
  });

  it('takes the requested output limit after keeping up to two matches from each session', async () => {
    const result = await render({ [capKey]: '2' });
    expect(renderedTitles(result.context)).toEqual(['legacy', 'decoy1', 'decoy5']);
    expect(result.count).toBe(3);
  });

  it('bounds the requested candidates and reports how many distinct matches were rendered', async () => {
    const search = spyOn(manager, 'search');
    const result = await render({ [capKey]: '1' }, 'index', 8);
    expect(search.mock.calls.map(([options]) => options.limit)).toEqual(['20']);
    expect(result.count).toBe(3);
    expect(renderedTitles(result.context)).toEqual(['legacy', 'decoy5', 'decoy8']);
  });

  it('lets the environment disable the cap in persisted settings', async () => {
    const unconfigured = await render({});
    process.env[capKey] = '0';
    expect(await render({ [capKey]: '1' })).toEqual(unconfigured);
  });
});

describe('/api/context/semantic Chroma budget', () => {
  const query = 'deadlinefallbackfixture';
  let store: SessionStore;
  let handler: SemanticHandler;
  let queryChroma: ReturnType<typeof mock>;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    const now = Date.now();
    [
      ['recent scoped keyword match', 'deadline-project', 'claude', now],
      ['old keyword match', 'deadline-project', 'claude', now - 2 * 86_400_000],
      ['foreign project keyword match', 'foreign-project', 'claude', now],
      ['foreign source keyword match', 'deadline-project', 'codex', now],
    ].forEach(([title, project, platform, time], index) => {
      const session = store.createSDKSession(`request-${index}`, String(project), 'test', undefined, String(platform));
      store.ensureMemorySessionIdRegistered(session, `memory-${index}`);
      store.storeObservation(`memory-${index}`, String(project), {
        type: 'discovery', title: `${query} ${title}`, subtitle: null,
        narrative: `Fixture for ${query}`, facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, Number(time), undefined, { skipTitleDedup: true });
    });
    // Stalls before a transport read completes (e.g. starting the sidecar).
    // Search must leave the connection alone and still deliver the SQLite row.
    queryChroma = mock(async (..._args: unknown[]) => new Promise<never>(() => {}));
    const manager = new SearchManager(
      new SessionSearch(store.db), store, { queryChroma } as any, {} as any, {} as any, 86_400_000,
    );
    handler = captureSemanticHandler(new SearchRoutes(manager));
  });

  afterEach(() => store.close());

  function send(budgetMs: unknown, callerWaitMs: number): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('semantic reply missed the caller deadline')), callerWaitMs);
      let status = 200;
      const res = {
        headersSent: false,
        locals: {},
        json: (body: unknown) => { clearTimeout(timer); resolve({ status, body }); },
        status: (code: number) => { status = code; return res; },
      } as any;
      handler(makeRequest({ body: { q: query, project: 'deadline-project', platformSource: 'claude', budgetMs } }), res);
    });
  }

  it('returns scoped FTS5 results before the caller gives up on a stalled sidecar', async () => {
    const deadline = Date.now() + 1_000;
    const { status, body } = await send(1_000, 1_000);
    expect(status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.context).toContain('recent scoped keyword match');
    expect(body.context).not.toContain('old keyword match');
    expect(body.context).not.toContain('foreign');
    expect(queryChroma).toHaveBeenCalledTimes(1);
    expect(Number(queryChroma.mock.calls[0][5])).toBeLessThan(deadline);
  });

  it('returns scoped fallback over HTTP with a stalled sidecar and a delayed SQLite read', async () => {
    const search = new SessionSearch(store.db);
    const searchObservations = mock(async (...args: Parameters<SessionSearch['searchObservations']>) => {
      await Bun.sleep(125);
      return search.searchObservations(...args);
    });
    const manager = new SearchManager(
      search, store, { queryChroma } as any, {} as any, {} as any, 86_400_000,
      { searchObservations } as any,
    );
    const app = express();
    app.use(express.json());
    new SearchRoutes(manager).setupRoutes(app);
    const server = await new Promise<Server>((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
      const callerBudgetMs = 1_750;
      const res = await fetch(`http://127.0.0.1:${address.port}/api/context/semantic`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          q: query, project: 'deadline-project', platformSource: 'claude',
          budgetMs: callerBudgetMs,
        }),
        signal: AbortSignal.timeout(callerBudgetMs),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.count).toBe(1);
      expect(body.context).toContain('recent scoped keyword match');
      expect(body.context).not.toContain('old keyword match');
      expect(body.context).not.toContain('foreign');
      expect(queryChroma).toHaveBeenCalledTimes(1);
      expect(searchObservations).toHaveBeenCalledTimes(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('does not contact Chroma when the fallback reserve exhausts the budget', async () => {
    const { status, body } = await send(0, 500);
    expect(status).toBe(200);
    expect(body.count).toBe(1);
    expect(queryChroma).not.toHaveBeenCalled();
  });

  it('applies the budget on the worker clock, keeping back the fallback reserve', async () => {
    queryChroma.mockImplementationOnce(async () => ({ ids: [], distances: [], metadatas: [] }));
    const startedAt = Date.now();
    const { status } = await send(HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX, 500);
    expect(status).toBe(200);
    const chromaDeadline = Number(queryChroma.mock.calls[0][5]);
    expect(chromaDeadline).toBeGreaterThanOrEqual(startedAt + HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX - 500);
    expect(chromaDeadline).toBeLessThanOrEqual(Date.now() + HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX - 500);
  });

  it('rejects a budget longer than the hook ever waits', async () => {
    const { status, body } = await send(HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX + 1, 500);
    expect(status).toBe(400);
    expect(body.error).toBe('ValidationError');
    expect(queryChroma).not.toHaveBeenCalled();
  });

  it('rejects malformed budget values without running either search leg', async () => {
    const { status, body } = await send('1000', 500);
    expect(status).toBe(400);
    expect(body.error).toBe('ValidationError');
    expect(queryChroma).not.toHaveBeenCalled();
  });
});

describe('/api/context/semantic keyword leg', () => {
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => {
    store.close();
  });

  it('runs a long prompt keyword read on the context reader, not the worker event loop', async () => {
    const sessionId = store.createSDKSession('semantic-reader-content', 'semantic-reader-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sessionId, 'semantic-reader-memory');
    const now = Date.now();
    const targetId = store.storeObservation('semantic-reader-memory', 'semantic-reader-project', {
      type: 'discovery',
      title: 'Keyword target survives long prompts',
      subtitle: null,
      narrative: 'Found through the keyword leg.',
      facts: [],
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0, now).id;

    const reads: Array<Record<string, unknown>> = [];
    const reader = {
      async searchObservations(_query: string, options: Record<string, unknown>) {
        reads.push(options);
        return store.getObservationsByIds([targetId], {});
      },
      async searchSessions() { return []; },
      async searchUserPrompts() { return []; },
    };
    const chroma = {
      async queryChroma(_query: string, limit: number) {
        return {
          ids: [targetId],
          distances: [0.1],
          metadatas: [{ sqlite_id: targetId, doc_type: 'observation',
            project: 'semantic-reader-project', created_at_epoch: now }],
        };
      },
    };
    const mainThreadRead = spyOn(search, 'searchObservations');
    try {
      const manager = new SearchManager(search, store, chroma as any, {} as any, {} as any,
        undefined, reader as any);
      const handler = captureSemanticHandler(new SearchRoutes(manager));
      const response = makeResponse();
      const longPrompt = `${Array.from({ length: 80 }, (_, index) => `pasted${index}`).join(' ')} keyword target`;

      handler(makeRequest({
        body: { q: longPrompt, project: 'semantic-reader-project', limit: 5 },
      }), response.res);
      for (let turn = 0; turn < 10 && response.json.mock.calls.length === 0; turn++) {
        await flushAsyncHandlers();
      }

      expect(mainThreadRead).not.toHaveBeenCalled();
      expect(reads).toHaveLength(1);
      expect(reads[0]).toEqual(expect.objectContaining({ limit: 100, orderBy: 'relevance' }));
      expect(response.json).toHaveBeenCalledTimes(1);
      expect((response.json as any).mock.calls[0][0]).toEqual(expect.objectContaining({ count: 1 }));
    } finally {
      mainThreadRead.mockRestore();
    }
  });
});

describe('/api/context/semantic legacy stored label echo', () => {
  const query = 'legacylabelquery find the stored legacy title';
  let store: SessionStore;
  let handler: SemanticHandler;
  let storedId: number;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    const now = Date.now();
    const session = store.createSDKSession('legacy-label-content', 'legacy-label-project', 'test');
    store.ensureMemorySessionIdRegistered(session, 'legacy-label-memory');
    storedId = store.storeObservation('legacy-label-memory', 'legacy-label-project', {
      type: 'discovery', title: '**title**: legacylabelquery legacy title',
      subtitle: '**subtitle**: Legacy subtitle', narrative: 'Legacy narrative body',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, now, undefined, { skipTitleDedup: true }).id;
    const chroma = {
      async queryChroma(_query: string, _limit: number) {
        return {
          ids: [storedId], distances: [0.1],
          metadatas: [{ sqlite_id: storedId, doc_type: 'observation', project: 'legacy-label-project', created_at_epoch: now }],
        };
      },
    };
    const manager = new SearchManager(new SessionSearch(store.db), store, chroma as any, {} as any, {} as any);
    handler = captureSemanticHandler(new SearchRoutes(manager));
  });

  afterEach(() => store.close());

  async function renderLegacy(format?: string): Promise<string> {
    const response = makeResponse();
    handler(makeRequest({ body: { q: query, project: 'legacy-label-project', ...(format ? { format } : {}) } }), response.res);
    await flushAsyncHandlers();
    expect(response.json).toHaveBeenCalledTimes(1);
    return ((response.json as any).mock.calls[0][0] as { context: string }).context;
  }

  it('renders a pre-fix stored title clean in index format', async () => {
    const context = await renderLegacy('index');
    expect(context).toContain(`- #${storedId} legacylabelquery legacy title — Legacy subtitle (`);
    expect(context).not.toContain('**title**:');
    expect(context).not.toContain('**subtitle**:');
  });

  it('renders a pre-fix stored title clean in narrative format', async () => {
    const context = await renderLegacy();
    expect(context).toContain('### legacylabelquery legacy title (');
    expect(context).not.toContain('**title**:');
    expect(context).toContain('Legacy narrative body');
  });
});
