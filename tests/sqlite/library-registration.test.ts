import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express, { type RequestHandler } from 'express';
import { IncomingMessage,ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { LibraryMediaRoutes } from '../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { ReviewStackRoutes } from '../../src/services/worker/http/routes/ReviewStackRoutes.js';
import { WorkFeedRoutes } from '../../src/services/worker/http/routes/WorkFeedRoutes.js';
import { createHash } from 'node:crypto';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { libraryOutputIdentity } from '../../src/shared/library-output-identity.js';
import { REQUEST_BINDING_REASONS } from '../../src/shared/delivery-inspection.js';
import { remoteLibraryOutputs, type LibraryOutputsPayload } from '../../src/shared/library-outputs.js';
import { LiveFeedOrigin } from '../../src/services/work-view/live-feed-origin.js';
import { listFeedRecords } from '../../src/services/work-view/feed-index.js';
import { WorkFeedReader } from '../../src/services/work-view/feed-reader.js';
import { registerLibraryOutputs, attachLibraryRepresentation, libraryUploadTarget, withdrawLibraryPrompt,
  type LibraryPolicy } from '../../src/services/work-view/library-registration.js';

import { buildContentOperation } from '../../src/services/sync/CanonicalContent.js';
import { decodeChanges } from '../../src/services/sync/SyncClient.js';
import { SyncApply } from '../../src/services/sync/SyncApply.js';

const hash = (b:Buffer|string) => createHash('sha256').update(b).digest('hex');
const bytes = readFileSync(new URL('../media/fixtures/library/report.pdf',import.meta.url));
const representation = {mimeType:'application/pdf',extension:'pdf',recipe:'library-qpdf-v1',sha256:hash(bytes),bytes:bytes.length};
const payload:LibraryOutputsPayload = {originDeviceId:'producer',platformSource:'claude',contentSessionId:'work',
  files:[{name:'Report',assetType:'pdf',signal:'write',declared:false,sourceEventId:'event',outputSlot:'slot',version:'one',
    availability:'origin-only',contentHash:hash('original'),occurredAtEpoch:22,representation}]};
const policy:LibraryPolicy = {principal:{deviceId:'worker',readerId:'reader'},capture:true,media:true,share:true};
const idFor=(input:LibraryOutputsPayload)=>libraryOutputIdentity(input,input.files[0],'worker').id;
describe('Producer registrations', () => {
  let store:SessionStore, session:number, prompt:number;
  beforeEach(() => {
    store=new SessionStore(':memory:');
    store.setLocalSyncDeviceId('worker');
    session=store.createSDKSession('work','project','prompt');
    prompt=store.saveUserPrompt('work',1,'Produce a report.',session,undefined,undefined,10);
  });
  afterEach(()=>store.close());
  const read=(input:LibraryOutputsPayload)=>new WorkFeedReader(store.db,policy.principal).get('feed-asset',idFor(input));
  it('keeps completed Library grant checks across SyncHub resets and device identity changes', () => {
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(1);
    // An older worker recorded grant checks for its current and former identities beside the pull cursor.
    store.db.exec(`DROP TABLE library_prompt_grant_checks;
      INSERT INTO sync_state(k,v) VALUES ('library_prompt_grants_checked:worker','1'),
        ('library_prompt_grants_checked:former','1'),('epoch','old-hub'),('cursor','42');`);
    new SessionStore(store.db);
    const checked = () => store.db.query('SELECT device_id FROM library_prompt_grant_checks ORDER BY device_id').all();
    expect(checked()).toEqual([{device_id:'former'},{device_id:'worker'}]);
    expect(store.db.query('SELECT k,v FROM sync_state ORDER BY k').all()).toEqual([
      {k:'cursor',v:'42'},{k:'epoch',v:'old-hub'},
    ]);

    store.db.run('DELETE FROM schema_versions WHERE version=47');
    new SessionStore(store.db);
    expect(store.db.query('SELECT k FROM sync_state').all()).toEqual([]);
    expect(checked()).toEqual([{device_id:'former'},{device_id:'worker'}]);
    expect(read(payload)).not.toBeNull();
    store.setLocalSyncDeviceId('replacement');
    expect(checked()).toEqual([{device_id:'former'},{device_id:'replacement'},{device_id:'worker'}]);
  });
  it('leaves human attribution unset for a time-window match, unknown submitter, or different signed-in owner', () => {
    const account = policy.principal.readerId;
    store.saveNativeUserPrompt('work',session,'live-claude:verified','Prepare the notes.','Prepare the notes.',
      {createdAtEpoch:15,liveOwnerInput:true,liveOwnerId:account});
    const scopes = (input:LibraryOutputsPayload, current=policy) => {
      expect(registerLibraryOutputs(store,input,{...current,share:false}).registered).toBe(1);
      return new WorkFeedReader(store.db,current.principal).get('feed-asset',idFor(input))?.value.scopes;
    };
    expect(scopes(payload)).toMatchObject({personIds:[],focusIds:[]});
    const bound = {...payload,requestNativeId:'live-claude:verified',files:[{...payload.files[0],sourceEventId:'bound'}]};
    expect(scopes(bound)?.personIds).toEqual([account]);
    expect(scopes(bound,{...policy,principal:{...policy.principal,readerId:'another-owner'}})?.personIds).toEqual([]);
    store.saveNativeUserPrompt('work',session,'live-claude:unknown','Another request.','Another request.',{createdAtEpoch:20});
    const unknown = {...payload,requestNativeId:'live-claude:unknown',files:[{...payload.files[0],sourceEventId:'unknown'}]};
    expect(scopes(unknown)?.personIds).toEqual([]);
  });
  it('keeps an unmentioned file without a focus when its placement evidence is excluded', () => {
    const conversation = JSON.stringify(['conversation','claude','work']);
    store.appendWorkStateEntry({project:'project',listName:'my-focus',fields:{
      task:'Focus area: audit',focus_area_id:'audit',name:'Audit',status:'kept',decided_by:'owner',
    }});
    store.appendWorkStateEntry({project:'restricted',listName:'my-focus',fields:{
      task:'Placement: '+conversation,anchor_conversation_key:conversation,focus_area_id:'audit',placed_by:'owner',
    }});
    const restricted = {...policy,principal:{...policy.principal,excludedProjects:'restricted'}};
    expect(registerLibraryOutputs(store,payload,restricted).registered).toBe(1);
    expect(read(payload)?.value).toMatchObject({
      scopes:{personIds:[],focusIds:[]},provenance:[{kind:'prompt',device:'worker',row:String(prompt)}],
    });
  });
  it('requires the exact public request boundary across delayed delivery and same-millisecond collisions', () => {
    const bound = {...payload, requestStartedAtEpoch:10};
    expect(registerLibraryOutputs(store,bound,policy).registered).toBe(1);
    expect(read(bound)?.value.provenance[0]).toMatchObject({kind:'prompt',row:String(prompt)});
    store.saveUserPrompt('work',2,'Another public request.',session,undefined,undefined,20);
    expect(read(bound)).toBeNull();
    expect(registerLibraryOutputs(store,bound,policy).registered).toBe(0);
    expect(libraryUploadTarget(store,bound,policy)).toBeNull();
    const next = {...payload,requestStartedAtEpoch:20,files:[{...payload.files[0],sourceEventId:'next'}]};
    expect(registerLibraryOutputs(store,next,policy).registered).toBe(1);
    store.savePrivatePromptTurn('work',session,20);
    store.saveUserPrompt('work',4,'Public prompt at the same time.',session,undefined,undefined,20);
    expect(registerLibraryOutputs(store,next,policy).registered).toBe(0);
    expect(libraryUploadTarget(store,next,policy)).toBeNull();
  });
  it.each(['private','public','pre-upgrade private'])('withdraws a shared asset from another device when a late %s turn splits its request', boundary => {
    const replica = new SessionStore(':memory:');
    replica.setLocalSyncDeviceId('replica');
    try {
      const apply = new SyncApply(replica.db,{deviceId:'replica'});
      const promptOp = buildContentOperation({kind:'prompt',originDeviceId:'worker',originLocalId:String(prompt),entityRev:'1',
        payload:{project:'project',platform_source:'claude',content_session_id:'work',memory_session_id:null,
          prompt_number:'1',prompt_text:'Produce a report.',created_at:new Date(10).toISOString(),created_at_epoch:'10'}});
      apply.applyOps(decodeChanges([{...promptOp,seq:'1'}]));
      const replicateHeads = () => {
        const rows = store.db.query<{id:number; project:string; list_name:string; fields:string; created_at:string;
          created_at_epoch:number; sync_rev:string},[]>('SELECT * FROM work_state_entries ORDER BY id').all();
        const cursor = Number(apply.getCursor());
        return apply.applyOps(decodeChanges(rows.map((row,i) => ({seq:String(cursor+i+1),
          ...buildContentOperation({kind:'work_state',originDeviceId:'worker',originLocalId:String(row.id),entityRev:row.sync_rev,
            payload:{project:row.project,list_name:row.list_name,fields:JSON.parse(row.fields),
              created_at:row.created_at,created_at_epoch:String(row.created_at_epoch)}})}))));
      };
      const key = idFor(payload);
      const shared = () => new WorkFeedReader(replica.db,{deviceId:'replica',readerId:'reader'}).get('feed-asset',key);
      expect(registerLibraryOutputs(store,{...payload,requestStartedAtEpoch:10},policy).registered).toBe(1);
      replicateHeads();
      expect(shared()?.value.provenance).toEqual([{kind:'prompt',device:'worker',row:String(prompt)}]);
      expect(shared()?.value.requestBindingReason).toBe(REQUEST_BINDING_REASONS.missing);
      if (boundary === 'private') {
        store.savePrivatePromptTurn('work',session,20);
      } else if (boundary === 'pre-upgrade private') {
        // The old writer recorded only the private anchor. Reopening upgrades the same saved database.
        store.db.query('INSERT INTO private_prompt_turns (session_db_id,prompt_number,created_at_epoch) VALUES (?,2,20)').run(session);
        store.db.query("DELETE FROM library_prompt_grant_checks WHERE device_id='worker'").run();
        new SessionStore(store.db);
      } else {
        const remoteSession = replica.findSessionDbIdByContentSessionId('work','claude')!;
        replica.saveUserPrompt('work',2,'Next turn',remoteSession,undefined,undefined,20);
        // A prompt may sync to the replica first. Its own read must already deny the stale head.
        expect(shared()).toBeNull();
        store.importUserPrompt({content_session_id:'work',session_db_id:session,prompt_number:2,prompt_text:'Next turn',
          created_at:new Date(20).toISOString(),created_at_epoch:20});
      }
      expect(read(payload)).toBeNull();
      replicateHeads();
      expect(replica.db.query("SELECT deleted FROM work_feed_heads WHERE kind='feed-asset' AND key=?").get(key))
        .toEqual({deleted:1});
      expect(shared()).toBeNull();
      expect(replica.db.query('SELECT COUNT(*) AS n FROM private_prompt_turns').get()).toEqual({n:0});
    } finally { replica.close(); }
  });
  it('keeps the genuine source and detailed reason for every failed version with the writer disabled', () => {
    const files=Array.from({length:61},(_,i)=>({...payload.files[0],representation:undefined,contentHash:undefined,
      sourcePath:'/origin/private/'+i,outputSlot:String(i),availability:'failed' as const,failureCode:'decoder_unavailable' as const}));
    for (const chunk of [files.slice(0,50),files.slice(50)]) for(let i=0;i<2;i++)
      expect(registerLibraryOutputs(store,{...payload,files:chunk},{...policy,share:false}).registered).toBe(chunk.length);
    expect(store.db.query('SELECT count(*) AS n FROM deliverables').get()).toEqual({n:61});
    expect(store.db.query('SELECT count(*) AS n FROM work_state_entries').get()).toEqual({n:0});
    const result=read({...payload,files:[files[60]]});
    expect(result?.value).toMatchObject({producerId:'producer',captureSignal:'write',availability:'failed',
      failureReason:'The required converter is unavailable.',provenance:[{kind:'prompt',device:'worker',row:String(prompt)}]});
    expect(JSON.stringify(result)).not.toContain('/origin');
  });
  it('admits only a verified derivative and shares metadata independently of representation bytes', () => {
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(1);
    expect(libraryUploadTarget(store,payload,{...policy,media:false})).toBeNull();
    expect(attachLibraryRepresentation(store,payload,Buffer.from('original'),policy)).toBeNull();
    expect(attachLibraryRepresentation(store,payload,bytes,policy)?.inserted).toBe(true);
    expect(attachLibraryRepresentation(store,payload,bytes,policy)?.inserted).toBe(false);
    const conflict = {...payload,files:[{...payload.files[0],representation:{...representation,sha256:hash(Buffer.from('another rendition'))}}]};
    expect(registerLibraryOutputs(store,conflict,policy).registered).toBe(0);
    expect(libraryUploadTarget(store,conflict,policy)).toBeNull();
    expect(attachLibraryRepresentation(store,conflict,bytes,policy)).toBeNull();
    expect(read(payload)?.value).toMatchObject({representation:{id:hash(bytes),recipe:representation.recipe},availability:'origin-only'});
    const synced=JSON.stringify(store.db.query('SELECT fields FROM work_state_entries').all());
    expect(synced).not.toContain('%PDF');
    expect(synced).not.toContain(bytes.toString('base64'));
    expect(remoteLibraryOutputs.safeParse({...payload,files:[{...payload.files[0],sourcePath:'/private'}]}).success).toBe(false);
    expect(remoteLibraryOutputs.safeParse({...payload,files:[{...payload.files[0],contentHash:hash(bytes)}]}).success).toBe(false);
  });
  it('requires proof of possession for each reuse and deletes only the last referenced blob', () => {
    const other={...payload,files:[{...payload.files[0],sourceEventId:'another-write'}]};
    for (const p of [payload,other]) {
      registerLibraryOutputs(store,p,policy);
      expect((read(p)?.value as {representation?:unknown}).representation).toBeUndefined();
      expect(attachLibraryRepresentation(store,p,bytes,policy)?.inserted).toBe(true);
    }
    expect(store.db.query('SELECT count(*) AS n FROM library_representations').get()).toEqual({n:1});
    store.db.query('DELETE FROM deliverables WHERE id=(SELECT min(id) FROM deliverables)').run();
    expect(read(other)?.value).toMatchObject({representation:{id:hash(bytes)}});
    withdrawLibraryPrompt(store,String(prompt));
    store.db.query('DELETE FROM user_prompts WHERE id=?').run(prompt);
    expect(store.db.query('SELECT count(*) AS n FROM library_representations').get()).toEqual({n:0});
    expect(read(other)).toBeNull();
  });
  it.each([false,true])('erased prompt boundaries refuse old receipts after a later public prompt when sharing is %s', share => {
    const current={...policy,share};
    const erased=store.saveUserPrompt('work',2,'Erase this turn',session,undefined,undefined,18);
    registerLibraryOutputs(store,payload,current);
    expect(attachLibraryRepresentation(store,payload,bytes,current)?.inserted).toBe(true);
    if (share) withdrawLibraryPrompt(store,String(erased));
    store.db.query('DELETE FROM user_prompts WHERE id=?').run(erased);
    store.saveUserPrompt('work',3,'A later public request',session,undefined,undefined,30);
    const late=(time:number,event:string)=>({...payload,files:[{...payload.files[0],occurredAtEpoch:time,sourceEventId:event}]});
    for (const p of [payload,late(23,'not-yet-received'),late(31,payload.files[0].sourceEventId)]) {
      expect(registerLibraryOutputs(store,p,current).registered).toBe(0);
      expect(libraryUploadTarget(store,p,current)).toBeNull();
      expect(attachLibraryRepresentation(store,p,bytes,current)).toBeNull();
    }
    expect(registerLibraryOutputs(store,late(31,'new-event'),current).registered).toBe(1);
    expect(store.getUserPrompt('work',1,session)).toBe('Produce a report.');
  });
  it('retains the event image in the Library after its observation is deleted, until prompt erasure', () => {
    const db=store.db;
    const attachment='284f21cb-40dd-4385-a6d8-4d810aaad96f';
    store.updateMemorySessionId(session,'memory');
    db.query(`INSERT INTO media_attachments(id,replay_key,provenance,recipe,state,created_at)
      VALUES(?,?,'{}','screenshot-v1','ready',20)`).run(attachment,attachment);
    db.query(`INSERT INTO media_events(event_key,session_db_id,platform,event_identity,created_at,library_prompt_id)
      VALUES('made-image',?,'claude','{}',20,?)`).run(session,prompt);
    db.query("INSERT INTO media_event_refs VALUES('made-image',?,'image1')").run(attachment);
    const reader=()=>new WorkFeedReader(db,policy.principal);
    const assets=()=>listFeedRecords(db,reader().options('feed-asset')).items;
    const [initial]=assets();
    expect(initial.value).toMatchObject({provenance:[{kind:'prompt',row:String(prompt)}],representation:{id:attachment}});
    const obs=db.query(`INSERT INTO observations(memory_session_id,project,type,title,created_at,created_at_epoch,prompt_number)
      VALUES('memory','project','discovery','Generated an image','now',25,1)`).run().lastInsertRowid;
    db.query("INSERT INTO observation_media_links VALUES(?,?,'made-image','image1','inspected')").run(obs,attachment);
    expect(assets()[0].key).toBe(initial.key);
    db.query('DELETE FROM observations WHERE id=?').run(obs);
    expect(reader().get('feed-asset',initial.key)?.value).toMatchObject({representation:{id:attachment}});
    expect(db.query('SELECT 1 FROM media_cleanup_jobs WHERE attachment_id=?').get(attachment)).toBeNull();
    db.query('DELETE FROM user_prompts WHERE id=?').run(prompt);
    expect(reader().get('feed-asset',initial.key)).toBeNull();
    expect(db.query('SELECT 1 FROM media_cleanup_jobs WHERE attachment_id=?').get(attachment)).toBeTruthy();
  });
  it('keeps saved identities across a signer change and writes at most one ready update for a turn', () => {
    const origin=new LiveFeedOrigin(store.db,()=>policy.principal,()=>{});
    for (const sourceEventId of ['one','two','three']) {
      const p={...payload,files:[{...payload.files[0],sourceEventId,name:'File '+sourceEventId}]};
      registerLibraryOutputs(store,p,policy);
      const result=attachLibraryRepresentation(store,p,bytes,policy)!;
      origin.verifiedLibraryOutput(result.id);
    }
    expect(store.db.query("SELECT count(*) AS n FROM work_feed_heads WHERE kind='feed-entry'").get()).toEqual({n:1});
    registerLibraryOutputs(store,payload,{...policy,share:false});
    const newPrincipal={...policy.principal,deviceId:'new-worker'};
    store.setLocalSyncDeviceId('new-worker');
    const current={...policy,principal:newPrincipal,share:false};
    registerLibraryOutputs(store,payload,current);
    expect(attachLibraryRepresentation(store,payload,bytes,current)).toBeTruthy();
    expect(new WorkFeedReader(store.db,newPrincipal).get('feed-asset',idFor(payload))?.value)
      .toMatchObject({producerId:'producer',originDeviceId:'worker',representation:{id:hash(bytes)}});
  });
  it('negotiates a bounded byte transfer, then serves the derivative only through the current asset grant', async () => {
    const app=express(), livePolicy={...policy,share:false};
    new LibraryMediaRoutes(()=>store,()=>livePolicy,()=>'ingest',()=>{}).setupRoutes(app);
    const pass:RequestHandler=(_req,_res,next)=>next();
    new WorkFeedRoutes({db:store.db,principal:()=>livePolicy.principal,notifySeen:()=>{},sharedWritesEnabled:()=>false})
      .setupRoutes(app,pass,pass,pass);
    app.use('/api/work-view/review-stack',express.json());
    new ReviewStackRoutes(store.db,'worker',()=>{},undefined,()=>livePolicy.principal).setupRoutes(app);
    const request = (path:string,method='GET', data?:Buffer, headers:Record<string,string>={}) =>
      new Promise<{status:number;body:Buffer;headers:ReturnType<ServerResponse['getHeaders']>}>((resolve,reject)=>{
        const socket=new Socket();
        Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
        const req=new IncomingMessage(socket);
        req.method=method; req.url=path;
        req.headers={host:'127.0.0.1:37777',...(data? {'content-length':String(data.length)}:{}),...headers};
        // The HTTP body is streamed through the production PUT handler.
        if(data) req.push(data);
        req.push(null);
        const res=new ServerResponse(req);
        res.end=((chunk?:string|Buffer)=>{
          resolve({status:res.statusCode,body:Buffer.from(chunk ?? ''),headers:res.getHeaders()});
          res.emit('finish'); return res;
        }) as typeof res.end;
        (app as any).handle(req,res,(err:unknown)=>reject(err ?? Error('Missing route')));
      });
    const prepare=(extra:Record<string,string>={})=>request('/api/library-media/prepare','POST',
      Buffer.from(JSON.stringify({payload})),{'content-type':'application/json',...extra});
    const upload=()=>request('/api/library-media/content/'+representation.sha256,'PUT',bytes,
      {'content-type':'application/octet-stream','x-library-registration':Buffer.from(JSON.stringify(payload)).toString('base64url')});
    expect((await prepare({origin:'https://foreign.example'})).status).toBe(403);
    expect((await prepare({'x-forwarded-for':'127.0.0.1'})).status).toBe(401);
    expect(JSON.parse((await prepare({'x-forwarded-for':'127.0.0.1',authorization:'Bearer ingest'})).body.toString())).toMatchObject({upload:true});
    livePolicy.media=false;
    expect((await upload()).status).toBe(404);
    livePolicy.media=true;
    expect((await upload()).status).toBe(204);
    expect(JSON.parse((await prepare()).body.toString())).toMatchObject({upload:false,available:true});
    const detailPath='/api/work-view/feed/assets/'+idFor(payload);
    const detail=JSON.parse((await request(detailPath)).body.toString());
    expect(detail.record.value).toMatchObject({version:libraryOutputIdentity(payload,payload.files[0],'worker').version,
      requestBindingReason:REQUEST_BINDING_REASONS.missing});
    expect(detail.record.value.inspection).toBeUndefined();
    expect(detail.reviewCardId).toBeUndefined();
    expect(detail.reviewer).toBeUndefined();
    const response=await request(detail.contentHref);
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.headers['content-security-policy']).toContain('sandbox');
    expect(response.body).toEqual(bytes);
    const reviewPath='/api/work-view/review-stack';
    const deck=async()=>JSON.parse((await request(reviewPath)).body.toString());
    const review=(await deck()).cards[0];
    expect(review).toMatchObject({title:'Report',localSource:detail.contentHref});
    const seen=await request(reviewPath+'/action','POST',Buffer.from(JSON.stringify({action:'seen',cardId:review.id,expectedReviewId:null})),
      {'content-type':'application/json','idempotency-key':'a0c2d9dc-2103-4607-b6bc-b0c341c48023'});
    expect(seen.status).toBe(200);
    expect((await deck()).reviews).toMatchObject([{cardId:review.id,action:'seen'}]);
    expect((await request(review.localSource+'&token=local-test')).body).toEqual(bytes);
    livePolicy.principal={...policy.principal,excludedProjects:'project'};
    expect((await request(detail.contentHref)).status).toBe(404);
    expect((await request(detailPath)).status).toBe(404);
    expect(await deck()).toMatchObject({cards:[],reviews:[]});
  });
  it('rechecks exclusions, erased and private turns before admitting metadata or bytes', () => {
    const hidden={...policy,principal:{...policy.principal,excludedProjects:'project'}};
    expect(registerLibraryOutputs(store,payload,hidden).registered).toBe(0);
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(1);
    expect(attachLibraryRepresentation(store,payload,bytes,hidden)).toBeNull();
    store.db.query('INSERT INTO private_prompt_turns VALUES(?,?,?)').run(session,2,21);
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(0);
    expect(libraryUploadTarget(store,payload,policy)).toBeNull();
    expect(read(payload)).toBeNull();
  });
});
