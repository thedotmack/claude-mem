import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

it('migrates v78 idempotently and preserves ledger entries on reopen', async () => {
  const db = new Database(':memory:');
  try {
    new SessionStore(db);
    db.run('DELETE FROM schema_versions WHERE version >= 79');
    db.run('DROP TABLE IF EXISTS observer_model_calls');
    db.run('DROP TABLE IF EXISTS observer_usage_legacy_daily');
    new SessionStore(db);
    expect(db.query('SELECT MAX(version) AS version FROM schema_versions').get()).toEqual({ version: 79 });

    const { insertObserverCallUsage } = await import('../../../src/services/sqlite/observer-usage-store.js');
    const row = {
      callId: 'receipt', sessionDbId: 1, endedAtMs: 1000, provider: 'claude',
      model: 'claude-sonnet-4-6', billing: 'subscription', hasReportedUsage: true,
      tokens: { inputTokens: 120, cacheCreationTokens: 20, cacheReadTokens: 30, outputTokens: 40 },
    } as const;
    insertObserverCallUsage(db, row);
    insertObserverCallUsage(db, { ...row, endedAtMs: 2000 });
    new SessionStore(db);
    expect(db.query('SELECT call_id, ended_at_epoch FROM observer_model_calls').all()).toEqual([
      { call_id: 'receipt', ended_at_epoch: 1000 },
    ]);
  } finally {
    db.close();
  }
});
