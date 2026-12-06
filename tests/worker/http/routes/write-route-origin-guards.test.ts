import { describe, expect, it, mock } from 'bun:test';
import type { Request, Response } from 'express';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { LogsRoutes } from '../../../../src/services/worker/http/routes/LogsRoutes.js';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { MemoryIngestRoutes } from '../../../../src/services/worker/http/routes/MemoryIngestRoutes.js';
import { MemoryRoutes } from '../../../../src/services/worker/http/routes/MemoryRoutes.js';
import { AdvisorRoutes } from '../../../../src/services/worker/http/routes/AdvisorRoutes.js';
import { CorpusRoutes } from '../../../../src/services/worker/http/routes/CorpusRoutes.js';
import { DedupRoutes } from '../../../../src/services/worker/http/routes/DedupRoutes.js';
import { SessionRoutes } from '../../../../src/services/worker/http/routes/SessionRoutes.js';
import { WorkStateRoutes } from '../../../../src/services/worker/http/routes/WorkStateRoutes.js';

function createMockRes(): {
  res: Partial<Response>;
  jsonSpy: ReturnType<typeof mock>;
  statusSpy: ReturnType<typeof mock>;
} {
  const jsonSpy = mock(() => {});
  const statusSpy = mock(() => ({ json: jsonSpy }));
  const res: Partial<Response> = { json: jsonSpy, status: statusSpy, headersSent: false } as unknown as Partial<Response>;
  (res as any).send = mock(() => res);
  (res as any).setHeader = mock(() => res);
  (res as any).end = mock(() => undefined);
  // runLongCorpusWork subscribes to close events on both the response and the
  // client socket; the fake response needs EventEmitter-shaped methods.
  (res as any).on = mock(() => res);
  (res as any).off = mock(() => res);
  return { res, jsonSpy, statusSpy };
}

function createSocket() {
  return { on: mock(() => undefined), off: mock(() => undefined) };
}

/** Lets the async corpus handlers reach their JSON response before assertions. */
async function flushAsync(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** Mounts the route class on a fake express app and returns its last handler for a path. */
function captureHandler(
  routes: { setupRoutes: (app: any) => void },
  method: 'post' | 'get' | 'delete',
  path: string,
): (req: Request, res: Response) => void {
  let handler!: (req: Request, res: Response) => void;
  const mockApp: any = {
    get: mock(() => {}),
    post: mock((p: string, ...handlers: Array<(req: Request, res: Response) => void>) => {
      if (p === path) handler = handlers[handlers.length - 1];
    }),
    delete: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  if (!handler) throw new Error(`route ${method.toUpperCase()} ${path} was not registered`);
  return (req: Request, res: Response): void => handler(req, res);
}

function stubStore(overrides: Record<string, any> = {}) {
  const getSessionStore = mock(() => ({
    isDedupEnabled: () => true,
    resolveDedupCandidate: () => true,
    appendWorkStateEntry: mock(() => 1),
    getWorkStateEntries: () => [],
    ...overrides,
  }));
  return {
    dbManager: {
      getSessionStore,
      getCloudSync: () => null,
    } as any,
    getSessionStore,
  };
}

describe('POST /api/work-state/entries origin guard', () => {
  it('rejects a write from a different localhost origin before touching the store', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new WorkStateRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/work-state/entries');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      {
        body: { cwd: '/tmp/proj', list: 'release', fields: { task: 'ship it' } },
        headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
      } as unknown as Request,
      res as Response,
    );

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('origin') }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('allows an Origin-less write and a same-port browser write past the guard', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new WorkStateRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/work-state/entries');

    const originless = createMockRes();
    handler(
      { body: { cwd: '/tmp/proj', list: 'release', fields: { task: 'ship it' } }, headers: {} } as unknown as Request,
      originless.res as Response,
    );
    expect(statusSpyNot403(originless.statusSpy)).toBe(true);
    expect(getSessionStore).toHaveBeenCalledTimes(1);

    const samePort = createMockRes();
    handler(
      {
        body: { cwd: '/tmp/proj', list: 'release', fields: { task: 'ship it' } },
        headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
      } as unknown as Request,
      samePort.res as Response,
    );
    expect(statusSpyNot403(samePort.statusSpy)).toBe(true);
    expect(getSessionStore).toHaveBeenCalledTimes(2);
  });
});

function statusSpyNot403(spy: ReturnType<typeof mock>): boolean {
  return !spy.mock.calls.some((args: any[]) => args[0] === 403);
}

describe('POST /api/dedup/candidates/:id/resolve origin guard', () => {
  it('rejects a resolve from a different localhost origin before touching the store', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new DedupRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/dedup/candidates/:id/resolve');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      {
        params: { id: '7' },
        body: { status: 'distinct' },
        headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
      } as unknown as Request,
      res as Response,
    );

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('origin') }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('allows an Origin-less resolve past the guard', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new DedupRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/dedup/candidates/:id/resolve');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      { params: { id: '7' }, body: { status: 'distinct' }, headers: {} } as unknown as Request,
      res as Response,
    );
    expect(statusSpyNot403(statusSpy)).toBe(true);
    expect(getSessionStore).toHaveBeenCalledTimes(1);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ candidate: { id: 7, status: 'distinct' } }));
  });

  it('allows a same-port browser resolve and records the verdict', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new DedupRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/dedup/candidates/:id/resolve');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      {
        params: { id: '7' },
        body: { status: 'distinct' },
        headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
      } as unknown as Request,
      res as Response,
    );
    expect(statusSpyNot403(statusSpy)).toBe(true);
    expect(getSessionStore).toHaveBeenCalledTimes(1);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ candidate: { id: 7, status: 'distinct' } }));
  });
});

describe('POST /api/dedup/scan origin guard', () => {
  const scanResult = [{ project: 'acme', candidates: 3 }];

  it('rejects a scan from a different localhost origin before touching the store', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new DedupRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/dedup/scan');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      { body: {}, headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' } } as unknown as Request,
      res as Response,
    );

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('origin') }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  for (const [label, headers] of [
    ['an Origin-less scan', {}],
    ['a same-port browser scan', { origin: 'http://localhost:37777', host: '127.0.0.1:37777' }],
  ] as const) {
    it(`allows ${label} and runs the scan`, () => {
      const { dbManager, getSessionStore } = stubStore({ runDedupScan: () => scanResult });
      const routes = new DedupRoutes(dbManager);
      const handler = captureHandler(routes, 'post', '/api/dedup/scan');

      const { res, statusSpy, jsonSpy } = createMockRes();
      handler({ body: {}, headers } as unknown as Request, res as Response);

      expect(statusSpyNot403(statusSpy)).toBe(true);
      // isDedupEnabled + runDedupScan: both store reads prove the guard let
      // the request all the way through to the scan.
      expect(getSessionStore).toHaveBeenCalledTimes(2);
      expect(jsonSpy).toHaveBeenCalledWith({ scanned: scanResult });
    });
  }
});

describe('POST /api/corpus* origin guard', () => {
  // The registered express paths (with :name), not concrete URLs — the fake app
  // matches the registration string.
  const endpoints = [
    ['/api/corpus', { name: 'acme', types: ['feature'] }],
    ['/api/corpus/:name/rebuild', {}],
    ['/api/corpus/:name/prime', {}],
    ['/api/corpus/:name/query', { question: 'what changed?' }],
    ['/api/corpus/:name/reprime', {}],
  ] as const;

  for (const [path, body] of endpoints) {
    it(`rejects ${path} from a different localhost origin`, () => {
      const routes = new CorpusRoutes(
        { list: mock(() => []), read: mock(() => null), write: mock(() => {}) } as any,
        { build: mock(() => { throw new Error('the corpus work must not start'); }) } as any,
        { query: mock(() => { throw new Error('the corpus query must not start'); }) } as any,
      );
      const handler = captureHandler(routes, 'post', path);

      const { res, statusSpy, jsonSpy } = createMockRes();
      handler(
        {
          params: { name: 'acme' },
          body,
          headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
        } as unknown as Request,
        res as Response,
      );

      expect(statusSpy).toHaveBeenCalledWith(403);
      expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('origin') }));
    });
  }

  const passThroughOrigins = [
    ['an Origin-less request', {}],
    ['a same-port browser request', { origin: 'http://localhost:37777', host: '127.0.0.1:37777' }],
  ] as const;

  it('allows Origin-less and same-port build requests and runs the builder', async () => {
    const build = mock(async () => ({ observations: [], name: 'acme', stats: { observation_count: 0 } }));
    const routes = new CorpusRoutes(
      { list: mock(() => []), read: mock(() => null), write: mock(() => {}) } as any,
      { build } as any,
      {} as any,
    );
    const handler = captureHandler(routes, 'post', '/api/corpus');

    for (const [, headers] of passThroughOrigins) {
      const { res, statusSpy, jsonSpy } = createMockRes();
      handler(
        {
          body: { name: 'acme', types: ['feature'] },
          headers,
          socket: createSocket(),
        } as unknown as Request,
        res as Response,
      );
      await flushAsync();
      expect(statusSpyNot403(statusSpy)).toBe(true);
      expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ name: 'acme' }));
    }
    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenLastCalledWith('acme', '', expect.objectContaining({ types: ['feature'] }));
  });

  for (const [path, body] of endpoints.slice(1)) {
    it(`allows Origin-less and same-port ${path} requests and reads the corpus`, async () => {
      const read = mock(() => null);
      const routes = new CorpusRoutes(
        { list: mock(() => []), read, write: mock(() => {}) } as any,
        { build: mock(async () => { throw new Error('the corpus work must not start'); }) } as any,
        { query: mock(async () => { throw new Error('the corpus query must not start'); }) } as any,
      );
      const handler = captureHandler(routes, 'post', path);

      for (const [, headers] of passThroughOrigins) {
        const { res, statusSpy, jsonSpy } = createMockRes();
        handler(
          {
            params: { name: 'acme' },
            body,
            headers,
            socket: createSocket(),
          } as unknown as Request,
          res as Response,
        );
        await flushAsync();
        expect(statusSpyNot403(statusSpy)).toBe(true);
        // A missing corpus answers 404 after the store is read — the guard let
        // the request through and the handler did its own work.
        expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('not found') }));
      }
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith('acme');
    });
  }
});

describe('POST /api/advisor-calls origin guard', () => {
  const ingestBody = { contentSessionId: 's1', calls: [{ toolUseId: 't1', advice: 'x', occurredAtEpoch: 1 }] };

  it('rejects an ingest from a different localhost origin before the ingest runs', () => {
    const { dbManager, getSessionStore } = stubStore();
    const routes = new AdvisorRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/advisor-calls');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler(
      {
        body: ingestBody,
        headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
      } as unknown as Request,
      res as Response,
    );

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('origin') }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  for (const [label, headers] of [
    ['an Origin-less ingest', {}],
    ['a same-port browser ingest', { origin: 'http://localhost:37777', host: '127.0.0.1:37777' }],
  ] as const) {
    it(`allows ${label} and records the calls`, () => {
      const { dbManager, getSessionStore } = stubStore({
        createSDKSession: () => 42,
        isBeforeSessionDeletion: () => false,
        recordAdvisorCall: () => ({ inserted: true }),
      });
      const routes = new AdvisorRoutes(dbManager);
      const handler = captureHandler(routes, 'post', '/api/advisor-calls');

      const { res, statusSpy, jsonSpy } = createMockRes();
      handler({ body: ingestBody, headers, query: {} } as unknown as Request, res as Response);

      expect(statusSpyNot403(statusSpy)).toBe(true);
      expect(getSessionStore).toHaveBeenCalledTimes(1);
      expect(jsonSpy).toHaveBeenCalledWith({ status: 'stored', stored: 1, duplicates: 0, privateOnly: 0 });
    });
  }
});

/** SessionRoutes mounts its guards in the middleware chain (not inside the
 * handlers like the routes above), so its tests capture the whole chain off a
 * fake app and walk it the way express would. */
type ChainHandler = (req: any, res: any, next: () => void) => void;

function captureChain(routes: { setupRoutes: (app: any) => void }, path: string): ChainHandler[] {
  let handlers: ChainHandler[] = [];
  const mockApp: any = {
    get: mock(() => {}),
    post: mock((p: string, ...hs: ChainHandler[]) => {
      if (p === path) handlers = hs;
    }),
    delete: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  if (handlers.length === 0) throw new Error(`route POST ${path} was not registered`);
  return handlers;
}

function walkChain(handlers: ChainHandler[], req: Request, res: Response): void {
  let i = 0;
  const next = (): void => {
    if (i < handlers.length) {
      const handler = handlers[i++];
      handler(req, res, next);
    }
  };
  next();
}

function stubSessionManager() {
  return {
    getResumableSessionIds: mock(() => [] as number[]),
    getTotalQueueDepth: mock(() => 0),
    getActiveSessionCount: mock(() => 0),
  } as any;
}

describe('POST /api/processing origin guard', () => {
  const loopback = { ip: '127.0.0.1' };

  it('rejects an unpaced resume from a different localhost origin before the handler runs', () => {
    const sessionManager = stubSessionManager();
    const routes = new SessionRoutes(sessionManager, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const handlers = captureChain(routes, '/api/processing');

    const { res, statusSpy, jsonSpy } = createMockRes();
    walkChain(
      handlers,
      {
        body: { isProcessing: false },
        headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
        ...loopback,
      } as unknown as Request,
      res as Response,
    );

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith({ error: 'Session writes from a different localhost origin are not allowed' });
    // The unpaced operator resume is the mutation this route guards: a foreign
    // page must not reach it.
    expect(sessionManager.getResumableSessionIds).not.toHaveBeenCalled();
  });

  for (const [label, headers] of [
    ['an Origin-less resume', {}],
    ['a same-port browser resume', { origin: 'http://localhost:37777', host: '127.0.0.1:37777' }],
  ] as const) {
    it(`allows ${label} through the guard to the handler`, () => {
      const sessionManager = stubSessionManager();
      const routes = new SessionRoutes(sessionManager, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
      const handlers = captureChain(routes, '/api/processing');

      const { res, statusSpy, jsonSpy } = createMockRes();
      walkChain(handlers, { body: { isProcessing: false }, headers, ...loopback } as unknown as Request, res as Response);

      expect(statusSpyNot403(statusSpy)).toBe(true);
      expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok' }));
      expect(sessionManager.getResumableSessionIds).toHaveBeenCalledTimes(1);
    });
  }
});

const emptyImport = { sessions: [], summaries: [], observations: [], prompts: [] };

describe('POST /api/import origin guard', () => {
  it('rejects an import from a different localhost origin before touching the store', () => {
    const getSessionStore = mock(() => {
      throw new Error('the import must not reach the store');
    });
    const routes = new DataRoutes(
      null as any,
      { getSessionStore } as any,
      null as any,
      null as any,
      null as any,
      0,
    );
    const handler = captureHandler(routes, 'post', '/api/import');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: emptyImport,
      headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
    } as unknown as Request, res as Response);

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('origin'),
    }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('allows an Origin-less import and a same-port browser import', () => {
    const store = {};
    const getSessionStore = mock(() => store);
    const routes = new DataRoutes(
      null as any,
      { getSessionStore, getChromaSync: mock(() => null) } as any,
      null as any,
      null as any,
      null as any,
      0,
    );
    const handler = captureHandler(routes, 'post', '/api/import');

    const originless = createMockRes();
    handler({ body: emptyImport, headers: {} } as unknown as Request, originless.res as Response);
    expect(getSessionStore).toHaveBeenCalledTimes(1);
    expect(originless.statusSpy).not.toHaveBeenCalled();
    expect(originless.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true }));

    const samePort = createMockRes();
    handler({
      body: emptyImport,
      headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
    } as unknown as Request, samePort.res as Response);
    expect(getSessionStore).toHaveBeenCalledTimes(2);
    expect(samePort.statusSpy).not.toHaveBeenCalled();
    expect(samePort.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
});

function withIsolatedLog(run: (routes: LogsRoutes, logFile: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'logs-clear-origin-guard-'));
  const logFile = join(dir, 'claude-mem-test.log');
  try {
    const routes = new LogsRoutes();
    (routes as unknown as { getLogFilePath: () => string }).getLogFilePath = () => logFile;
    run(routes, logFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('POST /api/logs/clear origin guard', () => {
  it('rejects a clear from a different localhost origin without touching the log', () => {
    withIsolatedLog((routes, logFile) => {
      writeFileSync(logFile, 'existing log line\n', 'utf-8');
      const handler = captureHandler(routes, 'post', '/api/logs/clear');

      const { res, statusSpy, jsonSpy } = createMockRes();
      handler({
        headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
      } as unknown as Request, res as Response);

      expect(statusSpy).toHaveBeenCalledWith(403);
      expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.stringContaining('origin'),
      }));
      expect(readFileSync(logFile, 'utf-8')).toBe('existing log line\n');
    });
  });

  it('allows an Origin-less clear and a same-port browser clear', () => {
    withIsolatedLog((routes, logFile) => {
      const handler = captureHandler(routes, 'post', '/api/logs/clear');

      writeFileSync(logFile, 'first line\n', 'utf-8');
      const originless = createMockRes();
      handler({ headers: {} } as unknown as Request, originless.res as Response);
      expect(originless.statusSpy).not.toHaveBeenCalled();
      expect(originless.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: 'Log file cleared' }));
      expect(readFileSync(logFile, 'utf-8')).toBe('');

      writeFileSync(logFile, 'second line\n', 'utf-8');
      const samePort = createMockRes();
      handler({
        headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
      } as unknown as Request, samePort.res as Response);
      expect(samePort.statusSpy).not.toHaveBeenCalled();
      expect(samePort.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: 'Log file cleared' }));
      expect(readFileSync(logFile, 'utf-8')).toBe('');
    });
  });
});

describe('POST /api/mcp/toggle origin guard', () => {
  it('rejects a browser toggle from a different localhost origin', () => {
    const routes = new SettingsRoutes({} as any);
    const toggleSpy = mock(() => {});
    (routes as any).toggleMcp = toggleSpy;
    const handler = captureHandler(routes, 'post', '/api/mcp/toggle');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: { enabled: false },
      headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
    } as unknown as Request, res as Response);

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(toggleSpy).not.toHaveBeenCalled();
  });

  it('allows an Origin-less toggle and a same-port browser toggle', () => {
    const routes = new SettingsRoutes({} as any);
    const toggleSpy = mock(() => {});
    (routes as any).toggleMcp = toggleSpy;
    (routes as any).isMcpEnabled = () => true;
    const handler = captureHandler(routes, 'post', '/api/mcp/toggle');

    const originless = createMockRes();
    const local = {
      socket: { remoteAddress: '127.0.0.1' },
      header: (name: string) => name === 'host' ? '127.0.0.1:37777' : undefined,
    };
    handler({ ...local, body: { enabled: false }, headers: { host: '127.0.0.1:37777' } } as unknown as Request, originless.res as Response);
    expect(toggleSpy).toHaveBeenCalledWith(false);
    expect(originless.statusSpy).not.toHaveBeenCalled();

    const samePort = createMockRes();
    handler({
      ...local,
      body: { enabled: true },
      headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
    } as unknown as Request, samePort.res as Response);
    expect(toggleSpy).toHaveBeenCalledWith(true);
    expect(samePort.statusSpy).not.toHaveBeenCalled();

    toggleSpy.mockClear();
    const remote = createMockRes();
    handler({
      ...local, ip: '127.0.0.1', socket: { remoteAddress: '192.0.2.10' },
      body: { enabled: false }, headers: { host: '127.0.0.1:37777' },
    } as unknown as Request, remote.res as Response);
    expect(remote.statusSpy).toHaveBeenCalledWith(403);
    expect(toggleSpy).not.toHaveBeenCalled();
  });
});

function stubIngestDbManager() {
  const getSessionStore = mock(() => {
    throw new Error('the ingest must not reach the store');
  });
  return {
    dbManager: {
      getSessionStore,
      getCloudSync: () => null,
      getChromaSync: () => null,
    } as any,
    getSessionStore,
  };
}

describe('POST /api/memory/ingest origin guard', () => {
  it('rejects an ingest from a different localhost origin before touching the store', () => {
    const { dbManager, getSessionStore } = stubIngestDbManager();
    const routes = new MemoryIngestRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/memory/ingest');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: { source: '/any/tree' },
      headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
    } as unknown as Request, res as Response);

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('origin'),
    }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('lets an Origin-less ingest past the guard (it fails later on its own validation)', () => {
    const { dbManager, getSessionStore } = stubIngestDbManager();
    const routes = new MemoryIngestRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/memory/ingest');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: {},
      headers: {},
    } as unknown as Request, res as Response);

    // The guard passed: the handler answered with its own 400
    // ("source is required"), not the guard's 403.
    expect(statusSpy).not.toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('source'),
    }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('lets a same-port browser ingest past the guard', () => {
    const { dbManager, getSessionStore } = stubIngestDbManager();
    const routes = new MemoryIngestRoutes(dbManager);
    const handler = captureHandler(routes, 'post', '/api/memory/ingest');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: {},
      headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
    } as unknown as Request, res as Response);

    expect(statusSpy).not.toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('source'),
    }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });
});

function stubSaveDbManager() {
  const getSessionStore = mock(() => ({
    getOrCreateManualSession: () => 42,
    storeObservation: () => ({ id: 7, mergedIntoExisting: false, createdAtEpoch: 123 }),
  }));
  return {
    dbManager: {
      getSessionStore,
      getCloudSync: () => null,
      getChromaSync: () => null,
    } as any,
    getSessionStore,
  };
}

describe('POST /api/memory/save origin guard', () => {
  it('rejects a save from a different localhost origin before touching the store', () => {
    const { dbManager, getSessionStore } = stubSaveDbManager();
    getSessionStore.mockImplementation(() => {
      throw new Error('the save must not reach the store');
    });
    const routes = new MemoryRoutes(dbManager, 'default-project');
    const handler = captureHandler(routes, 'post', '/api/memory/save');

    const { res, statusSpy, jsonSpy } = createMockRes();
    handler({
      body: { text: 'a note a page should not be able to plant' },
      headers: { origin: 'http://localhost:3000', host: '127.0.0.1:37777' },
    } as unknown as Request, res as Response);

    expect(statusSpy).toHaveBeenCalledWith(403);
    expect(jsonSpy).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('origin'),
    }));
    expect(getSessionStore).not.toHaveBeenCalled();
  });

  it('allows an Origin-less save and a same-port browser save', () => {
    const { dbManager, getSessionStore } = stubSaveDbManager();
    const routes = new MemoryRoutes(dbManager, 'default-project');
    const handler = captureHandler(routes, 'post', '/api/memory/save');

    const originless = createMockRes();
    handler({
      body: { text: 'remember the deploy checklist' },
      headers: {},
    } as unknown as Request, originless.res as Response);
    expect(getSessionStore).toHaveBeenCalledTimes(1);
    expect(originless.statusSpy).not.toHaveBeenCalled();
    expect(originless.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true, id: 7 }));

    const samePort = createMockRes();
    handler({
      body: { text: 'remember the rollback steps' },
      headers: { origin: 'http://localhost:37777', host: '127.0.0.1:37777' },
    } as unknown as Request, samePort.res as Response);
    expect(getSessionStore).toHaveBeenCalledTimes(2);
    expect(samePort.statusSpy).not.toHaveBeenCalled();
    expect(samePort.jsonSpy).toHaveBeenCalledWith(expect.objectContaining({ success: true, id: 7 }));
  });
});
