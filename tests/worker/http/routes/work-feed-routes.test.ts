import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { Database } from 'bun:sqlite';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { FeedEntry, FeedEvidenceRef } from '../../../../src/shared/work-feed.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { publishSharedRecords } from '../../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../../src/services/work-view/shared-projection.mjs';
import { workFeedAssetId, workFeedDefinitionId, workFeedEntryId } from '../../../../src/services/work-view/shared-records.mjs';

const base = '/api/work-view/feed';
const writer = 'device-a';
const project = 'work';
const owner = 'owner-a';
const scopes = {projectIds:[project],agentIds:['codex'],personIds:[],focusIds:[],instructionIds:[]};
const prompt = {kind:'prompt',device:writer,row:'7'} as const;
const observation = {kind:'observation',device:writer,row:'8'} as const;
const summary = {kind:'summary',device:writer,row:'9'} as const;
const work = {kind:'work-state',device:writer,row:'10'} as const;
const groupId = 'g_0123456789ab';
const progress = {kind:'progress',key:groupId,revision:'1'} as const;
const rule = {kind:'rule',device:writer,row:'11',key:'own_0123456789ab',revision:'1'} as const;
const session = {kind:'session',conversation:JSON.stringify(['conversation','codex','abc'])} as const;

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

// Exercise Express matching, its origin guards and the registered WorkViewRoutes.
// Nothing binds a network interface or loads a snapshot to satisfy these reads.
function worker(deviceId = writer) {
  const dir = mkdtempSync(join(tmpdir(),'feed-routes-'));
  const databasePath = join(dir,'source.db');
  const db = new Database(databasePath);
  new SessionStore(db);
  let readerId = owner, excludedProjects = '', sharedWrites = true;
  let wakes = 0;
  const routes = new WorkViewRoutes({
    databasePath,reviewPath:join(dir,'review.db'),ledgerDir:null,humanCopy:null,autoRefresh:null,focusShares:null,
    workFeed:{db,principal:() => ({deviceId, readerId, workspaceAccount:readerId, excludedProjects}),
      sharedWritesEnabled:() => sharedWrites,notifySeen:() => {wakes++;}},
  });
  const snapshot = spyOn(routes as any,'snapshot').mockImplementation(() => { throw new Error('Unexpected snapshot'); });
  const app = express();
  routes.setupRoutes(app);
  cleanups.push(() => { routes.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
  const request = (url:string, body?:unknown, headers:Record<string,string> = {}) =>
    new Promise<{status:number; data:any; cache:unknown}>((resolve,reject) => {
      const socket = new Socket();
      Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
      const req = new IncomingMessage(socket);
      req.method = body === undefined ? 'GET' : 'POST';
      req.url = url;
      req.headers = {host:'127.0.0.1:37777',origin:'http://127.0.0.1:37777',
        ...(body === undefined ? {} : {'content-length':String(JSON.stringify(body).length),'content-type':'application/json'}), ...headers};
      Object.assign(req,{body});
      const res = new ServerResponse(req);
      res.end = ((data:Buffer|string) => {
        resolve({status:res.statusCode,data:JSON.parse(data.toString()),cache:res.getHeader('cache-control')});
        return res;
      }) as typeof res.end;
      (app as any).handle(req,res,(err:unknown) => reject(err ?? new Error('Missing route '+url)));
    });
  const publish = (updates:{kind:string;key:string;value:unknown;deleted?:boolean}[]) => publishSharedRecords(db,{
    deviceId,project,validateValue:isSharedProjectionValue,updates,
  });
  return {db,request,publish,snapshot,wakes:() => wakes, owner:(id:string) => {readerId=id;},
    exclude:(pattern:string) => {excludedProjects=pattern;}, writers:(on:boolean) => {sharedWrites=on;}};
}

function evidenceRows(db:Database,offset=0) {
  const origin = offset ? writer : null;
  const atOrigin = (id:number) => offset ? String(id) : null;
  db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,cwd,user_prompt,started_at,started_at_epoch)
    VALUES(?,'codex','abc','mem','work','/home/me/work','Prepare report','now',1)`).run(1+offset);
  db.query(`INSERT INTO user_prompts(id,session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,?,'abc',1,'Prepare report','now',2,?,?)`).run(7+offset,1+offset,origin,atOrigin(7));
  db.query(`INSERT INTO observations(id,memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'mem','work','feature','A result',1,'now',3,?,?)`).run(8+offset,origin,atOrigin(8));
  db.query(`INSERT INTO session_summaries(id,memory_session_id,project,request,completed,prompt_number,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'mem','work','Prepare report','Wrote a report',1,'now',4,?,?)`).run(9+offset,origin,atOrigin(9));
  const insert = db.query(`INSERT INTO work_state_entries(id,project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'work',?,?,'now',5,?,?)`);
  insert.run(10+offset,'tasks',JSON.stringify({task:'Review report'}),origin,atOrigin(10));
  insert.run(11+offset,'my-rules',JSON.stringify({task:'Rule: '+rule.key,rule_id:rule.key,then:'Verify sources'}),origin,atOrigin(11));
}

const entry = (cause:string,patch:Partial<FeedEntry> = {}): FeedEntry => ({
  id:workFeedEntryId(writer,cause,patch.purpose ?? 'general'),originDeviceId:writer,cause,purpose:'general',createdAt:10,
  headline:'Report ready',body:'The requested report is ready.',request:prompt,evidence:[observation],assetIds:[],scopes,...patch,
});
const putEntry = (e:FeedEntry) => ({kind:'feed-entry',key:e.id,value:e});

describe('cold feed HTTP reads',() => {
  it('opens every saved source on the origin and on a replica with different row IDs without warming an overview',async () => {
    const local = worker(), remote = worker('device-b');
    evidenceRows(local.db); evidenceRows(remote.db,100);
    const assetId = workFeedAssetId(writer,'written','slot','1');
    const refs:FeedEvidenceRef[] = [prompt,observation,summary,session,work,rule,{kind:'group',key:groupId,revision:'1'},
      progress,{...progress,facet:'milestone',index:0},{...progress,facet:'outcome'}];
    const e = entry('report',{evidence:refs,assetIds:[assetId]});
    local.publish([
      {kind:'group',key:groupId,value:{group:{title:'Report',anchor:session.conversation},members:[session.conversation]}},
      {kind:'progress',key:groupId,value:{groupId,state:'shipped',percent:100,summary:'Reviewed',
        milestones:[{text:'Review complete'}],outcome:{landed:{text:'Report is ready'}}}},
      {kind:'feed-asset',key:assetId,value:{id:assetId,originDeviceId:writer,sourceEventId:'written',outputSlot:'slot',version:'1',
        title:'Final report',assetType:'pdf',eventAt:9,availability:'origin-only',provenance:[observation],inspectionRefs:[],scopes}},
      putEntry(e),
    ]);
    // The same authored batch is delivered on the receiving device in different SQLite rows.
    for (const row of local.db.query<{id:number;list_name:string;fields:string},[]>('SELECT * FROM work_state_entries WHERE id>11 ORDER BY id').all()) {
      remote.db.query(`INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
        VALUES('work',?,?,'now',10,?,?)`).run(row.list_name,row.fields,writer,String(row.id));
    }
    const expected = ['Prepare report','A result','Wrote a report','Prepare report','Review report','Verify sources','Report','Reviewed',
      'Review complete','Report is ready','Final report'];
    for (const w of [local,remote]) {
      const {status,data} = await w.request(base+'/entries/'+e.id);
      expect(status).toBe(200); expect(data.sources).toHaveLength(expected.length);
      for (const [index,s] of data.sources.entries()) {
        const result = await w.request(s.href);
        expect(result.status).toBe(200);
        expect(JSON.stringify(result.data.value)).toContain(expected[index]);
      }
      const asset = await w.request(base+'/assets/'+assetId);
      expect(asset.data.record.value.title).toBe('Final report');
      expect((await w.request(asset.data.sources[0].href)).data.value.title).toBe('A result');
      expect(w.snapshot).not.toHaveBeenCalled();
    }
    local.db.query("INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES('work','my-rules',?,'now',100)")
      .run(JSON.stringify({rule_id:rule.key,then:'Replace the rule'}));
    expect((await local.request(base+'/entries/'+e.id)).status).toBe(404);
  });

  it('applies current owner, every source grant, and strict intersection filters before returning derived fields or cursors',async () => {
    const w = worker();
    evidenceRows(w.db);
    const definitionId = workFeedDefinitionId(owner,'briefing');
    const custom = entry('brief',{purpose:definitionId,scopes:{...scopes,instructionIds:[definitionId]}});
    const general = entry('report');
    w.publish([{kind:'feed-definition',key:definitionId,value:{id:definitionId,ownerId:owner,instruction:'List reports',scopes}},
      putEntry(general),putEntry(custom)]);
    expect((await w.request(base+'/entries?project=work&agent=codex&limit=1')).data.nextCursor).toBeString();
    expect((await w.request(base+'/entries?agent=codex&agent=other')).data.items).toEqual([]);
    const detail = (await w.request(base+'/entries/'+custom.id)).data;
    w.owner('another-owner');
    expect((await w.request(base+'/entries?limit=1')).data).toMatchObject({items:[{key:general.id}],nextCursor:null});
    expect((await w.request(base+'/definitions/'+definitionId)).status).toBe(404);
    expect((await w.request(detail.sources[0].href)).status).toBe(404);
    w.owner(owner);
    const sharedRow = w.db.query<{id:number},[]>("SELECT id FROM work_state_entries WHERE list_name LIKE '__my_work_v1:%' LIMIT 1").get()!;
    expect((await w.request('/api/work-view/evidence/work-state/'+sharedRow.id)).status).toBe(404);
    expect((await w.request('/api/work-view/evidence/prompt/7')).status).toBe(200);
    w.exclude('/home/me/work');
    expect((await w.request('/api/work-view/evidence/prompt/7')).status).toBe(404);
    expect((await w.request(base+'/entries')).data).toEqual({items:[],nextCursor:null});
    w.exclude('');
    w.db.query("UPDATE user_prompts SET native_prompt_id='transcript:abc',workspace_sync_account='another-owner' WHERE id=7").run();
    expect((await w.request(detail.sources[1].href)).status).toBe(404);
    w.db.query("UPDATE user_prompts SET workspace_sync_account=? WHERE id=7").run(owner);
    expect((await w.request(detail.sources[0].href)).status).toBe(200);
    w.db.query(`INSERT INTO user_prompts(session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch,native_prompt_id)
      VALUES(1,'abc',0,'An unrelated imported turn','now',1,'transcript:ungranted')`).run();
    expect((await w.request(detail.sources[0].href)).status).toBe(200);
    w.db.query("UPDATE observations SET title='<private>hidden</private>' WHERE id=8").run();
    expect((await w.request(base+'/entries/'+general.id)).status).toBe(404);
    w.db.query("DELETE FROM observations WHERE id=8").run();
    expect((await w.request(base+'/entries')).data).toEqual({items:[],nextCursor:null});
    for (const query of ['?readerId=another-owner','?ownerId=bad','?before=oops','?type=pdf','?limit=1.5','?since=40&until=20']) {
      expect((await w.request(base+'/entries'+query)).status).toBe(400);
    }
    expect((await w.request(base+'/entries',undefined,{origin:'http://localhost:9000'})).status).toBe(403);
  });

  it('writes only an explicitly opened current position, idempotently for one owner, and honors reader-only rollout',async () => {
    const w = worker(); evidenceRows(w.db);
    const e = entry('report'); w.publish([putEntry(e)]);
    const detail = base+'/entries/'+e.id;
    const payload = {entryId:e.id,revision:'1'};
    const before = w.db.query('SELECT count(*) n FROM work_state_entries').get();
    expect((await w.request(detail)).data.record.seenRevision).toBeUndefined();
    expect((await w.request(base+'/entries')).data.items[0].seenRevision).toBeUndefined();
    w.writers(false);
    expect((await w.request(base+'/seen',payload)).status).toBe(403);
    w.writers(true);
    expect((await w.request(base+'/seen',{...payload,revision:'2'})).status).toBe(409);
    expect((await w.request(base+'/seen',{...payload,readerId:'another-owner'})).status).toBe(400);
    expect((await w.request(base+'/seen',payload,{origin:'https://example.test'})).status).toBe(403);
    expect(w.db.query('SELECT count(*) n FROM work_state_entries').get()).toEqual(before);
    expect((await w.request(base+'/seen',payload)).status).toBe(200);
    expect((await w.request(base+'/seen',payload)).status).toBe(200);
    expect(w.wakes()).toBe(1);
    expect((await w.request(detail)).data.record.seenRevision).toBe('1');
    w.owner('another-owner');
    expect((await w.request(detail)).data.record.seenRevision).toBeUndefined();
    w.owner(owner);
    w.publish([putEntry({...e,body:'A new revision'})]);
    expect((await w.request(base+'/seen',payload)).status).toBe(409);
    const stale = detail+'/sources/0?revision=1';
    expect((await w.request(stale)).status).toBe(404);
    expect(w.snapshot).not.toHaveBeenCalled();
  });
});
