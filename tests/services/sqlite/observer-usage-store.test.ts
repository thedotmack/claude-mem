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

const now = Date.UTC(2026, 11, 6, 12);
const hour = 60 * 60 * 1000;
const row = {
  callId: 'fixture', sessionDbId: 15, endedAtMs: now, provider: 'claude',
  model: 'claude-haiku-4-5-20251001', billing: 'api', hasReportedUsage: true,
  tokens: { inputTokens: 1, cacheCreationTokens: 2, cacheReadTokens: 3, outputTokens: 4 },
} as const;

it('summarizes UTC 7- and 30-day windows with exact boundary inclusion', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const seven = Date.UTC(2026, 10, 30);
    const thirty = Date.UTC(2026, 10, 7);
    for (const endedAtMs of [thirty - 1, thirty, seven - 1, seven, now, now + 1]) {
      insertObserverCallUsage(store.db, { ...row, callId: String(endedAtMs), endedAtMs });
    }
    const summary = readObserverUsageSummary(store.db, now);
    expect(summary).toMatchObject({
      asOfMs: now, currency: 'USD',
      windows: {
        7: { days: 7, calls: 2, tokens: { inputTokens: 2, cacheCreationTokens: 4, cacheReadTokens: 6, outputTokens: 8 } },
        30: { days: 30, calls: 4, tokens: { inputTokens: 4, cacheCreationTokens: 8, cacheReadTokens: 12, outputTokens: 16 } },
      },
    });
  } finally {
    store.close();
  }
});

it('prices known buckets and never prices unknown or incomplete usage as zero', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const { estimateObserverCallUsd } = await import('../../../src/services/worker/observer-model-prices.js');
  const store = new SessionStore(':memory:');
  const subscription = { ...row, billing: 'subscription' as const, tokens: {
    inputTokens: 1e6, cacheCreationTokens: 1e6, cacheReadTokens: 1e6, outputTokens: 1e6,
  } };
  try {
    expect(readObserverUsageSummary(store.db, now).windows[7]).toMatchObject({ calls: 0, estimatedUsd: null });
    expect(estimateObserverCallUsd(subscription)).toBe(7.35);
    insertObserverCallUsage(store.db, { ...row, model: 'haiku', callId: 'moving-alias' });
    insertObserverCallUsage(store.db, { ...row, hasReportedUsage: false, callId: 'partial' });
    insertObserverCallUsage(store.db, { ...row, billing: 'unknown', callId: 'gateway' });
    insertObserverCallUsage(store.db, { ...row, provider: 'gemini', model: 'gemini-3-flash-preview', callId: 'unpriced-cache' });
    expect(readObserverUsageSummary(store.db, now).windows[7]).toMatchObject({
      calls: 4, incompleteCalls: 1, unpricedCalls: 4, subscriptionCalls: 0, estimatedUsd: null,
    });
    insertObserverCallUsage(store.db, subscription);
    insertObserverCallUsage(store.db, { ...row, provider: 'gemini', model: 'gemini-3-flash-preview',
      tokens: { ...row.tokens, cacheCreationTokens: 0 }, callId: 'priced-gemini' });
    const window = readObserverUsageSummary(store.db, now).windows[7];
    expect(window).toMatchObject({ calls: 6, incompleteCalls: 1, unpricedCalls: 4, subscriptionCalls: 1 });
    expect(window.estimatedUsd).toBeCloseTo(7.35001265, 9);
  } finally {
    store.close();
  }
});

it('freezes the legacy cohort and deduplicates a same-turn summary', async () => {
  const { ensureObserverUsageSchema, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  const { db } = store;
  try {
    db.run('DELETE FROM schema_versions WHERE version = 79');
    db.run('DROP TABLE observer_model_calls');
    db.run('DROP TABLE IF EXISTS observer_usage_legacy_daily');
    const id = store.createSDKSession('owned-legacy', 'fixture', 'Fixture');
    store.ensureMemorySessionIdRegistered(id, 'legacy-memory');
    const add = (title: string, timestamp: number, tokens: number, model?: string) => store.storeObservation('legacy-memory', 'fixture', {
      title, type: 'discovery', subtitle: null, narrative: 'Fixture narrative',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, tokens, timestamp, model, { skipTitleDedup: true });
    const summary = (timestamp: number, tokens: number) => store.storeSummary('legacy-memory', 'fixture', {
      request: 'Fixture', investigated: '', learned: 'Fixture result', completed: '', next_steps: '', notes: null,
    }, 1, tokens, timestamp);
    const then = now - hour;
    add('First observation', then / 1000, 100, row.model);
    add('Second observation', then, 100, row.model);
    summary(then, 100);
    summary(then - hour, 25);
    const replicaId = store.createSDKSession('synced-legacy', 'fixture', 'Fixture');
    store.ensureMemorySessionIdRegistered(replicaId, 'synced-memory');
    db.run(`INSERT INTO observations (memory_session_id, project, title, type, created_at, created_at_epoch,
      generated_by_model, discovery_tokens, origin_device_id) VALUES
      ('synced-memory', 'fixture', 'Synced', 'discovery', ?, ?, ?, 800, 'other-device')`,
      [new Date(then).toISOString(), then, row.model]);
    db.run(`INSERT INTO session_summaries (memory_session_id, project, created_at, created_at_epoch,
      discovery_tokens, origin_device_id) VALUES ('synced-memory', 'fixture', ?, ?, 900, 'other-device')`,
      [new Date(then - hour).toISOString(), (then - hour) / 1000]);
    add('At cutover', now, 999, row.model);
    add('Before the cohort', now - 31 * 24 * hour, 999, row.model);

    ensureObserverUsageSchema(db, now);
    const before = readObserverUsageSummary(db, now);
    expect(before.trackedSinceMs).toBe(now);
    expect(before.windows[7]).toMatchObject({
      calls: 0, legacy: { discoveryTokens: 125, unpricedTokens: 25 },
    });

    expect(before.windows[7].legacy.estimatedUsd).toBeCloseTo(0.00022, 10);

    db.run('UPDATE session_summaries SET discovery_tokens = 900');
    add('Backdated new observation', then, 900, row.model);
    ensureObserverUsageSchema(db, now + hour);
    expect(readObserverUsageSummary(db, now)).toEqual(before);
  } finally {
    store.close();
  }
});
