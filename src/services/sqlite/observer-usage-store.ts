import type { Database } from 'bun:sqlite';
import { OBSERVER_USAGE_WINDOWS, type ObserverCallUsage, type ObserverUsageDays, type ObserverUsageSummary, type ObserverUsageWindow } from '../../shared/observer-usage-types.js';
import { estimateLegacyDiscoveryUsd, estimateObserverCallUsd } from '../worker/observer-model-prices.js';
import { streamRows } from './stream-rows.js';

/**
 * The migration that adds the local observer usage ledger. Renumber here (and
 * LATEST_SCHEMA_VERSION in connection.ts) if main has moved by merge time.
 */
export const OBSERVER_USAGE_SCHEMA_VERSION = 80;

function hasTable(db: Database, name: string): boolean {
  return db.query('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table', name) !== null;
}

/**
 * Creates the ledger once. It is gated on the ledger's own tables and its
 * cutover row, never on the version number, so a migration from another
 * branch that stamped the same number cannot skip it or move its cutover.
 */
export function ensureObserverUsageSchema(db: Database, nowMs: number): void {
  db.transaction(() => {
    if (!hasTable(db, 'observer_usage_tracking')) {
      db.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
        has_reported_usage INTEGER NOT NULL,
        call_count INTEGER NOT NULL DEFAULT 1,
        cache_creation_1h_tokens INTEGER
      )`);
      db.run('CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)');
      if (!hasTable(db, 'observer_usage_legacy_daily')) snapshotLegacyObserverUsage(db, nowMs);
      // One row: when measured tracking began. The legacy cohort covers the time before it.
      db.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`);
      db.query('INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)').run(nowMs);
    }
    db.query('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)')
      .run(OBSERVER_USAGE_SCHEMA_VERSION, new Date(nowMs).toISOString());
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
    -- Legacy timestamps can have only second precision. Keep different prompts
    -- separate at the same instant, treating both NULL and 0 as unnumbered.
    WITH old_observations AS (
      SELECT memory_session_id, COALESCE(prompt_number, 0) AS prompt_number, generated_by_model AS model, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM observations
      WHERE origin_device_id IS NULL AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    old_summaries AS (
      SELECT memory_session_id, COALESCE(prompt_number, 0) AS prompt_number, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM session_summaries
      WHERE origin_device_id IS NULL AND discovery_tokens > 0 AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    observation_turns AS (
      SELECT memory_session_id, stamp, prompt_number,
        SUM(DISTINCT CASE WHEN discovery_tokens > 0 THEN discovery_tokens END) AS tokens,
        CASE WHEN COUNT(DISTINCT COALESCE(model, '')) = 1 THEN COALESCE(MIN(model), '') ELSE '' END AS model
      FROM old_observations
      GROUP BY memory_session_id, stamp, prompt_number
    ),
    evidence AS (
      SELECT memory_session_id, stamp, prompt_number, tokens, model FROM observation_turns
      UNION ALL
      SELECT summary.memory_session_id, summary.stamp, summary.prompt_number, MAX(summary.discovery_tokens), NULL
      FROM old_summaries summary
      -- Updating a summary can move its timestamp while keeping the original token count.
      -- Only an equal count for the same prompt suggests a shared legacy call.
      WHERE NOT EXISTS (
        SELECT 1 FROM observation_turns turn
        WHERE turn.memory_session_id = summary.memory_session_id
          AND turn.prompt_number = summary.prompt_number AND summary.prompt_number <> 0
          AND turn.stamp < summary.stamp AND turn.tokens = summary.discovery_tokens
      )
      GROUP BY memory_session_id, stamp, prompt_number
    ),
    turns AS (
      SELECT stamp, MAX(tokens) AS tokens, COALESCE(MAX(model), '') AS model
      FROM evidence
      GROUP BY memory_session_id, stamp, prompt_number
    )
    INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens)
    SELECT strftime('%Y-%m-%d', stamp / 1000.0, 'unixepoch'), model, SUM(tokens)
    FROM turns
    WHERE tokens > 0
    GROUP BY 1, 2
  `).run({ $start: start, $cutover: cutoverMs, $millis: MILLIS_EPOCH_FLOOR });
}

type StoredCall = Pick<ObserverCallUsage, 'provider' | 'model' | 'billing' | 'endedAtMs'> & ObserverCallUsage['tokens'] & {
  callCount: number;
  reported: number;
  cacheCreation1hTokens: number | null;
};

function emptyWindow(days: ObserverUsageDays): ObserverUsageWindow {
  return {
    days, calls: 0, incompleteCalls: 0, unpricedCalls: 0, subscriptionCalls: 0, estimatedUsd: null,
    tokens: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null },
  };
}

function summarizeWindows(db: Database, nowMs: number, cutoverMs: number): ObserverUsageSummary['windows'] {
  const [short, long] = OBSERVER_USAGE_WINDOWS;
  const shortStart = startOfWindow(nowMs, short);
  const longStart = startOfWindow(nowMs, long);
  const windows = { [short]: emptyWindow(short), [long]: emptyWindow(long) };
  const ranges = [[longStart, windows[long]], [shortStart, windows[short]]] as const;

  // A prompt tier applies to its request before costs are summed for the window.
  const calls = db.query<StoredCall, [number, number]>(`
    SELECT provider, model, billing, has_reported_usage AS reported, call_count AS callCount,
      ended_at_epoch AS endedAtMs, cache_creation_1h_tokens AS cacheCreation1hTokens,
      input_tokens AS inputTokens, cache_creation_tokens AS cacheCreationTokens,
      cache_read_tokens AS cacheReadTokens, output_tokens AS outputTokens
    FROM observer_model_calls
    WHERE ended_at_epoch >= ? AND ended_at_epoch <= ?
  `);

  for (const { provider, model, billing, callCount, reported, endedAtMs, cacheCreation1hTokens, ...tokens }
    of streamRows(calls, longStart, nowMs) as Iterable<StoredCall>) {
    const cost = estimateObserverCallUsd({
      provider, model, billing, endedAtMs, hasReportedUsage: Boolean(reported), tokens, callCount,
      cacheCreation1hTokens: cacheCreation1hTokens ?? undefined,
    });
    for (const [start, window] of ranges) {
      if (endedAtMs < start) continue;
      window.calls += callCount;
      window.tokens.inputTokens += tokens.inputTokens;
      window.tokens.cacheCreationTokens += tokens.cacheCreationTokens;
      window.tokens.cacheReadTokens += tokens.cacheReadTokens;
      window.tokens.outputTokens += tokens.outputTokens;
      if (billing === 'subscription') window.subscriptionCalls += callCount;
      if (!reported) window.incompleteCalls += callCount;
      if (cost === null) window.unpricedCalls += callCount;
      else window.estimatedUsd = (window.estimatedUsd ?? 0) + cost;
    }
  }

  if (longStart < cutoverMs) {
    const history = db.query<{ model: string; tokens: number; day: string }, [string, string]>(`
      SELECT model, discovery_tokens AS tokens, day_utc AS day
      FROM observer_usage_legacy_daily WHERE day_utc BETWEEN ? AND ?
    `).all(utcDay(longStart), utcDay(nowMs));
    for (const { model, tokens, day } of history) {
      const dayMs = Date.parse(day);
      const cost = estimateLegacyDiscoveryUsd(model, tokens, dayMs);
      for (const [start, window] of ranges) {
        if (dayMs < start || start >= cutoverMs) continue;
        window.legacy.discoveryTokens += tokens;
        if (cost === null) window.legacy.unpricedTokens += tokens;
        else window.legacy.estimatedUsd = (window.legacy.estimatedUsd ?? 0) + cost;
      }
    }
  }

  return windows;
}

export function readObserverUsageSummary(db: Database, nowMs: number): ObserverUsageSummary {
  return db.transaction((): ObserverUsageSummary => {
    const tracking = db.query<{ trackedSinceMs: number }, []>(
      'SELECT tracked_since_epoch AS trackedSinceMs FROM observer_usage_tracking WHERE id = 1',
    ).get();
    if (!tracking) {
      // No cutover recorded: nothing is measured, and no window may count legacy history.
      const [short, long] = OBSERVER_USAGE_WINDOWS;
      return {
        asOfMs: nowMs, trackedSinceMs: nowMs, currency: 'USD',
        windows: { [short]: emptyWindow(short), [long]: emptyWindow(long) },
      };
    }
    const { trackedSinceMs } = tracking;
    return {
      asOfMs: nowMs, trackedSinceMs, currency: 'USD',
      windows: summarizeWindows(db, nowMs, trackedSinceMs),
    };
  })();
}
