import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createWorkStateSchema } from '../../../src/services/sqlite/work-state.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';
import { createSharedEntry, createSharedBatch, sharedValueHash, workFeedDefinitionId, workFeedEntryId, workFeedSeenKey } from '../../../src/services/work-view/shared-records.mjs';
import { getFeedRecord, listFeedRecords, type FeedIndexOptions } from '../../../src/services/work-view/feed-index.js';
import { publishSharedRecords, readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';

const dbs: Database[] = [];
const createDb = () => {
  const db = new Database(':memory:');
  dbs.push(db);
  createWorkStateSchema(db);
  return db;
};
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });

const request = { kind:'prompt', device:'origin', row:'13' };
const value = (cause: string, createdAt: number, focusIds = ['alpha','beta']) => ({
  id:workFeedEntryId('origin',cause,'general'), originDeviceId:'origin', cause, purpose:'general', createdAt,
  headline:'New work', body:'The results are ready.', request, evidence:[request], assetIds:[],
  scopes:{ projectIds:['project'], agentIds:['agent'], personIds:[], focusIds, instructionIds:[] },
});
const opts: FeedIndexOptions = { kind:'feed-entry', deviceId:'origin', readerId:'owner', authorize:() => true };
const publish = (db: Database, updates: Array<{kind:string; key:string; value?:unknown; deleted?:boolean}>,deviceId = 'origin') =>
  publishSharedRecords(db,{ project:'project', deviceId, updates, validateValue:isSharedProjectionValue });
const update = (v: ReturnType<typeof value>) => ({kind:'feed-entry',key:v.id,value:v});

describe('indexed Feed', () => {
  it('intersects every scope before page selection, omits denied rows from cursors, and merges per-reader seen revisions by max', () => {
    const db = createDb();
    const entries = [value('excluded',8,['alpha']),value('secret',7),value('new',6),value('older',5)];
    publish(db,entries.map(update));
    const wanted = { ...opts, limit:1, filters:{project:'project',focus:['alpha','beta']},
      authorize:(row: {key:string}) => row.key !== entries[1].id };
    const first = listFeedRecords(db,wanted);
    expect(first.items.map(row => row.key)).toEqual([entries[2].id]);
    expect(Buffer.from(first.nextCursor!,'base64url').toString()).toBe(JSON.stringify([6,entries[2].id]));
    const next = listFeedRecords(db,{...wanted,before:first.nextCursor});
    expect(next.items.map(row => row.key)).toEqual([entries[3].id]);
    expect(next.nextCursor).toBeNull();
    expect(getFeedRecord(db,{...wanted,key:entries[1].id})).toBeNull();
    const seen = (rev: string) => ({kind:'feed-seen',key:workFeedSeenKey('owner',entries[2].id),
      value:{readerId:'owner',entryId:entries[2].id,seenRevision:rev}});
    publish(db,[seen('12')]);
    publish(db,[seen('2')]);
    expect(getFeedRecord(db,{...opts,key:entries[2].id})?.seenRevision).toBe('12');
    expect(getFeedRecord(db,{...opts,key:entries[3].id})?.seenRevision).toBeUndefined();
    expect(getFeedRecord(db,{...opts,key:entries[2].id,readerId:'other'})?.seenRevision).toBeUndefined();
    expect(listFeedRecords(db,{...opts,readerId:'other',kind:'feed-seen'}).items).toEqual([]);
  });

  it('exposes complete synced batches, ignores redelivery and rolls back a revision whose transport commit disappears', () => {
    const store = new SessionStore(':memory:');
    try {
      const db = store.db;
      const remote = {...opts,deviceId:'receiver'};
      const sync = new SyncApply(db,{deviceId:remote.deviceId});
      const entry = value('review',2);
      let seq = 0;
      function rows(batchId: string, revision:string, deleted = false) {
        const fields = createSharedEntry({batchId,writer:'origin',kind:'feed-entry',key:entry.id,revision,deleted,value:entry});
        return createSharedBatch([fields],{batchId,writer:'origin'});
      }
      const ops = (batchId: string,batch:ReturnType<typeof rows>) => batch.map((row,i):SyncOp => ({
        seq:String(++seq),kind:'work_state',origin_device:'origin',origin_id:batchId+i,rev:'1',server_ts:2,entity_id:batchId+i,entity_rev:'1',operation_sha256:'A'.repeat(43),
        body:JSON.stringify({project:'project',list_name:row.listName,fields:JSON.stringify(row.fields),created_at_epoch:2,created_at:'1970-01-01T00:00:00.002Z'}),
      }));
      // Local ids deliberately differ from the synthetic origin row ids.
      db.query("INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES('local','notes','{}','today',0)").run();
      const first = ops('first',rows('first','1'));
      sync.applyOps(first.slice(0,2),{epoch:'1'});
      expect(listFeedRecords(db,remote).items).toEqual([]);
      sync.applyOps(first.slice(2),{epoch:'1'});
      sync.applyOps(first,{epoch:'1'});
      expect(listFeedRecords(db,remote).items.map(row=>row.key)).toEqual([entry.id]);
      const tombstone = ops('withdraw',rows('withdraw','2',true));
      sync.applyOps(tombstone,{epoch:'1'});
      expect(getFeedRecord(db,{...remote,key:entry.id})).toBeNull();
      const commit = tombstone[2];
      sync.applyOps([{...commit,rev:'2',entity_rev:'2',operation_sha256:'B'.repeat(43),seq:String(++seq),deleted:true,body:'{}'}],{epoch:'1'});
      expect(getFeedRecord(db,{...remote,key:entry.id})?.revision).toBe('1');
      expect(db.query('SELECT COUNT(*) AS n FROM work_feed_dirty').get()).toEqual({n:0});
    } finally { store.close(); }
  });

  it('checks only the requested feed heads on publish and validates mixed batches before ordinary board selection', () => {
    const db = createDb();
    const v = value('current',10);
    publish(db,[update(v), ...Array.from({length:100},(_,i) => update(value('archive'+i,i)))]);
    const groupKey = 'g_000000000001';
    const conversation = JSON.stringify(['conversation','claude','example']);
    publish(db,[update(value('mixed',12)),{ kind:'group', key:groupKey,
      value:{ group:{title:'Example request',anchor:conversation},members:[conversation] } }]);
    const ordinary = readSharedRecords(db,{ deviceId:'origin',validateValue:isSharedProjectionValue,reviewStack:'exclude' });
    expect([...ordinary.records.values()].map(x => x.kind)).toEqual(['group']);
    const first = getFeedRecord(db,{...opts,key:v.id})!;
    const prior = db.query("SELECT e.fields FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id WHERE h.key=?").get(v.id) as {fields:string};
    const expectedHash = JSON.parse(prior.fields).hash;
    const prepare = spyOn(db,'prepare');
    const query = spyOn(db,'query');
    try {
      const changed = {...v,body:'A later finding.'};
      expect(publishSharedRecords(db,{project:'project',deviceId:'origin',validateValue:isSharedProjectionValue,
        updates:[{...update(changed),expectedHash}]}).changed).toBe(1);
      expect(() => publishSharedRecords(db,{project:'project',deviceId:'origin',validateValue:isSharedProjectionValue,
        updates:[{...update(v),expectedHash}]})).toThrow('changed since read');
      // Mark only what was displayed, even when a newer revision now exists.
      expect(publish(db,[{kind:'feed-seen',key:workFeedSeenKey('owner',v.id),
        value:{readerId:'owner',entryId:v.id,seenRevision:first.revision}}]).changed).toBe(1);
      expect(getFeedRecord(db,{...opts,key:v.id})).toMatchObject({revision:'2',seenRevision:'1'});
      const statements = [...prepare.mock.calls,...query.mock.calls].map(call => String(call[0]));
      expect(statements.some(sql => sql.includes('FROM work_feed_heads h JOIN work_state_entries'))).toBe(true);
      expect(statements.filter(sql => /FROM work_state_entries WHERE \(COALESCE\(list_name/.test(sql))).toEqual([]);
    } finally { prepare.mockRestore(); query.mockRestore(); }

    const manifest = db.query(`SELECT e.id FROM work_state_entries e WHERE e.list_name='__my_work_v1:manifest'
      AND json_extract(e.fields,'$.batch')=(SELECT c.batch FROM work_feed_candidates c WHERE c.kind='group' AND c.key=?)`).get(groupKey) as {id:number};
    db.query('DELETE FROM work_state_entries WHERE id=?').run(manifest.id);
    const incomplete = readSharedRecords(db,{deviceId:'origin',validateValue:isSharedProjectionValue,reviewStack:'exclude'});
    expect(incomplete.records.size).toBe(0);
    expect(incomplete.diagnostics.pending).toBe(1);
  });

  it('requires the selected hash before resolving two validated heads with different content', () => {
    const db = createDb();
    const key = workFeedDefinitionId('owner','stable');
    const definition = (instruction: string) => ({id:key,ownerId:'owner',instruction,scopes:value('x',1).scopes});
    const kind = 'feed-definition';
    const batchId = 'edit';
    for (const writer of ['writer-a','writer-b']) {
      const entry = createSharedEntry({kind,key,batchId,writer,revision:'3',value:definition(writer)});
      for (const [i,row] of createSharedBatch([entry],{batchId,writer}).entries()) {
        db.query(`INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
          VALUES('project',?,?,'today',0,?,?)`).run(row.listName,JSON.stringify(row.fields),writer,String(i+1));
      }
    }
    const put = (expectedHash?: string) => publishSharedRecords(db,{deviceId:'origin',project:'project',validateValue:isSharedProjectionValue,
      updates:[{kind,key,value:definition('Merged instructions'),...(expectedHash ? {expectedHash} : {})}]});
    expect(() => put()).toThrow('unresolved conflict');
    expect(() => put(sharedValueHash(kind,key,definition('writer-a')))).toThrow('changed since read');
    const selectedHash = sharedValueHash(kind,key,definition('writer-b'));
    expect(put(selectedHash).changed).toBe(1);
    expect(getFeedRecord(db,{...opts,kind,key})?.revision).toBe('4');
    const winner = db.query(`SELECT json_extract(e.fields,'$.base') AS base FROM work_feed_heads h
      JOIN work_state_entries e ON e.id=h.source_id WHERE h.kind=? AND h.key=?`).get(kind,key);
    expect(winner).toEqual({base:selectedHash});
  });

  it('migrates existing complete rows twice without publishing a row or re-reading unrelated history on the next read', () => {
    const db = new Database(':memory:');
    dbs.push(db);
    db.exec(`CREATE TABLE work_state_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,list_name TEXT,fields TEXT,
      created_at TEXT,created_at_epoch INTEGER,origin_device_id TEXT,origin_local_id TEXT,sync_rev TEXT DEFAULT '1')`);
    const v = value('old',4);
    publish(db,[update(v)]);
    createWorkStateSchema(db);
    createWorkStateSchema(db);
    expect(listFeedRecords(db,opts).items.map(row => row.key)).toEqual([v.id]);
    const changes = db.query('SELECT total_changes() AS n').get();
    expect(getFeedRecord(db,{...opts,key:v.id})?.value).toEqual(v);
    expect(db.query('SELECT total_changes() AS n').get()).toEqual(changes);
    expect(db.query('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual({n:3});
  });
});
