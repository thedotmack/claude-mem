import { createHash } from 'node:crypto';
import { WORK_FEED_KINDS } from '../../shared/work-feed.js';
import type { Database } from 'bun:sqlite';

// Bind a batch to its authenticated writer during validation. fields.writer
// here only groups candidates for that validation and cannot authorize a row.
export const feedBatchLists = "list_name IN ('__my_work_v1:entry','__my_work_v1:manifest','__my_work_v1:commit')";
export const batchPart = (field: 'writer' | 'batch', prefix = '') =>
  `CASE WHEN json_valid(${prefix}fields) THEN json_extract(${prefix}fields,'$.${field}') END`;
export const indexedOtherKinds=['group','progress','stack-event','stack-group-part','stack-card'];
export const indexedKindsSql = '(' + [...WORK_FEED_KINDS,...indexedOtherKinds].map(kind => "'"+kind+"'").join(',') + ')';

/** All tables are derived. The one-off seed reads identities, never evidence or asset bytes. */
export function createFeedIndexSchema(db: Database): void {
  if (db.query("SELECT count(*) FROM sqlite_master WHERE name IN ('work_feed_instruction_position','work_feed_group_members','work_feed_requests','work_feed_asset_names','work_feed_review_cards','work_feed_attention') HAVING count(*)=6").get()) return;
  db.transaction(() => {
    if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_dirty'").get()) {
      installRequestIndex(db);
      installGroupMembers(db);
      installInstructionPosition(db);
      installAssetTurns(db);
      installReviewRefs(db);
      installDeliveryReviews(db);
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
    installRequestIndex(db);
    installGroupMembers(db);
    installInstructionPosition(db);
    installAssetTurns(db);
    installReviewRefs(db);
    installDeliveryReviews(db);
  }).immediate();
}

function installDeliveryReviews(db:Database):void {
  const columns=db.query<{name:string},[]>("PRAGMA table_info(work_feed_requests)").all();
  const added=columns.some(column=>column.name==='approval_by');
  if (added && db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_attention'").get()) return;
  if (!added) db.exec(`ALTER TABLE work_feed_requests ADD COLUMN approval_asset TEXT;
    ALTER TABLE work_feed_requests ADD COLUMN approval_by TEXT;`);
  db.exec(`CREATE TABLE IF NOT EXISTS work_feed_delivery_reviews(asset TEXT PRIMARY KEY,card TEXT NOT NULL UNIQUE,reviewer TEXT) WITHOUT ROWID;
    CREATE VIEW IF NOT EXISTS work_feed_attention AS SELECT r.key,r.request,
      r.attention AND (r.approval_by IS NULL OR r.approval_by IS NOT d.reviewer) AS attention
      FROM work_feed_requests r LEFT JOIN work_feed_delivery_reviews d ON d.asset=r.approval_asset;
    INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT c.writer,c.batch FROM work_feed_heads h JOIN work_feed_candidates c
        ON c.kind=h.kind AND c.key=h.key AND c.source_id=h.source_id
      WHERE h.kind IN ('feed-entry','feed-asset') AND h.deleted=0;`);
}

function installReviewRefs(db:Database):void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_review_cards'").get()) return;
  const upgrading=!!db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_insert'").get();
  const seedKinds=upgrading ? "('stack-event','stack-group-part','stack-card')" : indexedKindsSql;
  db.exec(`CREATE TABLE work_feed_review_cards(kind TEXT NOT NULL,key TEXT NOT NULL,target TEXT NOT NULL,
    PRIMARY KEY(kind,key,target)) WITHOUT ROWID;
    CREATE INDEX work_feed_reviews_by_target ON work_feed_review_cards(target,kind,key);
    DROP TRIGGER IF EXISTS work_feed_insert; DROP TRIGGER IF EXISTS work_feed_delete; DROP TRIGGER IF EXISTS work_feed_replace;`);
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
        AND json_extract(fields,'$.kind') IN ${seedKinds}
        AND typeof(${batchPart('writer')})='text' AND typeof(${batchPart('batch')})='text';`);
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

export const deliveryNameHash = (title:string) => createHash('sha256').update(title).digest('hex');

export function hasNewerDelivery(db:Database, request:string, asset:{id:string;outputSlot:string;title:string;eventAt:number}):boolean {
  return !!db.query(`SELECT 1 FROM work_feed_asset_turns WHERE request=? AND (slot=? OR name_digest=?) AND event_at>=? AND key<>? LIMIT 1`)
    .get(request,asset.outputSlot,deliveryNameHash(asset.title),asset.eventAt,asset.id);
}

function installAssetTurns(db:Database):void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_asset_names'").get()) return;
  db.exec(`CREATE TABLE IF NOT EXISTS work_feed_asset_turns(key TEXT NOT NULL,request TEXT NOT NULL,slot TEXT NOT NULL,event_at INTEGER NOT NULL,
    PRIMARY KEY(key,request)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS work_feed_slot_versions ON work_feed_asset_turns(request,slot,event_at DESC);
    ALTER TABLE work_feed_asset_turns ADD COLUMN name_digest TEXT;
    CREATE INDEX work_feed_asset_names ON work_feed_asset_turns(request,name_digest,event_at DESC);`);
  const rows=db.prepare<{key:string;request:string;slot:string;event_at:number;title:string},[]>(`
    SELECT h.key,m.value AS request,json_extract(e.fields,'$.payload')->>'$.outputSlot' AS slot,h.event_at,
      json_extract(e.fields,'$.payload')->>'$.title' AS title FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
      json_each(json_extract(e.fields,'$.payload'),'$.provenance') m
      WHERE h.kind='feed-asset' AND h.deleted=0 AND json_extract(m.value,'$.kind')='prompt'`);
  const insert=db.query('INSERT OR REPLACE INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)');
  try { for (const r of rows.iterate()) insert.run(r.key,r.request,r.slot,r.event_at,deliveryNameHash(r.title)); }
  finally { rows.finalize(); }
}
