import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { stampedCommitShas } from '../../src/services/git/branch-visibility.js';

describe('stampedCommitShas query (#7942)', () => {
  // The compound UNION can be evaluated by merge, which sorts each arm's
  // output first. Without DISTINCT in an arm, that sort holds one row per
  // stamped observation or summary (#7090, #7942).
  it('reduces each UNION arm to distinct commit shas', () => {
    const store = new SessionStore(':memory:');
    const query = store.db.query;
    const queries: string[] = [];
    try {
      try {
        store.db.query = ((...args: Parameters<typeof query>) => {
          queries.push(args[0]);
          return query.apply(store.db, args);
        }) as typeof query;
        stampedCommitShas(store.db);
      } finally {
        store.db.query = query;
      }
      expect(queries).toHaveLength(1);
      const arms = queries[0].split(/\bUNION\b/i).map(arm => arm.trim());
      expect(arms).toHaveLength(2);
      expect(arms[0]).toMatch(/^SELECT DISTINCT commit_sha FROM observations\b/);
      expect(arms[1]).toMatch(/^SELECT DISTINCT commit_sha FROM session_summaries\b/);

      // A SQLite plan can still sort an arm by its raw rows even when the SQL
      // says DISTINCT; the cost is paid before the duplicate rows collapse.
      const plan = store.db.query(`EXPLAIN QUERY PLAN ${queries[0]}`).all() as Array<{ parent: number; detail: string }>;
      const sortedArms = new Set(
        plan.filter(row => row.detail === 'USE TEMP B-TREE FOR ORDER BY').map(row => row.parent)
      );
      for (const arm of sortedArms) {
        const steps = plan.filter(row => row.parent === arm).map(row => row.detail);
        if (!steps.some(step => /\b(SCAN|SEARCH)\s+(observations|session_summaries)\b/.test(step))) continue;
        expect(steps).toContain('USE TEMP B-TREE FOR DISTINCT');
      }
    } finally {
      store.close();
    }
  });
});
