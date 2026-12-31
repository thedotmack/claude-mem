import { expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { OBSERVER_USAGE_SCHEMA_VERSION } from '../../../src/services/sqlite/observer-usage-store.js';

/** Return a database to its state before the observer usage migration. */
function dropObserverUsageSchema(db: Database): void {
  db.run('DELETE FROM schema_versions WHERE version >= ?', [OBSERVER_USAGE_SCHEMA_VERSION]);
  for (const table of ['observer_model_calls', 'observer_usage_legacy_daily', 'observer_usage_tracking']) {
    db.run(`DROP TABLE IF EXISTS ${table}`);
  }
}

it('creates the ledger in one migration and keeps its entries on reopen', async () => {
  const db = new Database(':memory:');
  try {
    new SessionStore(db);
    dropObserverUsageSchema(db);
    new SessionStore(db);
    // Later migrations re-stamp too, so check this migration's own version.
    expect(db.query('SELECT version FROM schema_versions WHERE version = ?').get(OBSERVER_USAGE_SCHEMA_VERSION)).toEqual({ version: OBSERVER_USAGE_SCHEMA_VERSION });

    const { insertObserverCallUsage } = await import('../../../src/services/sqlite/observer-usage-store.js');
    const row = {
      callId: 'receipt', sessionDbId: 1, endedAtMs: 1000, provider: 'claude',
      model: 'claude-sonnet-4-6', billing: 'subscription', hasReportedUsage: true,
      tokens: { inputTokens: 120, cacheCreationTokens: 20, cacheReadTokens: 30, outputTokens: 40 },
    } as const;
    insertObserverCallUsage(db, row);
    insertObserverCallUsage(db, { ...row, endedAtMs: 2000 });
    const trackedSince = db.query('SELECT tracked_since_epoch FROM observer_usage_tracking').all();
    new SessionStore(db);
    new SessionStore(db);
    expect(db.query('SELECT call_id, ended_at_epoch, call_count, cache_creation_1h_tokens FROM observer_model_calls').all()).toEqual([
      { call_id: 'receipt', ended_at_epoch: 1000, call_count: 1, cache_creation_1h_tokens: null },
    ]);
    expect(db.query('SELECT tracked_since_epoch FROM observer_usage_tracking').all()).toEqual(trackedSince);
  } finally {
    db.close();
  }
});

it('creates the ledger when another migration already stamped its version number', () => {
  const db = new Database(':memory:');
  try {
    new SessionStore(db);
    dropObserverUsageSchema(db);
    db.run('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)', [OBSERVER_USAGE_SCHEMA_VERSION, new Date(0).toISOString()]);
    new SessionStore(db);
    const tables = db.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'observer_%' ORDER BY name`).all();
    expect(tables).toEqual([{ name: 'observer_model_calls' }, { name: 'observer_usage_legacy_daily' }, { name: 'observer_usage_tracking' }]);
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

it('summarizes both UTC windows in one ledger scan with exact boundary inclusion', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const seven = Date.UTC(2026, 10, 30);
    const thirty = Date.UTC(2026, 10, 7);
    for (const endedAtMs of [thirty - 1, thirty, seven - 1, seven, now, now + 1]) {
      insertObserverCallUsage(store.db, { ...row, callId: String(endedAtMs), endedAtMs });
    }
    const query = spyOn(store.db, 'query');
    const summary = readObserverUsageSummary(store.db, now);
    expect(query.mock.calls.filter(([sql]) => /FROM observer_model_calls\b/.test(sql))).toHaveLength(1);
    query.mockRestore();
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
  }, cacheCreation1hTokens: 0 };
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

it('keeps cache writes with an unknown lifetime out of the estimate even beside known writes', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const tokens = { inputTokens: 0, cacheCreationTokens: 1e6, cacheReadTokens: 0, outputTokens: 0 };
    insertObserverCallUsage(store.db, { ...row, tokens, callId: 'unknown-lifetime' });
    insertObserverCallUsage(store.db, { ...row, tokens, callId: 'five-minutes', cacheCreation1hTokens: 0 });
    insertObserverCallUsage(store.db, { ...row, tokens, callId: 'one-hour', cacheCreation1hTokens: 1e6 });
    expect(readObserverUsageSummary(store.db, now).windows[7]).toMatchObject({
      calls: 3, incompleteCalls: 0, unpricedCalls: 1, tokens: { cacheCreationTokens: 3e6 }, estimatedUsd: 3.25,
    });
  } finally {
    store.close();
  }
});

it('prices each Haiku 5.5 request from its full prompt size before summing the window', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const { estimateObserverCallUsd } = await import('../../../src/services/worker/observer-model-prices.js');
  const store = new SessionStore(':memory:');
  try {
    const cases = [
      { cacheReadTokens: 49_999, usd: 0.00749999 },
      { cacheReadTokens: 50_000, usd: 0.0075 },
      { cacheReadTokens: 50_001, usd: 0.03750005 },
    ];
    for (const { cacheReadTokens, usd } of cases) {
      const call = {
        ...row, callId: String(cacheReadTokens), model: 'claude-haiku-5-5', cacheCreation1hTokens: 10_000,
        tokens: { inputTokens: 20_000, cacheCreationTokens: 30_000, cacheReadTokens, outputTokens: 1_000 },
      };
      expect(estimateObserverCallUsd(call)).toBeCloseTo(usd, 10);
      insertObserverCallUsage(store.db, call);
    }
    const windows = readObserverUsageSummary(store.db, now).windows;
    for (const window of [windows[7], windows[30]]) {
      expect(window).toMatchObject({ calls: 3, unpricedCalls: 0 });
      expect(window.estimatedUsd).toBeCloseTo(0.05250004, 10);
    }
  } finally {
    store.close();
  }
});

it('leaves aggregated Haiku 5.5 calls unpriced when the request tier is ambiguous', async () => {
  const { estimateObserverCallUsd } = await import('../../../src/services/worker/observer-model-prices.js');
  expect(estimateObserverCallUsd({
    ...row, model: 'claude-haiku-5-5', callCount: 2,
    tokens: { inputTokens: 150_000, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 1_000 },
  })).toBeNull();
});

it('estimates legacy Haiku 5.5 history at base rates in both windows', async () => {
  const { readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    store.db.run('UPDATE observer_usage_tracking SET tracked_since_epoch = ?', [now]);
    store.db.run(`INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens)
      VALUES ('2026-12-05', 'claude-haiku-5-5', 150000)`);

    const { windows } = readObserverUsageSummary(store.db, now);
    for (const window of [windows[7], windows[30]]) {
      expect(window).toMatchObject({ calls: 0, legacy: { discoveryTokens: 150_000, unpricedTokens: 0 } });
      expect(window.legacy.estimatedUsd).toBeCloseTo(0.033, 10);
    }
  } finally {
    store.close();
  }
});

it('uses the listed cache read rate for Fable 5.2 and leaves unknown IDs unpriced', async () => {
  const { estimateObserverCallUsd } = await import('../../../src/services/worker/observer-model-prices.js');
  const call = {
    ...row, model: 'claude-fable-5-2',
    tokens: { inputTokens: 10_000, cacheCreationTokens: 0, cacheReadTokens: 500_000, outputTokens: 1_000 },
  };
  expect(estimateObserverCallUsd(call)).toBeCloseTo(0.22, 10);
  expect(estimateObserverCallUsd({ ...call, model: 'claude-fable-5-99' })).toBeNull();
});

it('prunes observer usage outside the longest UTC window on the daily maintenance sweep', async () => {
  const { insertObserverCallUsage } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const { WorkerService } = await import('../../../src/services/worker-service.js');
  const store = new SessionStore(':memory:');
  const worker = Object.assign(Object.create(WorkerService.prototype), {
    dbManager: { getSessionStore: () => store },
  }) as { startDailyRetention(): void; stopDailyRetention(): void };
  const start = Date.UTC(2026, 10, 7);
  insertObserverCallUsage(store.db, { ...row, callId: 'expired', endedAtMs: start - 1 });
  insertObserverCallUsage(store.db, { ...row, callId: 'boundary', endedAtMs: start });
  insertObserverCallUsage(store.db, { ...row, callId: 'current' });
  const clock = spyOn(Date, 'now').mockReturnValue(now);
  const timeout = spyOn(globalThis, 'setTimeout');
  const interval = spyOn(globalThis, 'setInterval');
  try {
    worker.startDailyRetention();
    (timeout.mock.calls[0][0] as () => void)();
    const receipts = () => store.db.query('SELECT call_id FROM observer_model_calls ORDER BY call_id').all();
    expect(receipts()).toEqual([{ call_id: 'boundary' }, { call_id: 'current' }]);

    clock.mockReturnValue(now + 24 * hour);
    (interval.mock.calls[0][0] as () => void)();
    expect(receipts()).toEqual([{ call_id: 'current' }]);
  } finally {
    clearTimeout(timeout.mock.results[0]?.value);
    worker.stopDailyRetention();
    timeout.mockRestore();
    interval.mockRestore();
    clock.mockRestore();
    store.close();
  }
});

it('freezes the legacy cohort and deduplicates a same-turn summary', async () => {
  const { ensureObserverUsageSchema, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  const { db } = store;
  try {
    dropObserverUsageSchema(db);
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

it('keeps distinct legacy prompts recorded in the same second', async () => {
  const { ensureObserverUsageSchema, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const { db } = store;
    dropObserverUsageSchema(db);
    const id = store.createSDKSession('same-second', 'fixture', 'Fixture');
    store.ensureMemorySessionIdRegistered(id, 'same-second-memory');
    const then = now - hour;
    for (const prompt of [1, 2]) {
      store.storeObservation('same-second-memory', 'fixture', {
        title: `Observation for prompt ${prompt}`, type: 'discovery', subtitle: null, narrative: 'Fixture narrative',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, prompt, 60, prompt === 1 ? then / 1000 : then, row.model, { skipTitleDedup: true });
    }
    for (const prompt of [3, 4]) {
      store.storeSummary('same-second-memory', 'fixture', {
        request: 'Fixture', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      }, prompt, 20, then);
    }

    ensureObserverUsageSchema(db, now);
    const { windows } = readObserverUsageSummary(db, now);
    for (const days of [7, 30] as const) {
      expect(windows[days].legacy).toMatchObject({ discoveryTokens: 160, unpricedTokens: 40 });
    }
  } finally {
    store.close();
  }
});

it('does not count a moved legacy summary twice when its prompt already accounts for the tokens', async () => {
  const { ensureObserverUsageSchema, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const { db } = store;
    dropObserverUsageSchema(db);
    const id = store.createSDKSession('updated-legacy-summary', 'fixture', 'Fixture');
    store.ensureMemorySessionIdRegistered(id, 'updated-summary-memory');
    const observation = {
      title: 'Fixture observation', type: 'discovery', subtitle: null, narrative: 'Fixture narrative',
      facts: [], concepts: [], files_read: [], files_modified: [],
    };
    const summary = { request: 'Fixture', investigated: '', learned: '', completed: '', next_steps: '', notes: null };
    const save = (observations: Parameters<SessionStore['storeObservations']>[2], prompt: number, tokens: number, stamp: number) =>
      store.storeObservations('updated-summary-memory', 'fixture', observations, { ...summary }, prompt, tokens, stamp, row.model);
    const before = save([observation], 1, 100, now - 2 * hour);
    const updated = save([], 1, 30, now - hour);
    expect(updated).toMatchObject({ summaryUpdated: true, summaryId: before.summaryId });
    save([], 2, 50, now - hour / 2);

    ensureObserverUsageSchema(db, now);
    expect(readObserverUsageSummary(db, now).windows[7].legacy).toMatchObject({
      discoveryTokens: 150, unpricedTokens: 50,
    });
  } finally {
    store.close();
  }
});

it.each([
  {
    name: 'has fewer tokens than an earlier turn for the same prompt',
    observations: [{ prompt: 1, tokens: 100 }], summaryTokens: 30, expectedTokens: 130,
  },
  {
    name: 'has more tokens than an earlier turn for the same prompt',
    observations: [{ prompt: 1, tokens: 100 }], summaryTokens: 150, expectedTokens: 250,
  },
  {
    name: 'matches the token count of an earlier turn with mixed prompt numbers',
    observations: [{ prompt: 1, tokens: 60 }, { prompt: 2, tokens: 40 }], summaryTokens: 100, expectedTokens: 200,
  },
])('keeps a legacy summary that $name', async ({ observations, summaryTokens, expectedTokens }) => {
  const { ensureObserverUsageSchema, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    const { db } = store;
    dropObserverUsageSchema(db);
    const id = store.createSDKSession('separate-legacy-summary', 'fixture', 'Fixture');
    store.ensureMemorySessionIdRegistered(id, 'separate-summary-memory');
    for (const { prompt, tokens } of observations) {
      store.storeObservation('separate-summary-memory', 'fixture', {
        title: `Observation for prompt ${prompt}`, type: 'discovery', subtitle: null, narrative: 'Fixture narrative',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, prompt, tokens, now - 2 * hour, row.model, { skipTitleDedup: true });
    }
    store.storeSummary('separate-summary-memory', 'fixture', {
      request: 'Fixture', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, summaryTokens, now - hour);

    ensureObserverUsageSchema(db, now);
    const { windows } = readObserverUsageSummary(db, now);
    expect(windows[7].legacy.discoveryTokens).toBe(expectedTokens);
    expect(windows[30].legacy.discoveryTokens).toBe(expectedTokens);
  } finally {
    store.close();
  }
});

it('prices exact served model IDs and applies Gemini Flash rates on the call date', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  const rateChange = Date.UTC(2027, 0, 1);
  try {
    const tokens = { inputTokens: 1e6, cacheCreationTokens: 0, cacheReadTokens: 1e6, outputTokens: 1e6 };
    const add = (callId: string, provider: 'claude' | 'gemini', model: string, endedAtMs: number) =>
      insertObserverCallUsage(store.db, { ...row, callId, provider, model, endedAtMs, tokens });
    add('three-five-served', 'gemini', 'gemini-3.5-flash-001', rateChange);
    add('three-six-before', 'gemini', 'gemini-3.6-flash', rateChange - 1);
    add('three-six-after', 'gemini', 'gemini-3.6-flash', rateChange);
    add('three-eight-before', 'gemini', 'gemini-3.8-flash', rateChange - 1);
    add('three-eight-after', 'gemini', 'gemini-3.8-flash', rateChange);
    add('moving-alias', 'gemini', 'gemini-flash-latest', rateChange);
    add('retired-alias', 'gemini', 'gemini-3.5-flash', rateChange);
    add('sonnet-five', 'claude', 'claude-sonnet-5', rateChange);
    const window = readObserverUsageSummary(store.db, rateChange).windows[7];
    expect(window).toMatchObject({ calls: 8, unpricedCalls: 2 });
    expect(window.estimatedUsd).toBeCloseTo(10.65 + 2 * (4.575 + 9.15) + 12.2, 8);
  } finally {
    store.close();
  }
});

it('returns empty windows instead of throwing when the tracking cutover is missing', async () => {
  const { insertObserverCallUsage, readObserverUsageSummary } = await import('../../../src/services/sqlite/observer-usage-store.js');
  const store = new SessionStore(':memory:');
  try {
    insertObserverCallUsage(store.db, row);
    store.db.run(`INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens) VALUES ('2026-12-05', ?, 500)`, [row.model]);
    store.db.run('DELETE FROM observer_usage_tracking');
    const summary = readObserverUsageSummary(store.db, now);
    expect(summary).toMatchObject({ asOfMs: now, trackedSinceMs: now, currency: 'USD' });
    for (const days of [7, 30] as const) {
      expect(summary.windows[days]).toEqual({
        days, calls: 0, incompleteCalls: 0, unpricedCalls: 0, subscriptionCalls: 0, estimatedUsd: null,
        tokens: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
        legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null },
      });
    }
  } finally {
    store.close();
  }
});
