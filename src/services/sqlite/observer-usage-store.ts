import type { Database } from 'bun:sqlite';
import { OBSERVER_USAGE_WINDOWS, type ObserverCallUsage, type ObserverUsageDays, type ObserverUsageSummary, type ObserverUsageWindow } from '../../shared/observer-usage-types.js';
import { estimateLegacyDiscoveryUsd, estimateObserverCallUsd, GEMINI_36_STANDARD_RATE_START_MS } from '../worker/observer-model-prices.js';

const OBSERVER_USAGE_SCHEMA_VERSION = 79;
const OBSERVER_USAGE_DETAILS_SCHEMA_VERSION = 80;

export function ensureObserverUsageSchema(db: Database, nowMs: number): void {
  db.transaction(() => {
    const hasVersion = db.query('SELECT 1 FROM schema_versions WHERE version = ?');
    const stampVersion = db.query('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)');
    const appliedAt = new Date(nowMs).toISOString();
    if (!hasVersion.get(OBSERVER_USAGE_SCHEMA_VERSION)) {
      db.run(`CREATE TABLE observer_model_calls (
        call_id TEXT PRIMARY KEY,
        session_db_id INTEGER NOT NULL,
        ended_at_epoch INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        billing TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        cache_creation_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        has_reported_usage INTEGER NOT NULL
      )`);
      db.run('CREATE INDEX idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)');
      snapshotLegacyObserverUsage(db, nowMs);
      stampVersion.run(OBSERVER_USAGE_SCHEMA_VERSION, appliedAt);
    }
    if (!hasVersion.get(OBSERVER_USAGE_DETAILS_SCHEMA_VERSION)) {
      db.run('ALTER TABLE observer_model_calls ADD COLUMN call_count INTEGER NOT NULL DEFAULT 1');
      db.run('ALTER TABLE observer_model_calls ADD COLUMN cache_creation_1h_tokens INTEGER');
      stampVersion.run(OBSERVER_USAGE_DETAILS_SCHEMA_VERSION, appliedAt);
    }
  }).immediate();
}

export function insertObserverCallUsage(db: Database, row: ObserverCallUsage): void {
  db.query(`INSERT INTO observer_model_calls (
    call_id, session_db_id, ended_at_epoch, provider, model, billing,
    input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, has_reported_usage,
    call_count, cache_creation_1h_tokens
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(call_id) DO NOTHING`).run(
    row.callId, row.sessionDbId, row.endedAtMs, row.provider, row.model, row.billing,
    row.tokens.inputTokens, row.tokens.cacheCreationTokens, row.tokens.cacheReadTokens, row.tokens.outputTokens,
    Number(row.hasReportedUsage), row.callCount ?? 1, row.cacheCreation1hTokens ?? null,
  );
}

const DAY_MS = 86_400_000;
const MILLIS_EPOCH_FLOOR = 1_000_000_000_000;

function startOfWindow(nowMs: number, days: ObserverUsageDays): number {
  return (Math.floor(nowMs / DAY_MS) - (days - 1)) * DAY_MS;
}

export function pruneExpiredObserverCallUsage(db: Database, nowMs: number): void {
  const [, longest] = OBSERVER_USAGE_WINDOWS;
  db.query('DELETE FROM observer_model_calls WHERE ended_at_epoch < ?').run(startOfWindow(nowMs, longest));
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Run once inside the migration; new writes never update this cohort. */
export function snapshotLegacyObserverUsage(db: Database, cutoverMs: number): void {
  db.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);

  const start = startOfWindow(cutoverMs, 30);
  // Bind each unit separately so the existing timestamp indexes can limit
  // the cohort before we normalize and group it.
  db.query(`
    WITH old_observations AS (
      SELECT memory_session_id, generated_by_model AS model, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM observations
      WHERE origin_device_id IS NULL AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    old_summaries AS (
      SELECT memory_session_id, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM session_summaries
      WHERE origin_device_id IS NULL AND discovery_tokens > 0 AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    evidence AS (
      SELECT memory_session_id, stamp,
        SUM(DISTINCT CASE WHEN discovery_tokens > 0 THEN discovery_tokens END) AS tokens,
        CASE WHEN COUNT(DISTINCT COALESCE(model, '')) = 1 THEN COALESCE(MIN(model), '') ELSE '' END AS model
      FROM old_observations
      GROUP BY memory_session_id, stamp
      UNION ALL
      SELECT memory_session_id, stamp, MAX(discovery_tokens), NULL
      FROM old_summaries
      GROUP BY memory_session_id, stamp
    ),
    turns AS (
      SELECT stamp, MAX(tokens) AS tokens, COALESCE(MAX(model), '') AS model
      FROM evidence
      GROUP BY memory_session_id, stamp
    )
    INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens)
    SELECT strftime('%Y-%m-%d', stamp / 1000.0, 'unixepoch'), model, SUM(tokens)
    FROM turns
    WHERE tokens > 0
    GROUP BY 1, 2
  `).run({ $start: start, $cutover: cutoverMs, $millis: MILLIS_EPOCH_FLOOR });
}

type CallGroup = Pick<ObserverCallUsage, 'provider' | 'model' | 'billing' | 'endedAtMs'> & {
  calls: number;
  reported: number;
  inputTokens: number;
  cacheCreationTokens: number;
  cacheCreation1hTokens: number | null;
  cacheReadTokens: number;
  outputTokens: number;
};

function summarizeWindow(db: Database, nowMs: number, cutoverMs: number, days: ObserverUsageDays): ObserverUsageWindow {
  const start = startOfWindow(nowMs, days);
  const window: ObserverUsageWindow = {
    days, calls: 0, incompleteCalls: 0, unpricedCalls: 0, subscriptionCalls: 0, estimatedUsd: null,
    tokens: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null },
  };

  // A missing rate for an active cache bucket only affects the calls that
  // used it. Group those separately so other calls retain their estimates.
  const calls = db.query<CallGroup, [number, number, number]>(`
    SELECT provider, model, billing, has_reported_usage AS reported, SUM(call_count) AS calls,
      MIN(ended_at_epoch) AS endedAtMs, SUM(cache_creation_1h_tokens) AS cacheCreation1hTokens,
      SUM(input_tokens) AS inputTokens, SUM(cache_creation_tokens) AS cacheCreationTokens,
      SUM(cache_read_tokens) AS cacheReadTokens, SUM(output_tokens) AS outputTokens
    FROM observer_model_calls
    WHERE ended_at_epoch >= ? AND ended_at_epoch <= ?
    GROUP BY provider, model, billing, reported, cache_creation_tokens > 0, cache_read_tokens > 0,
      cache_creation_1h_tokens IS NULL, ended_at_epoch < ?
  `).all(start, nowMs, GEMINI_36_STANDARD_RATE_START_MS);

  for (const { provider, model, billing, calls: count, reported, endedAtMs, cacheCreation1hTokens, ...tokens } of calls) {
    window.calls += count;
    window.tokens.inputTokens += tokens.inputTokens;
    window.tokens.cacheCreationTokens += tokens.cacheCreationTokens;
    window.tokens.cacheReadTokens += tokens.cacheReadTokens;
    window.tokens.outputTokens += tokens.outputTokens;
    if (billing === 'subscription') window.subscriptionCalls += count;
    if (!reported) window.incompleteCalls += count;
    const cost = estimateObserverCallUsd({
      provider, model, billing, endedAtMs, hasReportedUsage: Boolean(reported), tokens,
      cacheCreation1hTokens: cacheCreation1hTokens ?? undefined,
    });
    if (cost === null) window.unpricedCalls += count;
    else window.estimatedUsd = (window.estimatedUsd ?? 0) + cost;
  }

  if (start < cutoverMs) {
    const history = db.query<{ model: string; tokens: number; day: string }, [string, string]>(`
      SELECT model, discovery_tokens AS tokens, day_utc AS day
      FROM observer_usage_legacy_daily WHERE day_utc BETWEEN ? AND ?
    `).all(utcDay(start), utcDay(nowMs));
    for (const { model, tokens, day } of history) {
      window.legacy.discoveryTokens += tokens;
      const cost = estimateLegacyDiscoveryUsd(model, tokens, Date.parse(day));
      if (cost === null) window.legacy.unpricedTokens += tokens;
      else window.legacy.estimatedUsd = (window.legacy.estimatedUsd ?? 0) + cost;
    }
  }

  return window;
}

export function readObserverUsageSummary(db: Database, nowMs: number): ObserverUsageSummary {
  return db.transaction((): ObserverUsageSummary => {
    const version = db.query<{ applied_at: string }, [number]>(
      'SELECT applied_at FROM schema_versions WHERE version = ?',
    ).get(OBSERVER_USAGE_SCHEMA_VERSION)!;
    const trackedSinceMs = Date.parse(version.applied_at);
    const [short, long] = OBSERVER_USAGE_WINDOWS;
    return {
      asOfMs: nowMs, trackedSinceMs, currency: 'USD',
      windows: {
        [short]: summarizeWindow(db, nowMs, trackedSinceMs, short),
        [long]: summarizeWindow(db, nowMs, trackedSinceMs, long),
      },
    };
  })();
}
