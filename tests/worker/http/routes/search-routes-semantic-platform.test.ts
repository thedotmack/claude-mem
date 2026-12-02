import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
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
      }), undefined, { keywordRecencyWindow: true });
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

  async function render(body: Record<string, unknown>): Promise<string> {
    const routes = new SearchRoutes({ search: mock(async () => ({ observations: [observation] })) } as any);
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
});

describe('/api/context/semantic observation filters', () => {
  const typesKey = 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES';
  const conceptsKey = 'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS';
  const query = 'semanticfiltertarget';
  const readSettingsFile = SettingsDefaultsManager.loadFromFile.bind(SettingsDefaultsManager);
  let store: SessionStore;
  let manager: SearchManager;
  let settingsSpy: ReturnType<typeof spyOn>;
  let modeSpy: ReturnType<typeof spyOn>;
  let oldEnv: Array<string | undefined>;

  beforeEach(() => {
    oldEnv = [process.env[typesKey], process.env[conceptsKey]];
    delete process.env[typesKey];
    delete process.env[conceptsKey];
    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    settingsSpy.mockReturnValue(SettingsDefaultsManager.getAllDefaults());
    modeSpy = spyOn(ModeManager.getInstance(), 'getActiveMode').mockReturnValue({
      observation_types: [{ id: 'discovery' }, { id: 'bugfix' }],
      observation_concepts: [{ id: 'how-it-works' }, { id: 'problem-solution' }],
    } as any);
    store = new SessionStore(':memory:');
    const sessionId = store.createSDKSession('filter-content', 'filter-project', 'filter test');
    store.ensureMemorySessionIdRegistered(sessionId, 'filter-memory');
    const ids: number[] = [];
    const now = Date.now();
    for (let index = 0; index < 24; index++) {
      const name = index === 0 ? 'legacy' : index < 21 ? `decoy${index}` : `allowed${index}`;
      ids.push(store.storeObservation('filter-memory', 'filter-project', {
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
    [typesKey, conceptsKey].forEach((key, index) => {
      if (oldEnv[index] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[index];
    });
  });

  async function render(settings: Record<string, string>, format = 'index'): Promise<{ context: string; count: number }> {
    const directory = mkdtempSync(join(tmpdir(), 'semantic-filters-'));
    try {
      const file = join(directory, 'settings.json');
      writeFileSync(file, JSON.stringify(settings));
      settingsSpy.mockReturnValue(readSettingsFile(file, false));
      const handler = captureSemanticHandler(new SearchRoutes(manager));
      const response = makeResponse();
      handler(makeRequest({ body: { q: query, project: 'filter-project', limit: 3, format } }), response.res);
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
});
