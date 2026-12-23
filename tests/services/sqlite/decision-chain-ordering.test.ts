import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { reorderDecisionChains } from '../../../src/services/sqlite/hybrid-keyword-recall.js';

function createFixture() {
  const store = new SessionStore(':memory:');
  const search = new SessionSearch(store.db);
  return { store, search };
}

function seedNote(
  store: SessionStore,
  project: string,
  sessionKey: string,
  title: string,
  narrative: string,
  epochMs: number,
  extra: { facts?: string[]; concepts?: string[] } = {},
): number {
  const sdkId = store.createSDKSession(sessionKey, project, 'seed');
  const memId = store.ensureMemorySessionIdRegistered(sdkId, `${sessionKey}-mem`);
  const res = store.storeObservation(
    memId,
    project,
    {
      type: 'discovery',
      title,
      subtitle: '',
      facts: extra.facts ?? [],
      narrative,
      concepts: extra.concepts ?? [],
      files_read: [],
      files_modified: [],
    },
    1,
    0,
    epochMs,
    undefined,
    { skipTitleDedup: true },
  );
  return res.id;
}

describe('decision-chain ordering (PR 2: non-destructive, per-project)', () => {
  // Regression 1: exact literal lookups stay untouched in main order.
  it('leaves exact literal lookups like "cache Redis-7.2" untouched', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-app', 's-1', 'Cache 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-app', 's-2', 'Cache 2', 'Our cache is now Dragonfly.', 1_700_000_002_000);

      for (const orderBy of ['relevance', 'date_desc'] as const) {
        const rows = search.searchObservations('cache Redis-7.2', {
          project: 'ws-app',
          orderBy,
          limit: 5,
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.narrative).toBe('Our cache is Redis-7.2.');
      }

      // Even if a newer observation also mentions Redis-7.2, exact literal order stays untouched.
      seedNote(store, 'ws-app', 's-3', 'Cache 3', 'Our cache is now Valkey after leaving Redis-7.2.', 1_700_000_003_000);
      const literalRows = search.searchObservations('cache Redis-7.2', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(literalRows).toHaveLength(2);
      expect(literalRows[0]!.narrative).toBe('Our cache is Redis-7.2.');
    } finally {
      store.close();
    }
  });

  // Regression 2: plain subject lookup returns BOTH matching notes with active latest first and clean paging.
  it('ranks active latest before superseded revisions on plain "cache" without dropping older matches', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-app', 's-1', 'Cache 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-app', 's-2', 'Cache 2', 'Our cache is now Dragonfly.', 1_700_000_002_000);

      const all = search.searchObservations('cache', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(all.map(r => r.narrative)).toEqual([
        'Our cache is now Dragonfly.',
        'Our cache is Redis-7.2.',
      ]);

      const page0 = search.searchObservations('cache', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 1,
        offset: 0,
      });
      const page1 = search.searchObservations('cache', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 1,
        offset: 1,
      });
      const page2 = search.searchObservations('cache', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 1,
        offset: 2,
      });

      expect(page0.map(r => r.narrative)).toEqual(['Our cache is now Dragonfly.']);
      expect(page1.map(r => r.narrative)).toEqual(['Our cache is Redis-7.2.']);
      expect(page2).toEqual([]);
    } finally {
      store.close();
    }
  });

  // Regression 3: multi-project queries group chains strictly per logical row.project.
  it('groups decision chains independently per project for "shared queue" across projects: [ws-one, ws-two]', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-one', 's-1', 'One v1', 'Our shared queue is RabbitMQ.', 1_700_000_001_000);
      seedNote(store, 'ws-one', 's-2', 'One v2', 'Our shared queue is now Kafka.', 1_700_000_003_000);
      seedNote(store, 'ws-two', 's-3', 'Two v1', 'Our shared queue is SQS.', 1_700_000_002_000);
      seedNote(store, 'ws-two', 's-4', 'Two v2', 'Our shared queue is now NATS.', 1_700_000_004_000);

      const rows = search.searchObservations('shared queue', {
        projects: ['ws-one', 'ws-two'],
        orderBy: 'relevance',
        limit: 10,
      });

      expect(rows).toHaveLength(4);
      const wsOne = rows.filter(r => r.project === 'ws-one').map(r => r.narrative);
      const wsTwo = rows.filter(r => r.project === 'ws-two').map(r => r.narrative);
      expect(wsOne).toEqual([
        'Our shared queue is now Kafka.',
        'Our shared queue is RabbitMQ.',
      ]);
      expect(wsTwo).toEqual([
        'Our shared queue is now NATS.',
        'Our shared queue is SQS.',
      ]);
    } finally {
      store.close();
    }
  });

  // Regression 4: prior, before-anchor, original, and history queries rank requested revision first & keep all rows paged.
  it('orders prior, before-anchor, original, and history queries non-destructively with clean paging', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-chain', 's-1', 'Cache 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-chain', 's-2', 'Cache 2', 'Our cache is now Memcached.', 1_700_000_002_000);
      seedNote(store, 'ws-chain', 's-3', 'Cache 3', 'Our cache is now Dragonfly.', 1_700_000_003_000);

      // Generic prior query: previous revision first, all 3 preserved.
      const prevAll = search.searchObservations('What was our previous cache?', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(prevAll.map(r => r.narrative)).toEqual([
        'Our cache is now Memcached.',
        'Our cache is now Dragonfly.',
        'Our cache is Redis-7.2.',
      ]);

      // Paging over prior query returns every matching row cleanly.
      const prevPage1 = search.searchObservations('What was our previous cache?', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 1,
        offset: 1,
      });
      const prevPage2 = search.searchObservations('What was our previous cache?', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 1,
        offset: 2,
      });
      expect(prevPage1.map(r => r.narrative)).toEqual(['Our cache is now Dragonfly.']);
      expect(prevPage2.map(r => r.narrative)).toEqual(['Our cache is Redis-7.2.']);

      // Explicit before-anchor query.
      const beforeMemcached = search.searchObservations('What was our cache before switching to Memcached?', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(beforeMemcached).toHaveLength(3);
      expect(beforeMemcached[0]!.narrative).toBe('Our cache is Redis-7.2.');

      // Original / first query.
      const original = search.searchObservations('What was our original cache?', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(original.map(r => r.narrative)).toEqual([
        'Our cache is Redis-7.2.',
        'Our cache is now Memcached.',
        'Our cache is now Dragonfly.',
      ]);

      // History / timeline query.
      const history = search.searchObservations('Show the cache decision history', {
        project: 'ws-chain',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(history.map(r => r.narrative)).toEqual([
        'Our cache is Redis-7.2.',
        'Our cache is now Memcached.',
        'Our cache is now Dragonfly.',
      ]);
    } finally {
      store.close();
    }
  });

  // Regression 5: general update phrasing safety — never outrank a newer non-regex update in the same project.
  it('never promotes an older regex-extracted chain note above a newer non-regex update in the same project', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-quartz', 's-1', 'Cache 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-quartz', 's-2', 'Cache 2', 'Our cache is now Dragonfly.', 1_700_000_002_000);
      seedNote(
        store,
        'ws-quartz',
        's-3',
        'Cache 3',
        'We updated the cache to Memcached after evaluating cluster latency and failover.',
        1_700_000_003_000,
      );

      // Exact subject query: newer non-regex note ranks #1, chain revisions follow newest-first.
      const exactPlain = search.searchObservations('cache', {
        project: 'ws-quartz',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(exactPlain).toHaveLength(3);
      expect(exactPlain[0]!.narrative).toContain('Memcached');
      expect(exactPlain[1]!.narrative).toBe('Our cache is now Dragonfly.');
      expect(exactPlain[2]!.narrative).toBe('Our cache is Redis-7.2.');

      // Widened natural-language query: newer non-regex note still ranks #1.
      const nlCurrent = search.searchObservations('What is our current cache?', {
        project: 'ws-quartz',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(nlCurrent).toHaveLength(3);
      expect(nlCurrent[0]!.narrative).toContain('Memcached');
      expect(nlCurrent[1]!.narrative).toBe('Our cache is now Dragonfly.');
      expect(nlCurrent[2]!.narrative).toBe('Our cache is Redis-7.2.');
    } finally {
      store.close();
    }
  });

  // Regression 6: unrelated newer non-regex note in the same project must not hijack a decision chain.
  it('does not let an unrelated newer non-regex note in the same project hijack a decision chain', () => {
    const direct = reorderDecisionChains(
      [
        { row: { id: 1, project: 'ws-x', title: 'Cache 1', narrative: 'Our cache is Redis.', created_at_epoch: 1000 }, score: 5 },
        { row: { id: 2, project: 'ws-x', title: 'Cache architecture', narrative: 'Our cache is now Dragonfly.', created_at_epoch: 2000 }, score: 10 },
        { row: { id: 3, project: 'ws-x', title: 'DB update', narrative: 'We updated the database to Postgres-17.', created_at_epoch: 3000 }, score: 5 },
      ],
      'What is our current cache architecture or database?',
      { isExactMatch: false, qTopicToks: ['cache', 'architecture', 'database'] },
    );
    expect(direct.map(e => e.row.id)).toEqual([2, 1, 3]);

    const { store, search } = createFixture();
    try {
      for (let i = 0; i < 8; i++) {
        seedNote(store, 'ws-x', `bg-${i}`, `Standup ${i}`, `Routine standup note ${i}.`, 1_700_000_000_000 + i * 100);
      }
      seedNote(store, 'ws-x', 'sx-1', 'Cache 1', 'Our cache is Redis.', 1_700_000_001_000);
      seedNote(store, 'ws-x', 'sx-2', 'Cache architecture', 'Our cache is now Dragonfly.', 1_700_000_002_000);
      seedNote(store, 'ws-x', 'sx-3', 'DB update', 'We updated the database to Postgres-17.', 1_700_000_003_000);

      const rows = search.searchObservations('What is our current cache architecture or database?', {
        project: 'ws-x',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(rows).toHaveLength(3);
      expect(rows[0]!.narrative).toBe('Our cache is now Dragonfly.');
      expect(rows.map(r => r.narrative)).toContain('We updated the database to Postgres-17.');
    } finally {
      store.close();
    }
  });

  // Regression 7: lower-scoring newer non-regex note must not outrank a higher-scoring chain head.
  it('does not let a lower-scoring newer non-regex note outrank a higher-scoring chain head', () => {
    const direct = reorderDecisionChains(
      [
        { row: { id: 1, project: 'ws-y', title: 'Cache 1', narrative: 'Our cache is Redis.', created_at_epoch: 1000 }, score: 5 },
        { row: { id: 2, project: 'ws-y', title: 'Cache architecture', narrative: 'Our cache is now Dragonfly.', created_at_epoch: 2000 }, score: 10 },
        { row: { id: 3, project: 'ws-y', title: 'Note', narrative: 'Random note mentioning cache briefly.', created_at_epoch: 3000 }, score: 5 },
      ],
      'What is our current cache architecture?',
      { isExactMatch: false, qTopicToks: ['cache', 'architecture'] },
    );
    expect(direct.map(e => e.row.id)).toEqual([2, 1, 3]);

    const { store, search } = createFixture();
    try {
      for (let i = 0; i < 8; i++) {
        seedNote(store, 'ws-y', `bg-${i}`, `Standup ${i}`, `Routine standup note ${i}.`, 1_700_000_000_000 + i * 100);
      }
      seedNote(store, 'ws-y', 'sy-1', 'Cache 1', 'Our cache is Redis.', 1_700_000_001_000);
      seedNote(store, 'ws-y', 'sy-2', 'Cache architecture', 'Our cache is now Dragonfly.', 1_700_000_002_000);
      seedNote(store, 'ws-y', 'sy-3', 'Note', 'Random note mentioning cache briefly.', 1_700_000_003_000);

      const rows = search.searchObservations('What is our current cache architecture?', {
        project: 'ws-y',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(rows).toHaveLength(3);
      expect(rows[0]!.narrative).toBe('Our cache is now Dragonfly.');
    } finally {
      store.close();
    }
  });

  // Regression 8: project slug tokens must not mask literal value lookups in exact-match guard.
  it('keeps literal-match protection intact when project slug shares a token with a literal query', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'redis-service', 'sr-1', 'Cache 1', 'Our cache is Redis.', 1_700_000_001_000);
      seedNote(
        store,
        'redis-service',
        'sr-2',
        'Cache 2',
        'Our cache is now Dragonfly after Redis.',
        1_700_000_002_000,
      );

      const rows = search.searchObservations('cache Redis', {
        project: 'redis-service',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(rows).toHaveLength(2);
      expect(rows[0]!.narrative).toBe('Our cache is Redis.');
      expect(rows[1]!.narrative).toBe('Our cache is now Dragonfly after Redis.');
    } finally {
      store.close();
    }
  });

  // Regression 9: paging past 200 matches returns all distinct notes with zero duplicates/drops (exact & widened).
  it('pages past 200 matches without dropping or repeating notes across page sizes (exact and widened)', () => {
    const { store, search } = createFixture();
    try {
      const expectedIds = new Set<number>();
      for (let i = 1; i <= 230; i++) {
        const title = i > 190
          ? `Long cache architectural migration note number ${i} with extra descriptive details`
          : `Cache ${i}`;
        const id = seedNote(
          store,
          'ws-paging',
          `sp-${i}`,
          title,
          `Our cache is Value${i}.`,
          1_700_000_000_000 + i * 1_000,
        );
        expectedIds.add(id);
      }

      for (const query of ['cache', 'What is our current cache?']) {
        for (const pageSize of [200, 100, 150]) {
          const collected: number[] = [];
          for (let offset = 0; ; offset += pageSize) {
            const page = search.searchObservations(query, {
              project: 'ws-paging',
              orderBy: 'relevance',
              limit: pageSize,
              offset,
            });
            if (page.length === 0) break;
            collected.push(...page.map(r => r.id));
          }
          expect(collected).toHaveLength(230);
          expect(new Set(collected).size).toBe(230);
          expect(new Set(collected)).toEqual(expectedIds);
        }
      }
    } finally {
      store.close();
    }
  });

  // Regression 10: chain ordering still works when the subject is also a project word (e.g. cache-service).
  it('reorders decision chains when the subject matches a project name word (cache-service)', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'cache-service', 'cs-1', 'v1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'cache-service', 'cs-2', 'v2', 'Our cache is now Memcached.', 1_700_000_002_000);
      seedNote(store, 'cache-service', 'cs-3', 'v3', 'Our cache is now Dragonfly.', 1_700_000_003_000);

      const prev = search.searchObservations('What was our previous cache?', {
        project: 'cache-service',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(prev.map(r => r.narrative)).toEqual([
        'Our cache is now Memcached.',
        'Our cache is now Dragonfly.',
        'Our cache is Redis-7.2.',
      ]);
    } finally {
      store.close();
    }
  });

  // Regression 11: a high score on an older revision cannot disable the newer-note guard against a lower-scoring promoted head.
  it('compares the newer-note guard against the promoted chain head score, not an older revision score', () => {
    const direct = reorderDecisionChains(
      [
        { row: { id: 1, project: 'ws-z', title: 'Cache architecture', narrative: 'Our cache is Redis.', created_at_epoch: 1000 }, score: 2 },
        { row: { id: 2, project: 'ws-z', title: 'Cache update', narrative: 'Our cache is now Dragonfly.', created_at_epoch: 2000 }, score: 1 },
        { row: { id: 3, project: 'ws-z', title: 'Cache change', narrative: 'We updated the cache to Memcached.', created_at_epoch: 3000 }, score: 1 },
      ],
      'What is our current cache architecture?',
      { isExactMatch: false, qTopicToks: ['cache', 'architecture'] },
    );
    expect(direct.map(e => e.row.id)).toEqual([3, 2, 1]);

    const { store, search } = createFixture();
    try {
      for (let i = 0; i < 8; i++) {
        seedNote(store, 'ws-z', `bg-${i}`, `Standup ${i}`, `Routine standup note ${i}.`, 1_700_000_000_000 + i * 100);
      }
      seedNote(store, 'ws-z', 'sz-1', 'Cache architecture', 'Our cache is Redis.', 1_700_000_001_000);
      seedNote(store, 'ws-z', 'sz-2', 'Cache update', 'Our cache is now Dragonfly.', 1_700_000_002_000);
      seedNote(store, 'ws-z', 'sz-3', 'Cache change', 'We updated the cache to Memcached.', 1_700_000_003_000);

      const rows = search.searchObservations('What is our current cache architecture?', {
        project: 'ws-z',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(rows).toHaveLength(3);
      expect(rows[0]!.narrative).toBe('We updated the cache to Memcached.');
      expect(rows[1]!.narrative).toBe('Our cache is now Dragonfly.');
      expect(rows[2]!.narrative).toBe('Our cache is Redis.');
    } finally {
      store.close();
    }
  });

  // Regression 12: newer non-regex update whose subject only appears in facts/concepts still triggers the newer-note guard.
  it('protects a newer non-regex update whose subject appears only in facts', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-facts', 'sf-1', 'Note 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-facts', 'sf-2', 'Note 2', 'Our cache is now Dragonfly.', 1_700_000_002_000);
      seedNote(
        store,
        'ws-facts',
        'sf-3',
        'Ops note',
        'Completed the infrastructure rollout cleanly.',
        1_700_000_003_000,
        { facts: ['Switched the cache to Memcached for production workloads.'] },
      );

      for (const query of ['cache', 'What is our current cache?']) {
        const rows = search.searchObservations(query, {
          project: 'ws-facts',
          orderBy: 'relevance',
          limit: 5,
        });
        expect(rows).toHaveLength(3);
        expect(rows[0]!.title).toBe('Ops note');
        expect(rows[1]!.narrative).toBe('Our cache is now Dragonfly.');
        expect(rows[2]!.narrative).toBe('Our cache is Redis-7.2.');
      }
    } finally {
      store.close();
    }
  });
});

describe('reordering stays out of the way of exact answers', () => {
  it('leaves a lookup for a one-letter value in search order', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws', 's-1', 'Note', 'Our language is C.', 1_700_000_001_000);
      seedNote(store, 'ws', 's-2', 'Note', 'Our language is now C++.', 1_700_000_002_000);
      const narratives = (query: string) => search.searchObservations(query, { project: 'ws', orderBy: 'relevance', limit: 5 }).map(row => row.narrative);
      expect(narratives('language C')[0]).toBe('Our language is C.');
      expect(narratives("what's our language")[0]).toBe('Our language is now C++.');
    } finally {
      store.close();
    }
  });

  it('still orders a subject that has a one-letter word in its name', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws', 's-1', 'C compiler', 'Our C compiler is GCC.', 1_700_000_001_000);
      seedNote(store, 'ws', 's-2', 'Note', 'Our C compiler is now Clang.', 1_700_000_002_000);
      const rows = search.searchObservations('C compiler', { project: 'ws', orderBy: 'relevance', limit: 5 });
      expect(rows.map(row => row.narrative)).toEqual(['Our C compiler is now Clang.', 'Our C compiler is GCC.']);
    } finally {
      store.close();
    }
  });

  it('tells C from C++ when asked what came before it', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws', 's-1', 'Note', 'Our language is Go.', 1_700_000_001_000);
      seedNote(store, 'ws', 's-2', 'Note', 'Our language is now C.', 1_700_000_002_000);
      seedNote(store, 'ws', 's-3', 'Note', 'Our language is now C++.', 1_700_000_003_000);
      const first = (query: string) => search.searchObservations(query, { project: 'ws', orderBy: 'relevance', limit: 5 })[0]?.narrative;
      expect(first('What was our language before switching to C?')).toBe('Our language is Go.');
      expect(first('What was our language before switching to C++?')).toBe('Our language is now C.');
    } finally {
      store.close();
    }
  });

  it('keeps a newer update that covers two subjects above both of their older revisions', () => {
    const row = (id: number, narrative: string, score: number) => ({ row: { id, project: 'ws', narrative, created_at_epoch: 1_700_000_000_000 + id * 1000 }, score });
    const entries = [
      row(5, 'Moved the cache and the database to managed hosting.', 2),
      row(4, 'Our cache is now Valkey.', 1),
      row(2, 'Our database is now MySQL.', 1),
      row(1, 'Our database is Postgres.', 1),
      row(3, 'Our cache is Redis.', 1),
      row(6, 'We resized the cache this morning.', 1),
      row(7, 'We added a second region for the cache.', 1),
    ];
    const order = reorderDecisionChains(entries, 'cache or database', { isExactMatch: false, qTopicToks: ['cache', 'database'] }).map(entry => entry.row.id);
    expect(order.indexOf(5)).toBeLessThan(order.indexOf(2));
    expect(order.indexOf(5)).toBeLessThan(order.indexOf(1));
    expect([...order].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
