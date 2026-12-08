import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

describe('file search paginates across semantic ranking before metadata fallback', () => {
  let store: SessionStore;
  afterEach(() => store?.close());

  function stubChroma(
    impl: (query: string, limit: number) => Promise<{ ids: number[]; distances: number[]; metadatas: Record<string, unknown>[] }>,
  ): ChromaSync {
    const chroma = new ChromaSync('project');
    spyOn(chroma, 'queryChroma').mockImplementation((query, limit) => impl(query, limit));
    return chroma;
  }

  function seed(
    epoch: number,
    options: {
      path?: string;
      title?: string;
      project?: string;
      platformSource?: string;
      withToolError?: boolean;
    } = {},
  ): { observation: number } {
    const {
      path = 'src/file.ts',
      title = `obs-${epoch}`,
      project = 'project',
      platformSource = 'claude',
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

    return { observation };
  }

  function seedSummaryOnly(epoch: number, path = 'src/file.ts', project = 'project'): number {
    const memoryId = `summary-only-${project}-${epoch}-${path}`;
    const sdkId = store.createSDKSession(`content-${memoryId}`, project, 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, memoryId);
    return store.importSessionSummary({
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

  function seedWithSummary(epoch: number, title = `obs-${epoch}`): { observation: number; summary: number } {
    const { observation } = seed(epoch, { title });
    const summary = seedSummaryOnly(epoch);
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

      const chroma = stubChroma(async (_query, nResults) => {
        const full = [otherFile.observation, 999999, oldestHit.observation, secondHit.observation];
        return {
          ids: full.slice(0, nResults),
          distances: full.slice(0, nResults).map((_, idx) => 0.05 * (idx + 1)),
          metadatas: [],
        };
      });
      const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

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
    const r1 = seedWithSummary(1000);
    const r2 = seedWithSummary(2000);
    const r3 = seedWithSummary(3000);
    const r4 = seedWithSummary(4000);
    const r5 = seedWithSummary(5000);

    const expectedObservationOrder = [
      r2.observation,
      r1.observation,
      r5.observation,
      r4.observation,
      r3.observation,
    ];
    const expectedSummaryOrder = [
      r5.summary,
      r4.summary,
      r3.summary,
      r2.summary,
      r1.summary,
    ];

    const chroma = stubChroma(async () => ({
      ids: [r2.observation, r1.observation],
      distances: [0.1, 0.2],
      metadatas: [],
    }));
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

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

    const chroma = stubChroma(async () => ({
      ids: [nestedDescendant.observation, olderDirect.observation],
      distances: [0.05, 0.1],
      metadatas: [],
    }));
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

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

    const chroma = stubChroma(async () => ({
      ids: [outOfWindowRanked.observation, noErrorRanked.observation, validOlderRanked.observation],
      distances: [0.05, 0.08, 0.1],
      metadatas: [],
    }));
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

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

  it('serves summary-only trailing pages without consulting Chroma when observation offset is exhausted', async () => {
    store = new SessionStore(':memory:');
    seed(1000, { title: 'Only observation' });
    const olderSummary = seedSummaryOnly(1000);
    seedSummaryOnly(2000);

    let chromaCalls = 0;
    const chroma = stubChroma(async () => {
      chromaCalls++;
      throw new Error('Chroma unavailable');
    });
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

    const trailingPage = await orchestrator.findByFile('src/file.ts', {
      project: 'project',
      limit: 1,
      offset: 1,
    });

    expect(chromaCalls).toBe(0);
    expect(trailingPage.usedChroma).toBe(false);
    expect(trailingPage.observations).toEqual([]);
    expect(trailingPage.sessions.map(s => s.id)).toEqual([olderSummary]);
  });

  it('keeps SQLite row materialization bounded by page size on deep offsets instead of loading skipped pages', async () => {
    store = new SessionStore(':memory:');
    const rows: Array<{ observation: number; summary: number }> = [];
    for (let i = 1; i <= 40; i++) {
      rows.push(seedWithSummary(i * 1000, `obs-${i}`));
    }
    const chroma = stubChroma(async () => ({
      ids: [rows[0].observation, rows[1].observation],
      distances: [0.05, 0.1],
      metadatas: [],
    }));
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

    let materializedRows = 0;
    const originalPrepare = store.db.prepare.bind(store.db);
    const prepareSpy = spyOn(store.db, 'prepare').mockImplementation((sql: string) => {
      const stmt = originalPrepare(sql);
      if (sql.includes('FROM observations o') || sql.includes('FROM session_summaries s')) {
        const originalAll = stmt.all.bind(stmt);
        stmt.all = ((...params: Parameters<typeof stmt.all>) => {
          const out = originalAll(...params);
          materializedRows += out.length;
          return out;
        }) as typeof stmt.all;
      }
      return stmt;
    });

    try {
      const deepPage = await orchestrator.findByFile('src/file.ts', {
        project: 'project',
        limit: 2,
        offset: 30,
      });

      // Full sequence: [rows[0], rows[1], rows[39], rows[38], ..., rows[2]]
      // At offset 30, unranked index is 28 => rows[39 - 28] = rows[11] and rows[10].
      expect(deepPage.usedChroma).toBe(true);
      expect(deepPage.observations.map(o => o.id)).toEqual([rows[11].observation, rows[10].observation]);
      expect(deepPage.sessions.map(s => s.id)).toEqual([rows[9].summary, rows[8].summary]);
      expect(materializedRows).toBeLessThanOrEqual(12);
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it('delegates blank string limits to SQLite rather than coercing them to zero', async () => {
    store = new SessionStore(':memory:');
    seed(1000, { title: 'obs-1000' });
    const chroma = stubChroma(async () => ({ ids: [], distances: [], metadatas: [] }));
    const orchestrator = new SearchOrchestrator(new SessionSearch(store.db), store, chroma);

    await expect(
      orchestrator.findByFile('src/file.ts', { project: 'project', limit: '' as unknown as number }),
    ).rejects.toThrow();
  });
});
