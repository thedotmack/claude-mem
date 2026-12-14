import { test, expect } from 'bun:test';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ingestHookSpoolEntry } from '../../src/services/worker/hook-spool-drain.js';
import { setIngestContext, requireIngestContext, type IngestContext } from '../../src/services/worker/http/shared.js';

// Load the same single-file extension the OMP installer copies into the user's hooks/pre.
// The test sidecar uses the real bounded scope reducer and records calls at its producer boundary.
test('the installed OMP hook binds each successful result to its current public call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'omp-library-hook-'));
  const scripts = join(root, 'plugins/marketplaces/thedotmack/plugin/scripts');
  const pre = join(root, 'agent/hooks/pre');
  const captured = join(root, 'capture.jsonl');
  const originalFetch = globalThis.fetch;
  const configKeys = ['CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_MEM_RUNTIME', 'CLAUDE_MEM_INTERNAL',
    'CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_WORKER_HOST', 'CLAUDE_MEM_WORKER_PORT', 'CLAUDE_MEM_WORKER_URL',
    'CLAUDE_MEM_WORKER_INGEST_TOKEN', 'CLAUDE_MEM_SERVER_URL', 'CLAUDE_MEM_SERVER_API_KEY', 'CLAUDE_MEM_SERVER_PROJECT_ID'] as const;
  const old = configKeys.map(key => process.env[key]);
  try {
    mkdirSync(scripts, { recursive: true });
    mkdirSync(pre, { recursive: true });
    writeFileSync(captured, '');
    copyFileSync(resolve(import.meta.dir, '../../omp/hooks/claude-mem.ts'), join(pre, 'claude-mem.ts'));
    const helper = resolve(import.meta.dir, '../../src/integrations/native-library-output.ts');
    writeFileSync(join(scripts, 'library-producer.cjs'), `
      exports.NativeLibraryTurns = require(${JSON.stringify(helper)}).NativeLibraryTurns;
      exports.captureNativeLibraryOutput = async (input, target) => {
        require('node:fs').appendFileSync(${JSON.stringify(captured)}, JSON.stringify({input, target}) + '\\n');
      };
    `);
    process.env.CLAUDE_CONFIG_DIR = root;
    delete process.env.CLAUDE_PLUGIN_ROOT;
    delete process.env.CLAUDE_MEM_INTERNAL;
    Object.assign(process.env, { CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_DATA_DIR: root,
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_PORT: '43876', CLAUDE_MEM_WORKER_INGEST_TOKEN: 'first-token' });
    const accepted = new Map<string, number>();
    const serverProof = 'b'.repeat(64);
    let hold: (() => void) | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/init') && body.prompt === 'delayed public turn') await new Promise<void>(release => { hold = release; });
      const prompt = body.prompt ?? body.metadata?.prompt;
      const stamp = body.eventOccurredAtEpochMs ?? body.turnStartedAtEpoch;
      if (prompt === 'older worker') return Response.json({sessionDbId:1});
      if (prompt === 'conflicting receipt') return Response.json({sessionDbId:1, requestStartedAtEpoch:stamp+1});
      if (body.bindLibraryRequest === true) accepted.set(prompt,stamp);
      if (url.endsWith('/v1/sessions/start') && body.bindLibraryRequest === true) {
        return Response.json({
          session: { id: 'server-session', projectId: body.projectId, contentSessionId: body.contentSessionId, platformSource: body.platformSource },
          requestStartedAtEpoch: stamp, submittedAtEpoch: stamp, nativePromptId: body.nativePromptId, serverRequestProof: serverProof,
        });
      }
      return Response.json({ sessionDbId: 1, requestStartedAtEpoch: accepted.get(prompt) });
    }) as typeof fetch;
    const { default: register } = await import(pathToFileURL(join(pre, 'claude-mem.ts')).href);
    const handlers = new Map<string, Function>();
    register({ on: (name: string, fn: Function) => handlers.set(name, fn) });
    const invoke = (event: string, payload: object, cwd = root) => handlers.get(event)!(payload, { cwd });
    const prompt = (text: string) => invoke('before_agent_start', { prompt: text });
    const call = (id: string) => invoke('tool_call', { toolCallId: id, toolName: 'write', input: { path: id + '.pdf' } });
    const result = (id: string, error = false, name = 'write') => invoke('tool_result', {
      toolCallId: id, toolName: name, input: { path: id + '.pdf' }, content: [{ type: 'text', text: 'written' }], isError: error,
    });
    const drain = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
    await invoke('session_start', {});
    await prompt('write the review');
    await drain();
    Object.assign(process.env, { CLAUDE_MEM_WORKER_HOST: 'changed.invalid', CLAUDE_MEM_WORKER_PORT: '8888',
      CLAUDE_MEM_WORKER_URL: 'https://changed.invalid', CLAUDE_MEM_WORKER_INGEST_TOKEN: 'changed-token' });
    await call('public');
    await result('public');
    await result('public');
    await result('unpaired');
    await call('failed');
    await result('failed', true);
    await call('mismatch');
    await result('mismatch', false, 'edit');
    await result('mismatch');
    await call('ambiguous');
    await invoke('tool_call', {toolCallId:'ambiguous',toolName:'edit',input:{path:'ambiguous.pdf'}});
    await result('ambiguous');
    await drain();
    for (const text of ['older worker', 'conflicting receipt']) {
      await prompt(text); await drain(); await call(text); await result(text); await drain();
    }
    await call('prior');
    await prompt('<private>private turn</private>');
    await result('prior');
    await call('private');
    await prompt('new public turn');
    await result('private');
    await prompt('delayed public turn');
    await call('late');
    await result('late');
    await drain();
    expect(hold).toBeDefined();
    await prompt('<private>roll over before init acknowledgement</private>');
    hold!();
    await drain();
    Object.assign(process.env, { CLAUDE_MEM_RUNTIME: 'server', CLAUDE_MEM_SERVER_URL: 'https://initial.invalid',
      CLAUDE_MEM_SERVER_API_KEY: 'initial-key', CLAUDE_MEM_SERVER_PROJECT_ID: 'initial-project' });
    await invoke('session_start', {});
    await prompt('server turn');
    await drain();
    Object.assign(process.env, { CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_SERVER_URL: 'https://changed.invalid',
      CLAUDE_MEM_SERVER_API_KEY: 'changed-key', CLAUDE_MEM_SERVER_PROJECT_ID: 'changed-project' });
    await call('server');
    await result('server');
    await drain();
    const calls = readFileSync(captured, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(calls.map(c => c.input.toolUseId)).toEqual(['public', 'server']);
    expect(calls[0].input.requestStartedAtEpoch).toBe(accepted.get('write the review'));
    expect(calls[1].input.requestStartedAtEpoch).toBe(accepted.get('server turn'));
    expect(calls[1].input.serverLibraryGrant).toEqual({
      at: accepted.get('server turn'), proof: serverProof, receiver: expect.stringMatching(/^native-server:[0-9a-f]{64}$/),
    });
    expect([...accepted.values()].every(Number.isSafeInteger)).toBe(true);
    expect(calls[0].target).toMatchObject({ mode: 'worker', host: '127.0.0.1', port: 43876, url: '', ingestToken: 'first-token', dataDir: root });
    expect(calls[1].target).toMatchObject({ mode: 'server', baseUrl: 'https://initial.invalid', apiKey: 'initial-key', projectId: 'initial-project', dataDir: root });
    expect(calls[0].input).toMatchObject({ platform: 'omp', cwd: root, toolName: 'Write', nativeToolName: 'write', toolInput: { path: 'public.pdf' } });
    Object.assign(process.env, {CLAUDE_MEM_RUNTIME:'worker', CLAUDE_MEM_WORKER_HOST:'127.0.0.1',
      CLAUDE_MEM_WORKER_PORT:'43876', CLAUDE_MEM_WORKER_URL:'http://127.0.0.1:43876/'});
    await invoke('session_start', {});
    await prompt('save through the configured tunnel'); await drain();
    await call('tunnel'); await result('tunnel'); await drain();
    process.env.CLAUDE_MEM_WORKER_URL='https://other.invalid';
    await invoke('session_start', {});
    await prompt('inconsistent endpoint'); await drain();
    await call('other'); await result('other'); await drain();
    const routed = readFileSync(captured,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    expect(routed.map(c=>c.input.toolUseId)).toEqual(['public','server','tunnel']);
    expect(routed[2].target).toMatchObject({url:'http://127.0.0.1:43876',transport:'http',ingestToken:'changed-token'});
  } finally {
    globalThis.fetch = originalFetch;
    configKeys.forEach((key, i) => { if (old[i] === undefined) delete process.env[key]; else process.env[key] = old[i]; });
    rmSync(root, { recursive: true, force: true });
  }
});


test('the installed producer delivers a local OMP file to the worker without an ingest token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'omp-installed-local-'));
  const pre = join(root, 'agent/hooks/pre');
  const scripts = join(root, 'plugins/marketplaces/thedotmack/plugin/scripts');
  const data = join(root, 'data');
  const project = join(root, 'project');
  const source = join(project, 'report.bin');
  const store = new SessionStore(':memory:');
  const originalFetch = globalThis.fetch;
  const env = {...process.env};
  let previous: IngestContext | undefined;
  try {
    try { previous = requireIngestContext(); } catch { /* First local worker in this test process. */ }
    for (const dir of [pre, scripts, data, project]) mkdirSync(dir, {recursive: true});
    for (const name of ['library-producer.cjs', 'hook-service.cjs']) {
      copyFileSync(resolve(import.meta.dir, '../../plugin/scripts', name), join(scripts, name));
    }
    copyFileSync(resolve(import.meta.dir, '../../omp/hooks/claude-mem.ts'), join(pre, 'claude-mem.ts'));
    writeFileSync(source, 'saved');
    Object.assign(process.env, {CLAUDE_CONFIG_DIR:root, CLAUDE_MEM_DATA_DIR:data, CLAUDE_MEM_RUNTIME:'worker',
      CLAUDE_MEM_WORKER_HOST:'127.0.0.1', CLAUDE_MEM_WORKER_PORT:'43876', CLAUDE_MEM_DELIVERABLES_ENABLED:'true',
      CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'false', CLAUDE_MEM_OBSERVER_ENABLED:'false', CLAUDE_MEM_TELEMETRY:'false'});
    for (const key of ['CLAUDE_PLUGIN_ROOT','CLAUDE_MEM_WORKER_INGEST_TOKEN','CLAUDE_MEM_WORKER_URL','CLAUDE_MEM_INTERNAL']) delete process.env[key];
    store.setLocalSyncDeviceId('worker');
    setIngestContext({
      dbManager: {getSessionStore: () => store, getCloudSync: () => undefined},
      libraryPolicy: () => ({principal:{deviceId:'worker',readerId:'reader'},capture:true,media:false,share:false}),
    } as unknown as IngestContext);
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/api/sessions/init')) {
        const body = JSON.parse(String(init.body));
        const session = store.createSDKSession(body.contentSessionId, 'project', body.prompt, undefined, 'omp');
        store.saveUserPrompt(body.contentSessionId, 1, body.prompt, session, undefined, undefined, body.telemetryPromptEpochMs);
        expect(body.bindLibraryRequest).toBe(true);
        return Response.json({sessionDbId:session, requestStartedAtEpoch:body.eventOccurredAtEpochMs});
      }
      return Response.json({});
    }) as typeof fetch;
    const {default:register} = await import(pathToFileURL(join(pre,'claude-mem.ts')).href);
    const handlers = new Map<string,Function>();
    register({on:(name:string, fn:Function) => handlers.set(name,fn)});
    const emit = (name:string, event:object) => handlers.get(name)!(event,{cwd:project});
    await emit('session_start',{});
    await emit('before_agent_start',{prompt:'Save the report.'});
    const call = {toolName:'write',toolCallId:'live-call',input:{path:source}};
    await emit('tool_call',call);
    await emit('tool_result',{...call,content:[{type:'text',text:'OK'}],isError:false});
    const spool = join(data,'state','hook-spool');
    let filename: string | undefined;
    const until = Date.now()+3000;
    while (!filename && Date.now()<until) {
      if (existsSync(spool)) filename = readdirSync(spool).find(name => name.startsWith('library_outputs-'));
      if (!filename) await Bun.sleep(15);
    }
    expect(filename).toBeDefined();
    const entry = JSON.parse(readFileSync(join(spool,filename!), 'utf8'));
    expect(entry.payload.workerScope).toBeUndefined();
    expect(entry.payload.requestStartedAtEpoch).toBe((store.db.query('SELECT created_at_epoch FROM user_prompts').get() as {created_at_epoch:number}).created_at_epoch);
    expect(entry.payload.files[0].sourcePath).toBe(source);
    expect(await ingestHookSpoolEntry(entry, () => {})).toBe(true);
    expect(store.db.query('SELECT title, source_path FROM deliverables').all()).toEqual([{title:'report.bin',source_path:source}]);
  } finally {
    if (previous) setIngestContext(previous);
    store.close();
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env,env);
    rmSync(root,{recursive:true,force:true});
  }
});
