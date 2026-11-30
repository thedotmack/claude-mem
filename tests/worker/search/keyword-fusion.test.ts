import { afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SearchRoutes } from '../../../src/services/worker/http/routes/SearchRoutes.js';
import { RRF_K, SearchOrchestrator, fuseByReciprocalRank } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

let store: SessionStore;
afterEach(() => store?.close());

const DAY = 86_400_000;

// Chroma fills the whole page with 12 unrelated recent rows; an old row holds the exact identifier.
function fixture() {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', 'proj', 'p');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  const now = Date.now();
  for (let n = 1; n <= 12; n++) {
    store.storeObservation('memory', 'proj', {
      type: 'discovery', title: `Vague note ${n}`, subtitle: null, narrative: 'general discussion',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, n, 0, now - n * 1000);
  }
  const exactOld = store.storeObservation('memory', 'proj', {
    type: 'bugfix', title: 'Handled ERR_ZXQ_4417', subtitle: null, narrative: 'ERR_ZXQ_4417 came from the retry loop',
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 13, 0, now - 200 * DAY);
  const exactRecent = store.storeObservation('memory', 'proj', {
    type: 'bugfix', title: 'Handled ERR_RECENT_9912', subtitle: null, narrative: 'ERR_RECENT_9912 came from the auth hook',
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 14, 0, now - 5 * DAY);
  const chroma = Object.create(ChromaSync.prototype) as ChromaSync;
  chroma.queryChroma = async () => ({
    ids: Array.from({ length: 12 }, (_, i) => i + 1),
    distances: Array.from({ length: 12 }, (_, i) => i / 100),
    metadatas: Array.from({ length: 12 }, (_, i) => ({
      sqlite_id: i + 1, doc_type: 'observation', project: 'proj', platform_source: 'claude', created_at_epoch: now - (i + 1) * 1000,
    })),
  });
  const search = new SessionSearch(store.db);
  const orchestrator = new SearchOrchestrator(search, store, chroma);
  const manager = (vector: ChromaSync | null = chroma) =>
    new SearchManager(search, store, vector, new FormattingService(), new TimelineService());
  return { exactOldId: exactOld.id, exactRecentId: exactRecent.id, chroma, orchestrator, manager };
}

async function withRoutes(manager: SearchManager, check: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  new SearchRoutes(manager).setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No owned HTTP address');
  try {
    await check(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('keyword fusion with Chroma (#6539)', () => {
  it('fuses an exact identifier match that Chroma ranked nowhere, even when older than the recency window', async () => {
    const { orchestrator, manager, exactOldId } = fixture();

    const orchestratorResult = await orchestrator.search({
      query: 'ERR_ZXQ_4417', type: 'observations', project: 'proj', limit: 10,
    });
    expect(orchestratorResult.strategy).toBe('hybrid');
    expect(orchestratorResult.results.observations.slice(0, 2).map(r => r.id)).toContain(exactOldId);

    const managerResult = await manager().search({
      query: 'ERR_ZXQ_4417', type: 'observations', project: 'proj', format: 'json', limit: 10,
    });
    expect(managerResult.observations.slice(0, 2).map((r: { id: number }) => r.id)).toContain(exactOldId);
  });

  it('keeps the recency window on the keyword leg for /api/context/semantic across Chroma hit, zero, and off', async () => {
    const { chroma, manager, exactOldId, exactRecentId } = fixture();

    // 1. Chroma fills the page with unrelated recent rows: recent exact match fuses in, old exact match stays out.
    await withRoutes(manager(chroma), async baseUrl => {
      const oldRes = await fetch(`${baseUrl}/api/context/semantic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'investigate ERR_ZXQ_4417 failure', project: 'proj', limit: 5 }),
      });
      const oldBody = await oldRes.json() as { context: string; count: number };
      expect(oldBody.context).not.toContain('ERR_ZXQ_4417');

      const recentRes = await fetch(`${baseUrl}/api/context/semantic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'investigate ERR_RECENT_9912 failure', project: 'proj', limit: 5 }),
      });
      const recentBody = await recentRes.json() as { context: string; count: number };
      expect(recentBody.context).toContain('ERR_RECENT_9912');
    });

    // 2. Chroma returns zero rows: SQLite fallback still enforces the recency window for injection.
    chroma.queryChroma = async () => ({ ids: [], distances: [], metadatas: [] });
    await withRoutes(manager(chroma), async baseUrl => {
      const oldRes = await fetch(`${baseUrl}/api/context/semantic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'investigate ERR_ZXQ_4417 failure', project: 'proj', limit: 5 }),
      });
      const oldBody = await oldRes.json() as { context: string; count: number };
      expect(oldBody.count).toBe(0);
      expect(oldBody.context).toBe('');

      const recentRes = await fetch(`${baseUrl}/api/context/semantic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'investigate ERR_RECENT_9912 failure', project: 'proj', limit: 5 }),
      });
      const recentBody = await recentRes.json() as { context: string; count: number };
      expect(recentBody.count).toBe(1);
      expect(recentBody.context).toContain('ERR_RECENT_9912');
    });

    // 3. Chroma is off: SQLite-only path also enforces the recency window for injection.
    const offOld = await manager(null).search({
      query: 'ERR_ZXQ_4417', type: 'observations', project: 'proj', format: 'json', limit: 5, keywordRecencyWindow: true,
    });
    expect(offOld.observations.map((r: { id: number }) => r.id)).not.toContain(exactOldId);
    const offRecent = await manager(null).search({
      query: 'ERR_RECENT_9912', type: 'observations', project: 'proj', format: 'json', limit: 5, keywordRecencyWindow: true,
    });
    expect(offRecent.observations.map((r: { id: number }) => r.id)).toContain(exactRecentId);
  });

  it('fuses with reciprocal rank at k=60 and breaks ties in favor of the newer row', () => {
    expect(RRF_K).toBe(60);
    // id 3 appears in both legs (1/63 + 1/61) -> #1.
    // id 1 is rank 1 semantic only (1/61) -> #2.
    // id 2 (rank 2 semantic, 1/62) ties id 9 (rank 2 keyword, 1/62); newer row (id 9) wins.
    const semantic = [
      { id: 1, created_at_epoch: 100 },
      { id: 2, created_at_epoch: 200 },
      { id: 3, created_at_epoch: 50 },
    ];
    const keyword = [
      { id: 3, created_at_epoch: 50 },
      { id: 9, created_at_epoch: 300 },
    ];
    expect(fuseByReciprocalRank(semantic, keyword).map(r => r.id)).toEqual([3, 1, 9, 2]);

    // When timestamps are equal, semantic-leg order is preserved.
    const tiedSemantic = [
      { id: 1, created_at_epoch: 100 },
      { id: 2, created_at_epoch: 100 },
      { id: 3, created_at_epoch: 100 },
    ];
    const tiedKeyword = [
      { id: 3, created_at_epoch: 100 },
      { id: 9, created_at_epoch: 100 },
    ];
    expect(fuseByReciprocalRank(tiedSemantic, tiedKeyword).map(r => r.id)).toEqual([3, 1, 2, 9]);
  });

  it('keeps Chroma results and chroma strategy when the keyword leg finds no paraphrase match', async () => {
    const { orchestrator } = fixture();
    const result = await orchestrator.search({
      query: 'nonexistentparaphrasequery', type: 'observations', project: 'proj', limit: 5,
    });
    expect(result.usedChroma).toBe(true);
    expect(result.strategy).toBe('chroma');
    expect(result.results.observations.map(r => r.id)).toEqual([1, 2, 3, 4, 5]);
  });
});
