
import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Request, Response, RequestHandler } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import { CloudSyncRoutes } from '../../../../src/services/worker/http/routes/CloudSyncRoutes.js';
import type { CloudSyncStatus } from '../../../../src/services/sync/CloudSync.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];

function createMockReqRes(): { req: Partial<Request>; res: Partial<Response>; jsonSpy: ReturnType<typeof mock>; statusSpy: ReturnType<typeof mock> } {
  const jsonSpy = mock(() => {});
  const statusSpy = mock(() => ({ json: jsonSpy }));
  return {
    req: { path: '/api/sync/status', query: {} } as Partial<Request>,
    res: { json: jsonSpy, status: statusSpy, setHeader: mock(() => {}) } as unknown as Partial<Response>,
    jsonSpy,
    statusSpy,
  };
}

function buildHandler(routes: CloudSyncRoutes): (req: Request, res: Response) => void {
  let handler: ((req: Request, res: Response) => void) | undefined;
  const mockApp: any = {
    get: mock((path: string, h: (req: Request, res: Response) => void) => {
      if (path === '/api/sync/status') handler = h;
    }),
    post: mock(() => {}),
    delete: mock(() => {}),
    use: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  expect(handler).toBeDefined();
  return handler!;
}

async function invoke(
  handler: (req: Request, res: Response) => void,
  req: Partial<Request>,
  res: Partial<Response>,
  jsonSpy: ReturnType<typeof mock>,
): Promise<void> {
  handler(req as Request, res as Response);
  for (let index = 0; index < 100 && jsonSpy.mock.calls.length === 0; index++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}

describe('CloudSyncRoutes — POST /api/sync/setup/verify', () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const body = { expectedAccount: owner };
  const probe = mock(async () => ({
    configured: true, deviceId: 'private', hub: { reachable: true, error: 'private' },
  }));
  const connection = { workspaceSyncAccount: () => owner, statusWithHubProbe: probe };
  afterEach(() => probe.mockClear());

  async function verify(getCloudSync: () => unknown, payload: object = body, headers: Record<string, string> = {}) {
    const path = '/api/sync/setup/verify';
    const handlers: RequestHandler[] = [];
    new CloudSyncRoutes({ getCloudSync } as any).setupRoutes({
      get() {},
      post(route: string, ...chain: RequestHandler[]) { if (route === path) handlers.push(...chain); },
    } as any);
    expect(handlers.length).toBeGreaterThan(0);
    const { req, res, jsonSpy, statusSpy } = createMockReqRes();
    const header = (name: string) => name === 'host' ? '127.0.0.1:37777' : headers[name];
    Object.assign(req, { path, ip: '127.0.0.1', body: payload, headers, header, get: header, is: () => 'application/json' });
    const next = () => handlers.shift()!(req as Request, res as Response, next);
    await invoke(next, req, res, jsonSpy);
    return { res, jsonSpy, statusSpy };
  }

  it('returns only the authenticated connection result without the device or account', async () => {
    const matched = await verify(() => connection);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(matched.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(matched.jsonSpy).toHaveBeenCalledWith({ configured: true, hub: { reachable: true } });
    probe.mockResolvedValueOnce({ configured: true, deviceId: 'private', hub: { reachable: false, error: 'private' } });
    expect((await verify(() => connection)).jsonSpy).toHaveBeenCalledWith({ configured: true, hub: { reachable: false } });
    expect((await verify(() => null)).jsonSpy).toHaveBeenCalledWith({ configured: false });
  });

  it('guards browser origin, forwarded address, request shape and owner before probing', async () => {
    for (const headers of [{ origin: 'https://untrusted.example' }, { 'x-forwarded-for': '192.0.2.1' }]) {
      expect((await verify(() => connection, body, headers)).statusSpy).toHaveBeenCalledWith(403);
    }
    for (const invalid of [{}, { expectedAccount: 'invalid' }, { ...body, workspace: '/tmp' }]) {
      expect((await verify(() => connection, invalid)).statusSpy).toHaveBeenCalledWith(400);
    }
    const wrong = await verify(() => connection, { expectedAccount: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    expect(wrong.statusSpy).toHaveBeenCalledWith(409);
    expect(JSON.stringify(wrong.jsonSpy.mock.calls)).not.toContain(owner);
    expect(probe).not.toHaveBeenCalled();
  });

  it('guards browser origin, forwarded address, request shape and owner before probing', async () => {
    for (const headers of [{ origin: 'https://untrusted.example' }, { 'x-forwarded-for': '192.0.2.1' }]) {
      expect((await verify(() => connection, body, headers)).statusSpy).toHaveBeenCalledWith(403);
    }
    for (const invalid of [{}, { expectedAccount: 'invalid' }, { ...body, workspace: '/tmp' }]) {
      expect((await verify(() => connection, invalid)).statusSpy).toHaveBeenCalledWith(400);
    }
    const wrong = await verify(() => connection, { expectedAccount: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    expect(wrong.statusSpy).toHaveBeenCalledWith(409);
    expect(JSON.stringify(wrong.jsonSpy.mock.calls)).not.toContain(owner);
    expect(probe).not.toHaveBeenCalled();
  });

  it('does not approve a connection that changed during verification', async () => {
    const pending = [connection, null];
    expect((await verify(() => pending.shift())).statusSpy).toHaveBeenCalledWith(409);
  });
});

describe('CloudSyncRoutes — GET /api/sync/status', () => {
  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  it('probes through viewer sync without caching even when pending counts are zero', async () => {
    const status: CloudSyncStatus = {
      configured: true,
      deviceId: 'device-fixture',
      pending: { observations: 0, summaries: 0, prompts: 0, mutations: 0, tombstones: 0 },
      quarantine: { count: 0, latestReason: null },
      lastFlushAt: 1751990400000,
      lastError: null,
      hub: {
        checkedAt: 1751990400100,
        reachable: true,
        epoch: '10',
        headSeq: '20',
        projectedSeq: '20',
        error: null,
      },
    };
    const probe = mock(async () => status);
    const mockDbManager = {
      getCloudSync: () => ({}),
    };
    const handler = buildHandler(new CloudSyncRoutes(mockDbManager as any, { statusWithProbe: probe } as any));

    const { req, res, jsonSpy, statusSpy } = createMockReqRes();
    await invoke(handler, req, res, jsonSpy);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(jsonSpy).toHaveBeenCalledTimes(1);
    expect(jsonSpy).toHaveBeenCalledWith(status);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(statusSpy).not.toHaveBeenCalled(); // implicit 200
  });

  it('returns {configured: false} with 200 (not 500) when no service exists', async () => {
    const mockDbManager = {
      getCloudSync: () => null,
    };
    const handler = buildHandler(new CloudSyncRoutes(mockDbManager as any));

    const { req, res, jsonSpy, statusSpy } = createMockReqRes();
    await invoke(handler, req, res, jsonSpy);

    expect(jsonSpy).toHaveBeenCalledTimes(1);
    expect(jsonSpy).toHaveBeenCalledWith({ configured: false });
    expect(statusSpy).not.toHaveBeenCalled(); // no error status set
  });

});

describe('CloudSyncRoutes — GET /api/sync/bar', () => {
  async function bar(getCloudSync: () => unknown, headers: Record<string, string> = {}, viewerSync?: unknown) {
    const path = '/api/sync/bar';
    const handlers: RequestHandler[] = [];
    new CloudSyncRoutes({ getCloudSync } as any, viewerSync as any).setupRoutes({
      get(route: string, ...chain: RequestHandler[]) { if (route === path) handlers.push(...chain); },
      post() {},
    } as any);
    expect(handlers.length).toBe(2);
    const { req, res, jsonSpy, statusSpy } = createMockReqRes();
    const header = (name: string) => name === 'host' ? '127.0.0.1:37777' : headers[name];
    Object.assign(req, { path, ip: '127.0.0.1', headers, header, get: header });
    const next = () => handlers.shift()!(req as Request, res as Response, next);
    await invoke(next, req, res, jsonSpy);
    return { res, jsonSpy, statusSpy };
  }

  it('answers no local state for an install without a running Cloud Sync', async () => {
    expect((await bar(() => null)).jsonSpy).toHaveBeenCalledWith({ local: null, account: null });
  });

  it("reports this computer's state from memory, without probing the hub", async () => {
    const probe = mock(async () => ({}));
    const viewerSync = {
      statusWithProbe: probe,
      getSnapshot: () => ({ configured: true, state: 'catching-up', upload: { pending: 3, lastSuccessAt: 100, error: null }, download: { lastSuccessAt: 250 }, completeness: { pushQuarantine: 1, pullQuarantine: 2 } }),
    };
    const { jsonSpy } = await bar(() => ({}), {}, viewerSync);
    expect(probe).not.toHaveBeenCalled();
    expect(jsonSpy).toHaveBeenCalledWith({ local: { configured: true, state: 'catching-up', pending: 3, stuck: 3, lastSyncAt: 250 }, account: null });
  });

  it('refuses browser pages, which could read a signed add-a-card link', async () => {
    const { statusSpy } = await bar(() => ({}), { origin: 'http://localhost:3000' });
    expect(statusSpy).toHaveBeenCalledWith(403);
  });
});

describe('CloudSyncRoutes — verifyConnection rate limiter', () => {
  it('allows requests under the per-IP window limit', () => {
    const { verifyConnectionRateLimit } = require('../../../../src/services/worker/http/routes/CloudSyncRoutes.js');
    const ip = '127.0.0.1';
    for (let i = 0; i < 5; i++) {
      expect(verifyConnectionRateLimit(ip).allowed).toBe(true);
    }
  });

  it('refuses requests over the per-IP window limit', () => {
    const { verifyConnectionRateLimit } = require('../../../../src/services/worker/http/routes/CloudSyncRoutes.js');
    const ip = '127.0.0.1';
    for (let i = 0; i < 30; i++) verifyConnectionRateLimit(ip);
    expect(verifyConnectionRateLimit(ip).allowed).toBe(false);
  });

  it('different IPs are tracked independently', () => {
    const { verifyConnectionRateLimit } = require('../../../../src/services/worker/http/routes/CloudSyncRoutes.js');
    for (let i = 0; i < 30; i++) verifyConnectionRateLimit('127.0.0.1');
    expect(verifyConnectionRateLimit('127.0.0.1').allowed).toBe(false);
    expect(verifyConnectionRateLimit('127.0.0.2').allowed).toBe(true);
  });
});
