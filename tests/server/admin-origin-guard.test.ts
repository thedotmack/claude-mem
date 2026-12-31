// The worker's admin routes (/api/admin/restart, /api/admin/shutdown,
// /api/admin/doctor) and GET /api/settings/dependency-health answer any
// loopback caller with requireLocalhost only, which checks req.ip and never
// looks at the browser headers. Worker CORS admits every http://localhost:*
// page, so another page on this machine (a dev server, an npm postinstall
// page) could restart or stop the worker and read the unfiltered dependency
// snapshot. The sibling state-changing routes refuse a foreign browser page
// (isForeignLoopbackBrowserWrite / isForeignBrowserRead); these routes now do
// the same, while origin-less callers (the CLI, hooks, the restart page's
// same-origin fetch) keep working.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { Server, type ServerOptions } from '../../src/services/server/Server.js';
import { buildWorkerOriginPolicy } from '../../src/services/worker/http/middleware.js';
import { listenOnEphemeralPort } from '../helpers/ephemeral-port.js';

const WORKER_HOST = '127.0.0.1:37777';

const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { origin: 'http://localhost:3000' }],
  ['a same-site fetch with no Origin', { 'sec-fetch-site': 'same-site' }],
  ['a cross-site fetch with no Origin', { 'sec-fetch-site': 'cross-site' }],
  ['a foreign Referer with no Origin', { referer: 'http://localhost:3000/' }],
];

let spies: ReturnType<typeof spyOn>[] = [];
let server: Server | null = null;

beforeEach(() => {
  spies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
    // flushResponseThen() ends the worker once the response is sent; its
    // process.exit/process.kill would end the test runner (SIGKILL on Windows).
    spyOn(process, 'exit').mockImplementation(() => undefined as never),
    spyOn(process, 'kill').mockImplementation(() => true),
  ];
});

afterEach(async () => {
  spies.forEach(spy => spy.mockRestore());
  if (server?.getHttpServer()) {
    try { await server.close(); } catch {}
  }
  server = null;
});

function adminOptions(): ServerOptions {
  return {
    getInitializationComplete: () => true,
    getMcpReady: () => true,
    onShutdown: () => Promise.resolve(),
    onRestart: () => Promise.resolve(),
    workerPath: '/test/worker-service.cjs',
    getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    originPolicy: buildWorkerOriginPolicy({}),
  };
}

async function startAdminServer(): Promise<number> {
  server = new Server(adminOptions());
  return listenOnEphemeralPort(server);
}

describe('admin routes and dependency-health refuse foreign browser pages', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`refuses /api/admin/restart from ${label}`, async () => {
      const port = await startAdminServer();
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/restart`, { method: 'POST', headers });
      expect(response.status).toBe(403);
    });

    it(`refuses /api/admin/shutdown from ${label}`, async () => {
      const port = await startAdminServer();
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/shutdown`, { method: 'POST', headers });
      expect(response.status).toBe(403);
    });

    it(`refuses /api/admin/doctor from ${label}`, async () => {
      const port = await startAdminServer();
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/doctor`, { headers });
      expect(response.status).toBe(403);
    });
  }

  it('keeps /api/admin/restart working for an origin-less caller (the CLI)', async () => {
    const port = await startAdminServer();
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/restart`, { method: 'POST' });
    expect(response.status).toBe(200);
  });

  it('keeps /api/admin/doctor working for an origin-less caller (claude-mem doctor)', async () => {
    const port = await startAdminServer();
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/doctor`);
    expect(response.status).toBe(200);
  });

  it('keeps /api/admin/restart working for the viewer\'s own same-origin page', async () => {
    const port = await startAdminServer();
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/restart`, {
      method: 'POST',
      headers: {
        origin: `http://127.0.0.1:${port}`,
        referer: `http://127.0.0.1:${port}/restart`,
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(response.status).toBe(200);
  });
});

describe('GET /api/settings/dependency-health refuses foreign browser pages', () => {
  async function callDependencyHealth(headers: Record<string, string>): Promise<number> {
    const { SettingsRoutes } = await import('../../src/services/worker/http/routes/SettingsRoutes.js');
    const route = new SettingsRoutes(undefined as any, undefined, '');
    let handler: any;
    const app: any = {
      get: (path: string, h: any) => { if (path === '/api/settings/dependency-health') handler = h; },
      post: () => {},
      delete: () => {},
      use: () => {},
    };
    route.setupRoutes(app);
    let status = 200;
    const res: any = {
      headersSent: false,
      setHeader: () => res,
      status(code: number) { status = code; return res; },
      json: () => res,
      send: () => res,
      end: () => res,
      on: () => res,
      off: () => res,
    };
    const req: any = {
      headers,
      query: {},
      path: '/api/settings/dependency-health',
      get: (name: string) => headers[name.toLowerCase()],
    };
    handler(req, res);
    await new Promise(resolve => setTimeout(resolve, 0));
    return status;
  }

  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`refuses ${label}`, async () => {
      expect(await callDependencyHealth({ ...headers, host: WORKER_HOST })).toBe(403);
    });
  }

  it('keeps an origin-less caller working (claude-mem doctor)', async () => {
    expect(await callDependencyHealth({})).toBe(200);
  });

  it('keeps the viewer\'s own same-origin read working', async () => {
    expect(await callDependencyHealth({ origin: 'http://localhost:37777', host: WORKER_HOST, 'sec-fetch-site': 'same-origin' })).toBe(200);
  });
});
