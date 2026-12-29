import { describe, it, expect } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { sqliteCountsInvocation } from '../../scripts/bug-report/collector.js';

describe('bug-report sqlite3 invocation', () => {
  it('passes the database path as a single argv entry, never a shell string', () => {
    const dbPath = 'C:\\weird "dir" & x; y\\claude-mem.db';

    const invocation = sqliteCountsInvocation(dbPath);

    expect(invocation.file).toBe('sqlite3');
    expect(invocation.args).toHaveLength(2);
    expect(invocation.args[0]).toBe(dbPath);
    expect(invocation.args[1]).toContain('COUNT(*)');
  });

  it('counts the rows of a claude-mem database', () => {
    const store = new SessionStore(':memory:');
    try {
      store.createSDKSession('session-1', 'demo', 'hello');
      const [query] = sqliteCountsInvocation('claude-mem.db').args.slice(1);

      expect(store.db.prepare(query).get()).toEqual({ observations: 0, sessions: 1, summaries: 0 });
    } finally {
      store.close();
    }
  });
});