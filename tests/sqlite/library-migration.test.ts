import { describe, it, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createDeliverablesSchema, getDeliverable, recordUnavailableDeliverable } from '../../src/services/sqlite/deliverables.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getLegacyLibraryRecord, listLegacyLibraryRecords } from '../../src/services/work-view/legacy-library.js';
import { syncReplicaMediaLinks } from '../../src/services/media/replica.js';
import type { FeedIndexOptions } from '../../src/services/work-view/feed-index-query.js';

const missing = {
  project:'visible',contentSessionId:'conversation',platformSource:'claude',sourceEventId:'one-write',outputSlot:'sheet',
  version:'1',title:'Budget workbook',kind:'spreadsheet',reason:'missing' as const,declared:true,occurredAtEpoch:20,
};

describe('Library migration', () => {
  it('migrates the pre-Library schema twice without recycling IDs or losing bucket or review links', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`PRAGMA foreign_keys=ON;
        CREATE TABLE deliverables (
          id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, content_session_id TEXT NOT NULL,
          platform_source TEXT NOT NULL, agent_id TEXT, title TEXT NOT NULL, kind TEXT NOT NULL,
          source_path TEXT NOT NULL,bucket_path TEXT NOT NULL,bytes INTEGER NOT NULL,sha256 TEXT NOT NULL,
          declared INTEGER NOT NULL DEFAULT 0,list_name TEXT,field TEXT,tool_use_id TEXT,
          occurred_at_epoch INTEGER NOT NULL,created_at TEXT NOT NULL,created_at_epoch INTEGER NOT NULL);
        CREATE TABLE deliverable_review_files (
          deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
          card_key TEXT NOT NULL UNIQUE,preview_due INTEGER);
        INSERT INTO deliverables VALUES(19,'visible','s','claude',NULL,'report','document','/private/x','/bucket/q',84,'abc',
          1,'list','field','tool',8,'date',9);
        INSERT INTO deliverable_review_files VALUES(19,'existing-review',333);
        UPDATE sqlite_sequence SET seq=77 WHERE name='deliverables';`);
      createDeliverablesSchema(db);
      createDeliverablesSchema(db);
      expect(getDeliverable(db,19)).toMatchObject({source_path:'/private/x',bucket_path:'/bucket/q',bytes:84});
      expect(db.query('SELECT * FROM deliverable_review_files').get()).toEqual({deliverable_id:19,card_key:'existing-review',preview_due:333});
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
      const { id } = recordUnavailableDeliverable(db,missing);
      expect(id).toBe(78);
      expect(recordUnavailableDeliverable(db,missing)).toEqual({id,inserted:false});
      expect(db.query('SELECT source_path,bucket_path,bytes,sha256 FROM deliverables WHERE id=?').get(id))
        .toEqual({source_path:null,bucket_path:null,bytes:null,sha256:null});
      expect(recordUnavailableDeliverable(db,{...missing,version:'2'}).inserted).toBe(true);
    } finally { db.close(); }
  });

  it('indexes bytes by reference and rechecks every linked observation before listing or resolving a version', () => {
    const store = new SessionStore(':memory:'), db = store.db;
    try {
      const sessionId = store.createSDKSession('conversation','visible','prompt');
      store.updateMemorySessionId(sessionId,'mem');
      const insertObservation = db.query(`INSERT INTO observations(memory_session_id,project,type,title,created_at,created_at_epoch)
        VALUES('mem',?,'discovery','note','now',10)`);
      const observation = Number(insertObservation.run('visible').lastInsertRowid);
      const attachment = '84f641cb-40dd-4385-a6d8-4d810aaad96f';
      db.query(`INSERT INTO media_attachments(id,replay_key,provenance,recipe,state,created_at) VALUES(?,?,'{"path":"/private/media"}',
        'screenshot-v1','ready',10)`).run(attachment,attachment);
      const link = db.query(`INSERT INTO observation_media_links(observation_id,attachment_id,event_key,label,inspection)
        VALUES(?,?,'saved-event','safe_label','inspected')`);
      link.run(observation,attachment);
      recordUnavailableDeliverable(db,missing);
      store.recordDeliverable({...missing,sourcePath:'/private/output/report.pdf',bucketPath:'/secret/storage/q.pdf',
        bytes:40,sha256:'a'.repeat(64),title:'Saved in /private/output',occurredAtEpoch:30});
      recordUnavailableDeliverable(db,{...missing,project:'hidden',title:'Confidential',outputSlot:'hidden'});
      store.setLocalSyncDeviceId('local');
      const options: FeedIndexOptions = {kind:'feed-asset',deviceId:'local',limit:2,
        authorize:r => r.kind === 'feed-asset' && r.value.scopes.projectIds.every(id => id === 'visible')};
      const page = listLegacyLibraryRecords(db,options);
      expect(page.items.map(i => i.kind === 'feed-asset' && i.value.title)).toEqual(['Captured file','Budget workbook']);
      expect(JSON.stringify(page)).not.toMatch(/secret|private|Confidential/);
      expect(page.nextCursor).toBeString();
      const next = listLegacyLibraryRecords(db,{...options,before:page.nextCursor});
      expect(next.items).toHaveLength(1);
      const image = next.items[0];
      expect(image.value).toMatchObject({title:'Observation image',provenance:[{kind:'observation',device:'local',row:String(observation)}],
        representation:{id:attachment,recipe:'screenshot-v1'}});
      expect(getLegacyLibraryRecord(db,{...options,key:image.key})).toEqual(image);
      const other = Number(insertObservation.run('hidden').lastInsertRowid);
      link.run(other,attachment);
      expect(getLegacyLibraryRecord(db,{...options,key:image.key})).toBeNull();
      db.query('DELETE FROM observations WHERE id=?').run(other);
      expect(getLegacyLibraryRecord(db,{...options,key:image.key})).toEqual(image);
      db.query('DELETE FROM observations WHERE id=?').run(observation);
      expect(getLegacyLibraryRecord(db,{...options,key:image.key})).toBeNull();
      expect(db.query('SELECT count(*) AS n FROM media_attachments').get()).toEqual({n:1});
      expect(db.query('SELECT count(*) AS n FROM work_state_entries').get()).toEqual({n:0});
    } finally { store.close(); }
  });
  it('keeps the producer media UUID stable across replicas with different row IDs and after a link is dropped', () => {
    const devices = [new SessionStore(':memory:'), new SessionStore(':memory:')];
    const attachment = 'ca10a61b-99f8-4466-9150-dfab1f226056';
    const manifest = JSON.stringify({cmem_media_v1:{version:1,attachments:[{ id:attachment,label:'image1',inspection:'uninspected' }]}});
    try {
      const views = devices.map((store, i) => {
        const session = store.createSDKSession('work','project','');
        store.updateMemorySessionId(session,'memory');
        const db = store.db;
        const save = db.query(`INSERT INTO observations(id,memory_session_id,project,type,created_at,created_at_epoch,
          origin_device_id,origin_local_id) VALUES(?,'memory',?,'change','now',?,?,?)`);
        const options: FeedIndexOptions = {kind:'feed-asset',deviceId:'replica-'+i,
          authorize: r => r.kind === 'feed-asset' && !r.value.scopes.projectIds.includes('denied')};
        // The earliest surviving observation differs on the two replicas.
        if (i === 0) {
          save.run(21,'project',3,'another-origin',1);
          syncReplicaMediaLinks(db,21,manifest);
        }
        for (let n=1; n<=55; n++) {
          const localId = 70 + n + 400 * i;
          save.run(localId,'project',5+n,'origin',n);
          syncReplicaMediaLinks(db,localId,manifest);
        }
        // Two required scopes come from opposite ends of the bounded evidence list.
        db.query("UPDATE observations SET project='late-project', agent_id='late-agent' WHERE id=?").run(125 + 400 * i);
        const filtered = listLegacyLibraryRecords(db, {...options, filters: {
          project:['project','late-project'], agent:'late-agent', type:'image',
        }});
        expect(filtered.items).toHaveLength(1);
        const result = listLegacyLibraryRecords(db,options).items;
        expect(result).toHaveLength(1);
        expect(result[0].value).toMatchObject({availability:'unresolved'});
        const key = result[0].key;
        db.query('DELETE FROM observations WHERE id=?').run(21);
        expect(getLegacyLibraryRecord(db,{...options,key})?.key).toBe(key);
        // A denied observation past the wire evidence bound still withdraws the item.
        save.run(999,'denied',600,'origin',89);
        syncReplicaMediaLinks(db,999,manifest);
        expect(listLegacyLibraryRecords(db,options).items).toEqual([]);
        expect(getLegacyLibraryRecord(db,{...options,key})).toBeNull();
        return key;
      });
      expect(views[0]).toEqual(views[1]);
    } finally { devices.forEach(s => s.close()); }
  });

  it('checks raw folder exclusions and private prompts before disclosing safe display metadata', () => {
    const store = new SessionStore(':memory:');
    try {
      const db = store.db, project='/Volumes/customer/秘密 team';
      const session = store.createSDKSession('conversation',project,'public');
      store.setSessionCwd(session,project);
      const options: FeedIndexOptions = {kind:'feed-asset', deviceId:'local', authorize:() => true};
      recordUnavailableDeliverable(db,{...missing,agentId:'作者 with spaces',project,title:'東京での予算'});
      const [asset] = listLegacyLibraryRecords(db,options).items;
      expect(asset.value).toMatchObject({title:'東京での予算',scopes:{agentIds:[],projectIds:[]}});
      expect(getLegacyLibraryRecord(db,{...options,key:asset.key,excludedProjects:'/Volumes/customer/**'})).toBeNull();
      store.saveUserPrompt('conversation',1,'',session,undefined,undefined,1);
      expect(listLegacyLibraryRecords(db,options).items).toEqual([]);
      expect(getLegacyLibraryRecord(db,{...options,key:asset.key})).toBeNull();
    } finally { store.close(); }
  });

});
