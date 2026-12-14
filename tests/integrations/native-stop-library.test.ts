import { expect, it, mock, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { LibraryMediaRoutes } from '../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { verifyLiveDelivery } from '../../src/services/work-view/verify-delivery.js';
import { registerLibraryOutputs } from '../../src/services/work-view/library-registration.js';
import type { LibraryOutputsPayload } from '../../src/shared/library-outputs.js';
import { WorkFeedReader } from '../../src/services/work-view/feed-reader.js';
import * as worker from '../../src/shared/worker-utils.js';
import * as stdin from '../../src/cli/stdin-reader.js';
import { hookCommand } from '../../src/cli/hook-command.js';
import { setSessionInitDependenciesForTesting } from '../../src/cli/handlers/session-init.js';
import { useTempHookSpoolDataDir, spooledEntries } from '../helpers/temp-hook-spool.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import kiro from '../fixtures/hosts/kiro-hooks.json';
import { atomTurn,kiroTurn,windsurfHook } from '../fixtures/hosts/native-library-outputs.js';
import { kiroProbePrompt, verifyKiroTurn } from '../../scripts/smoke-kiro-live.js';

function send(app:express.Application,path:string,method:string,body:Buffer,headers:Record<string,string>) {
  return new Promise<Response>((resolve,reject)=>{
    const socket = new Socket();
    Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
    const req = new IncomingMessage(socket);
    req.method=method;req.url=path;req.headers={host:'127.0.0.1:37777','content-length':String(body.length),...headers};
    req.push(body);req.push(null);
    const res = new ServerResponse(req);
    res.end=((buf?:Buffer|string)=>{resolve(new Response(buf || null,{status:res.statusCode}));res.emit('finish');return res;}) as typeof res.end;
    (app as any).handle(req,res,(err:unknown)=>reject(err ?? Error('Missing route '+path)));
  });
}

it.each(['kiro','atomcode','windsurf'])('%s inspects only the public output bound through its native hooks',async platform=>{
  const original = {...process.env};
  const oldCwd=process.cwd();
  const spool=useTempHookSpoolDataDir();
  const cwd = join(spool.dataDir,'checkout');
  mkdirSync(cwd);
  process.chdir(cwd);
  const state={CLAUDE_MEM_OBSERVER_ENABLED:'false',CLAUDE_MEM_DELIVERABLES_ENABLED:'true',CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true',
    KIRO_HOME:join(spool.dataDir,'kiro'),ATOMCODE_HOME:join(spool.dataDir,'atom')};
  Object.assign(process.env,state);
  resetHookSettingsCacheForTesting();
  const principal={deviceId:'test-worker',readerId:'owner'};
  const store=new SessionStore(':memory:');
  store.setLocalSyncDeviceId(principal.deviceId);
  const db={getSessionStore:()=>store,getSessionById:(id:number)=>store.getSessionById(id),getCloudSync:()=>null};
  const manager=new SessionManager(db as any);
  const routes=new SessionRoutes(manager,db as any,{} as any,{} as any,{} as any,
    {broadcastNewPrompt(){},broadcastSessionStarted(){}} as any,{} as any,{} as any);
  routes.ensureGeneratorRunning=async()=>{};
  const app=express();app.use('/api/sessions',express.json());routes.setupRoutes(app);
  const semanticReview = mock(async () => undefined);
  new LibraryMediaRoutes(()=>store,()=>({capture:true,media:true,share:true,principal}),()=>'',()=>{},
    (id,bytes)=>verifyLiveDelivery(store.db,()=>principal,id,bytes,semanticReview)).setupRoutes(app);
  setSessionInitDependenciesForTesting({shouldTrackProject:()=>true,executeWithWorkerFallback:async(path,method,body)=>{
    return (await send(app,path,method,Buffer.from(JSON.stringify(body)),{'content-type':'application/json'})).json();
  }});
  const dispatch=spyOn(worker,'workerHttpRequest').mockImplementation(async (path,req={})=>{
    if (!String(path).startsWith('/api/library-media/')) return Response.json({});
    return send(app,String(path),req.method!,Buffer.from(req.body as Uint8Array),Object.fromEntries(new Headers(req.headers)));
  });
  const incoming=spyOn(stdin,'readJsonFromStdin');
  const hook=async(event:string,raw:object)=>{incoming.mockResolvedValue(raw);expect(await hookCommand(platform,event,{skipExit:true})).toBe(0);};
  const sid=platform==='kiro' ? kiro.payloads.Stop.session_id : 'session-1';
  const name='report.txt', path=join(cwd,name), prompt='Deliver "report.txt" in My Work Library.';
  const runDir=platform==='kiro'?join(state.KIRO_HOME,'sessions','4748323122002acb',sid):join(state.ATOMCODE_HOME,'sessions','4748323122002acb');
  mkdirSync(runDir,{recursive:true});
  const log=join(runDir,platform==='kiro'?'messages.jsonl':sid+'.events');
  const common={session_id:sid,cwd};
  let execution='turn-a';
  const submit=async(text:string)=>hook('session-init',platform==='windsurf'?windsurfHook('pre_user_prompt',sid,execution,Date.now(),{user_prompt:text}):
    {...common,hook_event_name:'UserPromptSubmit',prompt:text});
  const stop=async(identity:object={})=>hook(platform==='kiro'?'library-output':'summarize',{...common,...identity,hook_event_name:'Stop',
    ...(platform==='atomcode'?{transcript_path:log,stop_reason:'Stopped'}:{})});
  const write=(id:string|undefined,at:number,identity:object={})=>hook('file-edit',{
    ...windsurfHook('post_write_code',sid,id,at,{file_path:path,edits:[]}),...identity});
  const summarize=()=>hook('observation',windsurfHook('post_cascade_response',sid,execution,Date.now(),{response:'*Read [Secret](/tmp/secret.pdf)*'}));
  const rows=()=>store.db.query('SELECT * FROM library_output_details').all();
  const snapshot=(text:string,at:number,duplicate=false,large=false,rewriteAt?:number)=>{
    const turn=platform==='kiro'?kiroTurn(text,path,at,{writeText:'Test report\n',rewriteAt}):atomTurn(text,path,at,1,rewriteAt);
    const previousAt = duplicate ? at-2 : at-1000;
    const previous=platform==='kiro'?kiroTurn(text,path,previousAt,{executionId:'other-exec'}):atomTurn(text,path,previousAt,0);
    const header=platform==='kiro'?[{id:'start',timestamp:new Date(at-1000).toISOString(),payload:{type:'session_start'}}]:[{header:{version:15,id:sid,cwd,created_at:at-100,inherited:0}}];
    writeFileSync(join(runDir,'session.json'),JSON.stringify({id:sid,workspacePaths:[cwd]}));
    // A prior, large assistant event pushes the current turn beyond 8 MiB.
    // A complete pre-submit record after it proves the bounded tail spans the submit.
    const history = large ? (platform==='kiro' ? [
      {id:'older',timestamp:new Date(at-1000).toISOString(),payload:{type:'assistant',content:'x'.repeat(9*1024*1024)}},
      {id:'old-end',timestamp:new Date(at-1000).toISOString(),payload:{type:'turn_end',executionId:'old'}},
    ] : [{seq:1,at:at-1000,event:{kind:'assistant_message',turn:0,text:'x'.repeat(9*1024*1024)}},
      {seq:2,at:at-1000,event:{kind:'turn_end',turn:0,stop:'Stopped'}}]) : [];
    writeFileSync(log,[...header,...history,...previous,...turn].map(r=>JSON.stringify(r)).join('\n')+'\n');
  };
  try {
    await submit(prompt);
    writeFileSync(path,'Test report\n');
    await Bun.sleep(10);
    const at=Date.now();
    if (platform==='windsurf') {
      await write(undefined,at); await write('previous-execution',at);expect(rows()).toHaveLength(0);
      for(const identity of [{agent_id:'child-id'},{agent_type:'child-type'}]) await write(execution,at,identity);
      expect(await spooledEntries('library_outputs')).toHaveLength(0);
      expect(rows()).toHaveLength(0);
      await write(execution,at);await summarize();
    } else {
      await Bun.sleep(7);snapshot(prompt,at,true);await stop();expect(rows()).toHaveLength(0);
      snapshot(prompt,at,false,true);
      for(const identity of [{agent_id:'child-id'},{agent_type:'child-type'}]) await stop(identity);
      expect(await spooledEntries('library_outputs')).toHaveLength(0);
      expect(rows()).toHaveLength(0);
      await stop();
    }
    expect(rows()).toHaveLength(1);
    const {asset_id:key}=store.db.query('SELECT asset_id FROM library_source_refs WHERE deliverable_id IS NOT NULL').get() as any;
    const asset=new WorkFeedReader(store.db,principal).get('feed-asset',key) as any;
    expect(asset.value.inspection?.inspectedHash).toBe(asset.value.representation.id);
    expect(asset.value.inspection?.requestHash).toBe(createHash('sha256').update(prompt).digest('hex'));
    expect(asset.value.inspection?.deliveredToLibrary).toBe(platform!=='windsurf');
    expect(store.db.query('SELECT live_owner_input FROM user_prompts').get()).toEqual({live_owner_input:0});
    if (platform === 'kiro') {
      const check = () => verifyKiroTurn(store.db, {dataDir:spool.dataDir, cwd, prompt, file:name, text:'Test report\n'});
      const evidence = await check();
      expect(evidence).toMatchObject({callId:'call-a', captureSignal:'attachment',
        timing:{nativeWriteResultAt:at+3, nativeCaptureEventAt:at+4}});
      const registeredAt = store.db.query('UPDATE deliverables SET created_at_epoch=? WHERE id=?');
      registeredAt.run(evidence.timing.nativeCaptureEventAt, evidence.deliverableId);
      await expect(check()).rejects.toThrow('Worker registration time');
      registeredAt.run(evidence.timing.nativeTurnEndAt, evidence.deliverableId);
      expect((await check()).timing.workerMetadataRegisteredAt).toBe(evidence.timing.nativeTurnEndAt);
      registeredAt.run(evidence.timing.workerMetadataRegisteredAt, evidence.deliverableId);
      const attach = store.db.query('UPDATE library_output_details SET request_hash=? WHERE deliverable_id=?');
      attach.run(null,evidence.deliverableId);
      await expect(check()).rejects.toThrow('request-bound native write');
      attach.run(evidence.requestHash,evidence.deliverableId);
      const records = kiroTurn(prompt,path,at,{writeText:'Test report\n'});
      const saveLog = () => writeFileSync(log,records.map(r=>JSON.stringify(r)).join('\n')+'\n');
      const answer = records.find(r=>r.payload.type==='assistant')!;
      const answerId = answer.id;
      for (const content of ['Done.', '[Other]('+join(cwd,'other.txt')+')', '<private>[Report]('+path+')</private>']) {
        Object.assign(answer.payload,{content});
        saveLog();
        await expect(check()).rejects.toThrow('request-bound native write');
      }
      Object.assign(answer.payload,{content:'[Report]('+path+')'});
      answer.id = 'another-answer';
      saveLog();
      await expect(check()).rejects.toThrow('request-bound native write');
      answer.id = answerId;
      answer.timestamp = new Date(at+5).toISOString();
      saveLog();
      await expect(check()).rejects.toThrow('request-bound native write');
      answer.timestamp = new Date(at+4).toISOString();
      Object.assign(records.find(r=>r.payload.type==='tool_call')!.payload,{args:{path,text:'Test report\nplus other bytes'}});
      saveLog();
      await expect(check()).rejects.toThrow('native write text');
      snapshot(prompt,at,false,true);
    }
    const count=(await spooledEntries('library_outputs')).length;
    writeFileSync(path,'private replacement\n');
    if (platform==='windsurf') await write(execution,at);
    else await stop();
    expect((await spooledEntries('library_outputs')).length).toBe(count);
    const payload=(await spooledEntries('library_outputs'))[0].payload as LibraryOutputsPayload;
    expect(payload.inspectionBinding).toMatch(/^[a-f0-9]{64}$/);
    const forged={...payload,inspectionBinding:'0'.repeat(64),
      files:[{...payload.files[0],sourceEventId:'unbound-event'}]};
    registerLibraryOutputs(store,forged,{principal,media:true,share:true,capture:true});
    expect(store.db.query('SELECT request_hash FROM library_output_details ORDER BY deliverable_id DESC LIMIT 1').get()).toEqual({request_hash:null});

    execution='turn-private';
    await submit('<private>new request</private>');
    if (platform==='windsurf') await write(execution,Date.now());
    else await stop();
    expect((await spooledEntries('library_outputs')).length).toBe(count);
    // Even the first arrival of a delayed event cannot read replacement bytes.
    execution='turn-late';
    const newText = 'Provide "report.txt" in My Work Library.';
    await submit(newText);
    await Bun.sleep(5);
    const lateAt=Date.now();
    if (platform!=='windsurf') snapshot(newText,lateAt);
    await Bun.sleep(12);
    writeFileSync(path,'private bytes after the event');
    if (platform==='windsurf') await write(execution,lateAt); else await stop();
    const failed=(await spooledEntries('library_outputs')).map(e=>e.payload as LibraryOutputsPayload)
      .flatMap(p=>p.files).filter(f=>f.failureCode==='checksum_mismatch');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every(f=>!f.contentHash && !f.representation)).toBe(true);

    if (platform !== 'windsurf') {
      const rewritePrompt = 'Revise the report twice.';
      await submit(rewritePrompt);
      writeFileSync(path,'First draft');
      await Bun.sleep(5);
      const firstAt = Date.now();
      await Bun.sleep(10);
      writeFileSync(path,'Finished report');
      await Bun.sleep(5);
      const finishedAt = Date.now();
      await Bun.sleep(10);
      snapshot(rewritePrompt,firstAt,false,false,finishedAt);
      await stop();
      const finished = (await spooledEntries('library_outputs')).flatMap(entry => (entry.payload as LibraryOutputsPayload).files)
        .find(file => file.occurredAtEpoch === finishedAt);
      expect(finished).toMatchObject({signal:'write',contentHash:createHash('sha256').update('Finished report').digest('hex')});
      const detail = store.db.query('SELECT o.stored_hash FROM library_output_details o JOIN deliverables d ON d.id=o.deliverable_id WHERE d.occurred_at_epoch=?').get(finishedAt);
      expect(detail).toMatchObject({stored_hash:expect.stringMatching(/^[a-f0-9]{64}$/)});
    }
    if (platform === 'kiro') {
      const text = 'Probe bytes';
      const probe = {dataDir:spool.dataDir, cwd, prompt:kiroProbePrompt(name,text), file:name, text};
      semanticReview.mockClear();
      const user = kiroTurn(probe.prompt,path,Date.now()-1000)[0];
      writeFileSync(log,JSON.stringify(user)+'\n');
      await submit(probe.prompt);
      const writeText = `Report\n${probe.text}\n`;
      writeFileSync(path,writeText);
      await Bun.sleep(8);
      const start = Date.now();
      const records = kiroTurn(probe.prompt,path,start,{writeText}).filter(row => row.payload.type !== 'assistant');
      records[0] = user;
      const saveLog = (rows = records) => writeFileSync(log,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
      saveLog(records.slice(0,-1));
      await Bun.sleep(8);
      await stop();
      const check = () => verifyKiroTurn(store.db, probe);
      await expect(check()).rejects.toThrow('completed native turn');
      saveLog();
      expect(await check()).toMatchObject({stopReceiptClosed:false});
      for (const args of [{path, text:writeText.trimEnd()}, {path}]) {
        saveLog(records.map(row => row.payload.type === 'tool_call'
          ? {...row, payload:{...row.payload, args}} : row));
        await expect(check()).rejects.toThrow('native write text');
      }
      const end = records.at(-1)!;
      for (const timestamp of ['invalid', new Date(start+2).toISOString(), new Date(Date.now()+60_000).toISOString()]) {
        saveLog([...records.slice(0,-1), {...end,timestamp}]);
        await expect(check()).rejects.toThrow('native event timestamps');
      }
      saveLog([...records,end]);
      await expect(check()).rejects.toThrow('completed native turn');
      saveLog([...records,{...end,payload:{type:'assistant',executionId:'exec-a'}}]);
      await expect(check()).rejects.toThrow('completed native turn');
      saveLog();
      await stop();
      const evidence = await check();
      expect(semanticReview).not.toHaveBeenCalled();
      expect(evidence.timing.nativeUserAt).toBeLessThan(evidence.timing.acknowledgedSubmitStartedAt);
      expect(evidence).toMatchObject({session:sid, callId:'call-a', stopReceiptClosed:true, captureSignal:'write',
        timing:{nativeTurnStartAt:start+1, nativeWriteCallAt:start+2, nativeWriteResultAt:start+3, nativeCaptureEventAt:start+3, nativeTurnEndAt:start+5}});
      expect(evidence.timing.workerInspectionRecordedAt).toBeGreaterThanOrEqual(evidence.timing.workerMetadataRegisteredAt);
      expect(evidence.timing.workerInspectionRecordedAt).toBeLessThanOrEqual(evidence.timing.verifiedAt);
      const inspection = store.db.query<{source_id:number; fact_id:number},[string]>(`
        SELECT asset.source_id, fact.source_id fact_id FROM work_feed_candidates fact JOIN work_feed_candidates asset
        ON asset.writer=fact.writer AND asset.batch=fact.batch AND asset.kind='feed-asset'
        WHERE fact.kind='feed-entry' AND fact.key=?`).get(evidence.workerInspectionEntry)!;
      store.db.exec('SAVEPOINT probe_inspection');
      try {
        for (const impossibleTime of [evidence.timing.workerMetadataRegisteredAt-1, Date.now()+60_000]) {
          store.db.query('UPDATE work_state_entries SET created_at_epoch=? WHERE id=?').run(impossibleTime, inspection.source_id);
          await expect(check()).rejects.toThrow('Worker inspection time');
        }
        store.db.exec('ROLLBACK TO probe_inspection');
        const changePayload = store.db.query(`UPDATE work_state_entries SET fields=json_set(fields,'$.payload',
          printf('%s', json_set(fields ->> '$.payload', ?, ?))) WHERE id=?`);
        for (const result of ['unmet','inconclusive']) {
          changePayload.run('$.inspection.findings[1].result', result, inspection.source_id);
          await expect(check()).rejects.toThrow('worker inspection');
        }
        store.db.exec('ROLLBACK TO probe_inspection');
        changePayload.run('$.deliveryFacts[0].digest', '0'.repeat(64), inspection.fact_id);
        await expect(check()).rejects.toThrow('worker inspection');
        store.db.exec('ROLLBACK TO probe_inspection');
        store.db.query('DELETE FROM work_feed_candidates WHERE kind=? AND key=?').run('feed-entry', evidence.workerInspectionEntry);
        await expect(check()).rejects.toThrow('worker inspection');
      } finally {
        store.db.exec('ROLLBACK TO probe_inspection; RELEASE probe_inspection');
      }
      const registerAt = store.db.query('UPDATE deliverables SET created_at_epoch=? WHERE id=?');
      registerAt.run(start+4, evidence.deliverableId);
      expect((await check()).timing.workerMetadataRegisteredAt).toBe(start+4);
      for (const impossibleTime of [start+2, Date.now()+60_000]) {
        registerAt.run(impossibleTime, evidence.deliverableId);
        await expect(check()).rejects.toThrow('Worker registration time');
      }
      registerAt.run(evidence.timing.workerMetadataRegisteredAt, evidence.deliverableId);
      await expect(verifyKiroTurn(store.db, {...probe, prompt:'A different request'})).rejects.toThrow('public Kiro submit');
      await expect(verifyKiroTurn(store.db, {...probe, text:'Other bytes'})).rejects.toThrow('requested text');
      store.db.query('UPDATE deliverables SET asset_version=? WHERE id=?').run('other-version', evidence.deliverableId);
      await expect(check()).rejects.toThrow('request-bound native write');
      store.db.query('UPDATE deliverables SET asset_version=? WHERE id=?').run(evidence.sourceSha256, evidence.deliverableId);
      const writeAndResult = records.filter(row => ['tool_call','tool_result'].includes(row.payload.type));
      for (const row of writeAndResult) Object.assign(row.payload, {toolCallId:'another-write'});
      saveLog();
      await expect(check()).rejects.toThrow('request-bound native write');
      records.splice(records.findIndex(r => r.payload.type === 'tool_result'), 1);
      saveLog();
      await expect(check()).rejects.toThrow('native write result');
    }
  } finally {
    incoming.mockRestore();dispatch.mockRestore();setSessionInitDependenciesForTesting();
    for (const row of store.db.query('SELECT id FROM sdk_sessions').all() as {id:number}[]) manager.removeSessionImmediate(row.id);
    store.close();process.chdir(oldCwd);spool.restore();
    for (const key of Object.keys(state)) if (original[key]===undefined) delete process.env[key]; else process.env[key]=original[key];
    resetHookSettingsCacheForTesting();
  }
});
