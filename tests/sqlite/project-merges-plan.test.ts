import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

// The project merge-map query in getProjectCatalog(true) joins observations
// and session_summaries with a UNION, which SQLite evaluates by merge, sorting
// each arm. Each arm must reduce its rows to distinct (source, target) pairs
// before that sort, not hand it one row per merged observation or summary.
describe('project merge-map query', () => {
  it('dedups each UNION arm before the merge sort', () => {
    const store = new SessionStore(':memory:');
    const query = store.db.query;
    const statements: string[] = [];
    try {
      store.db.query = ((...args: Parameters<typeof query>) => {
        statements.push(args[0]);
        return query.apply(store.db, args);
      }) as typeof query;
      try {
        store.getProjectCatalog(true);
      } finally {
        store.db.query = query;
      }
      const mergeMap = statements.filter(sql => /merged_into_project AS target/.test(sql));
      expect(mergeMap).toHaveLength(1);
      const plan = store.db.query(`EXPLAIN QUERY PLAN ${mergeMap[0]}`).all() as Array<{ id: number; parent: number; detail: string }>;
      const tableArms = new Set(
        plan.filter(row => /\b(SCAN|SEARCH)\s+(observations|session_summaries)\b/.test(row.detail)).map(row => row.parent)
      );
      expect(tableArms.size).toBe(2);
      for (const arm of tableArms) {
        const steps = plan.filter(row => row.parent === arm).map(row => row.detail);
        expect(steps).toContain('USE TEMP B-TREE FOR DISTINCT');
      }
    } finally {
      store.close();
    }
  });

  it('seeks to the merged rows and reads no others', () => {
    const store = new SessionStore(':memory:');
    try {
      const statements: string[] = [];
      const query = store.db.query;
      store.db.query = ((...args: Parameters<typeof query>) => {
        statements.push(args[0]);
        return query.apply(store.db, args);
      }) as typeof query;
      try {
        store.getProjectCatalog(true, { foldMerged: true });
      } finally {
        store.db.query = query;
      }
      const reads = statements.filter(sql => sql.includes('merged_into_project'));
      expect(reads).toHaveLength(3);
      for (const sql of reads) {
        const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(row => row.detail);
        expect(plan.filter(detail => /^SCAN (observations|session_summaries)\b/.test(detail))).toEqual([]);
      }
    } finally {
      store.close();
    }
  });

  it('returns each merged pair once across observations and summaries', () => {
    const store = new SessionStore(':memory:');
    try {
      const seed = (memoryId: string, project: string, epoch: number) => {
        const sessionDbId = store.createSDKSession(`content-${memoryId}`, project, 'prompt');
        store.ensureMemorySessionIdRegistered(sessionDbId, memoryId);
        for (const offset of [0, 1]) {
          store.storeObservation(memoryId, project, {
            type: 'discovery', title: `${project} ${offset}`, subtitle: null, facts: [], narrative: 'n',
            concepts: [], files_read: [], files_modified: [],
          }, 1, 0, epoch + offset);
          store.storeSummary(memoryId, project, {
            request: 'r', investigated: 'i', learned: 'l', completed: 'c', next_steps: 'n', notes: null,
          }, 1, 0, epoch + offset);
        }
      };
      seed('m-a', 'source-a', 1_700_000_000_000);
      seed('m-b', 'source-b', 1_700_000_000_100);
      seed('m-t', 'target', 1_700_000_000_200);
      for (const table of ['observations', 'session_summaries']) {
        store.db.prepare(`UPDATE ${table} SET merged_into_project = 'target' WHERE project IN ('source-a', 'source-b')`).run();
      }
      const pairs = store.getProjectCatalog(true).projectMerges!
        .map(({ source, target }) => `${source}->${target}`)
        .sort();
      expect(pairs).toEqual(['source-a->target', 'source-b->target']);
    } finally {
      store.close();
    }
  });
});
