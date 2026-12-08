import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

describe('file search paginates across semantic ranking before metadata fallback', () => {
  let store: SessionStore;
  afterEach(() => store?.close());

  function seed(
    epoch: number,
    options: {
      path?: string;
      title?: string;
      project?: string;
      platformSource?: string;
      withSummary?: boolean;
      withToolError?: boolean;
    } = {},
  ): { observation: number; summary?: number } {
    const {
      path = 'src/file.ts',
      title = `obs-${epoch}`,
      project = 'project',
      platformSource = 'claude',
      withSummary = false,
      withToolError = false,
    } = options;
    const memoryId = `memory-${project}-${platformSource}-${epoch}-${path}`;
    const sdkId = store.createSDKSession(`content-${memoryId}`, project, 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, memoryId);
    store.db.prepare('UPDATE sdk_sessions SET platform_source = ? WHERE id = ?').run(platformSource, sdkId);

    const observation = store.storeObservation(memoryId, project, {
      type: 'bugfix',
      title,
      subtitle: null,
      narrative: title,
      facts: [],
      concepts: [],
      files_read: [],
      files_modified: [path],
    }, 1, 0, epoch).id;

    if (withToolError) {
      store.db.prepare('UPDATE observations SET metadata = ? WHERE id = ?').run(
        JSON.stringify({ is_error: true }),
        observation,
      );
    }

    let summary: number | undefined;
    if (withSummary) {
      summary = store.importSessionSummary({
        memory_session_id: memoryId,
        project,
        request: `summary-${epoch}`,
        investigated: null,
        learned: null,
        completed: null,
        next_steps: null,
        notes: null,
        files_read: JSON.stringify([path]),
        files_edited: null,
        prompt_number: 1,
        discovery_tokens: 0,
        created_at: new Date(epoch).toISOString(),
        created_at_epoch: epoch,
      }).id;
    }

    return { observation, summary };
  }

  for (const orderBy of [undefined, 'relevance'] as const) {
    it(`surfaces older semantic matches on page 1 when total file matches exceed limit (${orderBy ?? 'default'})`, async () => {
      store = new SessionStore(':memory:');
      const oldestHit = seed(1000, { title: 'Fix auth race' });
      const secondHit = seed(2000, { title: 'Validate token audience' });
      seed(3000, { title: 'Reorder imports' });
      seed(4000, { title: 'Update header comment' });
      const otherFile = seed(5000, { path: 'src/other.ts', title: 'Unrelated file' });

      const chroma = {
        queryChroma: async (_query: string, nResults: number) => {
          const full = [otherFile.observation, 999999, oldestHit.observation, secondHit.observation];
          return {
            ids: full.slice(0, nResults),
            distances: full.slice(0, nResults).map((_, idx) => 0.05 * (idx + 1)),
            metadatas: [],
          };
        },
      };
      const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma as any);

      const page1 = await orchestrator.findByFile('src/file.ts', {
        project: 'project',
        limit: 2,
        orderBy,
      });

      expect(page1.usedChroma).toBe(true);
      expect(page1.observations.map(row => ({ id: row.id, title: row.title }))).toEqual([
        { id: oldestHit.observation, title: 'Fix auth race' },
        { id: secondHit.observation, title: 'Validate token audience' },
      ]);
    });
  }

  it('partitions ranked and unranked file observations across offset pages without drops or duplicates', async () => {
    store = new SessionStore(':memory:');
    const r1 = seed(1000, { title: 'obs-1000', withSummary: true });
    const r2 = seed(2000, { title: 'obs-2000', withSummary: true });
    const r3 = seed(3000, { title: 'obs-3000', withSummary: true });
    const r4 = seed(4000, { title: 'obs-4000', withSummary: true });
    const r5 = seed(5000, { title: 'obs-5000', withSummary: true });

    // Ranked prefix: [r2, r1]; unranked remainder by date_desc: [r5, r4, r3]
    const expectedObservationOrder = [
      r2.observation,
      r1.observation,
      r5.observation,
      r4.observation,
      r3.observation,
    ];
    const expectedSummaryOrder = [
      r5.summary!,
      r4.summary!,
      r3.summary!,
      r2.summary!,
      r1.summary!,
    ];

    const chroma = {
      queryChroma: async () => ({
        ids: [r2.observation, r1.observation],
        distances: [0.1, 0.2],
        metadatas: [],
      }),
    };
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma as any);

    const p1 = await orchestrator.findByFile('src/file.ts', { project: 'project', limit: 2, offset: 0 });
    const p2 = await orchestrator.findByFile('src/file.ts', { project: 'project', limit: '2', offset: '2' });
    const p3 = await orchestrator.findByFile('src/file.ts', { project: 'project', limit: 2, offset: 4 });
    const p4 = await orchestrator.findByFile('src/file.ts', { project: 'project', limit: 2, offset: 6 });

    expect(p1.observations.map(o => o.id)).toEqual(expectedObservationOrder.slice(0, 2));
    expect(p2.observations.map(o => o.id)).toEqual(expectedObservationOrder.slice(2, 4));
    expect(p3.observations.map(o => o.id)).toEqual(expectedObservationOrder.slice(4, 5));
    expect(p4.observations).toEqual([]);

    expect(p1.sessions.map(s => s.id)).toEqual(expectedSummaryOrder.slice(0, 2));
    expect(p2.sessions.map(s => s.id)).toEqual(expectedSummaryOrder.slice(2, 4));
    expect(p3.sessions.map(s => s.id)).toEqual(expectedSummaryOrder.slice(4, 5));
    expect(p4.sessions).toEqual([]);
  });

  it('admits older direct-child folder matches from Chroma while excluding nested descendants', async () => {
    store = new SessionStore(':memory:');
    const olderDirect = seed(1000, { path: 'src/older.ts', title: 'Older direct child' });
    const nestedDescendant = seed(1500, { path: 'src/nested/deep.ts', title: 'Nested descendant' });
    const newerDirectA = seed(3000, { path: 'src/a.ts', title: 'Newer direct A' });
    const newerDirectB = seed(4000, { path: 'src/b.ts', title: 'Newer direct B' });

    const chroma = {
      queryChroma: async () => ({
        ids: [nestedDescendant.observation, olderDirect.observation],
        distances: [0.05, 0.1],
        metadatas: [],
      }),
    };
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma as any);

    const page1 = await orchestrator.findByFile('src', {
      project: 'project',
      isFolder: true,
      limit: 2,
      offset: 0,
    });
    const page2 = await orchestrator.findByFile('src', {
      project: 'project',
      isFolder: true,
      limit: 2,
      offset: 2,
    });

    expect(page1.usedChroma).toBe(true);
    expect(page1.observations.map(o => o.id)).toEqual([olderDirect.observation, newerDirectB.observation]);
    expect(page2.observations.map(o => o.id)).toEqual([newerDirectA.observation]);
  });

  it('applies dateRange and hasToolError filters when verifying older Chroma-ranked file candidates', async () => {
    store = new SessionStore(':memory:');
    const outOfWindowRanked = seed(1000, { title: 'Too old', withToolError: true });
    const noErrorRanked = seed(1500, { title: 'In window but no tool error', withToolError: false });
    const validOlderRanked = seed(2000, { title: 'In window with tool error', withToolError: true });
    const newerUnrankedA = seed(3000, { title: 'Newer unranked A', withToolError: true });
    const newerUnrankedB = seed(4000, { title: 'Newer unranked B', withToolError: true });

    const chroma = {
      queryChroma: async () => ({
        ids: [outOfWindowRanked.observation, noErrorRanked.observation, validOlderRanked.observation],
        distances: [0.05, 0.08, 0.1],
        metadatas: [],
      }),
    };
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma as any);

    const page1 = await orchestrator.findByFile('src/file.ts', {
      project: 'project',
      dateRange: { start: 1200, end: 5000 },
      hasToolError: true,
      limit: 2,
      offset: 0,
    });

    expect(page1.usedChroma).toBe(true);
    expect(page1.observations.map(o => ({ id: o.id, title: o.title }))).toEqual([
      { id: validOlderRanked.observation, title: 'In window with tool error' },
      { id: newerUnrankedB.observation, title: 'Newer unranked B' },
    ]);
    expect(newerUnrankedA.observation).not.toBe(validOlderRanked.observation);
  });
});
