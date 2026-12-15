import { expect, it } from 'bun:test';
import { REQUEST_BINDING_REASONS } from '../../src/shared/delivery-inspection.js';
import type { LibraryOutputsPayload } from '../../src/shared/library-outputs.js';
import { convertLibraryOutput } from '../../src/services/media/library-converter.js';
import { libraryOutputIdentity } from '../../src/shared/library-output-identity.js';
import { createHash, randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { LibraryMediaRoutes } from '../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { setIngestContext } from '../../src/services/worker/http/shared.js';
import { verifyLiveDelivery } from '../../src/services/work-view/verify-delivery.js';
import { WorkFeedReader } from '../../src/services/work-view/feed-reader.js';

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

it.each([
  ['producer-alpha', 'turn-42'],
  ['studio-agent-42', 'hook-turn:' + 'a'.repeat(64)],
  ['arbitrary-runner', undefined],
] as const)(
  'accepts observations and checks bound and unbound Library outputs from %s', async (platformSource, nativePromptId) => {
    const token = 'test-ingest-' + randomUUID();
    const settings = {
      CLAUDE_MEM_WORKER_INGEST_TOKEN:token, CLAUDE_MEM_OBSERVER_ENABLED:'true',
      CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true', CLAUDE_MEM_DELIVERABLES_ENABLED:'true',
    };
    const previous = {...process.env};
    Object.assign(process.env, settings);
    const principal = {deviceId:'worker', readerId:'owner'};
    const policy = {principal, capture:true, media:true, share:true};
    const store = new SessionStore(':memory:');
    store.setLocalSyncDeviceId(principal.deviceId);
    const db = {getSessionStore:()=>store, getSessionById:(id:number)=>store.getSessionById(id), getCloudSync:()=>null};
    const manager = new SessionManager(db as any);
    const broadcaster = {broadcastNewPrompt(){}, broadcastSessionStarted(){}, broadcastObservationQueued(){}};
    setIngestContext({sessionManager:manager, dbManager:db as any, eventBroadcaster:broadcaster as any});
    const sessions = new SessionRoutes(manager,db as any,{} as any,{} as any,{} as any,broadcaster as any,{} as any,{} as any);
    sessions.ensureGeneratorRunning = async()=>{};
    const app = express();
    app.use('/api/sessions',express.json());
    sessions.setupRoutes(app);
    new LibraryMediaRoutes(()=>store,()=>policy,()=>token,()=>{},async(id,bytes)=>{
      await verifyLiveDelivery(store.db,()=>principal,id,bytes);
    }).setupRoutes(app);
    const headers = {authorization:'Bearer '+token,'content-type':'application/json'};
    const post = (path:string, data:unknown) => send(app,path,'POST',Buffer.from(JSON.stringify(data)),headers);
    const at = Date.now(), contentSessionId = 'shared-session';
    const prompt = 'Deliver "budget.csv" in My Work.\nInclude the exact text "Ops,25".';
    const binding = createHash('sha256').update(randomUUID()).digest('hex');
    try {
      const init = await post('/api/sessions/init',{contentSessionId, platformSource, project:'project', prompt, nativePromptId,
        bindLibraryRequest:true, inspectionRequest:true, inspectionBinding:binding, eventOccurredAtEpochMs:at});
      expect(await init.json()).toMatchObject({requestStartedAtEpoch:at});
      const observation = await post('/api/sessions/observations',{contentSessionId, platformSource, tool_name:'GenerateReport',
        tool_use_id:'call',tool_input:{},tool_response:'ready',eventOccurredAtEpochMs:at+1});
      expect(await observation.json()).toEqual({status:'queued'});
      expect(store.db.query('SELECT platform_source FROM tool_uses WHERE tool_use_id=?').get('call')).toEqual({platform_source:platformSource});

      const converted = await convertLibraryOutput(Buffer.from('Department,Budget\nOps,25\n'),'budget.csv');
      for (const [event, proof] of [['absent',undefined],['unverifiable','0'.repeat(64)],['bound',binding]] as const) {
        const payload: LibraryOutputsPayload = {platformSource, contentSessionId, originDeviceId:'producer',
          requestStartedAtEpoch:at, inspectionBinding:proof, files:[{name:'budget.csv',assetType:'spreadsheet',
            declared:false,signal:'attachment',sourceEventId:event,outputSlot:'out',version:converted.sourceSha256,
            contentHash:converted.sourceSha256,occurredAtEpoch:at+(event === 'bound' ? 3 : 2),availability:'origin-only',
            representation:{sha256:converted.sha256,bytes:converted.bytes.length,extension:converted.extension,
              recipe:converted.recipe,mimeType:converted.mimeType}}]};
        expect(await (await post('/api/library-media/prepare',{payload})).json()).toMatchObject({registered:true,upload:true});
        const put = await send(app,'/api/library-media/content/'+converted.sha256,'PUT',converted.bytes,
          {...headers,'content-type':'application/octet-stream','x-library-registration':Buffer.from(JSON.stringify(payload)).toString('base64url')});
        expect(put.status).toBe(204);
        const id = libraryOutputIdentity(payload,payload.files[0],principal.deviceId).id;
        const asset = new WorkFeedReader(store.db,principal).get('feed-asset',id);
        if (asset?.kind !== 'feed-asset') throw Error('Missing registered asset');
        if (event === 'bound') {
          expect(store.db.query("SELECT count(*) AS n FROM work_feed_heads WHERE kind='feed-entry'").get()).toEqual({n:1});
          expect(asset.value.inspection).toMatchObject({requestHash:createHash('sha256').update(prompt).digest('hex'),
            inspectedHash:converted.sha256,deliveredToLibrary:true});
          for (const invalid of [undefined, '0'.repeat(64)]) {
            const retry = {...payload,inspectionBinding:invalid};
            expect(await (await post('/api/library-media/prepare',{payload:retry})).json()).toMatchObject({registered:false});
            const replay = await send(app,'/api/library-media/content/'+converted.sha256,'PUT',converted.bytes,
              {...headers,'content-type':'application/octet-stream','x-library-registration':Buffer.from(JSON.stringify(retry)).toString('base64url')});
            expect(replay.status).toBe(404);
          }
        } else {
          expect(asset.value.requestBindingReason).toBe(REQUEST_BINDING_REASONS.missing);
          expect(asset.value.inspection).toBeUndefined();
          expect(store.db.query("SELECT count(*) AS n FROM work_feed_heads WHERE kind='feed-entry'").get()).toEqual({n:0});
        }
      }
    } finally {
      for (const row of store.db.query<{id:number},[] >('SELECT id FROM sdk_sessions').all()) manager.removeSessionImmediate(row.id);
      setIngestContext(null as any);
      store.close();
      for (const key of Object.keys(settings)) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });
