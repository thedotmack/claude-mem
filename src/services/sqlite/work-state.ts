import { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { isSharedWorkList } from '../work-view/shared-records.mjs';

/**
 * work_state_entries (v61): the agent's canonical to-do lists and working
 * state, written through the `work_state_write` MCP tool and shown at the start
 * of every session until closed.
 *
 * Append-only, one row per write. A list is replayed in write order
 * (getWorkStateEntries) and the latest value of each key wins
 * (WorkStateRenderer.foldWorkStateList), so a write only names the keys it changes. Rows are keyed by the checkout's project, so lists
 * follow the project across sessions without living in the repo, where two
 * branches appending to the same file conflicted on merge.
 */

export type WorkStateValue = string | number | boolean | null;
export type WorkStateFields = Record<string, WorkStateValue>;

export interface WorkStateEntry {
  id: number;
  project: string;
  /** Logical checkout key shared by its configured, legacy and parent read aliases. */
  scope_project?: string;
  list_name: string;
  fields: WorkStateFields;
  created_at_epoch: number;
}

/** Explicit checkout aliases share a history; adopted projects retain their own scope. */
export function scopeWorkStateEntries(entries: WorkStateEntry[], projects: string[]): WorkStateEntry[] {
  const foldKey = (key: string) => key.replace(/[A-Z]/g, character => character.toLowerCase());
  const aliases = new Set(projects.map(foldKey));
  const primary = projects.at(-1);
  return entries.map(entry => primary && aliases.has(foldKey(entry.project))
    ? { ...entry, scope_project: primary }
    : entry);
}

export function createWorkStateSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)');
  ensureWorkStateSyncColumns(db);
}

/**
 * Cloud sync columns (v66), the shape the row tables got in v39/v41: a row
 * syncs as the `work_state` content kind (CloudSync KINDS, SyncApply
 * applyWorkState). `synced_at` stays NULL until the hub acks the row; the
 * origin columns stay NULL on native rows and name the writing device and its
 * rowid on rows pulled from another device, where the partial unique index
 * makes re-applying a pulled row an upsert; `sync_rev` is the entity revision.
 * The PRAGMA checks are the guard; the schema version row is bookkeeping.
 */
function ensureWorkStateSyncColumns(db: Database): void {
  const columns = new Set(
    (db.query('PRAGMA table_info(work_state_entries)').all() as Array<{ name: string }>).map(column => column.name),
  );
  if (!columns.has('synced_at')) db.run('ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER');
  if (!columns.has('origin_device_id')) db.run('ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT');
  if (!columns.has('origin_local_id')) db.run('ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT');
  if (!columns.has('sync_rev')) db.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'");
  db.run('CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL');
  db.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `);
}

export function appendWorkStateEntry(
  db: Database,
  entry: { project: string; listName: string; fields: WorkStateFields; createdAtEpoch?: number },
): number {
  const createdAtEpoch = entry.createdAtEpoch ?? Date.now();
  const result = db.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(entry.project, entry.listName, JSON.stringify(entry.fields), new Date(createdAtEpoch).toISOString(), createdAtEpoch);
  const id = Number(result.lastInsertRowid);
  logger.debug('DB', 'Work state entry appended', { id, project: entry.project, listName: entry.listName });
  return id;
}

/**
 * Every entry stored under these project keys (and one list, when named), in
 * write order, the order cmem.ai folds in: the write clock, then the writing
 * device, then its rowid there. A row pulled from another device replays where
 * it was written rather than where it landed. A native row is this device's
 * (`localDeviceId`), so every device orders the same rows the same way, even
 * two writes made in the same millisecond.
 */
export function getWorkStateEntries(
  db: Database,
  projects: string[],
  listName?: string,
  localDeviceId = '',
): WorkStateEntry[] {
  if (projects.length === 0 || isSharedWorkList(listName)) return [];
  const placeholders = projects.map(() => '?').join(', ');
  const listFilter = listName === undefined ? '' : ' AND list_name = ?';
  // Shared My Work stores large opaque payloads in this table. Exclude them
  // before sorting/materializing the public list history. The two predicates
  // together match isSharedWorkList's /^__my_work_v\d+:/ exactly: GLOB's '*'
  // alone would also hide an authored name such as '__my_work_v1draft:notes'.
  const statement = db.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch, origin_device_id, origin_local_id
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${placeholders})${listFilter}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
  `);
  try {
    const rows = statement.all(...projects, ...(listName === undefined ? [] : [listName])) as Array<
      Omit<WorkStateEntry, 'fields'> & { fields: string; origin_device_id: string | null; origin_local_id: string | null }
    >;
    // Sort outside SQLite: the ORDER BY has no matching index, so its temp
    // B-tree spills on every SessionStart cache render (#7942). The keys are
    // the same as the former ORDER BY: write clock, writing device (a native
    // row sorts as this device), then that device's rowid.
    rows.sort((left, right) => {
      if (left.created_at_epoch !== right.created_at_epoch) return left.created_at_epoch - right.created_at_epoch;
      const leftDevice = left.origin_device_id ?? localDeviceId;
      const rightDevice = right.origin_device_id ?? localDeviceId;
      const deviceOrder = Buffer.compare(Buffer.from(leftDevice), Buffer.from(rightDevice));
      if (deviceOrder !== 0) return deviceOrder;
      const leftLocal = sqliteInteger(left.origin_local_id, left.id);
      const rightLocal = sqliteInteger(right.origin_local_id, right.id);
      return leftLocal < rightLocal ? -1 : leftLocal > rightLocal ? 1 : 0;
    });
    return rows.map(({ origin_device_id: _device, origin_local_id: _localId, ...row }) => ({
      ...row,
      fields: JSON.parse(row.fields) as WorkStateFields,
    }));
  } finally {
    statement.finalize();
  }
}

const SQLITE_MIN_INTEGER = -(1n << 63n);
const SQLITE_MAX_INTEGER = (1n << 63n) - 1n;
const SQLITE_INTEGER_PREFIX = /^\s*([+-]?\d+)/;

/** SQLite's CAST(value AS INTEGER), including its 64-bit clamp and numeric prefix. */
function sqliteInteger(value: string | null, fallback: number): bigint {
  if (value === null) return BigInt(fallback);
  const match = SQLITE_INTEGER_PREFIX.exec(value);
  if (!match) return 0n;
  const parsed = BigInt(match[1]);
  if (parsed > SQLITE_MAX_INTEGER) return SQLITE_MAX_INTEGER;
  if (parsed < SQLITE_MIN_INTEGER) return SQLITE_MIN_INTEGER;
  return parsed;
}
