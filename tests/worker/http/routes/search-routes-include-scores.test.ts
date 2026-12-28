import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedVectorSearch } from '../../../helpers/vector-search.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import type { VectorSearchStrategy } from '../../../../src/services/worker/search/strategies/VectorSearchStrategy.js';

describe('opt-in includeScores on /api/search and /api/context/semantic', () => {
  let dir: string;
  let store: SessionStore;
  let server: Server;
  let baseUrl: string;
  let vectorOnlyId: number;
  let bothLegsId: number;
  let keywordOnlyId: number;
  let privateId: number;

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    dir = mkdtempSync(join(tmpdir(), 'cm-include-scores-'));
    store = new SessionStore(join(dir, 'claude-mem.db'));
    const makeSession = (tag: string) => {
      const sid = store.createSDKSession(`scores-host-${tag}`, 'proj', 'request');
      store.ensureMemorySessionIdRegistered(sid, `scores-mem-${tag}`);
      return `scores-mem-${tag}`;
    };

    vectorOnlyId = store.storeObservation(makeSession('v'), 'proj', {
      type: 'discovery',
      title: 'Semantic alpha observation',
      subtitle: 'unrelated lexical words',
      facts: [],
      narrative: 'Captured only through vector similarity.',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1).id;

    bothLegsId = store.storeObservation(makeSession('b'), 'proj', {
      type: 'decision',
      title: 'Calibration cobalt lookup',
      subtitle: 'cosine cutoff',
      facts: [],
      narrative: 'Matched by both vector and cobalt lookup calibration keyword search.',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 2).id;

    keywordOnlyId = store.storeObservation(makeSession('k'), 'proj', {
      type: 'bugfix',
      title: 'Exact cobalt lookup calibration fix',
      subtitle: 'lexical hit only',
      facts: [],
      narrative: 'Found strictly via FTS5 cobalt lookup calibration tokens.',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 3).id;

    const manualPrivateSid = store.createSDKSession('scores-host-p', 'proj', 'request');
    store.ensureMemorySessionIdRegistered(manualPrivateSid, 'manual-scores-p');
    privateId = store.storeObservation('manual-scores-p', 'proj', {
      type: 'discovery',
      title: '<private>secret cobalt note</private>',
      subtitle: '<private>hidden</private>',
      facts: [],
      narrative: '<private>must never leave private filter</private>',
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 4).id;

    // Both match the keyword and share a numeric ID with the meaning-only observation.
    const summaryId = store.storeSummary('scores-mem-b', 'proj', {
      request: 'Cobalt lookup', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1).id;
    const promptId = store.saveUserPrompt('scores-host-b', 1, 'Check the cobalt lookup');
    const vectorSource = fixedVectorSearch([
      { kind: 'observation', id: privateId, similarity: 0.95, distance: 0.05 },
      { kind: 'observation', id: vectorOnlyId, similarity: 0.86, distance: 0.14 },
      { kind: 'observation', id: bothLegsId, similarity: 0.81, distance: 0.19 },
      { kind: 'summary', id: summaryId, similarity: 0.78, distance: 0.22 },
      { kind: 'prompt', id: promptId, similarity: 0.75, distance: 0.25 },
    ]);

    const search = new SessionSearch(store.db);
    const manager = new SearchManager(search, store, vectorSource as unknown as VectorSearchStrategy);
    const routes = new SearchRoutes(manager);
    const app = express();
    app.use(express.json());
    routes.setupRoutes(app);

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps /api/context/semantic response strictly { context, count } when includeScores is omitted or false', async () => {
    for (const extra of [{}, { includeScores: false }]) {
      const res = await fetch(`${baseUrl}/api/context/semantic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'cobalt lookup calibration', project: 'proj', format: 'index', limit: 5, ...extra }),
      });
      expect(res.status).toBe(200);
      const body = await res.json() as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['context', 'count']);
      expect(body.hits).toBeUndefined();
    }
  });

  it('exposes hits with semanticDistance and matchedBy on /api/context/semantic without altering context or leaking <private>', async () => {
    const baseRes = await fetch(`${baseUrl}/api/context/semantic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'cobalt lookup calibration', project: 'proj', format: 'index', limit: 5 }),
    });
    const baseBody = await baseRes.json() as { context: string; count: number };

    const scoredRes = await fetch(`${baseUrl}/api/context/semantic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'cobalt lookup calibration', project: 'proj', format: 'index', limit: 5, includeScores: true }),
    });
    expect(scoredRes.status).toBe(200);
    const scoredBody = await scoredRes.json() as {
      context: string;
      count: number;
      hits: Array<{ id: number; type: string; semanticDistance: number | null; matchedBy: string }>;
    };

    expect(scoredBody.context).toBe(baseBody.context);
    expect(scoredBody.count).toBe(baseBody.count);
    expect(Array.isArray(scoredBody.hits)).toBe(true);
    expect(scoredBody.hits.some(hit => hit.id === privateId)).toBe(false);

    const byId = new Map(scoredBody.hits.map(hit => [hit.id, hit]));
    expect(byId.get(vectorOnlyId)).toEqual({
      id: vectorOnlyId,
      type: 'discovery',
      semanticDistance: 0.14,
      matchedBy: 'meaning',
    });
    expect(byId.get(bothLegsId)).toEqual({
      id: bothLegsId,
      type: 'decision',
      semanticDistance: 0.19,
      matchedBy: 'both',
    });
    expect(byId.get(keywordOnlyId)).toEqual({
      id: keywordOnlyId,
      type: 'bugfix',
      semanticDistance: null,
      matchedBy: 'keyword',
    });
  });

  it('exposes semanticDistance and matchedBy on GET /api/search?format=json&includeScores=true without changing default payload or order', async () => {
    const plainRes = await fetch(`${baseUrl}/api/search?query=cobalt&type=observations&project=proj&format=json`);
    expect(plainRes.status).toBe(200);
    const plainBody = await plainRes.json() as { observations: Array<Record<string, unknown>> };
    // Verify the three non-private fixture rows plus the private row are returned before injection filtering.
    expect(plainBody.observations.length).toBe(4);
    for (const obs of plainBody.observations) {
      expect('semanticDistance' in obs).toBe(false);
      expect('matchedBy' in obs).toBe(false);
    }

    const scoredRes = await fetch(`${baseUrl}/api/search?query=cobalt&type=observations&project=proj&format=json&includeScores=true`);
    expect(scoredRes.status).toBe(200);
    const scoredBody = await scoredRes.json() as {
      observations: Array<{ id: number; semanticDistance: number | null; matchedBy: string }>;
    };
    expect(scoredBody.observations.map(o => o.id)).toEqual(plainBody.observations.map(o => o.id));

    const byId = new Map(scoredBody.observations.map(o => [o.id, o]));
    expect(byId.get(vectorOnlyId)?.semanticDistance).toBe(0.14);
    expect(byId.get(vectorOnlyId)?.matchedBy).toBe('meaning');
    expect(byId.get(bothLegsId)?.semanticDistance).toBe(0.19);
    expect(byId.get(bothLegsId)?.matchedBy).toBe('both');
    expect(byId.get(keywordOnlyId)?.semanticDistance).toBeNull();
    expect(byId.get(keywordOnlyId)?.matchedBy).toBe('keyword');
  });

  for (const orderBy of ['date_asc', 'date_desc']) {
    it(`reports both matches per kind in ${orderBy} order, including on later pages`, async () => {
      const kinds = ['observations', 'sessions', 'prompts'] as const;
      type Hit = { id: number; matchedBy?: string; semanticDistance?: number | null };
      const url = `${baseUrl}/api/search?query=cobalt&project=proj&format=json&orderBy=${orderBy}`;
      const read = async (suffix: string) => {
        const response = await fetch(url + suffix);
        expect(response.status).toBe(200);
        return response.json() as Promise<Record<typeof kinds[number], Hit[]>>;
      };
      const plain = await read('');
      const scored = await read('&includeScores=true');
      for (const kind of kinds) {
        expect(scored[kind].map(({ matchedBy, semanticDistance, ...row }) => row)).toEqual(plain[kind]);
      }
      const byId = new Map(scored.observations.map(row => [row.id, row]));
      expect(byId.get(vectorOnlyId)).toMatchObject({ matchedBy: 'meaning', semanticDistance: 0.14 });
      expect(byId.get(keywordOnlyId)).toMatchObject({ matchedBy: 'keyword', semanticDistance: null });
      expect(byId.get(bothLegsId)).toMatchObject({ matchedBy: 'both', semanticDistance: 0.19 });
      expect(scored.sessions).toMatchObject([{ matchedBy: 'both', semanticDistance: 0.22 }]);
      expect(scored.prompts).toMatchObject([{ matchedBy: 'both', semanticDistance: 0.25 }]);

      const offset = plain.observations.findIndex(row => row.id === bothLegsId);
      expect(offset).toBeGreaterThan(0);
      const page = await read(`&type=observations&includeScores=true&limit=1&offset=${offset}`);
      expect(page.observations).toEqual([byId.get(bothLegsId)]);
    });
  }
});
