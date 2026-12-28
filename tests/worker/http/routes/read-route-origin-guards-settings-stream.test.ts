// Two worker reads that a co-resident browser page must not reach:
//
//   GET /api/settings  — returns the (secret-masked) settings document. Its
//                        sibling /api/settings/metadata already refuses a
//                        foreign browser read (SettingsRoutes.ts) and so do
//                        the work-state and context-inject reads
//                        (read-route-origin-guards.test.ts), but the GET that
//                        returns the config itself was left open.
//   GET /stream        — an SSE feed. The handler immediately adds the caller
//                        and pushes `initial_load` (the project catalog and
//                        sync status), so a page served anywhere that can open
//                        an EventSource reads the live feed. No guard applies
//                        today.
//
// Both are reads, so the guard is isForeignBrowserRead: a `no-cors` fetch or an
// `<img src>` sends no Origin, so it also refuses a foreign Referer and a
// same-site/cross-site fetch with neither header. Hooks, the CLI and the MCP
// server send no browser headers; the viewer is same-origin. Those keep working.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { EventEmitter } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Application, Request, Response } from 'express';
import { SSEBroadcaster } from '../../../../src/services/worker/SSEBroadcaster.js';
import { ViewerRoutes } from '../../../../src/services/worker/http/routes/ViewerRoutes.js';
import { SettingsRoutes } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import type { DatabaseManager } from '../../../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { paths } from '../../../../src/shared/paths.js';

const WORKER_HOST = '127.0.0.1:37777';

/** Browser requests that must not reach the settings read or the event feed. */
const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { Origin: 'http://localhost:3000', Host: WORKER_HOST }],
  ['a same-site fetch with no Origin (no-cors from another localhost port)', { 'Sec-Fetch-Site': 'same-site', Host: WORKER_HOST }],
  ['a cross-site fetch with no Origin (an <img src> on a public page)', { 'Sec-Fetch-Site': 'cross-site', Host: WORKER_HOST }],
  ['a foreign Referer with no Origin', { Referer: 'http://localhost:3000/', Host: WORKER_HOST }],
];

/** Callers that must keep working: hooks/CLI/MCP send no browser headers; the viewer is same-origin or on the LAN. */
const ALLOWED_HEADERS: Array<[string, Record<string, string>]> = [
  ['no browser headers (hooks, the CLI and the MCP tool)', { Host: WORKER_HOST }],
  ['the viewer on the same loopback host and port', { Origin: 'http://127.0.0.1:37777', Referer: 'http://127.0.0.1:37777/', 'Sec-Fetch-Site': 'same-origin', Host: WORKER_HOST }],
  ['the viewer reached on the LAN (Host + Referer name the same address)', { Host: '192.0.2.10:43100', Referer: 'http://192.0.2.10:43100/viewer.html' }],
];

const settingsFile = paths.settings();

function settingsServer(): (run: (url: string, headers: Record<string, string>) => Promise<Response>) => Promise<void> {
  const app = express();
  app.use(express.json());
  new SettingsRoutes({} as never, () => undefined).setupRoutes(app);
  return async run => {
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      await run(`http://127.0.0.1:${address.port}/api/settings`, {});
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  };
}

describe('GET /api/settings origin guard', () => {
  let prior: string | undefined;
  beforeEach(() => {
    try { prior = readFileSync(settingsFile, 'utf-8'); }
    catch { prior = undefined; }
  });
  afterEach(() => {
    if (prior === undefined) rmSync(settingsFile, { force: true });
    else writeFileSync(settingsFile, prior);
  });

  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label}`, async () => {
      await settingsServer()(async (url, _ignored) => {
        const response = await fetch(url, { headers });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual(expect.objectContaining({ error: expect.any(String) }));
      });
    });
  }

  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`serves the settings document (secret-masked) for ${label}`, async () => {
      await settingsServer()(async (url, _ignored) => {
        const response = await fetch(url, { headers });
        expect(response.status).toBe(200);
      });
    });
  }
});

describe('GET /stream origin guard', () => {
  class Viewer extends EventEmitter {
    readonly frames: string[] = [];
    destroyed = false;
    writableEnded = false;
    statusCode = 200;
    setHeader() { return this; }
    status(code: number) { this.statusCode = code; return this; }
    json() { return this; }
    write(frame: string): boolean { this.frames.push(frame); return true; }
    destroy() { this.destroyed = true; this.emit('close'); return this; }
    asResponse(): Response { return this as unknown as Response; }
  }

  function streamHandler(): (req: Request, res: Response) => void {
    const broadcaster = new SSEBroadcaster();
    let stream!: (req: Request, res: Response) => void;
    const routes = new ViewerRoutes(broadcaster, {
      getSessionStore: () => ({ getProjectCatalog: () => ({ projects: ['project'], sources: ['claude-code'], projectsBySource: {} }) }),
    } as unknown as DatabaseManager, {
      isAnySessionProcessing: async () => false,
      getTotalActiveWork: async () => 0,
    } as unknown as SessionManager);
    routes.setupRoutes({
      use() {},
      get(path: string, handler: typeof stream) { if (path === '/stream') stream = handler; },
    } as unknown as Application);
    return stream;
  }

  // Let the handler's initial async status reads settle, with no wall-clock sleep.
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));

  function request(headers: Record<string, string>): Request {
    // Express lowercases header names; the mock must too, or the guard's
    // `req.headers.origin` lookup misses and a foreign page reads as allowed.
    const lowered: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) lowered[name.toLowerCase()] = value;
    const get = (name: string) => lowered[name.toLowerCase()];
    return { path: '/stream', protocol: 'http', headers: lowered, get } as unknown as Request;
  }

  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    it(`answers 403 to ${label} without opening a feed`, async () => {
      const viewer = new Viewer();
      const handler = streamHandler();

      handler(request(headers), viewer.asResponse());
      await settled();

      expect(viewer.frames).toEqual([]);
      expect(viewer.statusCode).toBe(403);
    });
  }

  for (const [label, headers] of ALLOWED_HEADERS) {
    it(`opens the feed for ${label}`, async () => {
      const viewer = new Viewer();
      const handler = streamHandler();

      handler(request(headers), viewer.asResponse());
      await settled();

      expect(viewer.statusCode).toBe(200);
      expect(viewer.frames.join('')).toContain('initial_load');
      viewer.destroy();
    });
  }
});
