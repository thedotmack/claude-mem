import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { writeLibraryZip } from '../../../src/services/media/library-archive.js';
import { verifyLiveDelivery } from '../../../src/services/work-view/verify-delivery.js';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { PostgresLibraryOutputs } from '../../../src/storage/postgres/library-outputs.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import type { LibraryOutputsPayload, LibraryOutput } from '../../../src/shared/library-outputs.js';
import { LibraryMediaRoutes } from '../../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { ReviewStackRoutes } from '../../../src/services/worker/http/routes/ReviewStackRoutes.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { LiveFeedOrigin } from '../../../src/services/work-view/live-feed-origin.js';
import { libraryOutputIdentity } from '../../../src/shared/library-output-identity.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { PaidSendBudget } from '../../../src/services/worker/paid-send-budget.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { attachLibraryRepresentation, registerLibraryOutputs } from '../../../src/services/work-view/library-registration.js';
import { inspectCriteria, requestedFiles } from '../../../src/services/work-view/delivery-criteria.js';
import { extractTranscriptFileActivityFromJsonl } from '../../../src/shared/deliverables-transcript.js';

const ask='Deliver a PDF in My Work.\n- Include a section titled "Survey coverage".\n- Include the exact text "The median change was 17 cubic metres."';
const digest=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const fixture=(name:string)=>readFileSync(new URL('../../fixtures/delivery-inspection/'+name+'.pdf',import.meta.url));
const principal={readerId:'owner',deviceId:'source'};
const policy={principal,share:true,capture:true,media:true};
const toPayload=(data:Buffer,at:number,extra:Partial<LibraryOutput>={}):LibraryOutputsPayload=>({
  originDeviceId:'producer',contentSessionId:'turn',requestNativeId:'live-claude:original',platformSource:'claude',
  files:[{name:'Report.pdf',assetType:'pdf',outputSlot:'report',version:digest('original'+digest(data)),sourceEventId:'answer-'+at,
    contentHash:digest('original'+digest(data)),occurredAtEpoch:at,signal:'attachment',declared:false,availability:'origin-only',
    representation:{mimeType:'application/pdf',extension:'pdf',recipe:'library-qpdf-v1',bytes:data.length,sha256:digest(data)},...extra}],
});
function client(app:express.Application) {
  return (url:string,method='GET',body?:Buffer,headers:Record<string,string>={})=>
    new Promise<{status:number;json:()=>any}>((resolve,reject)=>{
      const socket=new Socket();
      Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
      const req=new IncomingMessage(socket);
      req.method=method;req.url=url;req.headers={host:'127.0.0.1:37777',...(body && {'content-length':String(body.length)}),...headers};
      if (body) req.push(body);
      req.push(null);
      const res=new ServerResponse(req);
      res.end=((chunk?:string|Buffer)=>{
        resolve({status:res.statusCode,json:()=>JSON.parse(chunk?.toString() || 'null')});
        res.emit('finish');return res;
      }) as typeof res.end;
      (app as any).handle(req,res,(err:unknown)=>reject(err ?? Error('Missing route')));
    });
}

describe('A completed deliverable inspected against its exact owner turn',()=>{
  let store:SessionStore, session:number, prompt:number, send:ReturnType<typeof client>,origin:LiveFeedOrigin;
  const reader=()=>new WorkFeedReader(store.db,principal);
  const feed=()=>listFeedRecords(store.db,reader().options('feed-entry')).items.map(r=>r.value);
  const cards=async()=>(await send('/api/work-view/review-stack')).json();
  const submit=(text=ask)=>{
    prompt=store.saveNativeUserPrompt('turn',session,'live-claude:original',text,text,{createdAtEpoch:10,liveOwnerInput:true}).id;
  };
  const prepare=(p:LibraryOutputsPayload)=>send('/api/library-media/prepare','POST',Buffer.from(JSON.stringify({payload:p})),{'content-type':'application/json'});
  const put=(p:LibraryOutputsPayload,b:Buffer)=>send('/api/library-media/content/'+digest(b),'PUT',b,{
    'content-type':'application/octet-stream','x-library-registration':Buffer.from(JSON.stringify(p)).toString('base64url')});
  const upload=async(b:Buffer,at:number,extra:Partial<LibraryOutput>={})=>{
    const p=toPayload(b,at,extra);
    expect((await prepare(p)).json()).toMatchObject({upload:true});
    const pending=reader().get('feed-asset',libraryOutputIdentity(p,p.files[0],principal.deviceId).id);
    expect(pending?.value).not.toHaveProperty('requestBindingReason');
    expect((await put(p,b)).status).toBe(204);
    const key=libraryOutputIdentity(p,p.files[0],principal.deviceId).id;
    const asset=reader().get('feed-asset',key);
    if (asset?.kind!=='feed-asset') throw Error('Missing asset');
    return {key,p,fact:asset.value.inspection};
  };
  beforeEach(()=>{
    store=new SessionStore(':memory:');store.setLocalSyncDeviceId(principal.deviceId);
    session=store.createSDKSession('turn','project','create report','claude');
    origin=new LiveFeedOrigin(store.db,()=>principal,()=>{});
    const app=express();
    new LibraryMediaRoutes(()=>store,()=>policy,()=>'ingest',()=>{},(id,b)=>origin.completedLibraryOutput(id,b)).setupRoutes(app);
    app.use('/api/work-view/review-stack',express.json());
    new ReviewStackRoutes(store.db,principal.deviceId,()=>{},undefined,()=>principal).setupRoutes(app);
    send=client(app);
  });
  afterEach(()=>store.close());

  it('only finalizes a captured request for its authenticated submitter after an account switch',async()=>{
    store.saveNativeUserPrompt('turn',session,'live-claude:original',ask,ask,
      {createdAtEpoch:10,liveOwnerInput:true,liveOwnerId:principal.readerId});
    const bytes=fixture('research');
    const payload=toPayload(bytes,22);
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(1);
    const captured=attachLibraryRepresentation(store,payload,bytes,policy)!;
    const other=new LiveFeedOrigin(store.db,()=>({...principal,readerId:'other-owner'}),()=>{});
    await other.completedLibraryOutput(captured.id,bytes);
    expect(feed()).toEqual([]);
    const key=libraryOutputIdentity(payload,payload.files[0],principal.deviceId).id;
    expect(reader().get('feed-asset',key)?.value).toMatchObject({scopes:{personIds:[principal.readerId]}});
    expect(reader().get('feed-asset',key)?.value).not.toHaveProperty('inspection');
    await origin.completedLibraryOutput(captured.id,bytes);
    expect(feed()).toHaveLength(1);
    expect(reader().get('feed-asset',key)?.value).toHaveProperty('inspection.deliveredToLibrary',true);
  });

  it.each([
    ['research',['met','met','met'],true],
    ['unrelated',['met','unmet','unmet'],false],
    ['partial',['met','met','unmet'],false],
  ] as const)('checks the contents of %s independently of a completion label',async(name,results,complete)=>{
    submit();
    const bytes=fixture(name);
    const {fact,p}=await upload(bytes,22,{name:'Complete.pdf'});
    expect(fact?.inspectedHash).toBe(digest(bytes));
    expect(fact?.requestHash).toBe(digest(ask));
    expect(fact?.deliveredToLibrary).toBe(true);
    expect(fact?.findings.map(f=>f.result)).toEqual([...results]);
    expect(fact!.findings.every(f=>f.evidence.length>0)).toBe(true);
    expect(feed()).toHaveLength(1);
    expect(JSON.stringify(feed()).includes('All requested files')).toBe(complete);
    const rows=store.db.query('SELECT count(*) FROM work_state_entries').get();
    expect((await prepare(p)).json()).toMatchObject({available:true,upload:false});
    expect((await put(p,bytes)).status).toBe(204);
    expect(store.db.query('SELECT count(*) FROM work_state_entries').get()).toEqual(rows);
    const stack=await cards();
    expect(stack.cards[0].findings).toEqual(fact!.findings);
    expect(stack.reviews).toEqual([]);
  });

  it('requires a human approval for this version and withdraws the old feed assertion on revision',async()=>{
    submit();
    await upload(fixture('research'),21);
    const approved=(await cards()).cards[0];
    const action=Buffer.from(JSON.stringify({cardId:approved.id,action:'approve',expectedReviewId:null}));
    const headers={'content-type':'application/json','idempotency-key':randomUUID()};
    expect((await send('/api/work-view/review-stack/action','POST',action,headers)).status).toBe(403);
    expect((await send('/api/work-view/review-stack/action','POST',action,{...headers,origin:'http://127.0.0.1:37777'})).status).toBe(200);
    expect((await cards()).reviews).toMatchObject([{cardId:approved.id,action:'approve',reviewerId:'owner'}]);
    const revised=await upload(fixture('revision'),23);
    expect(revised.fact?.findings.at(-1)?.result).toBe('unmet');
    const after=await cards();
    expect(after.cards[0].id).not.toBe(approved.id);
    expect(after.reviews).toHaveLength(1);
    expect(feed()).toHaveLength(1);
    expect(JSON.stringify(feed())).not.toContain('All requested files');
    store.db.query("UPDATE user_prompts SET prompt_text='Change the acceptance test',sync_rev='2' WHERE id=?").run(prompt);
    expect(feed()).toEqual([]);
    const current=reader().get('feed-asset',revised.key);
    expect(current?.kind==='feed-asset' && current.value.inspection).toBeUndefined();
    expect((await cards()).reviews).toEqual([]);
  });

  it('keeps a specifically requested human approval open through Seen and restores it on Undo',async()=>{
    submit(ask+'\nAsk me to approve the report.');
    const {key,fact}=await upload(fixture('research'),20);
    const card=(await cards()).cards[0];
    expect(fact?.findings.every(f=>f.result==='met')).toBe(true);
    expect(feed()[0]).toMatchObject({ownerAction:{approvalBy:'owner'},continuation:{kind:'asset',key}});
    const act=async(input:Record<string,unknown>)=>(await send('/api/work-view/review-stack/action','POST',Buffer.from(JSON.stringify(input)),
      {'content-type':'application/json','idempotency-key':randomUUID(),origin:'http://127.0.0.1:37777'})).status;
    expect(await act({action:'seen-group',cardId:card.id,focus:card.focus})).toBe(200);
    expect(feed()[0]).toHaveProperty('ownerAction');
    const seen=(await cards()).reviews[0];
    expect(await act({action:'approve',cardId:card.id,expectedReviewId:seen.id})).toBe(200);
    expect(feed()[0]).not.toHaveProperty('ownerAction');
    const approved=(await cards()).reviews[0];
    expect(await act({action:'undo',cardId:card.id,reviewId:approved.id})).toBe(200);
    expect(feed()[0]).toHaveProperty('ownerAction');
    expect(requestedFiles('Deliver a PDF in My Work. Review the document.')[0].needsOwnerApproval).toBeUndefined();
    expect(requestedFiles('Deliver a PDF in My Work and ask me to approve it.')[0].needsOwnerApproval).toBe(true);
  });

  it('never publishes a late old capture as overall fulfillment',async()=>{
    submit();
    await upload(fixture('partial'),30,{outputSlot:'second-path'});
    await upload(fixture('research'),20,{outputSlot:'first-path'});
    const assertions=store.db.query("SELECT count(*) AS n FROM work_state_entries WHERE fields LIKE '%All requested files%'").get();
    expect(assertions).toEqual({n:0});
    expect(feed()).toHaveLength(1);
  });

  it('retains corrupt and inaccessible PDFs with criterion-specific missing evidence',async()=>{
    submit();
    const bytes=Buffer.from(fixture('research'));
    const pos=bytes.lastIndexOf('/Root ');
    expect(pos).toBeGreaterThan(0);
    bytes.write('/Rxxx ',pos);
    const malformed=await upload(bytes,21);
    expect(malformed.fact?.findings.every(f=>f.result==='inconclusive')).toBe(true);
    const inaccessible=toPayload(bytes,23,{representation:undefined,contentHash:undefined,failureCode:'unauthorized_owner',availability:'denied'});
    expect((await prepare(inaccessible)).json()).toMatchObject({registered:true,upload:false});
    const id=libraryOutputIdentity(inaccessible,inaccessible.files[0],principal.deviceId).id;
    const a=reader().get('feed-asset',id);
    expect(a?.kind==='feed-asset' && a.value.inspection).toMatchObject({deliveredToLibrary:false});
    expect(a?.kind==='feed-asset' && a.value.inspection?.inspectedHash).toBeUndefined();
  });

  it('checks every named file and retains semantic questions and inaccessible destinations',async()=>{
    submit('Deliver "first.pdf" in My Work.\n- Include the exact text "The median change was 17 cubic metres."\nDeliver "second.pdf" in My Work.\n- Include a section titled "Survey coverage".');
    const b=fixture('research');
    await upload(b,20,{name:'first.pdf',outputSlot:'first'});
    expect(JSON.stringify(feed())).not.toContain('All requested files');
    await upload(b,22,{name:'second.pdf',outputSlot:'second'});
    expect(feed()[0]).toMatchObject({assetIds:expect.arrayContaining([expect.any(String),expect.any(String)]),body:expect.stringContaining('All requested files')});
    await upload(fixture('revision'),24,{name:'first.pdf',outputSlot:'changed-path'});
    expect(JSON.stringify(feed())).not.toContain('All requested files');
    const unchecked=requestedFiles('Deliver a research PDF in My Work.\nAssess the limitations of the survey.');
    expect(inspectCriteria(unchecked[0],['The survey was sampled.']).at(-1)?.result).toBe('inconclusive');
  });

  it('separates a tool write from a requested Library handoff and an external delivery target',async()=>{
    submit('Deliver "Report.pdf" in My Work.\n- Include a section titled "Survey coverage".');
    const {fact}=await upload(fixture('research'),22,{signal:'write'});
    expect(fact?.findings.map(f=>f.result)).toEqual(['met','met']);
    expect(fact?.deliveredToLibrary).toBe(false);
    expect(feed()[0]).toMatchObject({body:expect.stringContaining('destination is unconfirmed')});
  });

  it.each([true,false])('semantic inspection shares the live observer budget only with media consent=%s',async consent=>{
    submit('Deliver a research PDF in My Work.\nDescribe how sites were sampled.');
    const bytes=fixture('research');
    const p=toPayload(bytes,Date.now()-1);
    registerLibraryOutputs(store,p,policy);
    const saved=attachLibraryRepresentation(store,p,bytes,policy)!;
    const budget=new PaidSendBudget(72);
    budget.recordPaidSend();
    const settings={...SettingsDefaultsManager.getAllDefaults(),CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:String(consent)};
    const load=spyOn(SettingsDefaultsManager,'loadFromFile').mockReturnValue(settings);
    let calls=0;
    const round=()=>origin.observerCommit({sessionDbId:session,currentProvider:'claude',abortController:new AbortController()} as any,{
      project:'project',pendingAgentId:null,promptNumber:1,selectFeedComposer:()=>async (text:string,b:PaidSendBudget)=>{
        calls++;
        expect(b).toBe(budget);
        b.recordPaidSend();
        const evidence=JSON.parse(text.slice(text.indexOf('\n')+1));
        expect(evidence.request).toContain('Describe how sites were sampled.');
        expect(evidence.criteria).toEqual(['The deliverable presents research findings','Describe how sites were sampled.']);
        return JSON.stringify({token:evidence.token,findings:[
          {index:0,result:'met',page:2,quote:'The median change was 17 cubic metres.'},
          {index:1,result:'met',page:1,quote:'81 independently sampled reservoirs'},
        ]});
      }
    } as any,{insertedObservationIds:[],summaryId:null} as any,budget);
    try {
      const inspecting=origin.completedLibraryOutput(saved.id,bytes);
      await round();
      await inspecting;
      expect(calls).toBe(consent?1:0);
      const key=libraryOutputIdentity(p,p.files[0],principal.deviceId).id;
      const r=reader().get('feed-asset',key);
      expect(r?.kind==='feed-asset' && r.value.inspection?.findings.at(-1)?.result).toBe(consent?'met':'inconclusive');
      settings.CLAUDE_MEM_MEDIA_INFERENCE_ENABLED='true';
      await origin.completedLibraryOutput(saved.id,bytes);
      await round();
      expect(calls).toBe(consent?1:0);
      expect(budget.spentPaidSends).toBe(consent?2:1);
    } finally {load.mockRestore();}
  });

  it('supplies the independently verified text file to a current semantic inspection',async()=>{
    submit('Deliver "study.txt" in My Work.\nExplain how study participants were selected.');
    const native=Buffer.from('Participants were randomly selected from the electoral roll.');
    const bytes=await writeLibraryZip(new Map([['study.txt',native]]),4096);
    const sha256=digest(bytes);
    const p=toPayload(bytes,Date.now()-1,{name:'study.txt',assetType:'text',version:digest(native),contentHash:digest(native),
      representation:{recipe:'library-publication-v1',extension:'zip',mimeType:'application/zip',bytes:bytes.length,sha256}});
    expect(registerLibraryOutputs(store,p,policy).registered).toBe(1);
    const saved=attachLibraryRepresentation(store,p,bytes,policy)!;
    let called=0;
    expect(await verifyLiveDelivery(store.db,()=>principal,saved.id,bytes,async input=>{
      expect(input.wholeFileText).toBe(true);
      expect(await input.pages).toEqual([native.toString()]);
      expect(input.findings.map(f=>f.criterion)).toEqual(['Explain how study participants were selected.']);
      called++;
      return [];
    })).toBe(true);
    expect(called).toBe(1);
  });

  it('binds a Claude final attachment to the original authenticated host turn and refuses a stale UUID',async()=>{
    submit();
    const answer='Here is your report: [PDF](./Report.pdf)';
    const stamp=new Date(22).toISOString();
    const lines=[{type:'user',sessionId:'turn',timestamp:new Date(10).toISOString(),uuid:'original',entrypoint:'cli',
      origin:{kind:'human'},message:{content:ask}}, {type:'assistant',sessionId:'turn',uuid:'answer',timestamp:stamp,message:{content:answer}}];
    const activity=extractTranscriptFileActivityFromJsonl(lines.map(row=>JSON.stringify(row)).join('\n'),{
      claudeFinalAnswer:{sessionId:'turn',text:answer}});
    expect(activity.nativeOwnerPromptId).toBe('live-claude:original');
    const p=toPayload(fixture('research'),22);
    p.requestNativeId=activity.nativeOwnerPromptId;
    expect((await prepare({...p,requestNativeId:'live-claude:other'})).json()).toMatchObject({registered:false});
    expect((await prepare(p)).json()).toMatchObject({registered:true});
  });

  it('denies a native UUID at the timestamp-only cloud catalog before any metadata or byte access',async()=>{
    const catalog=new PostgresLibraryOutputs(new Proxy({} as any,{get:()=>{throw Error('Unexpected database access');}}));
    const bytes=fixture('research'), payload=toPayload(bytes,22), scope={teamId:'team',projectId:'project'};
    expect(await catalog.register(scope,payload)).toBeNull();
    expect(await catalog.expectsBytes(scope,payload)).toBe(false);
    expect(await catalog.attach(scope,payload,bytes)).toBe(false);
  });

  it('keeps clear that an unverified external destination still needs evidence',async()=>{
    submit('Deliver "Report.pdf" to the research committee website.\n- Include the exact text "The median change was 17 cubic metres."');
    const {fact}=await upload(fixture('research'),22);
    expect(fact?.deliveredToLibrary).toBe(false);
    expect(fact?.findings.some(f=>f.result==='inconclusive')).toBe(true);
    expect(feed()[0]).toMatchObject({body:expect.stringContaining('destination is unconfirmed')});
  });

  it('hides conflicting equal-time deliveries to either matching requested filename',async()=>{
    submit();
    await upload(fixture('research'),22,{outputSlot:'path-a'});
    await upload(fixture('partial'),22,{outputSlot:'path-b'});
    expect(feed()).toEqual([]);
  });

  it('reads the linked delivery fact on a different replica using its own local row numbers',async()=>{
    submit();
    const {key,fact}=await upload(fixture('research'),22);
    const replica=new SessionStore(':memory:');
    try {
      replica.setLocalSyncDeviceId('other');
      const sid=replica.createSDKSession('dummy','dummy','irrelevant');
      replica.saveUserPrompt('dummy',1,'Do other work.',sid);
      const apply=new SyncApply(replica.db,{deviceId:'other'});
      const ops=[buildContentOperation({kind:'prompt',originDeviceId:principal.deviceId,originLocalId:String(prompt),entityRev:'1',
        payload:{project:'project',platform_source:'claude',content_session_id:'turn',memory_session_id:null,prompt_number:'1',
          prompt_text:ask,created_at:new Date(10).toISOString(),created_at_epoch:'10'}})];
      const rows=store.db.query<{id:number;list_name:string;fields:string;project:string;sync_rev:string;created_at:string;created_at_epoch:number},[]>(
        'SELECT * FROM work_state_entries ORDER BY id').all();
      for (const r of rows) ops.push(buildContentOperation({kind:'work_state',originDeviceId:principal.deviceId,originLocalId:String(r.id),
        entityRev:r.sync_rev,payload:{list_name:r.list_name,fields:JSON.parse(r.fields),project:r.project,created_at:r.created_at,created_at_epoch:String(r.created_at_epoch)}}));
      apply.applyOps(decodeChanges(ops.map((op,i)=>({...op,seq:String(i+1)}))));
      const reader=new WorkFeedReader(replica.db,{...principal,deviceId:'other'});
      const remote=reader.get('feed-asset',key);
      expect(remote?.kind==='feed-asset' && remote.value.inspection).toEqual(fact);
      expect(listFeedRecords(replica.db,reader.options('feed-entry')).items.map(r=>r.value)).toEqual(feed());
      expect(replica.db.query('SELECT count(*) AS n FROM library_representations').get()).toEqual({n:0});
    } finally {replica.close();}
  });
});
