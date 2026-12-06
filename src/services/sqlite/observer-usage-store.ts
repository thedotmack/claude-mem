import type { Database } from 'bun:sqlite';
import type { ObserverCallUsage } from '../../shared/observer-usage-types.js';

const OBSERVER_USAGE_SCHEMA_VERSION = 79;

export function ensureObserverUsageSchema(db: Database, nowMs: number): void {
  db.transaction(() => {
    if (db.query('SELECT 1 FROM schema_versions WHERE version = ?').get(OBSERVER_USAGE_SCHEMA_VERSION)) return;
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
    db.run('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)', [
      OBSERVER_USAGE_SCHEMA_VERSION, new Date(nowMs).toISOString(),
    ]);
  }).immediate();
}

export function insertObserverCallUsage(db: Database, row: ObserverCallUsage): void {
  db.query(`INSERT INTO observer_model_calls (
    call_id, session_db_id, ended_at_epoch, provider, model, billing,
    input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, has_reported_usage
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(call_id) DO NOTHING`).run(
    row.callId, row.sessionDbId, row.endedAtMs, row.provider, row.model, row.billing,
    row.tokens.inputTokens, row.tokens.cacheCreationTokens, row.tokens.cacheReadTokens, row.tokens.outputTokens,
    Number(row.hasReportedUsage),
  );
}
