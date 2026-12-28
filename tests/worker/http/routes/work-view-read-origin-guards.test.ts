// Work-view reads must refuse a co-resident browser page on another localhost
// port. Worker CORS admits localhost origins, so a cross-origin fetch (or a
// no-cors/same-site fetch without an Origin) can read the snapshot, evidence and
// live events unless the route itself applies the read-origin guard.
// The setup page's reads are onboarding and are left as they are here.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import type { SetupScan } from '../../../../src/services/prompt-import/setup-scan.js';

const SECRET_PROMPT = 'private typed prompt that must not leak';

let directory: string;
let source: Database;
let routes: WorkViewRoutes;
let server: Server;
let origin: string;
let controllers: AbortController[];

const fakeSetupScan = {
  state: () => ({ phase: 'done', done: true, recentPrompts: [{ text: SECRET_PROMPT, at: new Date().toISOString() }] }),
  subscribe: () => () => {},
  setLocalExtractor: () => {},
  setExtractor: () => {},
} as unknown as SetupScan;

const GUARDED_ROUTES: Array<[string, string]> = [
  ['work-view snapshot', '/api/work-view'],
  ['work-view overview', '/api/work-view/overview'],
  ['work-view diagnostics', '/api/work-view/diagnostics'],
  ['work-view evidence', '/api/work-view/evidence/work-state/1'],
];

const SETUP_ROUTES: Array<[string, string]> = [
  ['setup scan', '/api/setup/scan'],
  ['setup state', '/api/setup/state'],
];

/** Browser requests from another localhost page that must not reach these reads. */
const FOREIGN_BROWSER_HEADERS: Array<[string, Record<string, string>]> = [
  ['another localhost Origin', { Origin: 'http://localhost:3000' }],
  ['a same-site fetch with no Origin (no-cors from another localhost port)', { 'Sec-Fetch-Site': 'same-site' }],
  ['a cross-site fetch with no Origin (an <img src> on a public page)', { 'Sec-Fetch-Site': 'cross-site' }],
  ['a foreign Referer with no Origin', { Referer: 'http://localhost:3000/' }],
];

/** Callers that must keep working: CLI/hooks/installer send no browser headers; the viewer is same-origin. */
function allowedHeaders(): Array<[string, () => Record<string, string>]> {
  return [
    ['no browser headers (CLI, hooks, the installer)', () => ({})],
    ['the viewer on the same origin', () => ({ Origin: origin, Referer: `${origin}/`, 'Sec-Fetch-Site': 'same-origin' })],
  ];
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'work-view-read-origin-'));
  const databasePath = join(directory, 'source.db');
  const store = new SessionStore(databasePath);
  store.close();
  source = new Database(databasePath);
  source.exec(`CREATE TABLE IF NOT EXISTS work_state_entries (
    id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at TEXT, created_at_epoch INTEGER)`);
  source.prepare(`INSERT INTO work_state_entries (id, project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    1, 'example-project', 'example-work',
    JSON.stringify({ task: 'Build the local viewer', status: 'done', request_id: 'viewer-request', human_request: 'Build a local work viewer', request_complete: true, outcome: 'The local viewer is ready to use.' }),
    new Date().toISOString(), Date.now(),
  );
  routes = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'review.db'), pollIntervalMs: 20,
    humanCopy: null, ledgerDir: null, autoRefresh: null,
    setupStatePath: join(directory, 'setup-state.json'), setupScan: fakeSetupScan,
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
  controllers = [];
});

afterEach(async () => {
  controllers.forEach(controller => controller.abort());
  routes.close();
  source.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  // The read worker terminates asynchronously; let its file handles close before cleanup.
  for (let attempt = 0; attempt < 30; attempt++) {
    try { rmSync(directory, { recursive: true, force: true }); break; }
    catch { await Bun.sleep(100); }
  }
});

describe('work-view read origin guards', () => {
  for (const [label, headers] of FOREIGN_BROWSER_HEADERS) {
    for (const [name, path] of GUARDED_ROUTES) {
      it(`refuses ${name} from ${label}`, async () => {
        const response = await fetch(`${origin}${path}`, { headers });
        expect(response.status).toBe(403);
        const body = await response.text();
        expect(body).toContain('"error"');
      });
    }

    it(`refuses the request detail read from ${label}`, async () => {
      // The detail path only needs any request shape; the guard runs before the handler.
      const response = await fetch(`${origin}/api/work-view/requests/unknown`, { headers });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(expect.objectContaining({ error: expect.any(String) }));
    });

    it(`refuses the event stream from ${label} without opening a stream`, async () => {
      const response = await fetch(`${origin}/api/work-view/events`, { headers });
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type') ?? '').not.toContain('text/event-stream');
      expect(await response.json()).toEqual(expect.objectContaining({ error: expect.any(String) }));
    });
  }

  for (const [label, headersFor] of allowedHeaders()) {
    it(`serves the guarded reads for ${label}`, async () => {
      const allowed = headersFor();
      for (const [name, path] of GUARDED_ROUTES) {
        const response = await fetch(`${origin}${path}`, { headers: allowed });
        if (response.status !== 200) throw new Error(`${name} answered ${response.status}: ${await response.text()}`);
      }

      const snapshot = await (await fetch(`${origin}/api/work-view`, { headers: allowed })).json();
      const id = snapshot.humanRequests?.[0]?.id;
      expect(typeof id).toBe('string');
      const detail = await fetch(`${origin}/api/work-view/requests/${encodeURIComponent(id)}`, { headers: allowed });
      expect(detail.status).toBe(200);

      const controller = new AbortController();
      controllers.push(controller);
      const stream = await fetch(`${origin}/api/work-view/events`, { headers: allowed, signal: controller.signal });
      expect(stream.status).toBe(200);
      expect(stream.headers.get('content-type') ?? '').toContain('text/event-stream');
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';
      while (!received.includes('event: work-view')) {
        const part = await reader.read();
        if (part.done) break;
        received += decoder.decode(part.value, { stream: true });
      }
      expect(received).toContain('event: work-view');
      controller.abort();
    });
  }

  it('still serves the setup page reads to the setup page and the installer', async () => {
    for (const [name, path] of SETUP_ROUTES) {
      const installer = await fetch(`${origin}${path}`);
      if (installer.status !== 200) throw new Error(`${name} answered ${installer.status} to the installer`);
      const page = await fetch(`${origin}${path}`, { headers: { Origin: origin, Referer: `${origin}/`, 'Sec-Fetch-Site': 'same-origin' } });
      if (page.status !== 200) throw new Error(`${name} answered ${page.status} to the setup page`);
      if (name === 'setup scan') expect(await page.text()).toContain(SECRET_PROMPT);
    }
  });
});
