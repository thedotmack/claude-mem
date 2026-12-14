import { expect, it, spyOn } from 'bun:test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { createV1Hooks } from '../../src/integrations/opencode-plugin/v1.js';
import { setupV2 } from '../../src/integrations/opencode-plugin/v2.js';
import * as producer from '../../src/integrations/native-library-output.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { registerLibraryOutputs } from '../../src/services/work-view/library-registration.js';
import { getEventHandler } from '../../src/cli/handlers/index.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import type { LibraryOutputsPayload } from '../../src/shared/library-outputs.js';

it.each([1, 2])('OpenCode v%i binds a before/after pair only to its acknowledged public user message', async version => {
  const spool = useTempHookSpoolDataDir();
  const directory = spool.dataDir;
  const sessionID = 'opencode-stable-session';
  const source = join(directory, 'report.bin');
  writeFileSync(source, 'report');
  const env = {...process.env};
  Object.assign(process.env, {CLAUDE_MEM_DELIVERABLES_ENABLED:'true', CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'false'});
  resetHookSettingsCacheForTesting();
  const store = new SessionStore(':memory:');
  store.setLocalSyncDeviceId('worker');
  const db = {getSessionStore:() => store, getSessionById:(id:number) => store.getSessionById(id), getCloudSync:() => null};
  const manager = new SessionManager(db as any);
  const events = {broadcastNewPrompt(){}, broadcastSessionStarted(){}};
  const routes = new SessionRoutes(manager,db as any,{} as any,{} as any,{} as any,events as any,{} as any,{} as any);
  routes.ensureGeneratorRunning = async () => {};
  const app = express();
  routes.setupRoutes(app);
  function initialize(body: Record<string,unknown>): Promise<Response> {
    return new Promise((resolve,reject) => {
      const socket = new Socket();
      Object.defineProperty(socket,'remoteAddress',{value:'127.0.0.1'});
      const req = new IncomingMessage(socket) as express.Request;
      req.method = 'POST'; req.url = '/api/sessions/init'; req.headers.host = '127.0.0.1'; req.body = body;
      const res = new ServerResponse(req);
      res.end = ((chunk?:string) => {resolve(new Response(chunk,{status:res.statusCode})); res.emit('finish'); return res;}) as typeof res.end;
      (app as any).handle(req,res,reject);
    });
  }
  const captures = spyOn(producer, 'captureNativeLibraryOutput').mockImplementation(async input => {
    await getEventHandler('library-output').execute(input);
  });
  let epoch = Date.now();
  const clock = spyOn(Date, 'now').mockImplementation(() => ++epoch);
  let acknowledge: (() => void) | undefined;
  let pending: (() => void) | undefined;
  const waiting = new Promise<void>(resolve => { pending = resolve; });
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (!String(url).endsWith('/api/sessions/init')) return Response.json({});
    const body = JSON.parse(String(init?.body));
    const response = await initialize(body);
    if (body.prompt === 'older worker') return Response.json({});
    if (body.prompt === 'stale receipt') return Response.json({...await response.json(), nativePromptCurrent:false});
    if (body.prompt === 'wait for acknowledgement') {
      pending!();
      await new Promise<void>(resolve => { acknowledge = resolve; });
    }
    return response;
  });
  let dispose = async () => {};
  try {
    const hooks = new Map<string,Function>();
    const register = async (name:string, fn:Function) => { hooks.set(name,fn); return {dispose:async () => {}}; };
    const v1 = createV1Hooks({directory});
    if (version === 2) dispose = await setupV2({location:{directory}, tool:{hook:register}, session:{hook:register}} as any);
    const prompt = (text:string, id:string) => version === 1
      ? v1['chat.message']({sessionID},{message:{sessionID,role:'user',id},parts:[{type:'text',text}]})
      : hooks.get('prompt')!({sessionID,messageID:id,prompt:{text}});
    const before = (id:string, tool = 'write') => version === 1
      ? v1['tool.execute.before']({sessionID,callID:id,tool})
      : hooks.get('execute.before')!({sessionID,id,tool,input:{path:source}});
    const after = (id:string, tool = 'write') => version === 1
      ? v1['tool.execute.after']({sessionID,callID:id,tool,args:{path:source}},{title:'',output:'ok',metadata:{}})
      : hooks.get('execute.after')!({sessionID,id,tool,input:{path:source},status:'completed',result:{content:[{type:'text',text:'ok'}]}});
    await prompt('Write a report','msg-first');
    await before('created'); await after('created'); await after('created');
    await after('unpaired');
    await before('different-name'); await after('different-name','edit');
    await before('ambiguous'); await before('ambiguous','edit'); await after('ambiguous','edit');
    await before('prior');
    const waitingPrompt = prompt('wait for acknowledgement','msg-late');
    await waiting;
    await before('late');
    await prompt('<private>new turn</private>','msg-private');
    acknowledge!(); await waitingPrompt;
    await after('prior'); await after('late');
    for (const [id,text] of [['old','older worker'], ['stale','stale receipt'], ['msg-first','reuse id with different request'], ['', 'missing native id']]) {
      await prompt(text,id); await before('unconfirmed'); await after('unconfirmed');
    }
    expect(captures.mock.calls.map(([input]) => input.toolUseId)).toEqual(['created']);
    const entries = await spooledEntries('library_outputs');
    expect(entries).toHaveLength(1);
    const payload = entries[0].payload as LibraryOutputsPayload;
    const first = store.db.query('SELECT id, created_at_epoch FROM user_prompts WHERE native_prompt_id=?').get('msg-first') as {id:number; created_at_epoch:number};
    expect(payload.requestStartedAtEpoch).toBe(first.created_at_epoch);
    expect(payload.files[0].sourcePath).toBe(source);
    const policy = {principal:{deviceId:'worker',readerId:'reader'},capture:true,media:false,share:false};
    expect(registerLibraryOutputs(store,payload,policy).registered).toBe(1);
    expect(store.db.query('SELECT prompt_id FROM library_output_details').get()).toEqual({prompt_id:first.id});
  } finally {
    await dispose(); clock.mockRestore(); captures.mockRestore(); fetch.mockRestore();
    for (const row of store.db.query('SELECT id FROM sdk_sessions').all() as {id:number}[]) manager.removeSessionImmediate(row.id);
    store.close(); spool.restore();
    for (const key of ['CLAUDE_MEM_DELIVERABLES_ENABLED','CLAUDE_MEM_MEDIA_CAPTURE_ENABLED']) {
      if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
    resetHookSettingsCacheForTesting();
  }
});
