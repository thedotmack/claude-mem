import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';

type Method = 'get' | 'post' | 'delete';

function captureRoute(routes: DataRoutes, method: Method, targetPath: string): (req: Request, res: Response) => void {
  let middleware: ((req: Request, res: Response, next: () => void) => void) | undefined;
  let handler: ((req: Request, res: Response) => void) | undefined;
  const register = mock((path: string, ...rest: any[]) => {
    if (path !== targetPath) return;
    if (rest.length === 1) {
      handler = rest[0];
    } else {
      middleware = rest[0];
      handler = rest[1];
    }
  });
  const app = {
    get: method === 'get' ? register : mock(() => {}),
    post: method === 'post' ? register : mock(() => {}),
    delete: method === 'delete' ? register : mock(() => {}),
  };

  routes.setupRoutes(app as any);
  if (!handler) throw new Error(`Handler not registered for ${method.toUpperCase()} ${targetPath}`);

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
  params?: Record<string, string>;
  headers?: Record<string, string>;
}): Request {
  const headers = Object.fromEntries(
    Object.entries(input.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    path: '/test',
    body: input.body ?? {},
    query: input.query ?? {},
    params: input.params ?? {},
    get: (name: string) => headers[name.toLowerCase()],
  } as any;
}

function insertPrompt(
  store: SessionStore,
  sessionDbId: number,
  contentSessionId: string,
  promptText: string,
  createdAtEpoch: number
): number {
  const result = store.db.prepare(`
    INSERT INTO user_prompts
    (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionDbId, contentSessionId, 1, promptText, new Date(createdAtEpoch).toISOString(), createdAtEpoch);
  return Number(result.lastInsertRowid);
}

describe('DataRoutes platform-scoped hydration', () => {
  let store: SessionStore;
  let routes: DataRoutes;
  const project = 'data-route-platform-scope';
  const contentSessionId = 'shared-data-route-raw-id';
  const filePath = 'src/shared-platform-file.ts';

  beforeEach(() => {
    store = new SessionStore(':memory:');
    routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store } as any,
      {} as any,
      {} as any,
      {} as any,
      Date.now(),
    );
  });

  afterEach(() => {
    store.close();
  });

  function seedPlatformRows() {
    const baseEpoch = Date.UTC(2024, 2, 1, 0, 0, 0);
    const ids = {} as Record<'claude' | 'cursor', { observationId: number; summaryId: number; promptId: number }>;
    for (const [platform, offset] of [['claude', 0], ['cursor', 1_000]] as const) {
      const sessionDbId = store.createSDKSession(contentSessionId, project, `${platform} prompt`, undefined, platform);
      const memorySessionId = `${platform}-data-route-memory`;
      store.ensureMemorySessionIdRegistered(sessionDbId, memorySessionId);
      const epoch = baseEpoch + offset;
      const observation = store.storeObservation(
        memorySessionId,
        project,
        {
          type: 'discovery',
          title: `${platform.toUpperCase()}_ROUTE_OBS`,
          subtitle: null,
          facts: [],
          narrative: `${platform} route observation`,
          concepts: [],
          files_read: [filePath],
          files_modified: [],
        },
        1,
        0,
        epoch
      );
      const summary = store.storeSummary(
        memorySessionId,
        project,
        {
          request: `${platform.toUpperCase()}_ROUTE_SUMMARY`,
          investigated: '',
          learned: '',
          completed: '',
          next_steps: '',
          notes: null,
        },
        1,
        0,
        epoch
      );
      ids[platform] = {
        observationId: observation.id,
        summaryId: summary.id,
        promptId: insertPrompt(store, sessionDbId, contentSessionId, `${platform.toUpperCase()}_ROUTE_PROMPT`, epoch),
      };
    }
    return ids;
  }

  it('shows only linked tool IDs and names within the selected session and raw project scope', () => {
    const ids = seedPlatformRows();
    const observationId = ids.claude.observationId;
    const second = store.storeObservation('claude-data-route-memory', project, {
      type: 'discovery', title: 'Second finding', subtitle: null, narrative: 'Same batch',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now());
    function link(toolUseId: string, platformSource = 'claude', session = contentSessionId, source = project) {
      const id = store.upsertToolUse({ contentSessionId: session, platformSource, toolUseId, project: source,
        toolName: 'Read', toolInput: 'private input', toolResponse: 'private output' });
      store.linkToolUsesToObservation({ contentSessionId: session, platformSource, toolUseIds: [toolUseId],
        observationId, batchObservationIds: [observationId, second.id] });
      return { id, tool_name: 'Read' };
    }
    const refs = Array.from({ length: 6 }, (_, i) => link(`call-${i}`));
    // Older calls have only their original observation_id. Never infer a second link for them.
    store.db.run("DELETE FROM tool_use_observation_batches WHERE tool_use_id = 'call-5'");
    link('wrong-platform', 'cursor');
    link('another-session', 'claude', 'other');
    link('another-project', 'claude', contentSessionId, 'other');
    const batch = captureRoute(routes, 'post', '/api/observations/batch');
    function read(options: Record<string, unknown>) {
      const response = makeResponse();
      batch(makeRequest({ body: { ids: [observationId], countAccess: false, includeToolUseRefs: true, ...options } }), response.res);
      return response.json.mock.calls[0][0];
    }
    const [selected] = read({ project: project.toUpperCase() });
    expect(selected.id).toBe(observationId);
    expect(selected.tool_use_refs).toEqual(refs.slice(1).reverse());
    expect(selected.more_tool_uses).toBe(true);
    const [later] = read({ ids: [second.id], project });
    expect(later.tool_use_refs).toEqual(refs.slice(0, 5).reverse());
    expect(later.more_tool_uses).toBe(false);
    expect(read({})[0].tool_use_refs).toEqual(selected.tool_use_refs);
    expect(read({ includeToolUseRefs: false })[0]).not.toHaveProperty('tool_use_refs');
    expect(read({ platformSource: 'cursor' })).toEqual([]);
    // A partial merge makes this observation visible without adopting the source project's raw calls.
    store.db.run('UPDATE observations SET merged_into_project = ? WHERE id IN (?, ?)', ['target', observationId, second.id]);
    expect(read({ project: 'target' })[0]).not.toHaveProperty('tool_use_refs');
    expect(read({ ids: [second.id], project: 'target' })[0]).not.toHaveProperty('tool_use_refs');
  });

  it('scopes batch observations, summaries, prompts, and by-file results by platform', () => {
    const ids = seedPlatformRows();

    const batchHandler = captureRoute(routes, 'post', '/api/observations/batch');
    const batchResponse = makeResponse();
    batchHandler(makeRequest({
      body: {
        ids: [ids.claude.observationId, ids.cursor.observationId],
        platform_source: 'cursor',
      },
    }), batchResponse.res);
    expect(batchResponse.json).toHaveBeenCalledWith([
      expect.objectContaining({ id: ids.cursor.observationId, title: 'CURSOR_ROUTE_OBS' }),
    ]);

    const sessionHandler = captureRoute(routes, 'get', '/api/session/:id');
    const sessionResponse = makeResponse();
    sessionHandler(makeRequest({
      params: { id: String(ids.claude.summaryId) },
      query: { platformSource: 'cursor' },
    }), sessionResponse.res);
    expect(sessionResponse.status).toHaveBeenCalledWith(404);

    const promptHandler = captureRoute(routes, 'get', '/api/prompt/:id');
    const promptResponse = makeResponse();
    promptHandler(makeRequest({
      params: { id: String(ids.claude.promptId) },
      query: { platform_source: 'cursor' },
    }), promptResponse.res);
    expect(promptResponse.status).toHaveBeenCalledWith(404);

    const byFileHandler = captureRoute(routes, 'get', '/api/observations/by-file');
    const byFileResponse = makeResponse();
    byFileHandler(makeRequest({
      query: { path: filePath, projects: project },
      headers: { 'x-platform-source': 'cursor' },
    }), byFileResponse.res);
    expect(byFileResponse.json).toHaveBeenCalledWith({
      observations: [
        expect.objectContaining({ id: ids.cursor.observationId, title: 'CURSOR_ROUTE_OBS' }),
      ],
      count: 1,
    });
  });

  it('scopes single observation lookup by requested platform', () => {
    const ids = seedPlatformRows();
    const handler = captureRoute(routes, 'get', '/api/observation/:id');

    const mismatchResponse = makeResponse();
    handler(makeRequest({
      params: { id: String(ids.claude.observationId) },
      query: { platformSource: 'cursor' },
    }), mismatchResponse.res);
    expect(mismatchResponse.status).toHaveBeenCalledWith(404);

    const matchResponse = makeResponse();
    handler(makeRequest({
      params: { id: String(ids.cursor.observationId) },
      headers: { 'x-claude-mem-platform-source': 'cursor' },
    }), matchResponse.res);
    expect(matchResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ id: ids.cursor.observationId, title: 'CURSOR_ROUTE_OBS' })
    );
  });
});
