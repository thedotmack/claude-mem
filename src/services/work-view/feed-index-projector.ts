import type { Database } from 'bun:sqlite';
import { isWorkFeedKind, type FeedAsset, type FeedEntry, type FeedScopes } from '../../shared/work-feed.js';
import { indexedOtherKinds, deliveryNameHash, batchPart, feedBatchLists, indexedKindsSql } from '../sqlite/feed-index-schema.js';
import { isSharedProjectionValue } from './shared-projection.mjs';
import { sharedRecordKey, sharedValueHash, sharedKindResolvesConflict, SHARED_WORK_MAX_UPDATES, SHARED_WORK_MAX_PARTS, SHARED_WORK_MAX_ROW_BYTES } from './shared-records.mjs';
import { readSharedRecords, type SharedWorkRow } from './shared-record-store.mjs';
import { feedRequestKey } from './feed-index-query.js';
import { deliveryReviewCard, deliveryReviewer } from './delivery-review-card.js';

const indexedKind = (kind: string) => isWorkFeedKind(kind) || indexedOtherKinds.includes(kind);
interface Identity { kind: string; key: string }
interface BatchId { writer: string; batch: string }
type Candidate = BatchId & Identity & { revision: string; source_id: number; fields: string };

// A part can invalidate a sibling's approval by making their group incomplete.
// Keep old and new targets until every changed head in this transaction is current.
function markReviewTargets(db:Database,kind:string,key:string):void {
  db.query(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews SELECT target FROM work_feed_review_cards
    WHERE kind=? AND key=?`).run(kind,key);
  db.query('INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)').run(kind==='stack-group-part' ? key.split(':')[0] : key);
}

function refreshDeliveryReviews(db:Database):void {
  db.exec(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews
    SELECT p.target FROM temp.work_feed_changed_reviews g JOIN work_feed_review_cards p
    ON p.kind='stack-group-part' AND p.key>=g.target||':' AND p.key<g.target||';'`);
  const assets=db.prepare<{asset:string;payload:string},[]>(`SELECT d.asset,json_extract(e.fields,'$.payload') AS payload
    FROM temp.work_feed_changed_reviews t CROSS JOIN work_feed_delivery_reviews d ON d.card=t.target
    JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=d.asset JOIN work_state_entries e ON e.id=h.source_id`);
  const update=db.query('UPDATE work_feed_delivery_reviews SET reviewer=? WHERE asset=?');
  try {
    for (const row of assets.iterate()) update.run(deliveryReviewer(db,JSON.parse(row.payload) as FeedAsset) ?? null,row.asset);
  } finally { assets.finalize(); }
  db.exec('DELETE FROM temp.work_feed_changed_reviews');
}

// The only persistent payload is the original work_state entry. These tables
// keep validated pointers and search keys, so erasure never leaves a prose copy.
function rebuildHead(db: Database, kind: string, key: string): void {
  if (kind==='stack-event' || kind==='stack-group-part') {
    markReviewTargets(db,kind,key);
    db.query('DELETE FROM work_feed_review_cards WHERE kind=? AND key=?').run(kind,key);
  }
  if (kind==='stack-card') db.query('INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)').run(key);
  if (kind==='feed-asset') {
    db.query('DELETE FROM work_feed_delivery_reviews WHERE asset=?').run(key);
    db.query('DELETE FROM work_feed_asset_turns WHERE key=?').run(key);
  }
  if (kind === 'group') db.query('DELETE FROM work_feed_group_members WHERE key=?').run(key);
  if (kind === 'feed-entry') db.query('DELETE FROM work_feed_requests WHERE key=?').run(key);
  db.query('DELETE FROM work_feed_scopes WHERE kind=? AND key=?').run(kind,key);
  const winner = db.query(`SELECT c.*,e.fields FROM work_feed_candidates c
    JOIN work_state_entries e ON e.id=c.source_id WHERE c.kind=? AND c.key=?
    ORDER BY length(c.revision) DESC,c.revision DESC,c.writer_order DESC,c.batch_order DESC LIMIT 1`).get(kind,key) as Candidate | null;
  if (!winner) {
    db.query('DELETE FROM work_feed_heads WHERE kind=? AND key=?').run(kind,key);
    return;
  }
  const { deleted, payload } = JSON.parse(winner.fields);
  const value = JSON.parse(payload);
  if (!deleted && (kind==='stack-event' || kind==='stack-group-part')) {
    const refs=kind==='stack-event' ? [value.input.cardId ?? value.input.groupId] : value.map((m:{cardId:string})=>m.cardId);
    const insert=db.query('INSERT OR IGNORE INTO work_feed_review_cards(kind,key,target) VALUES(?,?,?)');
    for (const ref of refs) if (ref) insert.run(kind,key,ref);
    markReviewTargets(db,kind,key);
  }
  if (kind==='feed-asset' && !deleted) {
    if (value.inspection) {
      const card=deliveryReviewCard(value);
      db.query('INSERT INTO work_feed_delivery_reviews(asset,card) VALUES(?,?)').run(key,card.id);
      db.query('INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)').run(card.id);
    }
    const insert=db.query('INSERT INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)');
    for (const ref of value.provenance) if (ref.kind==='prompt') insert.run(key,feedRequestKey(ref),value.outputSlot,value.eventAt,deliveryNameHash(value.title));
  }
  if (kind === 'group' && !deleted) {
    const insert = db.query('INSERT INTO work_feed_group_members(key,conversation) VALUES(?,?)');
    for (const member of value.members) insert.run(key,member);
  }
  if (kind === 'feed-entry' && !deleted) {
    const entry:FeedEntry=value;
    const action=entry.ownerAction;
    const asset=action?.evidence.find(ref=>ref.kind==='asset')?.key;
    const approvalAsset=entry.deliveryFacts?.some(f=>f.assetId===asset) ? asset : null;
    db.query('INSERT INTO work_feed_requests(key,request,purpose,event_at,attention,approval_asset,approval_by) VALUES(?,?,?,?,?,?,?)')
      .run(key,feedRequestKey(entry.request),entry.purpose,entry.createdAt,action ? 1 : 0,approvalAsset ?? null,action?.approvalBy ?? null);
  }
  db.query(`INSERT INTO work_feed_heads(kind,key,writer,revision,source_id,deleted,event_at,owner,asset_type)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET writer=excluded.writer,revision=excluded.revision,
    source_id=excluded.source_id,deleted=excluded.deleted,event_at=excluded.event_at,owner=excluded.owner,asset_type=excluded.asset_type`).run(kind,key,winner.writer,winner.revision,winner.source_id,+deleted,
    kind === 'feed-entry' ? value?.createdAt ?? 0 : kind === 'feed-asset' ? value?.eventAt ?? 0 : 0,
    kind === 'feed-definition' ? value?.ownerId ?? null : kind === 'feed-seen' ? value?.readerId ?? null : null,
    kind === 'feed-asset' ? value?.assetType ?? null : null);
  if (isWorkFeedKind(kind) && value?.scopes) {
    const insert = db.query('INSERT INTO work_feed_scopes VALUES(?,?,?,?)');
    for (const [dimension,ids] of Object.entries(value.scopes as FeedScopes)) {
      for (const id of ids) insert.run(kind,key,dimension,id);
    }
  }
}

// Match the shared fold's ECMAScript string tie-break, including non-BMP characters.
const orderKey = (s: string) => Buffer.from(s, 'utf16le').swap16();

function projectBatch(db: Database, deviceId: string, { writer, batch }: BatchId): void {
  db.query(`INSERT OR IGNORE INTO temp.work_feed_changed SELECT kind,key FROM work_feed_candidates
    WHERE writer=? AND batch=?`).run(writer,batch);
  db.query('DELETE FROM work_feed_candidates WHERE writer=? AND batch=?').run(writer,batch);
  const where = `${feedBatchLists} AND ${batchPart('writer')}=? AND ${batchPart('batch')}=?`;
  const target = db.query(`SELECT 1 FROM work_state_entries WHERE ${where} AND list_name='__my_work_v1:entry'
    AND json_extract(fields,'$.kind') IN ${indexedKindsSql} LIMIT 1`).get(writer,batch);
  if (!target) return;
  // A batch can have one bounded commit, manifest parts and one row per update.
  // Real transport redelivery upserts its original row. Deduplicate identical
  // envelopes from older importers before imposing the protocol bound.
  const members = `${where} AND length(CAST(fields AS BLOB))<=?
    AND (origin_device_id=? OR (origin_device_id IS NULL AND ?=?))`;
  const bindings = [writer,batch,SHARED_WORK_MAX_ROW_BYTES,writer,deviceId,writer];
  const maxRows = SHARED_WORK_MAX_UPDATES + SHARED_WORK_MAX_PARTS + 1;
  const projection = 'id,list_name,fields,origin_device_id,origin_local_id,sync_rev';
  const raw = db.query(`SELECT ${projection} FROM work_state_entries WHERE ${members} LIMIT ?`);
  let rows = raw.all(...bindings,maxRows+1) as SharedWorkRow[];
  if (rows.length > maxRows) {
    rows = db.query(`SELECT ${projection},MIN(id) FROM work_state_entries WHERE ${members}
      GROUP BY list_name,fields,origin_device_id ORDER BY MIN(id) LIMIT ?`).all(...bindings,maxRows+1) as SharedWorkRow[];
    if (rows.length > maxRows) return;
  }
  const state = readSharedRecords(db,{ deviceId, rows, includeSourceId:true, validateValue:isSharedProjectionValue });
  const insert = db.query(`INSERT INTO work_feed_candidates(kind,key,writer,batch,revision,source_id,writer_order,batch_order)
    VALUES(?,?,?,?,?,?,?,?)`);
  for (const record of state.records.values()) {
    if (!indexedKind(record.kind) || typeof record.sourceId !== 'number') continue;
    insert.run(record.kind,record.key,writer,batch,record.revision,record.sourceId,orderKey(writer),orderKey(batch));
    db.query('INSERT OR IGNORE INTO temp.work_feed_changed VALUES(?,?)').run(record.kind,record.key);
  }
}

/** Revalidate changed batches atomically, including losing revisions that can
 * become current after a transport-level retraction. Callers hold a transaction. */
export function flushFeedIndex(db: Database, deviceId: string): void {
  if (!db.query('SELECT 1 FROM work_feed_dirty LIMIT 1').get()) return;
  db.exec('CREATE TEMP TABLE IF NOT EXISTS work_feed_changed(kind TEXT,key TEXT,PRIMARY KEY(kind,key)) WITHOUT ROWID');
  db.exec('CREATE TEMP TABLE IF NOT EXISTS work_feed_changed_reviews(target TEXT PRIMARY KEY) WITHOUT ROWID');
  const dirty = db.query('SELECT writer,batch FROM work_feed_dirty LIMIT 64');
  const remove = db.query('DELETE FROM work_feed_dirty WHERE writer=? AND batch=?');
  let batches: BatchId[];
  while ((batches = dirty.all() as BatchId[]).length) {
    for (const batch of batches) {
      projectBatch(db,deviceId,batch);
      remove.run(batch.writer,batch.batch);
    }
  }
  const changed = db.query('SELECT kind,key FROM temp.work_feed_changed LIMIT 256');
  let keys: Identity[];
  while ((keys = changed.all() as Identity[]).length) {
    for (const {kind,key} of keys) {
      rebuildHead(db,kind,key);
      db.query('DELETE FROM temp.work_feed_changed WHERE kind=? AND key=?').run(kind,key);
    }
  }
  refreshDeliveryReviews(db);
}

/** Shared-record helpers also run against older/minimal fixtures. They can
 * still commit a valid envelope before the feed schema has been installed. */
export function flushInstalledFeedIndex(db: Database, deviceId: string): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_dirty'").get()) {
    flushFeedIndex(db,deviceId);
  }
}

/** Record pointers were accepted with isSharedProjectionValue. Other caller
 * validators can accept different batches and must keep their existing fold. */
export function indexedFeedWriteState(
  db: Database,
  deviceId: string,
  updates: Identity[],
  validator: unknown,
) {
  if (validator !== isSharedProjectionValue || !updates.every(update => isWorkFeedKind(update.kind))) return null;
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_heads'").get()) return null;

  flushFeedIndex(db, deviceId);
  const head = db.query<{ fields: string; conflicted: number }, [string, string]>(`
    SELECT e.fields, EXISTS (
      SELECT 1 FROM work_feed_candidates c JOIN work_state_entries peer ON peer.id=c.source_id
      WHERE c.kind=h.kind AND c.key=h.key AND length(c.revision)=length(h.revision) AND c.revision=h.revision
        AND json_extract(peer.fields,'$.hash') <> json_extract(e.fields,'$.hash')
    ) AS conflicted
    FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id
    WHERE h.kind=? AND h.key=?`);
  const records = new Map<string, { revision: string; hash: string; valueHash: string }>();
  const conflicts: Identity[] = [];
  for (const {kind,key} of updates) {
    const row = head.get(kind,key);
    if (!row) continue;
    const {revision,hash,payload,deleted} = JSON.parse(row.fields);
    records.set(sharedRecordKey(kind,key), {revision, hash, valueHash:sharedValueHash(kind,key,JSON.parse(payload),deleted)});
    if (row.conflicted && !sharedKindResolvesConflict(kind)) conflicts.push({kind,key});
  }
  return {records, diagnostics:{conflicts}};
}
