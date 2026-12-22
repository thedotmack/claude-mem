import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { projectReadKeys } from '../../src/services/sqlite/project-read-keys.js';

// v64: projectReadKeys runs on every SessionStart render (context cache). Its
// merged-into lookups must be answered from an index, never by loading rows.
// Every table access in a plan is checked, not just one: a single
// `COVERING INDEX` in the combined plan can hide a count that reads table
// rows (#4789 review).

describe('projectReadKeys index use (v64)', () => {
  it('answers every lookup from a covering index', () => {
    const store = new SessionStore(':memory:');
    const prepare = store.db.prepare;
    const queries: string[] = [];
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        queries.push(args[0]);
        return prepare.apply(store.db, args);
      }) as typeof prepare;
      try {
        projectReadKeys(store.db, ['app']);
      } finally {
        store.db.prepare = prepare;
      }
      expect(queries.length).toBeGreaterThan(0);
      for (const sql of queries) {
        const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all('app') as Array<{ detail: string }>)
          .map(row => row.detail);
        const tableAccesses = plan.filter(line =>
          /\b(SCAN|SEARCH)\s+(observations|session_summaries|sdk_sessions)\b/.test(line)
        );
        expect(tableAccesses.length).toBeGreaterThan(0);
        for (const access of tableAccesses) {
          expect(access).toContain('USING COVERING INDEX');
        }
      }
    } finally {
      store.close();
    }
  });

  // #7090: the compound UNION is evaluated by merge, which sorts each arm's
  // output. An arm that sorts its raw rows sorts one row per observation or
  // summary of the project, and on a large project that sort spills to SQLite
  // temp files on every call. Every arm that reads a table and is sorted
  // must first reduce its rows to distinct keys.
  it('never sorts every row of a project to find its keys (#7090)', () => {
    const store = new SessionStore(':memory:');
    const prepare = store.db.prepare;
    const queries: Array<{ sql: string; params: string[] }> = [];
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        queries.push({ sql: args[0], params: [] });
        return prepare.apply(store.db, args);
      }) as typeof prepare;
      try {
        for (const options of [{ includeStoredSpellings: true }, { includeStoredSpellings: false }]) {
          for (const projects of [['app'], ['app', 'Other']]) {
            const before = queries.length;
            projectReadKeys(store.db, projects, options);
            for (const query of queries.slice(before)) query.params = projects;
          }
        }
      } finally {
        store.db.prepare = prepare;
      }
      expect(queries.length).toBeGreaterThan(0);
      let checkedArms = 0;
      for (const { sql, params } of queries) {
        const plan = store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ parent: number; detail: string }>;
        const sortedArms = new Set(
          plan.filter(row => row.detail.startsWith('USE TEMP B-TREE FOR ORDER BY')).map(row => row.parent)
        );
        for (const arm of sortedArms) {
          const steps = plan.filter(row => row.parent === arm).map(row => row.detail);
          if (!steps.some(step => /\b(SCAN|SEARCH)\s+(observations|session_summaries|sdk_sessions)\b/.test(step))) continue;
          checkedArms++;
          expect(steps).toContain('USE TEMP B-TREE FOR DISTINCT');
        }
      }
      // The stored-spelling lookups are sorted arms; the check must have seen them.
      expect(checkedArms).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });
});
