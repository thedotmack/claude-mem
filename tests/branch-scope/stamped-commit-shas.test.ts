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
      store.db.query = ((...args: Parameters<typeof query>) => {
        queries.push(args[0]);
        return query.apply(store.db, args);
      }) as typeof query;
      stampedCommitShas(store.db);
    } finally {
      store.close();
    }
    expect(queries).toHaveLength(1);
    const arms = queries[0].split(/\bUNION\b/i).map(arm => arm.trim());
    expect(arms).toHaveLength(2);
    expect(arms[0]).toMatch(/^SELECT DISTINCT commit_sha FROM observations\b/);
    expect(arms[1]).toMatch(/^SELECT DISTINCT commit_sha FROM session_summaries\b/);
  });
});
