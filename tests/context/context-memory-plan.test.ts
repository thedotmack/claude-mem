import { describe, expect, it } from 'bun:test';
import { hasContextMemory } from '../../src/services/context/ObservationCompiler.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

const TABLES = ['observations', 'session_summaries'] as const;

/** Many rows in few projects, with planner statistics that say so. */
function analyzedStore(): SessionStore {
  const store = new SessionStore(':memory:');
  const session = store.createSDKSession('content', 'app', 'prompt');
  store.ensureMemorySessionIdRegistered(session, 'memory');
  const rows = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)';
  store.db.run(`${rows} INSERT INTO observations (memory_session_id, project, merged_into_project, type, created_at, created_at_epoch)
    SELECT 'memory', 'busy-' || (i % 4), CASE WHEN i % 2 THEN 'Merged-Observations' END, 'discovery', '', i FROM n`);
  store.db.run(`${rows} INSERT INTO session_summaries (memory_session_id, project, merged_into_project, created_at, created_at_epoch)
    SELECT 'memory', 'Summaries-' || (i % 4), CASE WHEN i % 2 THEN 'merged-summaries' END, '', i FROM n`);
  store.db.run('ANALYZE');
  return store;
}

const emptyWorktrees = Array.from({ length: 50 }, (_, i) => `app/worktree-${i}`);

describe('hasContextMemory index use (#8154)', () => {
  it('seeks every project key when the database has planner statistics', () => {
    const store = analyzedStore();
    const prepare = store.db.prepare;
    let sql = '';
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        sql = args[0];
        return prepare.apply(store.db, args);
      }) as typeof prepare;
      try {
        expect(hasContextMemory(store, emptyWorktrees)).toBe(false);
      } finally {
        store.db.prepare = prepare;
      }
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.filter(step => /^SCAN m\b/.test(step))).toEqual([]);
      const seeks = plan.filter(step => /^SEARCH m USING .*INDEX/.test(step));
      for (const table of TABLES) {
        const prefix = table === 'observations' ? 'idx_observations' : 'idx_summaries';
        expect(seeks.some(step => step.includes(`${prefix}_project_nocase`))).toBe(true);
        expect(seeks.some(step => step.includes(`${prefix}_merged_into_nocase`))).toBe(true);
      }
    } finally {
      store.close();
    }
  });

  it('finds a match in either table and column, in any letter case', () => {
    const store = analyzedStore();
    try {
      for (const project of ['BUSY-1', 'merged-observations', 'summaries-1', 'MERGED-SUMMARIES']) {
        expect(hasContextMemory(store, [...emptyWorktrees, project])).toBe(true);
        expect(hasContextMemory(store, [...emptyWorktrees, project], 'claude')).toBe(true);
        expect(hasContextMemory(store, [...emptyWorktrees, project], 'codex')).toBe(false);
      }
      expect(hasContextMemory(store, ['say "hi"', 'app'])).toBe(false);
    } finally {
      store.close();
    }
  });
});
