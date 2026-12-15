// SPDX-License-Identifier: Apache-2.0
// bun scripts/endless-claude.mjs --demo | --live [--version]
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { sanitizeEnvForUserAgentLaunch } from '../src/supervisor/env-sanitizer.ts';

const [mode, ...args] = process.argv.slice(2);
const demo = mode === '--demo';
if ((!demo && mode !== '--live') || (demo && args.length)) {
  console.error('Usage: bun scripts/endless-claude.mjs --demo | --live [--version]');
  process.exit(2);
}
const claude = Bun.which('claude');
if (!claude) throw Error('Install Claude Code first.');
if (!demo && (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ||
    process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_BASE_URL ||
    process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX || process.env.CLAUDE_CODE_USE_FOUNDRY ||
    process.env.ANTHROPIC_CUSTOM_HEADERS || process.env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR)) {
  throw Error('Use a direct Anthropic API key in a clean shell. Subscription or custom provider routing is not supported.');
}
// No arbitrary flag forwarding. Explicit plugins can execute code even with --restricted.
if (!demo && (args.length > 1 || (args.length === 1 && args[0] !== '--version'))) {
  throw Error('Use --live for a fresh conversation, or --live --version to check startup.');
}
const scratch = mkdtempSync(join(tmpdir(), 'endless-claude-'));
const session = randomUUID();
let upstream, service, child;
const raw = 'original-tool-output-84f7';
const row = '#61 Read the sample file. The launch color is teal.';
const follow = 'Which launch color did you find?';
const seen = [];
const file = join(scratch, 'sample.txt');
// Retain the live shell environment. Restricted mode excludes file-based settings.
// The scripted offline run must never inherit credentials from that shell.
const env = { ...(demo ? {} : sanitizeEnvForUserAgentLaunch(process.env)), HOME: demo ? scratch : process.env.HOME, PATH: process.env.PATH,
  CLAUDE_CONFIG_DIR: demo ? join(scratch, '.claude') : (process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME, '.claude')),
  ANTHROPIC_API_KEY: demo ? 'offline-fixture-key' : process.env.ANTHROPIC_API_KEY,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', TERM: process.env.TERM || 'xterm' };

for (const name of Object.keys(env)) {
  if (/^CLAUDE_CODE_PLUGIN_/i.test(name)) delete env[name];
}
// Keep the Claude-to-gateway hop local even with a shell proxy.
env.no_proxy = env.NO_PROXY = [env.no_proxy, env.NO_PROXY, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');

function fixture() {
  // A conflicting project setting must not divert either CLI invocation.
  mkdirSync(join(scratch, '.claude'), {recursive:true});
  writeFileSync(join(scratch, '.claude', 'settings.json'), JSON.stringify({
    env:{ANTHROPIC_BASE_URL:'http://127.0.0.1:1',ANTHROPIC_CUSTOM_HEADERS:'x-wrong: test'}
  }));
  writeFileSync(file, 'Launch color: teal.\n' + (raw+'\n').repeat(260));
  return Bun.serve({hostname:'127.0.0.1', port:0, async fetch(req) {
    if (!new URL(req.url).pathname.endsWith('/v1/messages')) return new Response('No such endpoint', {status:404});
    const data = await req.json();
    const history = JSON.stringify(data.messages);
    seen.push(history);
    const read = seen.length === 1;
    const msg = {type:'message', id:'msg_demo'+seen.length, model:data.model, role:'assistant',
      content:[], stop_reason:null, stop_sequence:null, usage:{input_tokens:100, output_tokens:0}};
    const events = [
      {type:'message_start', message:msg},
      {type:'content_block_start', index:0, content_block:read ?
        {type:'tool_use', id:'toolu_demo', name:'Read', input:{}} : {type:'text',text:''}},
      {type:'content_block_delta', index:0, delta:read ?
        {type:'input_json_delta',partial_json:JSON.stringify({file_path:file})} :
        {type:'text_delta',text:history.includes(follow)?'Teal.':'I read the sample.'}},
      {type:'content_block_stop',index:0},
      {type:'message_delta',delta:{stop_reason:read?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:10}},
      {type:'message_stop'}
    ];
    return new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}});
  }});
}

async function launch(argv) {
  child = Bun.spawn([claude, '--bare', '--restricted', '--strict-mcp-config', ...argv], {cwd:demo?scratch:process.cwd(), env,
    stdin:demo?'ignore':'inherit', stdout:demo?'pipe':'inherit', stderr:'inherit'});
  const timer = demo ? setTimeout(()=>child.kill(), 45000) : undefined;
  try {
    const output = demo ? await new Response(child.stdout).text() : '';
    const code = await child.exited;
    if (code) throw Error('Claude exited with '+code+' '+output.slice(0,240));
    return output;
  } finally { clearTimeout(timer); }
}

try {
  if (demo) {
    process.env.CLAUDE_MEM_TELEMETRY_ENABLED = 'false';
    process.env.HOME = scratch;
    process.env.CLAUDE_MEM_DATA_DIR = join(scratch, '.claude-mem');
    mkdirSync(process.env.CLAUDE_MEM_DATA_DIR);
    upstream = fixture();
  }
  const {WireGatewayService} = await import('../src/services/wire-gateway/WireGatewayService.ts');
  const {WireObservationLookup} = await import('../src/services/wire-gateway/endless/observation-lookup.ts');
  const {addWireGatewayRoute} = await import('../src/services/wire-gateway/routes.ts');
  const {assertWireGatewayBun} = await import('../src/services/wire-gateway/config.ts');
  assertWireGatewayBun();
  if (!demo) {
    const {buildWorkerUrl} = await import('../src/shared/worker-utils.ts');
    const url = new URL(buildWorkerUrl('/api/wire/tool-observations'));
    if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname)) throw Error('Use a local worker.');
    const {requestJsonDirectly} = await import('../src/services/wire-gateway/direct-http.ts');
    const probe = await requestJsonDirectly({url:url.href, method:'POST', timeoutMs:3000,
      jsonBody:{contentSessionId:session,platformSource:'claude-code',toolUseIds:[]}});
    if (probe?.statusCode !== 200 || !Array.isArray(probe.body?.observations)) throw Error('Start a Wire-compatible worker first.');
  }
  const routesFilePath = join(scratch, 'routes.json');
  addWireGatewayRoute({routeId:'endless',agentId:'claude-code',upstreamBaseUrl:demo?
    'http://127.0.0.1:'+upstream.port:'https://api.anthropic.com',captureSource:demo?'native':'wire'},routesFilePath);
  const observationLookup = demo ? new WireObservationLookup({missBackoffBaseMs:0,
    async fetchToolObservations({toolUseIds}) {
      return seen.length>=2 && toolUseIds.includes('toolu_demo') ?
        new Map([['toolu_demo',[{observationId:61,row}]]]) : new Map();
    }}) : undefined;
  service = new WireGatewayService({host:'127.0.0.1',port:0,routesFilePath,
    drainTimeoutMs:3000,maxRequestBytes:64*1024*1024,retentionDays:1,
    recordingForcedOff:true,forwardSubscriptionSignIns:false,outboundRedaction:false,
    persistRuntimeState:false,serveMcp:false,otlp:false,observationLookup,
    capture:demo?{eventSink:{emit(){}},recordingCleanupIntervalMs:0}:undefined,
    rewriteSettings:{CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE:'true',
      CLAUDE_MEM_WIRE_GATEWAY_DURABLE_HEADER:'false',CLAUDE_MEM_WIRE_GATEWAY_MEMORY_INJECTION:'false',
      CLAUDE_MEM_WIRE_GATEWAY_MEMORY_SEARCH_TOOL:'false'}});
  await service.start();
  env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:'+service.port+'/r/endless';
  env.ANTHROPIC_CUSTOM_HEADERS = 'x-claude-mem-session: '+session;
  if (demo) {
    const opts = ['--tools','Read','--allowedTools','Read','--model','sonnet','--max-turns','3'];
    await launch(['-p','Read '+file+' once.', '--session-id',session,...opts]);
    await launch(['-p',follow,'--resume',session,...opts]);
    const last=seen.at(-1);
    const transcript=readdirSync(scratch,{recursive:true}).find(p=>p.endsWith(session+'.jsonl'));
    const proof={requests:seen.length,rawBeforeObservation:seen.some(x=>x.includes(raw)),
      originalInTranscript:!!transcript && readFileSync(join(scratch,transcript),'utf8').includes(raw),
      observationInFollowUp:last?.includes(row),rawInFollowUp:last?.includes(raw),questionIntact:last?.includes(follow)};
    console.log(JSON.stringify(proof,null,2));
    assert(proof.rawBeforeObservation && proof.originalInTranscript && proof.observationInFollowUp &&
      !proof.rawInFollowUp && proof.questionIntact, 'The relay did not prove a clean fold.');
  } else {
    console.error('Endless preview. Direct API billing and local worker observation costs apply. Raw wire recording off.');
    await launch(args);
  }
} finally {
  try { await service?.stop(); } finally {
    upstream?.stop(true);
    rmSync(scratch,{recursive:true,force:true});
  }
}
