import type { Database } from 'bun:sqlite';
import { DEFAULT_PLATFORM_SOURCE } from '../../../shared/platform-source.js';

// Prefer these types as candidates and only let new observations of these types replace older ones.
export const SUPERSEDE_TYPES = ['decision', 'bugfix', 'feature', 'refactor', 'change'] as const;

// Cache positive checks per Database handle so readonly callers (hooks, Grok Bot index)
// stay compatible with unmigrated databases before the worker adds the additive column.
const knownSupersededColumn = new WeakMap<Database, true>();

export function hasSupersededByColumn(db: Database): boolean {
  if (knownSupersededColumn.has(db)) return true;
  const columns = db.query('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
  if (columns.some(col => col.name === 'superseded_by')) {
    knownSupersededColumn.set(db, true);
    return true;
  }
  return false;
}

/** The tool whose session recorded a row. Older sessions without one count as the default. */
export function rowPlatformSourceSql(alias: string): string {
  return `COALESCE(NULLIF((SELECT src.platform_source FROM sdk_sessions src
    WHERE src.memory_session_id = ${alias}.memory_session_id), ''), '${DEFAULT_PLATFORM_SOURCE}')`;
}
