import { WORK_FEED_KINDS } from '../../shared/work-feed.js';
import type { Database } from 'bun:sqlite';

// Bind a batch to its authenticated writer during validation. fields.writer
// here only groups candidates for that validation and cannot authorize a row.
export const feedBatchLists = "list_name IN ('__my_work_v1:entry','__my_work_v1:manifest','__my_work_v1:commit')";
export const batchPart = (field: 'writer' | 'batch', prefix = '') =>
  `CASE WHEN json_valid(${prefix}fields) THEN json_extract(${prefix}fields,'$.${field}') END`;
export const indexedKindsSql = '(' + [...WORK_FEED_KINDS,'group','progress'].map(kind => "'"+kind+"'").join(',') + ')';

/** All tables are derived. The one-off seed reads identities, never evidence or asset bytes. */
export function createFeedIndexSchema(db: Database): void {
  if (db.query("SELECT count(*) FROM sqlite_master WHERE name IN ('work_feed_instruction_position','work_feed_group_members','work_feed_requests') HAVING count(*)=3").get()) return;
  db.transaction(() => {
    if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_dirty'").get()) {
      installRequestIndex(db);
      installGroupMembers(db);
      installInstructionPosition(db);
      return;
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS work_feed_batch_rows ON work_state_entries(${batchPart('writer')},${batchPart('batch')})
        WHERE ${feedBatchLists};
      CREATE TABLE IF NOT EXISTS work_feed_dirty(writer TEXT NOT NULL,batch TEXT NOT NULL,PRIMARY KEY(writer,batch)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS work_feed_candidates(
        kind TEXT NOT NULL,key TEXT NOT NULL,writer TEXT NOT NULL,batch TEXT NOT NULL,revision TEXT NOT NULL,source_id INTEGER NOT NULL,writer_order BLOB NOT NULL,batch_order BLOB NOT NULL,
        PRIMARY KEY(writer,batch,kind,key)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_candidates_by_key ON work_feed_candidates(kind,key,length(revision) DESC,revision DESC,writer_order DESC,batch_order DESC);
      CREATE TABLE IF NOT EXISTS work_feed_heads(kind TEXT NOT NULL,key TEXT NOT NULL,writer TEXT NOT NULL,revision TEXT NOT NULL,
        source_id INTEGER NOT NULL,deleted INTEGER NOT NULL,event_at INTEGER NOT NULL,owner TEXT,asset_type TEXT, PRIMARY KEY(kind,key)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_page ON work_feed_heads(kind,deleted,event_at DESC,key DESC);
      CREATE INDEX IF NOT EXISTS work_feed_owner_page ON work_feed_heads(kind,owner,deleted,event_at DESC,key DESC);
      CREATE TABLE IF NOT EXISTS work_feed_scopes(kind TEXT NOT NULL,key TEXT NOT NULL,dimension TEXT NOT NULL,scope TEXT NOT NULL,
        PRIMARY KEY(kind,key,dimension,scope)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_by_scope ON work_feed_scopes(kind,dimension,scope,key);
    `);
    const mark = (row: 'NEW' | 'OLD') => `INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT ${batchPart('writer',row+'.')},${batchPart('batch',row+'.')}
      WHERE ${row}.${feedBatchLists} AND typeof(${batchPart('writer',row+'.')})='text' AND typeof(${batchPart('batch',row+'.')})='text'
      AND (EXISTS (SELECT 1 FROM work_state_entries WHERE ${feedBatchLists}
          AND ${batchPart('writer')}=${batchPart('writer',row+'.')} AND ${batchPart('batch')}=${batchPart('batch',row+'.')}
          AND list_name='__my_work_v1:entry' AND json_extract(fields,'$.kind') IN ${indexedKindsSql})
        OR EXISTS (SELECT 1 FROM work_feed_candidates WHERE writer=${batchPart('writer',row+'.')} AND batch=${batchPart('batch',row+'.')}))
      ON CONFLICT DO NOTHING;`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS work_feed_insert AFTER INSERT ON work_state_entries BEGIN ${mark('NEW')} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_delete AFTER DELETE ON work_state_entries BEGIN ${mark('OLD')} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_replace AFTER UPDATE OF fields,list_name,origin_device_id,origin_local_id,sync_rev ON work_state_entries BEGIN ${mark('OLD')} ${mark('NEW')} END;
      INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
        SELECT ${batchPart('writer')},${batchPart('batch')} FROM work_state_entries
        WHERE list_name='__my_work_v1:entry' AND json_valid(fields)
        AND json_extract(fields,'$.kind') IN ${indexedKindsSql}
        AND typeof(${batchPart('writer')})='text' AND typeof(${batchPart('batch')})='text';`);
    installRequestIndex(db);
    installGroupMembers(db);
    installInstructionPosition(db);
  }).immediate();
}

function installRequestIndex(db: Database): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_requests'").get()) return;
  // Heads contain only accepted envelopes. Their canonical payload already uses
  // sorted JSON keys. Group continuity outlives a single membership revision.
  db.exec(`
    CREATE TABLE work_feed_requests(key TEXT PRIMARY KEY, request TEXT NOT NULL, purpose TEXT NOT NULL,
      event_at INTEGER NOT NULL, attention INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX work_feed_last_update ON work_feed_requests(request,purpose,event_at DESC,key DESC);
    CREATE INDEX work_feed_open_action ON work_feed_requests(request,purpose,event_at DESC,key DESC) WHERE attention=1;
    INSERT INTO work_feed_requests SELECT key,
      CASE WHEN json_extract(v,'$.request.kind')='group' THEN json_object('key',json_extract(v,'$.request.key'),'kind','group')
      ELSE json_extract(v,'$.request') END, json_extract(v,'$.purpose'),event_at,json_type(v,'$.ownerAction') IS 'object'
      FROM (SELECT h.key,h.event_at,json_extract(e.fields,'$.payload') v FROM work_feed_heads h
        JOIN work_state_entries e ON e.id=h.source_id WHERE h.kind='feed-entry' AND h.deleted=0);
    CREATE TABLE work_feed_spent_causes(cause TEXT PRIMARY KEY) WITHOUT ROWID;
  `);
}

// Membership is a reference index of the accepted current group heads. Incomplete
// batches, withdrawn members and retracted heads follow the same projection.
function installGroupMembers(db: Database): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_group_members'").get()) return;
  db.exec(`CREATE TABLE work_feed_group_members(key TEXT NOT NULL,conversation TEXT NOT NULL,
      PRIMARY KEY(key,conversation)) WITHOUT ROWID;
    CREATE INDEX work_feed_member_groups ON work_feed_group_members(conversation,key);
    INSERT INTO work_feed_group_members
      SELECT h.key,m.value FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
        json_each(json_extract(e.fields,'$.payload'),'$.members') m WHERE h.kind='group' AND h.deleted=0;`);
}

// Optional scheduling metadata on one already-retired cause per scope. Only
// a newly admitted live cause advances it. It carries no dispatchable input.
function installInstructionPosition(db:Database):void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_instruction_position'").get()) return;
  db.exec(`ALTER TABLE work_feed_spent_causes ADD COLUMN scope_digest TEXT;
    ALTER TABLE work_feed_spent_causes ADD COLUMN last_definition TEXT;
    CREATE UNIQUE INDEX work_feed_instruction_position ON work_feed_spent_causes(scope_digest) WHERE scope_digest IS NOT NULL`);
}
