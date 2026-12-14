import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { Database } from 'bun:sqlite';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { inspectionDigest, requestTextHash } from '../../../../src/services/work-view/delivery-criteria.js';
import { deliveryReviewCard } from '../../../../src/services/work-view/delivery-review-card.js';
import { prepareReviewStackWrite } from '../../../../src/services/work-view/review-stack.js';
import type { FeedAsset } from '../../../../src/shared/work-feed.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { buildContentOperation } from '../../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../../src/services/sync/SyncClient.js';
import { SettingsDefaultsManager } from '../../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../../src/utils/redaction.js';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { FEED_ATTRIBUTION_SCOPES } from '../../../../src/shared/work-feed.js';
import { HumanCopyWorker } from '../../../../src/services/work-view/human-copy-worker.mjs';
import { publishSharedRecords } from '../../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../../src/services/work-view/shared-projection.mjs';
import { workFeedAssetId, workFeedDefinitionId } from '../../../../src/services/work-view/shared-records.mjs';

import {
  entry, evidenceRows, groupId, linkedEvidenceFixture, observation, owner, project, prompt, putEntry,
  reportSources, rule, scopes, session, writer,
} from '../../../fixtures/work-feed-evidence.js';

const base = '/api/work-view/feed';
const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

// Exercise Express matching, its origin guards and the registered WorkViewRoutes.
// Nothing binds a network interface or loads a snapshot to satisfy these reads.
function worker(deviceId = writer, humanCopy: HumanCopyWorker | null = null) {
  const dir = mkdtempSync(join(tmpdir(),'feed-routes-'));
  const databasePath = join(dir,'source.db');
  const db = new Database(databasePath);
  const store = new SessionStore(db);
  let readerId = owner, excludedProjects = '', sharedWrites = true;
  let wakes = 0,principalReads=0;
  const settingsPath=join(dir,'settings.json');
  writeFileSync(settingsPath,'{}');
  const routes = new WorkViewRoutes({
    databasePath,reviewPath:join(dir,'review.db'),setupStatePath:join(dir,'setup.json'),ledgerDir:null,humanCopy,autoRefresh:null,focusShares:null,
    workFeed:{db,settingsPath,principal:() => { principalReads++; return {deviceId, readerId, workspaceAccount:readerId, excludedProjects}; },
      sharedWritesEnabled:() => sharedWrites,notifySeen:() => {wakes++;}},
  });
  const snapshot = spyOn(routes as any,'snapshot');
  if (!humanCopy) snapshot.mockImplementation(() => { throw new Error('Unexpected snapshot'); });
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
  const stream = (query:string,headers:Record<string,string>={},accept:()=>boolean=()=>true) => {
    const socket=new Socket();
    Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
    const req=new IncomingMessage(socket);
    req.method='GET'; req.url=base+'/events?'+query;
    req.headers={host:'127.0.0.1:37777',origin:'http://127.0.0.1:37777',...headers};
    const res=new ServerResponse(req);
    const packets:{event:string;id?:string;data:any}[]=[];
    res.flushHeaders=() => {};
    res.write=((chunk:string) => {
      const lines=chunk.trimEnd().split('\n');
      packets.push({event:lines.find(l=>l.startsWith('event:'))!.slice(6).trim(),
        id:lines.find(l=>l.startsWith('id:'))?.slice(3).trim(),data:JSON.parse(lines.find(l=>l.startsWith('data:'))!.slice(5))});
      return accept();
    }) as typeof res.write;
    const waitFor=async (predicate:(p:typeof packets[number])=>boolean) => {
      for(let n=0;n<300;n++) {
        const found=packets.find(predicate);
        if (found) return found;
        await Bun.sleep(10);
      }
      throw new Error('Missing stream packet. Saw '+packets.map(p=>p.event+':'+p.id).join(','));
    };
    (app as any).handle(req,res);
    const close=() => res.emit('close');
    cleanups.push(close);
    return {packets,waitFor,close,res};
  };
  return {db,store,deviceId,databasePath,settingsPath,request,stream,publish,snapshot,principalReads:()=>principalReads,wakes:() => wakes, owner:(id:string) => {readerId=id;},
    exclude:(pattern:string) => {excludedProjects=pattern;}, writers:(on:boolean) => {sharedWrites=on;}};
}

describe('cold feed HTTP reads',() => {
  it('opens a saved entry, asset and their evidence on the origin and a replica with zero provider calls',async () => {
    let providerCalls = 0;
    const provider = async () => {
      providerCalls++;
      return {title:'Report', summary:'Report ready.', next:'', workstreams:[]};
    };
    const localCopy = new HumanCopyWorker({provider, quietMs: 0});
    const remoteCopy = new HumanCopyWorker({provider, quietMs: 0});
    const local = worker(writer, localCopy), remote = worker('device-b', remoteCopy);
    evidenceRows(local.db); evidenceRows(remote.db,100);
    const {report, asset, appendix, records} = linkedEvidenceFixture();
    local.publish(records);
    // The same authored batch is delivered on the receiving device in different SQLite rows.
    for (const row of local.db.query<{id:number;list_name:string;fields:string},[]>('SELECT * FROM work_state_entries WHERE id>11 ORDER BY id').all()) {
      remote.db.query(`INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
        VALUES('work',?,?,'now',10,?,?)`).run(row.list_name,row.fields,writer,String(row.id));
    }
    for (const w of [local,remote]) {
      for (const path of ['/entries/'+report.id, '/assets/'+asset.id]) {
        const {status,data} = await w.request(base+path);
        expect(status).toBe(200);
        expect(data.sources).toHaveLength(reportSources.length);
        for (const [index,source] of data.sources.entries()) {
          const result = await w.request(source.href);
          expect(result.status).toBe(200);
          expect(result.data.ref).toEqual(report.evidence[index] ?? {kind:'asset', key:appendix.id});
          expect(JSON.stringify(result.data.value)).toContain(reportSources[index][1]);
        }
      }
      expect(w.snapshot).not.toHaveBeenCalled();
      expect(w.db.query('SELECT count(*) AS n FROM work_feed_spent_causes').get()).toEqual({n:0});
    }
    local.db.query("INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES('work','my-rules',?,'now',100)")
      .run(JSON.stringify({rule_id:rule.key,then:'Replace the rule'}));
    for (const path of ['/entries/'+report.id, '/assets/'+asset.id]) {
      expect((await local.request(base+path)).status).toBe(404);
    }
    expect(providerCalls).toBe(0);
    for (const copy of [localCopy, remoteCopy]) {
      expect(copy.status()).toMatchObject({queued: 0, generating: 0});
    }
    // A fresh input to the same worker must reach the counter.
    localCopy.observe({humanRequests:[{id:'control', original:{text:'Prepare report'}}]});
    expect(providerCalls).toBe(1);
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
    expect((await w.request(base+'/entries')).data).toMatchObject({items:[],nextCursor:null,watermark:expect.any(String)});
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
    expect((await w.request(base+'/entries')).data).toMatchObject({items:[],nextCursor:null,watermark:expect.any(String)});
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

describe('authorized feed SSE',() => {
  it('delivers durable revision-ordered content through the registered routes on commit, reconnect and grant revocation',async () => {
    const w=worker();
    evidenceRows(w.db);
    const page=await w.request(base+'/entries');
    const live=w.stream('collection=entries&after='+page.data.watermark);
    const ready=await live.waitFor(p=>p.event==='feed-ready');
    expect(ready.data.upstreamLive).toBe(true);
    w.owner('someone-else');
    const foreignStart=(await w.request(base+'/entries')).data.watermark;
    w.owner(owner);
    const e=entry('push');
    w.publish([putEntry(e)]);
    const first=await live.waitFor(p=>p.event==='feed-batch');
    expect(first.data.upserts.map((r:any)=>r.value.body)).toContain(e.body);
    live.close();
    w.publish([putEntry({...e,body:'Enriched public revision'})]);
    const resumed=w.stream('collection=entries&after=invalid',{'last-event-id':page.data.watermark});
    const replay=await resumed.waitFor(p=>p.event==='feed-batch');
    expect(replay.data.upserts.map((r:any)=>r.revision)).toEqual(['1','2']);
    expect(replay.data.upserts.map((r:any)=>r.value.body)).toEqual([e.body,'Enriched public revision']);
    await w.request(base+'/seen',{entryId:e.id,revision:'2'});
    await resumed.waitFor(p=>p.data.upserts?.some((r:any)=>r.seenRevision==='2'));
    // Different connection; no manual notify, page fetch or HTTP mutation.
    const external=new Database(w.databasePath);
    external.query("UPDATE observations SET title='<private>private evidence</private>' WHERE id=8").run();
    external.close();
    const revoked=await resumed.waitFor(p=>p.data.removed?.includes(e.id));
    expect(revoked.data.upserts).toEqual([]);
    const late=w.stream('collection=entries&after='+page.data.watermark);
    await late.waitFor(p=>p.event==='feed-ready');
    expect(late.packets.flatMap(p=>p.data.upserts ?? [])).toEqual([]);
    w.owner('someone-else');
    const other=(await w.request(base+'/entries')).data;
    expect(other.watermark).toMatch(/^[A-Za-z0-9_-]{48}$/);
    const reset=w.stream('collection=entries&after='+page.data.watermark);
    await reset.waitFor(p=>p.event==='feed-reset');
    const privateReplay=w.stream('collection=entries&after='+foreignStart);
    await privateReplay.waitFor(p=>p.event==='feed-ready');
    expect(JSON.stringify(privateReplay.packets)).not.toContain(e.id);
  });
  it('applies intersecting page filters to live updates, including entries leaving the view',async () => {
    const w = worker();
    evidenceRows(w.db);
    const query = 'project=work&agent=codex';
    const page = (await w.request(base+'/entries?'+query)).data;
    const live = w.stream('collection=entries&'+query+'&after='+page.watermark);
    await live.waitFor(p => p.event==='feed-ready');
    const match = entry('target');
    const other = entry('unrelated',{scopes:{...scopes,agentIds:['other']}});
    w.publish([putEntry(other),putEntry(match)]);
    const change = await live.waitFor(p => p.data.upserts?.some((r:any) => r.key===match.id));
    expect(change.data.upserts.map((r:any) => r.key)).toEqual([match.id]);
    w.publish([putEntry({...match,scopes:{...scopes,projectIds:['another']}})]);
    await live.waitFor(p => p.data.removed?.includes(match.id));
    expect(JSON.stringify(live.packets)).not.toContain(other.id);
  });

  it('pages attributed entries before the limit and replays changes into and out of a perspective',async () => {
    const w=worker(); evidenceRows(w.db);
    const none={projectIds:[],agentIds:[],personIds:[],focusIds:[],instructionIds:[]};
    const attributed={...scopes,personIds:['jules'],focusIds:['launch']};
    const oldest=entry('older-attributed',{createdAt:1,scopes:attributed});
    const next=entry('next-attributed',{createdAt:2,scopes:attributed});
    const recent=Array.from({length:41},(_,i) => entry('unattributed.'+i,{createdAt:10+i,scopes:none}));
    w.publish([oldest,next,...recent].map(putEntry));
    for (const scope of FEED_ATTRIBUTION_SCOPES) {
      const url=base+'/entries?hasScope='+scope;
      const page=(await w.request(url)).data;
      expect(page.items.map((r:any)=>r.key)).toEqual([next.id,oldest.id]);
      expect(page.nextCursor).toBeNull();
      const first=(await w.request(url+'&limit=1')).data;
      const second=(await w.request(url+'&limit=1&before='+first.nextCursor)).data;
      expect(second.items.map((r:any)=>r.key)).toEqual([oldest.id]);
    }
    const query='hasScope=personIds&project=work';
    const snapshot=(await w.request(base+'/entries?'+query)).data;
    w.publish([putEntry({...recent[0],scopes:attributed}),putEntry({...next,scopes:{...attributed,personIds:[]}})]);
    const stream=w.stream('collection=entries&'+query+'&after='+snapshot.watermark);
    const replay=await stream.waitFor(p=>p.event==='feed-batch');
    expect(replay.data.upserts.map((r:any)=>r.key)).toEqual([recent[0].id]);
    expect(replay.data.removed).toEqual([next.id]);
    w.publish([putEntry({...oldest,scopes:none}),putEntry({...recent[0],scopes:none})]);
    await stream.waitFor(p=>p.data.removed?.includes(oldest.id));
    expect((await w.request(base+'/entries?'+query)).data.items).toEqual([]);
    expect((await w.request(base+'/assets?hasScope=personIds')).status).toBe(400);
  });

  it('pushes Library capture, metadata changes and removal on the same portable identity',async () => {
    const w=worker(); evidenceRows(w.db);
    const page=await w.request(base+'/assets');
    const live=w.stream('collection=assets&after='+page.data.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.db.query(`INSERT INTO deliverables(project,content_session_id,platform_source,title,kind,
      source_path,bucket_path,created_at_epoch,occurred_at_epoch,created_at) VALUES('work','abc','codex','Original file','page',
      '/producer/output','/store/output',4,4,'now')`).run();
    const first=await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.value.title==='Original file'));
    const key=first.data.upserts[0].key;
    w.db.query("UPDATE deliverables SET title='Final report' WHERE title='Original file'").run();
    await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.key===key && r.value.title==='Final report'));
    w.db.query("UPDATE deliverables SET unavailable_reason='missing' WHERE title='Final report'").run();
    await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.key===key && r.value.availability==='missing'));
    w.db.query("DELETE FROM deliverables WHERE title='Final report'").run();
    await live.waitFor(p=>p.data.removed?.includes(key));
    expect(JSON.stringify(live.packets)).not.toContain('/producer/output');
  });
  it('pauses a blocked writer until drain and resumes from its last delivered cursor',async () => {
    const w=worker(); evidenceRows(w.db);
    const page=(await w.request(base+'/entries')).data;
    for(let i=0;i<102;i++) w.publish([putEntry(entry('burst.'+i))]);
    let accepting=false;
    const live=w.stream('collection=entries&after='+page.watermark,{},()=>accepting);
    const first=await live.waitFor(p=>p.event==='feed-batch');
    expect(first.data.upserts).toHaveLength(100);
    const reads=w.principalReads();
    await Bun.sleep(50);
    expect(w.principalReads()).toBe(reads);
    expect(live.packets).toHaveLength(1);
    accepting=true;
    live.res.emit('drain');
    await live.waitFor(p=>p.event==='feed-ready');
    expect(live.packets.flatMap(p=>p.data.upserts ?? [])).toHaveLength(102);
    const resumed=w.stream('collection=entries&after='+first.id);
    const remainder=await resumed.waitFor(p=>p.event==='feed-batch');
    expect(remainder.data.upserts).toHaveLength(2);
  });
});

it('closes a stalled socket at its drain deadline and replays from the last consumed ID',async () => {
  const w=worker(); evidenceRows(w.db);
  const page=(await w.request(base+'/entries')).data;
  const e=entry('stalled');
  w.publish([putEntry(e)]);
  const slow=w.stream('collection=entries&after='+page.watermark,{},()=>false);
  await slow.waitFor(p=>p.event==='feed-batch');
  const reads=w.principalReads(), writes=slow.packets.length;
  for (let n=0;n<60 && !slow.res.destroyed;n++) await Bun.sleep(100);
  expect(slow.res.destroyed).toBe(true);
  expect(w.principalReads()).toBe(reads);
  expect(slow.packets).toHaveLength(writes);
  const resumed=w.stream('collection=entries&after='+page.watermark);
  expect((await resumed.waitFor(p=>p.event==='feed-batch')).data.upserts[0].key).toBe(e.id);
},8000);

it('clears a revoked settings grant using only the settings filesystem event',async () => {
  const w=worker(); evidenceRows(w.db);
  const e=entry('settings'); w.publish([putEntry(e)]);
  const page=(await w.request(base+'/entries')).data;
  expect(page.items[0].key).toBe(e.id);
  const live=w.stream('collection=entries&after='+page.watermark);
  await live.waitFor(p=>p.event==='feed-ready');
  await Bun.sleep(40);
  const reads=w.principalReads();
  await Bun.sleep(75);
  expect(w.principalReads()).toBe(reads);
  w.exclude('work');
  writeFileSync(w.settingsPath,'{"excludedProjects":"work"}');
  await live.waitFor(p=>p.event==='feed-reset');
  expect((await w.request(base+'/entries')).data.items).toEqual([]);
});

it('withdraws a legacy Library capture when its conversation is deleted before its session arrives',async () => {
  const w=worker();
  w.db.query(`INSERT INTO deliverables(project,content_session_id,platform_source,title,kind,source_path,bucket_path,
    created_at_epoch,occurred_at_epoch,created_at) VALUES('work','unlinked','codex','Report','page','/source','/stored',4,4,'now')`).run();
  const page=(await w.request(base+'/assets')).data;
  expect(page.items).toHaveLength(1);
  const live=w.stream('collection=assets&after='+page.watermark);
  await live.waitFor(p=>p.event==='feed-ready');
  w.db.query("INSERT INTO deleted_content_sessions VALUES('codex','unlinked',5)").run();
  await live.waitFor(p=>p.data.removed?.includes(page.items[0].key));
});

it('bridges a commit between page and replay and a commit during the final replay write',async () => {
  const w=worker(); evidenceRows(w.db);
  const page=(await w.request(base+'/entries')).data;
  const before=entry('after-page'),during=entry('during-handoff');
  w.publish([putEntry(before)]);
  let once=true;
  const live=w.stream('collection=entries&after='+page.watermark,{},() => {
    if (once) { once=false; w.publish([putEntry(during)]); }
    return true;
  });
  await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.key===during.id));
  expect(live.packets.flatMap(p=>p.data.upserts?.map((r:any)=>r.key) ?? [])).toEqual([before.id,during.id]);
});

it('resets an expired cursor and refuses a cursor from a different database',async () => {
  const w=worker(),other=worker();
  const page=(await w.request(base+'/entries')).data;
  const foreign=other.stream('collection=entries&after='+page.watermark);
  await foreign.waitFor(p=>p.event==='feed-reset');
  w.db.exec(`INSERT INTO work_feed_content_journal(kind,key)
    WITH RECURSIVE fixture(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM fixture WHERE i<=65536)
    SELECT 'feed-asset','retention'||i FROM fixture`);
  expect(w.db.query('SELECT count(*) n FROM work_feed_content_journal').get()).toEqual({n:65536});
  const expired=w.stream('collection=entries&after='+page.watermark);
  await expired.waitFor(p=>p.event==='feed-reset');
});

describe('Feed and Library page contracts', () => {
  function sync(source:ReturnType<typeof worker>,target:ReturnType<typeof worker>,after=0) {
    const rows = source.db.query<{id:number;list_name:string;fields:string;sync_rev:string;project:string;created_at:string;created_at_epoch:number},[number]>(
      'SELECT * FROM work_state_entries WHERE origin_device_id IS NULL AND id>? ORDER BY id').all(after);
    const receiver = new SyncApply(target.db,{deviceId:target.deviceId});
    const first = Number(receiver.getCursor()) + 1;
    const packets = rows.map((row,index) => ({...buildContentOperation({kind:'work_state',originDeviceId:source.deviceId,
      originLocalId:String(row.id),entityRev:row.sync_rev,payload:{project:row.project,list_name:row.list_name,
        fields:JSON.parse(row.fields),created_at:row.created_at,created_at_epoch:String(row.created_at_epoch)}}),seq:String(first+index)}));
    expect(receiver.applyOps(decodeChanges(packets)).quarantined).toBe(0);
    return rows.at(-1)!.id;
  }

  for (const resolution of ['edit','delete','same value'] as const) {
    it(`resolves concurrent owner instruction writes on two replicas (${resolution})`, async () => {
      const a = worker('device-a'), b = worker('device-b'), url = base+'/definitions';
      const create = {instruction:'Track deliveries.',scopes};
      const {id} = (await a.request(url,create)).data;
      const read = async (w:typeof a) => {
        const record = (await w.request(url+'/'+id)).data.record;
        return {id,revision:record.revision,editToken:record.editToken};
      };
      const created = sync(a,b);
      const original = await read(a);
      expect(original.editToken).toMatch(/^[\w-]{43}$/);
      expect(await read(b)).toEqual(original);
      const editA = {...create,...original,instruction:'Show completed work.'};
      const editB = {...editA,instruction: resolution === 'same value' ? editA.instruction : 'Show new work.'};
      expect((await a.request(url,editA)).status).toBe(200);
      expect((await b.request(url,editB)).status).toBe(200);
      const displayedA = await read(a), displayedB = await read(b);
      expect(displayedA.revision).toBe(displayedB.revision);
      const edited = sync(a,b,created);
      sync(b,a);
      expect(await read(a)).toEqual(displayedB);
      if (resolution === 'same value') {
        expect(displayedA).toEqual(displayedB);
        const wakes = a.wakes();
        expect((await a.request(url,{...editA,...displayedA})).data.revision).toBe('2');
        expect(a.wakes()).toBe(wakes);
        return;
      }
      expect((await a.request(url,{...editA,...displayedA})).status).toBe(409);
      expect((await a.request(url,{...displayedA,remove:true})).status).toBe(409);
      expect((await a.request(url,{id,revision:'2',remove:true})).status).toBe(409);
      const current = (await a.request(url)).data.items[0];
      const update = resolution === 'edit' ? {instruction:editB.instruction,scopes} : {remove:true};
      a.owner('other-owner');
      expect((await a.request(url,{...displayedB,...update})).status).toBe(404);
      a.owner(owner);
      expect((await a.request(url,{id,revision:current.revision,editToken:current.editToken,...update})).data).toEqual({id,revision:'3'});
      sync(a,b,edited);
      expect((await b.request(url,{...editB,...displayedB})).status).toBe(409);
      if (resolution === 'delete') expect((await b.request(url+'/'+id)).status).toBe(404);
      else expect(await read(b)).toEqual(await read(a));
    });
  }

  it('keeps an origin edit token from granting writes on a replica that withheld the definition',async () => {
    const a = worker('device-a'), b = worker('device-b'), url = base+'/definitions';
    const {id} = (await a.request(url,{instruction:'Follow Project Comet.',scopes})).data;
    const version = (await a.request(url+'/'+id)).data.record;
    const settings = spyOn(SettingsDefaultsManager,'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),CLAUDE_MEM_REDACT_ENABLED:'true',
      CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:JSON.stringify([{name:'project',regex:'Comet'}]),
    }));
    _resetRedactionConfigCache();
    cleanups.push(() => { settings.mockRestore(); _resetRedactionConfigCache(); });
    sync(a,b);
    expect((await b.request(url+'/'+id)).status).toBe(404);
    const precondition = {id,revision:version.revision,editToken:version.editToken};
    expect((await b.request(url,{...precondition,instruction:'Follow new projects.',scopes})).status).toBe(404);
    expect((await b.request(url,{...precondition,remove:true})).status).toBe(404);
  });

  it('replays a lost instruction-create response once per owner without rewriting a changed or removed instruction',async () => {
    const w=worker(), url=base+'/definitions';
    const create={instruction:'Report completed projects.',scopes};
    const headers={'idempotency-key':randomUUID()};
    expect((await w.request(url,create,{'idempotency-key':'invalid'})).status).toBe(400);
    const first=await w.request(url,create,headers);
    expect(first.status).toBe(200);
    const retry=await w.request(url,create,headers);
    expect(retry.status).toBe(200);
    expect(retry.data).toEqual(first.data);
    expect((await w.request(url)).data.items.map((r:any)=>r.key)).toEqual([first.data.id]);
    expect(w.wakes()).toBe(1);
    const revised={...create,instruction:'Only report new deliveries.'};
    expect((await w.request(url,revised,headers)).status).toBe(409);
    w.owner('another');
    const other=await w.request(url,create,headers);
    expect(other.status).toBe(200);
    expect(other.data.id).not.toBe(first.data.id);
    w.owner(owner);
    const edit=await w.request(url,{...revised,...first.data});
    expect(edit.data.revision).toBe('2');
    expect((await w.request(url,create,headers)).status).toBe(409);
    expect((await w.request(url+'?id='+first.data.id)).data.items[0].value.instruction).toBe(revised.instruction);
    expect((await w.request(url,{...edit.data,remove:true})).status).toBe(200);
    expect((await w.request(url,create,headers)).status).toBe(409);
    expect((await w.request(url)).data.items).toEqual([]);
    expect(w.wakes()).toBe(4);
  });

  it('saves owner instructions under generated keys, validates grants and rejects stale edits and removals',async () => {
    const w=worker(),url=base+'/definitions';
    const create={instruction:'Report completed projects.',scopes};
    expect((await w.request(url,create,{origin:'https://other.test'})).status).toBe(403);
    w.writers(false);
    expect((await w.request(url,create)).status).toBe(403);
    w.writers(true);
    expect((await w.request(url,{...create,ownerId:'another'})).status).toBe(400);
    expect((await w.request(url,{...create,instruction:'Publish /home/private'})).status).toBe(400);
    expect((await w.request(url,{...create,instruction:'<private>keep private</private>'})).status).toBe(400);
    expect((await w.request(url,{...create,scopes:{...scopes,projectIds:['..']}})).status).toBe(400);
    w.exclude('work');
    expect((await w.request(url,create)).status).toBe(404);
    w.exclude('');
    const created=await w.request(url,create);
    expect(created.status).toBe(200);
    const {id,revision}=created.data;
    expect(id).toMatch(/^definition_[a-f0-9]{64}$/);
    expect(revision).toBe('1');
    expect((await w.request(url+'?id='+id)).data.items[0].value.ownerId).toBe(owner);
    const edit={id,revision,...create,instruction:'Report completed deliveries.'};
    w.owner('another');
    expect((await w.request(url,edit)).status).toBe(404);
    expect((await w.request(url,{...create,scopes:{...scopes,instructionIds:[id]}})).status).toBe(404);
    expect((await w.request(url,{id,revision,remove:true})).status).toBe(404);
    w.owner(owner);
    expect((await w.request(url,{...edit,scopes:{...scopes,instructionIds:[id]}})).status).toBe(404);
    expect((await w.request(url,edit)).data).toEqual({id,revision:'2'});
    expect((await w.request(url,edit)).status).toBe(409);
    expect((await w.request(url,{id,revision,remove:true})).status).toBe(409);
    expect((await w.request(url,{...edit,revision:'2'})).data).toEqual({id,revision:'2'});
    expect((await w.request(url,{id,revision:'2',remove:true})).data).toEqual({id,revision:'3'});
    expect((await w.request(url,edit)).status).toBe(409);
    expect((await w.request(url+'?id='+id)).data.items).toEqual([]);
    expect(w.wakes()).toBe(3);
  });

  it('subscribes to one legacy capture and exposes its source path only on the authorized origin link',async () => {
    const w=worker(); evidenceRows(w.db);
    const insert=w.db.query(`INSERT INTO deliverables(project,content_session_id,platform_source,title,kind,source_path,
      bucket_path,created_at_epoch,occurred_at_epoch,created_at) VALUES('work','abc','codex',?,'page',?,?,4,4,'now')`);
    insert.run('One','/origin/one','/stored/1'); insert.run('Two','/origin/two','/stored/2');
    const all=(await w.request(base+'/assets')).data.items;
    const id=all.find((r:any)=>r.value.title==='One').key;
    const detail=(await w.request(base+'/assets/'+id)).data;
    expect((await w.request(detail.originHref)).data).toEqual({sourcePath:'/origin/one'});
    const page=(await w.request(base+'/assets?id='+id)).data;
    expect(page.items.map((r:any)=>r.key)).toEqual([id]);
    expect(JSON.stringify(page)).not.toContain('/origin/one');
    expect(page.items[0].detail.originHref).toBe(detail.originHref);
    const live=w.stream('collection=assets&id='+id+'&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.db.query("INSERT INTO deleted_content_sessions VALUES('codex','abc',5)").run();
    const revoked=await live.waitFor(p=>p.data.removed?.includes(id));
    expect(revoked.data.removed).toEqual([id]);
    expect((await w.request(detail.originHref)).status).toBe(404);
  });

  it('lists and streams only authorized entries mentioning an asset, including evidence-only mentions',async () => {
    const w=worker(); evidenceRows(w.db);
    const id=workFeedAssetId(writer,'file','slot','1');
    const mentioned=entry('mention',{evidence:[{kind:'asset',key:id}]}), unrelated=entry('unrelated');
    w.publish([{kind:'feed-asset',key:id,value:{id,originDeviceId:writer,sourceEventId:'file',outputSlot:'slot',version:'1',
      title:'Report',assetType:'pdf',eventAt:9,availability:'origin-only',provenance:[observation],inspectionRefs:[],scopes}},
      putEntry(mentioned),putEntry(unrelated)]);
    expect((await w.request(base+'/entries')).data.items).toHaveLength(2);
    const statements=spyOn(w.db,'prepare');
    const page=(await w.request(base+'/entries?asset='+id)).data;
    const sql=statements.mock.calls.map(([sql])=>sql).find(sql=>sql.includes('d.source_id=0') && sql.includes('ORDER BY h.event_at'))!;
    statements.mockRestore();
    const plan=w.db.query<{detail:string},[string,string]>('EXPLAIN QUERY PLAN '+sql).all('feed-entry',id).map(row=>row.detail).join(' ');
    expect(plan).toContain('SEARCH d USING PRIMARY KEY');
    expect(plan).toContain('SEARCH h USING PRIMARY KEY (kind=? AND key=?)');
    expect(page.items.map((r:any)=>r.key)).toEqual([mentioned.id]);
    const live=w.stream('collection=entries&asset='+id+'&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.publish([{kind:'feed-entry',key:unrelated.id,value:null,deleted:true},putEntry({...mentioned,evidence:[observation]})]);
    expect((await live.waitFor(p=>p.data.removed?.includes(mentioned.id))).data.removed).toEqual([mentioned.id]);
    expect(JSON.stringify(live.packets)).not.toContain(unrelated.id);
    w.publish([putEntry({...mentioned,assetIds:[id],evidence:[observation]})]);
    await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.key===mentioned.id));
    w.db.query("UPDATE observations SET title='<private>hidden</private>' WHERE id=8").run();
    expect((await w.request(base+'/entries?asset='+id)).data.items).toEqual([]);
    expect((await w.request(base+'/entries?id='+id)).status).toBe(400);
    expect((await w.request(base+'/assets?asset='+id)).status).toBe(400);
  });

  it('pushes the authorized request quotation and pinned source links for the exact open entry',async () => {
    const w=worker(); evidenceRows(w.db);
    const e=entry('quoted'), grouped=entry('grouped',{request:{kind:'group',key:groupId,revision:'1'}});
    w.publish([{kind:'group',key:groupId,value:{
      group:{title:'Group',anchor:session.conversation,anchorAsk:{text:'Prepare the group report.'}},members:[session.conversation]}},
      putEntry(e),putEntry(grouped)]);
    const list=(await w.request(base+'/entries')).data;
    expect(list.items.every((r:any)=>r.detail===undefined)).toBe(true);
    const page=(await w.request(base+'/entries?id='+e.id)).data;
    expect(page.items[0].detail).toMatchObject({originalAsk:'Prepare report',sources:[{ref:prompt},{ref:observation}]});
    expect((await w.request(base+'/entries?id='+grouped.id)).data.items[0].detail.originalAsk).toBe('Prepare the group report.');
    const live=w.stream('collection=entries&id='+e.id+'&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.db.query("UPDATE user_prompts SET prompt_text='Prepare the final version.' WHERE id=7").run();
    await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.detail.originalAsk==='Prepare the final version.'));
    w.publish([putEntry({...e,body:'Finished.'})]);
    const change=await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.revision==='2'));
    const item=change.data.upserts.at(-1);
    expect(item.detail.sources[0].href).toEndWith('?revision=2');
    w.db.query("UPDATE user_prompts SET prompt_text='<private>owner words</private>' WHERE id=7").run();
    expect((await live.waitFor(p=>p.data.removed?.includes(e.id))).data.removed).toEqual([e.id]);
    expect(JSON.stringify(live.packets)).not.toContain(grouped.id);
    expect(JSON.stringify(live.packets)).not.toContain('owner words');
  });

  it('pushes the verified review card and its reviewer on the exact version of both delivery and asset',async () => {
    const w=worker(); evidenceRows(w.db);
    const id=workFeedAssetId(writer,'delivery','document','1'), hash='a'.repeat(64);
    const inspection={request:prompt,requestRevision:'1',requestHash:requestTextHash('Prepare report'),assetVersion:'1',
      inspectedHash:hash,deliveredToLibrary:true,findings:[{criterion:'Readable PDF',result:'met' as const,evidence:'Parsed one page.'}]};
    const asset:FeedAsset={id,originDeviceId:writer,sourceEventId:'delivery',outputSlot:'document',version:'1',producerId:'author',
      title:'Report',assetType:'pdf',eventAt:9,availability:'origin-only',provenance:[prompt],inspectionRefs:[prompt],scopes,inspection,
      representation:{id:hash,recipe:'library-qpdf-v1'}};
    const e=entry('delivery',{assetIds:[id],deliveryFacts:[{assetId:id,digest:inspectionDigest(inspection)}],
      ownerAction:{text:'Approve the delivered report.',approvalBy:owner,evidence:[{kind:'asset',key:id}]}});
    const focused=entry('focused-project',{createdAt:200,scopes:{...scopes,focusIds:['reports']}});
    w.db.query("INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES('work','my-focus',?,'now',100)")
      .run(JSON.stringify({task:'Focus area: reports',focus_area_id:'reports',status:'kept',decided_by:'owner',owner_rank:1,name:'Reports'}));
    w.publish([{kind:'feed-asset',key:id,value:asset},putEntry(e),putEntry(focused)]);
    const forYou=base+'/entries?order=for-you&limit=1';
    const lead=(await w.request(forYou)).data;
    expect(lead.items.map((r:any)=>r.key)).toEqual([e.id]);
    const ranked=w.stream('collection=entries&order=for-you&limit=1&after='+lead.watermark);
    await ranked.waitFor(p=>p.event==='feed-ready');
    const card=deliveryReviewCard(asset);
    const streams=[];
    for (const [collection,key] of [['assets',id],['entries',e.id]]) {
      const page=(await w.request(base+'/'+collection+'?id='+key)).data;
      expect(page.items[0].detail.reviewCardId).toBe(card.id);
      expect(page.items[0].detail.reviewer).toBeUndefined();
      const live=w.stream('collection='+collection+'&id='+key+'&after='+page.watermark);
      await live.waitFor(p=>p.event==='feed-ready');
      streams.push(live);
    }
    const updates=prepareReviewStackWrite([], 'action',{action:'approve',cardId:card.id,expectedReviewId:null},randomUUID(),15,
      {automaticCards:[card],reviewerId:owner}).updates;
    publishSharedRecords(w.db,{deviceId:writer,project,validateValue:isSharedProjectionValue,updates});
    for (const live of streams) {
      const event=await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.detail.reviewer===owner));
      expect(event.data.upserts[0].detail.reviewCardId).toBe(card.id);
    }
    const resolved=await ranked.waitFor(p=>p.data.page && p.data.upserts[0]?.key===focused.id);
    expect(resolved.data.upserts.map((r:any)=>r.key)).toEqual([focused.id]);
    expect((await w.request(forYou)).data.items).toEqual(resolved.data.upserts);
    w.db.query("UPDATE user_prompts SET prompt_text='Change the request.',sync_rev='2' WHERE id=7").run();
    expect((await w.request(base+'/assets?id='+id)).data.items[0].detail.reviewCardId).toBeUndefined();
    expect((await w.request(base+'/entries?id='+e.id)).data.items).toEqual([]);
  });

  it('pushes a bounded replacement with a usable cursor when a focus edit reorders the page',async () => {
    const w=worker(); evidenceRows(w.db);
    const first=entry('recent',{createdAt:200}), prioritized=entry('priority',{createdAt:100,scopes:{...scopes,focusIds:['reports']}});
    w.publish([putEntry(first),putEntry(prioritized)]);
    const page=(await w.request(base+'/entries?order=for-you&limit=1')).data;
    expect(page.items.map((r:any)=>r.key)).toEqual([first.id]);
    const live=w.stream('collection=entries&order=for-you&limit=1&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.db.query("INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES('work','my-focus',?,'now',100)")
      .run(JSON.stringify({task:'Focus area: reports',focus_area_id:'reports',status:'kept',decided_by:'owner',owner_rank:1,name:'Reports'}));
    const ranked=await live.waitFor(p=>p.data.page && p.data.upserts[0]?.key===prioritized.id);
    expect(ranked.data.upserts).toHaveLength(1);
    expect((await w.request(base+'/entries?order=for-you&limit=1&before='+ranked.data.page.nextCursor)).data.items[0].key).toBe(first.id);
    expect(live.packets.some(p=>p.event==='feed-reset')).toBe(false);
    const replay=w.stream('collection=entries&order=for-you&limit=1&after='+page.watermark);
    await replay.waitFor(p=>p.data.page && p.data.upserts[0]?.key===prioritized.id);
    w.db.query("UPDATE observations SET title='<private>withdrawn</private>' WHERE id=8").run();
    await live.waitFor(p=>p.data.page?.nextCursor===null && p.data.upserts?.length===0);
  });

  it('pushes the prerequisite ahead of the request waiting for it and restores the page when the owner redirects',async () => {
    const w=worker(); evidenceRows(w.db);
    w.db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,started_at,started_at_epoch)
      VALUES(2,'codex','forecast','forecast-memory','work','now',1)`).run();
    const forecastSession=JSON.stringify(['conversation','codex','forecast']);
    const forecastKey='g_fedcba987654';
    const now=Date.now();
    w.store.saveUserPrompt('abc',2,'Prepare report',1,undefined,undefined,now,'',true);
    const ask=w.store.saveUserPrompt('forecast',1,'Prepare forecast',2,undefined,undefined,now,'',true);
    const report=entry('report',{request:{kind:'group',key:groupId,revision:'1'}});
    const forecast=entry('forecast',{request:{kind:'group',key:forecastKey,revision:'1'},
      evidence:[{kind:'prompt',device:writer,row:String(ask)}],createdAt:20});
    w.publish([{kind:'group',key:groupId,value:{group:{title:'Cost report',anchor:session.conversation},members:[session.conversation]}},
      {kind:'group',key:forecastKey,value:{group:{title:'Forecast',anchor:forecastSession},members:[forecastSession]}},
      putEntry(report),putEntry(forecast)]);
    const url=base+'/entries?order=for-you&limit=1';
    const page=(await w.request(url)).data;
    expect(page.items.map((r:any)=>r.key)).toEqual([forecast.id]);
    const live=w.stream('collection=entries&order=for-you&limit=1&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.store.saveUserPrompt('forecast',2,'This request depends on '+groupId,2,undefined,undefined,now+1,'',true);
    const raised=await live.waitFor(p=>p.data.page && p.data.upserts[0]?.key===report.id);
    expect(raised.data.upserts).toEqual((await w.request(url)).data.items);
    expect((await w.request(url+'&before='+raised.data.page.nextCursor)).data.items[0].key).toBe(forecast.id);
    w.store.saveUserPrompt('forecast',3,'Proceed using the previous quarter',2,undefined,undefined,now+2,'',true);
    const restored=await live.waitFor(p=>p.data.page && p.data.upserts[0]?.key===forecast.id);
    expect(restored.data.upserts).toEqual(page.items);
  });

  it('streams the same For You score as a fresh page when owner attention changes',async () => {
    const w=worker(); evidenceRows(w.db);
    const e=entry('ranked');
    w.publish([putEntry(e)]);
    const url=base+'/entries?order=for-you';
    const page=(await w.request(url)).data;
    const rank=page.items[0].rank;
    expect(typeof rank).toBe('number');
    const live=w.stream('collection=entries&order=for-you&after='+page.watermark);
    await live.waitFor(p=>p.event==='feed-ready');
    w.publish([putEntry({...e,ownerAction:{text:'Approve the report.',evidence:[observation]}})]);
    const changed=await live.waitFor(p=>p.data.upserts?.some((r:any)=>r.rank===rank+100));
    expect(changed.data.upserts[0].rank).toBe((await w.request(url)).data.items[0].rank);
    expect((await w.request(base+'/entries')).data.items[0].rank).toBeUndefined();
  });
});
