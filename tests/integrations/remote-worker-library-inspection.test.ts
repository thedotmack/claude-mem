import { expect, it, spyOn } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { hookCommand } from '../../src/cli/hook-command.js';
import * as stdin from '../../src/cli/stdin-reader.js';
import { setSessionInitDependenciesForTesting } from '../../src/cli/handlers/session-init.js';
import * as worker from '../../src/shared/worker-utils.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { LibraryMediaRoutes } from '../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { ingestHookSpoolEntry } from '../../src/services/worker/hook-spool-drain.js';
import { setIngestContext } from '../../src/services/worker/http/shared.js';
import { verifyLiveDelivery } from '../../src/services/work-view/verify-delivery.js';
import { WorkFeedReader } from '../../src/services/work-view/feed-reader.js';
import { windsurfHook } from '../fixtures/hosts/native-library-outputs.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';

function send(app:express.Application, path:string, method:string, body:Buffer, headers:Record<string,string>) {
  return new Promise<Response>((resolve,reject)=>{
    const socket = new Socket();
    Object.defineProperty(socket,'remoteAddress',{value:'192.0.2.12'});
    const req = new IncomingMessage(socket);
    req.method=method; req.url=path;
    req.headers={host:'worker.example.test','content-length':String(body.length),...headers};
    req.push(body); req.push(null);
    const res = new ServerResponse(req);
    res.end=((buf?:Buffer|string)=>{
      resolve(new Response(res.statusCode===204 ? null : buf,{status:res.statusCode}));
      res.emit('finish'); return res;
    }) as typeof res.end;
    (app as any).handle(req,res,(error:unknown)=>reject(error ?? Error('Missing route '+path)));
  });
}

it('authenticates the live remote worker receipt and inspects once when metadata arrives first',async()=>{
  const spool=useTempHookSpoolDataDir();
  const oldCwd=process.cwd();
  const cwd=join(spool.dataDir,'checkout');
  mkdirSync(cwd); process.chdir(cwd);
  const token='test-ingest-'+randomUUID();
  const base='https://worker.example.test/workspace/one';
  let activeBase=base;
  const settings={CLAUDE_MEM_WORKER_URL:base,CLAUDE_MEM_WORKER_INGEST_TOKEN:token,CLAUDE_MEM_WORKER_AUTOSTART:'false',CLAUDE_MEM_WORKER_HOST:'127.0.0.1',
    CLAUDE_MEM_DELIVERABLES_ENABLED:'true',CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true',CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED:'true',
    CLAUDE_MEM_OBSERVER_ENABLED:'false',CLAUDE_MEM_RUNTIME:'worker'};
  const old={...process.env}; Object.assign(process.env,settings);
  const reload=()=>{resetHookSettingsCacheForTesting();worker.clearPortCache();};
  reload();
  const principal={deviceId:'worker',readerId:'owner'};
  const policy={principal,capture:true,media:true,share:true};
  const store=new SessionStore(':memory:');
  store.setLocalSyncDeviceId(principal.deviceId);
  const db={getSessionStore:()=>store,getSessionById:(id:number)=>store.getSessionById(id),getCloudSync:()=>null};
  const sessionManager=new SessionManager(db as any);
  const broadcaster={broadcastNewPrompt(){},broadcastSessionStarted(){}};
  setIngestContext({sessionManager,dbManager:db as any,eventBroadcaster:broadcaster as any,libraryPolicy:()=>policy});
  const sessions=new SessionRoutes(sessionManager,db as any,{} as any,{} as any,{} as any,broadcaster as any,{} as any,{} as any);
  sessions.ensureGeneratorRunning=async()=>{};
  const app=express();
  app.use('/api/sessions',express.json()); sessions.setupRoutes(app);
  let verifications=0, semanticReviews=0;
  let receiverToken=token;
  new LibraryMediaRoutes(()=>store,()=>policy,()=>receiverToken,()=>{},async(id,bytes)=>{
    if(await verifyLiveDelivery(store.db,()=>principal,id,bytes,async()=>{semanticReviews++;return [];})) verifications++;
  }).setupRoutes(app);
  const incoming=spyOn(stdin,'readJsonFromStdin');
  const uploader=spyOn(worker,'resolveWorkerScriptPath').mockReturnValue(null);
  setSessionInitDependenciesForTesting({shouldTrackProject:()=>true});
  const receiverMetadata=async()=>{
    const [entry]=await spooledEntries('library_outputs');
    if(entry?.kind!=='library_outputs') throw Error('Missing producer metadata');
    const {workerScope,...payload}=entry.payload;
    return {...entry,payload};
  };
  const calls:{path:string;headers:Record<string,string>;body:Buffer;redirect?:RequestRedirect}[]=[];
  const dispatch=spyOn(globalThis,'fetch').mockImplementation(async(input,init={})=>{
    const url=new URL(String(input));
    if(init.method!=='POST' && init.method!=='PUT') return Response.json({});
    const headers=Object.fromEntries(new Headers(init.headers));
    const body=Buffer.from(init.body as Uint8Array);
    if(!url.href.startsWith(activeBase+'/api/')) throw Error('Unexpected worker');
    const path=url.href.slice(activeBase.length);
    calls.push({path,body,headers,redirect:init.redirect});
    if(path==='/api/library-media/prepare') {
      const metadata=await receiverMetadata();
      expect(JSON.stringify(metadata)).not.toContain(token);
      expect(JSON.stringify(metadata)).not.toContain('inspectionBinding');
      expect(JSON.stringify(metadata)).not.toContain(cwd);
      await ingestHookSpoolEntry(metadata,()=>{});
      expect(store.db.query('SELECT request_hash FROM library_output_details').get()).toEqual({request_hash:null});
    }
    return send(app,path,init.method,body,headers);
  }) as any;
  const sid='remote-session', turn='remote-turn', name='report.txt', file=join(cwd,name);
  const prompt='Deliver "report.txt" in My Work Library.\nExplain why this report matters.';
  const hook=async(event:string,raw:object)=>{
    incoming.mockResolvedValue(raw); expect(await hookCommand('windsurf',event,{skipExit:true})).toBe(0);
  };
  const submit=(id:string,text:string)=>hook('session-init',windsurfHook('pre_user_prompt',sid,id,Date.now(),{user_prompt:text}));
  const write=(id:string)=>hook('file-edit',windsurfHook('post_write_code',sid,id,Date.now(),{file_path:file,edits:[]}));
  const grants=()=>store.db.query('SELECT * FROM library_inspection_requests').all();
  try {
    await submit(turn,prompt);
    expect(grants()).toHaveLength(1);
    writeFileSync(file,'Exact report version\n'); await Bun.sleep(8);
    await write(turn);
    const init=calls.find(c=>c.path==='/api/sessions/init')!;
    const prepare=calls.find(c=>c.path==='/api/library-media/prepare')!;
    const content=calls.find(c=>c.path.startsWith('/api/library-media/content/'))!;
    expect(prepare).toBeDefined(); expect(content).toBeDefined();
    expect([init,prepare,content].map(c=>c.redirect)).toEqual(['error','error','error']);
    expect([init,prepare,content].every(c=>c.headers.authorization==='Bearer '+token)).toBe(true);
    const binding=JSON.parse(init.body.toString()).inspectionBinding;
    expect(binding).toMatch(/^[a-f0-9]{64}$/);
    const payload=JSON.parse(prepare.body.toString()).payload;
    expect(payload.inspectionBinding).toBe(binding);
    expect(JSON.parse(Buffer.from(content.headers['x-library-registration'],'base64url').toString())).toEqual(payload);
    expect(JSON.stringify([...grants(),...(await spooledEntries())])).not.toContain(binding);
    expect(verifications).toBe(1); expect(semanticReviews).toBe(1);
    const {asset_id:key}=store.db.query('SELECT asset_id FROM library_source_refs WHERE deliverable_id IS NOT NULL').get() as any;
    const asset=new WorkFeedReader(store.db,principal).get('feed-asset',key);
    expect(asset?.kind==='feed-asset' && asset.value.inspection?.requestHash).toBe(createHash('sha256').update(prompt).digest('hex'));
    expect(asset?.kind==='feed-asset' && asset.value.inspection?.inspectedHash).toBe(payload.files[0].representation.sha256);
    expect(store.db.query('SELECT live_owner_input FROM user_prompts').get()).toEqual({live_owner_input:0});

    for(const headers of [{authorization:''},{authorization:'Bearer wrong'},{'x-forwarded-proto':'https'},{origin:base},
        {referer:base},{'sec-fetch-site':'same-origin'}]) {
      const fresh={...JSON.parse(init.body.toString()),contentSessionId:randomUUID()};
      fresh.inspectionBinding=createHash('sha256').update(fresh.contentSessionId).digest('hex');
      await send(app,init.path,'POST',Buffer.from(JSON.stringify(fresh)),{...init.headers,...headers} as Record<string,string>);
      expect(grants()).toHaveLength(1);
      expect((await send(app,content.path,'PUT',content.body,{...content.headers,...headers} as Record<string,string>)).ok).toBe(false);
    }
    for(const inspectionBinding of [undefined,'0'.repeat(64)]) {
      const registration=Buffer.from(JSON.stringify({...payload,inspectionBinding})).toString('base64url');
      expect((await send(app,content.path,'PUT',content.body,{...content.headers,'x-library-registration':registration})).status).toBe(404);
    }
    receiverToken='rotated';
    const rotatedHeaders={...prepare.headers,authorization:'Bearer '+receiverToken};
    expect(await (await send(app,prepare.path,'POST',prepare.body,rotatedHeaders)).json()).toMatchObject({registered:false,upload:false});
    expect((await send(app,content.path,'PUT',content.body,{...content.headers,authorization:'Bearer '+receiverToken})).status).toBe(404);
    receiverToken=token;
    expect((await send(app,content.path,'PUT',content.body,content.headers)).status).toBe(204);
    const entry=await receiverMetadata();
    await ingestHookSpoolEntry(entry,()=>{}); await ingestHookSpoolEntry(entry,()=>{});
    expect(verifications).toBe(1); expect(semanticReviews).toBe(1);
    await submit('private','<private>hidden</private>');
    const before=calls.filter(c=>c.path.startsWith('/api/library-media/')).length;
    await write('private');
    expect(calls.filter(c=>c.path.startsWith('/api/library-media/'))).toHaveLength(before);
    process.env.CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED='false';reload();
    await submit('disabled','Deliver "disabled.txt" in My Work.');
    const disabled=calls.filter(c=>c.path===init.path).at(-1)!;
    expect(disabled.headers.authorization).toBeUndefined();
    expect(JSON.parse(disabled.body.toString()).inspectionBinding).toBeUndefined();
    expect(grants()).toHaveLength(1);
    const sent=calls.length;
    expect(()=>worker.workerHttpRequest(init.path,{method:'POST',expectedBaseUrl:'https://another.example.test',
      headers:{Authorization:'Bearer '+token},body:'{}'})).toThrow('destination changed');
    process.env.CLAUDE_MEM_WORKER_URL='https://worker.example.test/workspace/two';
    expect(()=>worker.workerHttpRequest(init.path,{method:'POST',expectedBaseUrl:base,
      headers:{Authorization:'Bearer '+token},body:'{}'})).toThrow('destination changed');
    process.env.CLAUDE_MEM_WORKER_URL=base;
    process.env.CLAUDE_MEM_WORKER_INGEST_TOKEN='rotated';
    expect(()=>worker.workerHttpRequest(init.path,{method:'POST',expectedBaseUrl:base,
      headers:{Authorization:'Bearer '+token},body:'{}'})).toThrow('credential changed');
    expect(calls).toHaveLength(sent);

    // Legacy HTTP still records the ordinary session on a trusted LAN.
    process.env.CLAUDE_MEM_WORKER_URL='';
    process.env.CLAUDE_MEM_WORKER_HOST='worker.example.test';
    process.env.CLAUDE_MEM_WORKER_INGEST_TOKEN=token;
    process.env.CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED='true';reload();
    activeBase=worker.getWorkerBaseUrl();
    expect(activeBase).toStartWith('http://worker.example.test:');
    await submit('legacy-lan','Deliver "legacy.txt" in My Work.');
    const legacy=calls.filter(c=>c.path===init.path).at(-1)!;
    expect(JSON.parse(legacy.body.toString()).prompt).toContain('legacy.txt');
    expect(JSON.parse(legacy.body.toString()).inspectionBinding).toBeUndefined();
    expect(legacy.headers.authorization).toBeUndefined();
    expect(grants()).toHaveLength(1);
  } finally {
    dispatch.mockRestore();uploader.mockRestore();incoming.mockRestore();setSessionInitDependenciesForTesting();
    for(const row of store.db.query('SELECT id FROM sdk_sessions').all() as {id:number}[]) sessionManager.removeSessionImmediate(row.id);
    store.close();process.chdir(oldCwd);spool.restore();
    for(const key of Object.keys(settings)) if(old[key]===undefined) delete process.env[key]; else process.env[key]=old[key];
    reload();
  }
});
