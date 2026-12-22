import { describe, it, expect } from 'bun:test';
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
});