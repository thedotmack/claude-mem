import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { HumanCopyWorker } from '../../../../src/services/work-view/human-copy-worker.mjs';

// The share list and comments hold secret links: only the viewer's own page may read them.
let directory: string;
let routes: WorkViewRoutes;
let server: Server;
let origin: string;

const entry = { token: 'a'.repeat(32), url: `https://cmem.ai/focus/${'a'.repeat(32)}`, sharedAt: '2026-10-29T20:00:00.000Z', publishedAt: null, pageHash: null };
const fakeShares = {
  connected: () => true,
  list: () => ({ 'area-1': entry }),
  publish: async () => ({ entry, sent: true }),
  stop: async () => {},
  comments: async () => ({ comments: [], publishedAt: null }),
  comment: async () => { throw new Error('not used'); },
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'work-view-focus-share-'));
  const databasePath = join(directory, 'source.db');
  const source = new Database(databasePath);
  source.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
  source.close();
  routes = new WorkViewRoutes({
    databasePath, reviewPath: join(directory, 'review.db'), humanCopy: null, ledgerDir: null,
    setupStatePath: join(directory, 'setup-state.json'), focusShares: fakeShares, backgroundFocusShares: false,
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  routes.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  rmSync(directory, { recursive: true, force: true });
});

describe('focus share routes', () => {
  for (const path of ['/api/work-view/focus/shares', '/api/work-view/focus/share/comments?focusAreaId=area-1']) {
    it(`refuses another local page reading ${path.split('?')[0]}`, async () => {
      for (const headers of [{ Origin: 'http://localhost:1' }, { Origin: 'http://127.0.0.1:3' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
        expect((await fetch(`${origin}${path}`, { headers })).status).toBe(403);
      }
      expect((await fetch(`${origin}${path}`, { headers: { Origin: origin } })).status).toBe(200);
      expect((await fetch(`${origin}${path}`)).status).toBe(200);
    });
  }

  it('lists links for the viewer with the worker\'s last update error', async () => {
    const body = await (await fetch(`${origin}/api/work-view/focus/shares`)).json();
    expect(body).toEqual({ connected: true, shares: { 'area-1': { url: entry.url, sharedAt: entry.sharedAt, publishedAt: null, publishError: null } } });
  });
});

it('publishes newly generated copy without a viewer or another work-state change', async () => {
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../../../../src/ui/my-work/test-fixtures/work-view-snapshot.trimmed.json'), 'utf8'));
  const first = { ...fixture.humanRequests[0], focusAreaId: 'area-1' };
  const view = { ...fixture, humanRequests: [first], focusAreas: [{
    focusAreaId: 'area-1', name: 'Launch', goal: null, status: 'kept', priorityRank: null, ownerRank: null,
    source: 'owner-goals', mergedInto: null, evidence: null, decidedBy: 'owner', savedAt: null,
  }] };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const humanCopy = new HumanCopyWorker({ quietMs: 0, minIntervalMs: 0, provider: async (input: any) => {
    await gate;
    return { output: { title: 'A fresh public title', summary: 'A useful new summary.', next: '',
      workstreams: input.workstreams.map((stream: { id: string }) => ({ id: stream.id, title: 'Work', summary: 'Recorded work.' })) } };
  } });
  const pages: any[] = [];
  let resolveFirst!: () => void;
  let resolveSecond!: () => void;
  const firstPage = new Promise<void>(resolve => { resolveFirst = resolve; });
  const secondPage = new Promise<void>(resolve => { resolveSecond = resolve; });
  const background = new WorkViewRoutes({
    databasePath: join(directory, 'source.db'), reviewPath: join(directory, 'background-review.db'),
    humanCopy, ledgerDir: null, setupStatePath: join(directory, 'setup-state.json'),
    focusShares: { ...fakeShares, publish: async (_id: string, page: unknown) => {
      pages.push(page);
      if (pages.length === 1) resolveFirst();
      else resolveSecond();
      return { entry, sent: true };
    } },
  });
  // Supply an authoritative fixture at the snapshot boundary while keeping the actual route-owned
  // worker, subscription, publisher, privacy mapper and scheduled change delivery.
  (background as any).snapshot = async () => humanCopy.observe(view);
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Missing push publication')), 2000); });
  try {
    await Promise.race([firstPage, deadline]);
    expect(pages[0].requests[0].title).not.toBe('A fresh public title');
    release();
    await Promise.race([secondPage, deadline]);
    expect(pages[1].requests[0].title).toBe('A fresh public title');
    expect(pages[1].requests[0].summary).toBe('A useful new summary.');
  } finally {
    clearTimeout(timeout!);
    release();
    background.close();
  }
}, 5000);
