import { expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { LibraryMediaRoutes } from '../../src/services/worker/http/routes/LibraryMediaRoutes.js';
import { ingestHookSpoolEntry } from '../../src/services/worker/hook-spool-drain.js';
import { requireIngestContext, setIngestContext } from '../../src/services/worker/http/shared.js';
import * as worker from '../../src/shared/worker-utils.js';
import { getEventHandler } from '../../src/cli/handlers/index.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import type { LibraryOutputsPayload } from '../../src/shared/library-outputs.js';

const toolHook = `const fs=require('node:fs');
fs.appendFileSync(process.env.LIBRARY_FIXTURE_LOG,JSON.stringify({args:process.argv.slice(2),target:process.env.CLAUDE_MEM_WORKER_URL,input:JSON.parse(fs.readFileSync(0,'utf8'))})+'\\n');`;

// Neither host has a demonstrated prompt identity on its after-tool event. Their terminal
// message lists, by contrast, contain the user's exact turn and the final response.
it.each(['openclaw','hermes'])('%s registers only files explicitly offered in the matching public terminal snapshot', async platform => {
  const env = {...process.env};
  const spool = useTempHookSpoolDataDir();
  const base = mkdtempSync(join(tmpdir(),'standalone-library-'));
  const scripts = join(base,'config','plugins','marketplaces','thedotmack','plugin','scripts');
  const log = join(base,'calls.jsonl');
  const store = new SessionStore(':memory:');
  let previousContext;
  try { previousContext = requireIngestContext(); } catch {}
  const policy = {principal:{deviceId:'worker',readerId:'owner'},capture:true,media:true,share:false};
  store.setLocalSyncDeviceId('worker');
  const media = express();
  new LibraryMediaRoutes(()=>store,()=>policy,()=>'',()=>{}).setupRoutes(media);
  const dispatch = spyOn(worker,'workerHttpRequest').mockImplementation(async (path, options={})=>{
    if (!String(path).startsWith('/api/library-media/')) return Response.json({});
    return new Promise<Response>((resolve,reject)=>{
      const socket=new Socket();
      Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
      const req=new IncomingMessage(socket);
      req.method=options.method; req.url=String(path);
      const body=Buffer.from(options.body as string | Uint8Array);
      req.headers={host:'127.0.0.1:37777','content-length':String(body.length),...Object.fromEntries(new Headers(options.headers))};
      req.push(body); req.push(null);
      const res=new ServerResponse(req);
      res.end=((chunk?:string|Buffer)=>{resolve(new Response(chunk ?? null,{status:res.statusCode}));res.emit('finish');return res;}) as typeof res.end;
      (media as any).handle(req,res,(err:unknown)=>reject(err ?? Error('Missing worker media route')));
    });
  });
  setIngestContext({dbManager:{getSessionStore:()=>store,getCloudSync:()=>null},libraryPolicy:()=>policy} as any);
  const workspace = join(base,'project');
  const fetch = spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({}));
  try {
    Object.assign(process.env,{CLAUDE_CONFIG_DIR:join(base,'config'),LIBRARY_FIXTURE_LOG:log,
      CLAUDE_MEM_DELIVERABLES_ENABLED:'true',CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'true',CLAUDE_MEM_RUNTIME:'worker',
      CLAUDE_MEM_WORKER_HOST:'127.0.0.1',CLAUDE_MEM_OBSERVER_ENABLED:'false'});
    resetHookSettingsCacheForTesting();
    mkdirSync(scripts,{recursive:true});
    mkdirSync(workspace);
    const report = join(workspace,'report.png'), missing = join(workspace,'missing.pdf'), denied = join(workspace,'denied.pdf');
    const original = await (await import('sharp')).default({create:{width:16,height:18,channels:3,background:'navy'}}).png().toBuffer();
    writeFileSync(report,original);
    if (process.platform!=='win32') symlinkSync(process.execPath,denied);
    const prompt = 'Deliver the report';
    const answer = '[Report]('+report+') [Missing]('+missing+') [Denied]('+denied+') <private>[Other](/tmp/private.pdf)</private>';
    if (platform==='openclaw') {
      // Exercise the standalone layout copied by OpenClaw's installer.
      const installed = join(base,'extension'), dist = join(installed,'dist'), sibling = join(installed,'plugin','scripts');
      mkdirSync(sibling,{recursive:true});
      writeFileSync(join(sibling,'hook-service.cjs'),toolHook);
      const out = await Bun.build({entrypoints:[resolve('openclaw/src/index.ts')],outdir:dist,target:'node',format:'esm'});
      const sidecar = await Bun.build({entrypoints:[resolve('src/integrations/native-library-output.ts')],outdir:sibling,
        target:'node',format:'cjs',naming:'library-producer.cjs'});
      expect(out.success && sidecar.success).toBe(true);
      const {default:register} = await import(pathToFileURL(join(dist,'index.js')).href);
      const hooks = new Map<string,Function>();
      register({pluginConfig:{syncMemoryFile:false},logger:{info(){},warn(){},error(){}},runtime:{version:'2026.11.2',channel:{}},
        registerCommand(){},registerService(){},on:(name:string,handler:Function)=>hooks.set(name,handler)});
      const ctx = {sessionKey:'session',channelId:'shared-channel',workspaceDir:workspace};
      fetch.mockImplementation(async (_url, options) => {
        const body = JSON.parse(String(options?.body ?? '{}'));
        return Response.json({nativePromptId:body.nativePromptId,nativePromptCurrent:true,
          requestStartedAtEpoch:body.bindLibraryRequest ? body.eventOccurredAtEpochMs : undefined});
      });
      const start = (text:string,id:string)=>hooks.get('before_prompt_build')!(
        {prompt:'history',currentUserMessage:text,currentUserMessageId:id,messages:[]},ctx);
      const snap = [{role:'user',content:prompt},{role:'assistant',content:answer}];
      const end = (messages:unknown[])=>hooks.get('agent_end')!({messages},ctx);
      await start(prompt,'one');
      await hooks.get('after_tool_call')!({toolName:'write',toolCallId:'unpaired',params:{path:missing},result:'ok'},ctx);
      await hooks.get('agent_end')!({messages:[snap[0],{role:'assistant',content:'[Other](/tmp/foreign.pdf)'}]},
        {...ctx,sessionKey:'foreign'});
      process.env.CLAUDE_MEM_WORKER_URL='https://other-synthetic-worker.invalid';
      await end(snap);
      delete process.env.CLAUDE_MEM_WORKER_URL;
      await end(snap);
      await start('<private>new</private>','two');
      await end(snap);
      await start(prompt,'three');
      await end(snap);
      await end([...snap,{role:'user',content:'<private>new</private>'},{role:'assistant',content:answer}]);
    } else {
      writeFileSync(join(scripts,'hook-service.cjs'),toolHook);
      // Load the actual Python provider using its installed-plugin bootstrap.
      execFileSync('python3',['-c',`
import json,sys
sys.path.insert(0, 'tests/hermes')
from hermes_session_driver import install_hermes_stub,load_user_plugin
install_hermes_stub()
module=load_user_plugin('hermes/claude-mem')
cwd,prompt,answer=json.load(sys.stdin)
class Transport:
    def worker(self, method, path, body):
        if path == "/api/sessions/init" and body.get("bindLibraryRequest"):
            return json.dumps({"requestStartedAtEpoch":body["eventOccurredAtEpochMs"]}).encode()
        return b"{}"
client=module.ClaudeMemClient(module.Config.resolve(), Transport())
provider=module.ClaudeMemMemoryProvider(client)
provider.initialize("hermes-session",cwd=cwd)
snap=[{"role":"user","content":prompt},{"role":"assistant","content":answer}]
provider.on_turn_start(1,prompt)
provider.record_tool_call("write_file",{"path":"/tmp/unconfirmed.pdf"},"ok","hermes-session","unpaired")
provider.on_session_end(snap)
provider.on_session_end(snap)
provider.on_turn_start(2,"<private>new</private>")
provider.on_session_end(snap)
provider.on_turn_start(3,prompt)
provider.on_session_end(snap)
provider.on_session_end(snap+[{"role":"user","content":"<private>new</private>"},{"role":"assistant","content":answer}])
provider.shutdown()
`],{input:JSON.stringify([workspace,prompt,answer])});
    }
    const records=readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    expect(records).toHaveLength(1);
    const [{args,input,target}]=records;
    expect(target).toBe('');
    expect(args).toEqual(['hook',platform,'library-output']);
    expect(input.turnId).toBe(platform==='hermes'?'1':'one');
    expect(JSON.stringify(input)).not.toContain('private.pdf');
    const sid=store.createSDKSession(input.sessionId,'project',prompt,undefined,platform);
    expect(input.requestStartedAtEpoch).toBeGreaterThan(0);
    store.saveUserPrompt(input.sessionId,1,prompt,sid,undefined,undefined,input.requestStartedAtEpoch);
    await getEventHandler('library-output').execute({...input,platform});
    const files=(await spooledEntries('library_outputs')).flatMap(e=>(e.payload as LibraryOutputsPayload).files);
    expect(new Set(files.map(f=>f.name))).toEqual(new Set(['report.png','missing.pdf','denied.pdf']));
    expect(files.every(f=>f.signal==='attachment')).toBe(true);
    expect(files.find(f=>f.name==='missing.pdf')?.availability).toBe('missing');
    if (process.platform!=='win32') expect(files.find(f=>f.name==='denied.pdf')?.availability).toBe('denied');
    for (const entry of await spooledEntries('library_outputs')) {
      expect(entry.payload).not.toHaveProperty('workerScope');
      expect(await ingestHookSpoolEntry(entry,()=>{})).toBe(true);
    }
    const receipt=store.db.query<{source_path:string;content:Uint8Array},[]>(`SELECT d.source_path,b.content FROM deliverables d
      JOIN library_output_details o ON o.deliverable_id=d.id JOIN library_representations b ON b.sha256=o.stored_hash`).get();
    expect(receipt?.source_path).toBe(report);
    expect(Buffer.from(receipt!.content).toString('ascii',8,12)).toBe('WEBP');
    expect(Buffer.from(receipt!.content).equals(original)).toBe(false);
  } finally {
    dispatch.mockRestore(); fetch.mockRestore(); setIngestContext(previousContext as any); store.close(); spool.restore();
    for (const key of ['CLAUDE_CONFIG_DIR','LIBRARY_FIXTURE_LOG','CLAUDE_MEM_DELIVERABLES_ENABLED','CLAUDE_MEM_MEDIA_CAPTURE_ENABLED',
      'CLAUDE_MEM_RUNTIME','CLAUDE_MEM_WORKER_HOST','CLAUDE_MEM_WORKER_URL','CLAUDE_MEM_OBSERVER_ENABLED']) {
      if (env[key]===undefined) delete process.env[key]; else process.env[key]=env[key];
    }
    resetHookSettingsCacheForTesting();
    rmSync(base,{recursive:true,force:true});
  }
});

it('standalone Library hooks without a request receipt produce no file metadata', async () => {
  const spool = useTempHookSpoolDataDir();
  const enabled = process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
  process.env.CLAUDE_MEM_DELIVERABLES_ENABLED = 'true';
  resetHookSettingsCacheForTesting();
  try {
    const path = join(spool.dataDir, 'report.bin');
    writeFileSync(path, 'original');
    for (const platform of ['pi','omp','opencode','hermes','openclaw']) {
      await getEventHandler('library-output').execute({sessionId:'s',cwd:spool.dataDir,platform,turnId:'one',
        lastAssistantMessage:'[report]('+path+')',toolUseId:'call',toolName:'Write',toolInput:{path},toolResponse:'ok'});
    }
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
  } finally {
    if (enabled === undefined) delete process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
    else process.env.CLAUDE_MEM_DELIVERABLES_ENABLED = enabled;
    resetHookSettingsCacheForTesting();
    spool.restore();
  }
});
