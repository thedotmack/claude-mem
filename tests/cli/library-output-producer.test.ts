import { registerLibraryCandidates, type LibraryCandidate } from '../../src/cli/library-output-capture.js';
import { returnedImages } from '../../src/shared/deliverables-transcript.js';
import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureDeliverables } from '../../src/cli/deliverables-capture.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import * as worker from '../../src/shared/worker-utils.js';
import * as runtimes from '../../src/services/hooks/runtime-selector.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { registerLibraryOutputs } from '../../src/services/work-view/library-registration.js';
import { acceptsLibraryEventVersion } from '../../src/shared/library-output-receipts.js';
import { serverLibraryReceipt } from '../../src/shared/library-output-identity.js';
import { remoteLibraryOutputs, type LibraryOutputsPayload } from '../../src/shared/library-outputs.js';
import { readLibraryZip } from '../../src/services/media/library-archive.js';
import { ServerClient } from '../../src/services/hooks/server-client.js';
import { resolveDeliverablesDir } from '../../src/shared/deliverables.js';

let spool: ReturnType<typeof useTempHookSpoolDataDir>;
let dir: string;
let trace: Array<{path:string;method?:string;body?:unknown}>;
let hooks: Array<{mockRestore():void}>;
const previous = {...process.env};
const hash = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  spool = useTempHookSpoolDataDir();
  dir = mkdtempSync(join(tmpdir(),'library-producer-'));
  trace=[]; hooks=[];
  process.env.CLAUDE_MEM_OBSERVER_ENABLED='false';
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='true';
  process.env.CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED='true';
  process.env.CLAUDE_MEM_WORKER_INGEST_TOKEN='test-ingest';
  resetHookSettingsCacheForTesting();
});
afterEach(() => {
  for (const hook of hooks) hook.mockRestore();
  for (const key of ['CLAUDE_MEM_OBSERVER_ENABLED','CLAUDE_MEM_MEDIA_CAPTURE_ENABLED','CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED','CLAUDE_MEM_WORKER_INGEST_TOKEN','CLAUDE_MEM_SKIP_TOOLS','CLAUDE_MEM_DELIVERABLES_ENABLED']) {
    if (previous[key]===undefined) delete process.env[key]; else process.env[key]=previous[key];
  }
  spool.restore(); resetHookSettingsCacheForTesting();
  rmSync(dir,{recursive:true,force:true});
});

function intercept(remote:boolean, revoke = false) {
  hooks.push(spyOn(worker,'getWorkerHost').mockReturnValue(remote ? 'remote-worker.invalid' : '127.0.0.1'));
  hooks.push(spyOn(worker,'workerHttpRequest').mockImplementation(async (path, init={}) => {
    trace.push({path,method:init.method,body:init.body});
    if (path.endsWith('/prepare')) {
      if (revoke) process.env.CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED='false';
      return Response.json({registered:true,upload:true,maxBytes:64*1024*1024});
    }
    return new Response(null,{status:204});
  }));
}
function stop(rows:unknown[]) {
  const transcriptPath = join(dir,'session.jsonl');
  writeFileSync(transcriptPath,rows.map(row => JSON.stringify(row)).join('\n'));
  return {sessionId:'s1',cwd:dir,platform:'claude-code',transcriptPath};
}
const user = (content:unknown) => ({type:'user',message:{role:'user',content}});
const assistant = (id:string,name:string,input:unknown) => ({type:'assistant',timestamp:'2026-11-10T12:00:00Z',message:{role:'assistant',content:[{type:'tool_use',id,name,input}]}});
const result = (id:string,content:unknown) => user([{type:'tool_result',tool_use_id:id,content}]);
const outputs = async () => (await spooledEntries('library_outputs')).flatMap(entry => (entry.payload as LibraryOutputsPayload).files);

it('registers a published receipt and a generated image independently of observation storage and the provider', async () => {
  intercept(false);
  const png = await (await import('sharp')).default({create:{width:12,height:18,channels:3,background:'navy'}}).png().toBuffer();
  const [inline] = returnedImages('generate_image',[{type:'image',mimeType:'image/png',data:png.toString('base64')}]);
  const url = 'https://example.com/cover', occurredAtEpoch = Date.now();
  const candidates: LibraryCandidate[] = [
    {path:'cover.png', title:'cover.png',signal:'attachment',toolUseId:'image-tool',inline,occurredAtEpoch},
    {path:url,title:'Cover page',signal:'publish',toolUseId:'publish-1',occurredAtEpoch},
  ];
  await registerLibraryCandidates({cwd:dir,sessionId:'s1',platform:'graphics'},new Map(candidates.map(c=>[c.path,c])),[dir]);
  expect((await outputs()).map(f=>f.signal).sort()).toEqual(['attachment','publish']);
  const put = trace.find(c => c.method==='PUT')!;
  const bytes=Buffer.from(put.body as Uint8Array);
  expect(bytes.toString('ascii',8,12)).toBe('WEBP');
  expect(hash(bytes)).not.toBe(hash(png));
  expect((await outputs()).find(f=>f.signal==='publish')?.publishedUrl).toBe('https://example.com/cover');
  expect(trace.every(c=>!c.path.includes('/observations')&&!c.path.includes('/summarize'))).toBe(true);
  expect(JSON.stringify(await outputs())).not.toContain(png.toString('base64'));
});

it.each([false,true])('transfers only converted bytes after direct-remote negotiation; revocation = %p', async revoke => {
  intercept(true,revoke);
  const filename=join(dir,'report.txt');
  const original=Buffer.from('Independent report fixture. '.repeat(200));
  writeFileSync(filename,original);
  const input=stop([user('Create the report'),assistant('write','Write',{file_path:filename}),result('write','ok')]);
  await captureDeliverables(input);
  const prepare=trace.find(c=>c.path.endsWith('/prepare'))!;
  const body=JSON.parse(prepare.body as string);
  expect(remoteLibraryOutputs.safeParse(body.payload).success).toBe(true);
  expect(JSON.stringify(body)).not.toContain(dir);
  const puts=trace.filter(c=>c.method==='PUT');
  expect(puts.length).toBe(revoke ? 0 : 1);
  if (!revoke) {
    const bytes=Buffer.from(puts[0].body as Uint8Array);
    expect(hash(bytes)).toBe(body.payload.files[0].representation.sha256);
    expect((await readLibraryZip(bytes)).get('report.txt')).toEqual(original);
  }
  expect(existsSync(resolveDeliverablesDir())).toBe(false);
});

it('calls the authenticated server Library endpoints with pathless metadata even on an all-failure turn', async () => {
  const client=new ServerClient({serverBaseUrl:'http://127.0.0.1',apiKey:'test-server'});
  hooks.push(spyOn(runtimes,'resolveRuntimeContext').mockReturnValue({runtime:'server',projectId:'p',serverBaseUrl:'http://127.0.0.1',client}));
  hooks.push(spyOn(globalThis,'fetch').mockImplementation(async (url,init) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-server');
    trace.push({path:String(url),method:init?.method,body:init?.body});
    return String(url).endsWith('/prepare') ? Response.json({registered:true,upload:true,maxBytes:999999}) :
      init?.method==='PUT' ? new Response(null,{status:204}) : Response.json({registered:true,
        receipt:serverLibraryReceipt('p',JSON.parse(init!.body as string).payload)});
  }));
  const filename=join(dir,'book.csv');
  const fixture=stop([user('Build a table'),assistant('table','work_state_write',{fields:{work_product:filename}}),result('table','ok')]);
  await captureDeliverables(fixture);
  expect(JSON.parse(trace[0].body as string).payload.files[0].availability).toBe('missing');
  writeFileSync(filename,'a,b\r\n4,9\r\n');
  const later = stop([user('Build a table'),assistant('second-table','work_state_write',{fields:{work_product:filename}}),result('second-table','ok')]);
  await captureDeliverables(later);
  expect(trace.map(c=>new URL(c.path).pathname.split('/')[3])).toEqual(['outputs','outputs','outputs','outputs']);
  expect(trace.filter(c=>c.method==='PUT')).toHaveLength(1);
  expect(trace.filter(c=>typeof c.body==='string').every(c=>!(c.body as string).includes(dir))).toBe(true);
  expect(await outputs()).toHaveLength(0);
});

it('pins a replay to its original version, permits a later real write, and excludes skipped tool signals', async () => {
  intercept(false);
  const file = join(dir, 'output.csv');
  const write = (id: string) => stop([user('Make a report'), assistant(id, 'Write', {file_path: file}), result(id, 'ok')]);
  const first = write('first');
  writeFileSync(file, 'before,one');
  await captureDeliverables(first);
  writeFileSync(file, 'later,private');
  await captureDeliverables(first);
  expect((await outputs()).map(row => row.contentHash)).toEqual([hash(Buffer.from('before,one'))]);
  expect(trace.filter(request => request.method === 'PUT')).toHaveLength(1);
  await captureDeliverables(write('second'));
  expect((await outputs()).map(row => row.contentHash).sort()).toEqual(['before,one','later,private'].map(val => hash(Buffer.from(val))).sort());
  process.env.CLAUDE_MEM_SKIP_TOOLS = 'wRiTe';
  resetHookSettingsCacheForTesting();
  await captureDeliverables(write('skipped'));
  expect(await outputs()).toHaveLength(2);
});

it.each([true,false])('keeps erased declarations denied across upgrades and rollbacks (legacy producer first: %p)', async legacyFirst => {
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='false'; resetHookSettingsCacheForTesting();
  intercept(false);
  const path = join(dir,'report.txt');
  const declared = (call: string, at: number) => stop([user('Deliver the report'),
    {...assistant(call,'work_state_write',{fields:{work_product:path}}),timestamp:new Date(at).toISOString()},result(call,'ok')]);
  const capture = async (call: string, at: number) => {
    await captureDeliverables(declared(call,at));
    const entries = (await spooledEntries('library_outputs')).map(e=>e.payload as LibraryOutputsPayload);
    return entries.find(p=>p.files[0].occurredAtEpoch===at)!;
  };
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('s1','project','Deliver the report',undefined,'claude');
    const prompt = store.saveUserPrompt('s1',1,'Deliver the report',session,undefined,undefined,10);
    const policy = {principal:{deviceId:'worker',readerId:'owner'},capture:true,share:false,media:false};
    writeFileSync(path,'first');
    // An installation upgraded in place already has this path-based event
    // and immutable version receipt for its original tool call.
    const slot = hash(Buffer.from(path));
    const oldEvent = hash(Buffer.from(JSON.stringify(['s1',null,slot])));
    const key = JSON.stringify([null,oldEvent,slot,'call-one']);
    const firstVersion = hash(Buffer.from('first'));
    if (legacyFirst) expect(acceptsLibraryEventVersion('claude','s1',key,firstVersion)).toBe(true);
    const old = await capture('call-one',20);
    expect(old.files[0].sourceEventId === oldEvent).toBe(legacyFirst);
    expect(registerLibraryOutputs(store,old,policy).registered).toBe(1);
    store.db.query('DELETE FROM user_prompts WHERE id=?').run(prompt);
    store.saveUserPrompt('s1',2,'Deliver a new revision',session,undefined,undefined,30);
    writeFileSync(path,'finished');
    // A rolled-back producer uses exactly this path-based receipt before it
    // can enqueue a registration, even if it redates the call on redelivery.
    expect(acceptsLibraryEventVersion('claude','s1',key,firstVersion)).toBe(legacyFirst);
    expect(acceptsLibraryEventVersion('claude','s1',key,hash(Buffer.from('finished')))).toBe(false);
    await captureDeliverables(declared('call-one',20));
    expect((await outputs()).filter(f=>f.contentHash===hash(Buffer.from('finished')))).toHaveLength(0);
    const later = await capture('call-two',40);
    expect(registerLibraryOutputs(store,later,policy).registered).toBe(1);
    expect(later.files[0].sourceEventId).not.toBe(oldEvent);
    await captureDeliverables(declared('call-two',40));
    expect(new Set((await outputs()).filter(f=>f.occurredAtEpoch===40).map(f=>f.sourceEventId))).toEqual(new Set([later.files[0].sourceEventId]));
    expect(registerLibraryOutputs(store,{...old,files:[{...old.files[0],occurredAtEpoch:41}]},policy).registered).toBe(0);
  } finally { store.close(); }
});

it('pins page resources to the receipt and versions a new declaration after a resource change', async () => {
  intercept(false);
  const page = join(dir,'index.html');
  const style = join(dir,'styles.css');
  writeFileSync(page,'<link rel="stylesheet" href="styles.css"><p>Report</p>');
  writeFileSync(style,'p{color:red}');
  const declared = (id: string) => stop([user('Create the site'),assistant(id,'work_state_write',
    {fields:{work_product:[{path:page},{path:style}]}}),result(id,'ok')]);
  const first = declared('first');
  await captureDeliverables(first);
  writeFileSync(style,'p{color:blue}');
  await captureDeliverables(first);
  await captureDeliverables(declared('second'));
  const pages = (await outputs()).filter(file => file.name === 'index.html' && !file.failureCode);
  expect(pages).toHaveLength(2);
  expect(pages[0].version).not.toBe(pages[1].version);
  expect(pages[0].contentHash).toBe(pages[1].contentHash);
  const packages = await Promise.all(trace.filter(req => req.method === 'PUT')
    .map(req => readLibraryZip(Buffer.from(req.body as Uint8Array))));
  expect(packages.filter(files => files.has('index.html')).map(files => String(files.get('styles.css')))).toEqual(['p{color:red}','p{color:blue}']);
});

it('registers confirmed output inside a Git checkout while ignoring incidental source and credentials', async () => {
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='false'; resetHookSettingsCacheForTesting();
  const {execFileSync} = await import('node:child_process');
  const {mkdirSync} = await import('node:fs');
  execFileSync('git',['init','-q'],{cwd:dir});
  mkdirSync(join(dir,'out')); mkdirSync(join(dir,'src'));
  const rows: unknown[] = [user('Generate a report and a cover')];
  for (const path of ['out/report.xlsx', 'out/export.custom', 'cover.png', 'src/index.ts', 'out/credentials.csv']) {
    writeFileSync(join(dir,path),'generated');
    rows.push(assistant(path,'Write',{file_path:path}),result(path,'written'));
  }
  if (process.platform !== 'win32') {
    const {symlinkSync} = await import('node:fs');
    writeFileSync(join(dir,'.npmrc'),'synthetic private content');
    symlinkSync(join(dir,'.npmrc'),join(dir,'out','published.csv'));
    rows.push(assistant('alias','Write',{file_path:'out/published.csv'}),result('alias','written'));
  }
  await captureDeliverables(stop(rows));
  expect((await outputs()).map(row=>row.name).sort()).toEqual(['cover.png','export.custom','report.xlsx']);
});

it('records every identified rejected inline item without expanding the v1 image budget', async () => {
  intercept(false);
  const content = Array.from({length:7},() => ({type:'image',mimeType:'image/x-test',data:'YQ=='}));
  const candidates = returnedImages('generate_images',content).map((inline,i):LibraryCandidate=>({
    path:'image-'+i,title:'Image.png',signal:'attachment',toolUseId:'render',occurredAtEpoch:Date.now(),inline,
  }));
  await registerLibraryCandidates({cwd:dir,sessionId:'s1',platform:'graphics'},new Map(candidates.map(c=>[c.path,c])),[dir]);
  const files = await outputs();
  expect(files).toHaveLength(7);
  expect(new Set(files.map(file => file.outputSlot)).size).toBe(7);
  expect(files.every(file => !!file.failureCode && !file.contentHash)).toBe(true);
  expect(trace.filter(request => request.method === 'PUT')).toBeEmpty();
});

it('delivers retained Library metadata only to the worker and credential selected by its producer', async () => {
  const {uploadRemoteHookSpool} = await import('../../src/cli/spool-hook-event.js');
  const {HookSpool, remoteHookSpoolReceipt} = await import('../../src/shared/hook-spool.js');
  const {ingestHookSpoolEntry} = await import('../../src/services/worker/hook-spool-drain.js');
  let origin = 'https://worker-a.invalid';
  hooks.push(spyOn(worker,'getWorkerBaseUrl').mockImplementation(() => origin));
  hooks.push(spyOn(worker,'getWorkerHost').mockReturnValue('worker-a.invalid'));
  hooks.push(spyOn(worker,'workerHttpRequest').mockImplementation(async (path, init = {}) => {
    if (path !== '/api/spool/ingest') return new Response(null,{status:204});
    expect(init.redirect).toBe('error');
    trace.push({path,method:init.method,body:init.body});
    const {entry,protocolVersion} = JSON.parse(init.body as string);
    return Response.json({protocolVersion,status:'accepted',receipt:remoteHookSpoolReceipt(entry)});
  }));
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='false';
  resetHookSettingsCacheForTesting();
  const sourcePath = join(dir,'report.csv');
  writeFileSync(sourcePath,'public,report');
  await captureDeliverables(stop([user('Prepare a report'),assistant('report','Write',{file_path:sourcePath}),result('report','ok')]));
  const [pending] = await spooledEntries('library_outputs');
  if (pending.kind !== 'library_outputs') throw Error('missing remote registration');
  expect(await ingestHookSpoolEntry(pending,()=>{ throw Error('unexpected local ingest'); })).toBe(false);
  const {workerScope, ...registration} = pending.payload;
  expect(workerScope).toMatch(/^[a-f0-9]{64}$/);
  // A separate output registered for the local worker cannot follow a later remote configuration.
  new HookSpool().enqueue('library_outputs',{...registration, files:[{...registration.files[0],name:'local.csv',sourcePath}]});
  origin = 'https://worker-b.invalid';
  await uploadRemoteHookSpool();
  origin = 'https://worker-a.invalid';
  process.env.CLAUDE_MEM_WORKER_INGEST_TOKEN='other-account'; resetHookSettingsCacheForTesting();
  await uploadRemoteHookSpool();
  expect(trace).toBeEmpty();
  process.env.CLAUDE_MEM_WORKER_INGEST_TOKEN='test-ingest'; resetHookSettingsCacheForTesting();
  process.env.CLAUDE_MEM_DELIVERABLES_ENABLED='false'; resetHookSettingsCacheForTesting();
  await uploadRemoteHookSpool();
  expect(trace).toBeEmpty();
  process.env.CLAUDE_MEM_DELIVERABLES_ENABLED='true'; resetHookSettingsCacheForTesting();
  await uploadRemoteHookSpool();
  expect(trace).toHaveLength(1);
  expect(JSON.parse(trace[0].body as string).entry.payload).toEqual(registration);
  expect(await spooledEntries('library_outputs')).toHaveLength(1);
});

it('retains only pathless saved metadata on a server outage, binding a retry to the original grant', async () => {
  const {uploadServerLibrarySpool, retainServerLibraryOutputs} = await import('../../src/cli/spool-hook-event.js');
  const {HookSpool, HOOK_SPOOL_RETRY_WINDOW_MS} = await import('../../src/shared/hook-spool.js');
  const {ingestHookSpoolEntry} = await import('../../src/services/worker/hook-spool-drain.js');
  const {readdirSync} = await import('node:fs');
  const server = (projectId:string,key:string,serverBaseUrl='http://127.0.0.1:37779') => ({
    runtime:'server' as const, projectId, serverBaseUrl, client:new ServerClient({serverBaseUrl,apiKey:key}),
  });
  const original = server('owned-project','first-secret');
  hooks.push(spyOn(runtimes,'resolveRuntimeContext').mockReturnValue(original));
  let status = 503;
  let wrongReceipt = false;
  hooks.push(spyOn(globalThis,'fetch').mockImplementation(async (url,init) => {
    trace.push({path:String(url),method:init?.method,body:init?.body});
    const {projectId,payload} = JSON.parse(init!.body as string);
    return Response.json({registered: status === 200, receipt:wrongReceipt ? 'wrong' : serverLibraryReceipt(projectId,payload)},{status});
  }));
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='false'; resetHookSettingsCacheForTesting();
  const path = join(dir,'scope.csv');
  writeFileSync(path,'confidential,bytes');
  await captureDeliverables(stop([user('Prepare the table'),assistant('row','Write',{file_path:path}),result('row','written')]));
  const pending = await spooledEntries('server_library_outputs');
  expect(pending).toHaveLength(1);
  expect(await ingestHookSpoolEntry(pending[0],() => { throw Error('local ingest'); })).toBe(false);
  const raw = JSON.stringify(pending);
  for (const secret of [dir,'confidential,bytes','first-secret','owned-project','127.0.0.1']) expect(raw).not.toContain(secret);
  status = 200; trace.length = 0;
  for (const other of [server('owned-project','second-secret'),server('other-project','first-secret'),server('owned-project','first-secret','http://127.0.0.1:37778')]) await uploadServerLibrarySpool(other);
  expect(trace).toBeEmpty();
  wrongReceipt = true;
  await uploadServerLibrarySpool(original);
  expect(await spooledEntries('server_library_outputs')).toHaveLength(1);
  wrongReceipt = false;
  trace.length = 0;
  await uploadServerLibrarySpool(original);
  expect(trace).toHaveLength(1);
  expect(trace[0].path).toEndWith('/v1/library/outputs');
  expect(JSON.parse(trace[0].body as string).payload.serverScope).toBeUndefined();
  expect(await spooledEntries('server_library_outputs')).toBeEmpty();
  const saved = pending[0];
  if (saved.kind !== 'server_library_outputs') throw Error('missing retained registration');
  const {serverScope, ...safe} = saved.payload;
  const spool = new HookSpool();
  spool.enqueue('server_library_outputs',saved.payload,Date.now()-HOOK_SPOOL_RETRY_WINDOW_MS-1000);
  await uploadServerLibrarySpool(original);
  expect(trace).toHaveLength(1);
  expect(readdirSync(spool.expiredDirectory)).toHaveLength(1);
  expect(() => retainServerLibraryOutputs(original,{...safe,files:[{...safe.files[0],sourcePath:path}]})).toThrow();
  expect(() => retainServerLibraryOutputs(original,{...safe,files:[{...safe.files[0],name:'a'.repeat(241)}]})).toThrow();
  expect(() => retainServerLibraryOutputs(original,{...safe,files:Array(51).fill(safe.files[0])})).toThrow();
  expect(() => retainServerLibraryOutputs(original,{...safe,files:[{...safe.files[0],data:Buffer.alloc(1_000).toString('base64')}]} as any)).toThrow();
  retainServerLibraryOutputs(original,safe); status = 403;
  await uploadServerLibrarySpool(original);
  expect(trace).toHaveLength(2);
  expect(readdirSync(spool.corruptDirectory)).toHaveLength(1);
  expect(await spooledEntries('server_library_outputs')).toBeEmpty();
  expect(trace.every(c => c.method === 'POST' && c.path.endsWith('/v1/library/outputs'))).toBe(true);
  status = 200; trace.length = 0;
  for (let i=0; i<18; i++) retainServerLibraryOutputs(original, {...safe,files:[{...safe.files[0],sourceEventId:'producer-event-'+i}]});
  await uploadServerLibrarySpool(original);
  expect(trace).toHaveLength(16);
  expect(await spooledEntries('server_library_outputs')).toHaveLength(2);
  await uploadServerLibrarySpool(original);
  const before = readdirSync(spool.corruptDirectory).length;
  const prefix = 'server_library_outputs-' + serverScope + '-bad';
  for (let i=0; i<18; i++) writeFileSync(join(spool.directory,prefix+i+'.json'),'{');
  await uploadServerLibrarySpool(original);
  expect(readdirSync(spool.corruptDirectory).length-before).toBe(16);
  expect(readdirSync(spool.directory).filter(name=>name.startsWith(prefix))).toHaveLength(2);
});
