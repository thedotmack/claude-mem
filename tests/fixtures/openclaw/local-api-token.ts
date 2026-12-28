import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Runs with its own home: Bun fixes homedir() when the process starts.
const home = process.argv[2];
assert.equal(homedir(), home);
const PORT = 38123;
const token = { CLAUDE_MEM_LOCAL_API_TOKEN: ' owned-token ' };
const port = { CLAUDE_MEM_WORKER_PORT: String(PORT) };
const elsewhere = { CLAUDE_MEM_DATA_DIR: '~/memory data' };

function save(folder: string, settings: Record<string, unknown>) {
  mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, folder, 'settings.json'), '\uFEFF' + JSON.stringify(settings));
}

let requests: Array<{ path: string; token: string | null }> = [];
globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
  const path = new URL(input).pathname;
  requests.push({ path, token: new Headers(init.headers).get('x-claude-mem-token') });
  if (path !== '/stream') return Response.json({});
  // The feed stays open until the plugin stops; ending it would start the one-second reconnect wait.
  return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('feed closed'))));
}) as typeof fetch;

const { default: register } = await import(process.env.CLAUDE_MEM_OPENCLAW_MODULE || '../../../openclaw/src/index.ts');

async function tokensSent(workerHost: string | undefined, home: Record<string, unknown>, dataDir: Record<string, unknown> = {}) {
  save('.claude-mem', home);
  save('memory data', dataDir);
  requests = [];
  const hooks = new Map<string, Function>();
  let service: any;
  register({ id: 'owned', name: 'owned', source: 'owned', config: {}, pluginConfig: { workerHost, workerPort: PORT, observationFeed: { enabled: true, channel: 'telegram', to: '1' } }, logger: { info() {}, warn() {}, error() {} }, runtime: { version: '2026.11.2', channel: {} }, registerService(value: any) { service = value; }, registerCommand() {}, on(name: string, handler: Function) { hooks.set(name, handler); } } as any);
  const ctx = { sessionKey: 'owned-session', agentId: 'owned-agent', workspaceDir: homedir() };
  await hooks.get('gateway_start')!({}, {});
  await hooks.get('before_prompt_build')!({ prompt: 'owned prompt', currentUserMessage: 'owned prompt', messages: [] }, ctx);
  await hooks.get('after_tool_call')!({ toolName: 'read', params: { path: 'a.ts' }, result: 'owned result' }, ctx);
  await hooks.get('agent_end')!({ messages: [{ role: 'assistant', content: 'owned answer' }] }, ctx);
  await service.start({});
  await service.stop({});
  // One of each kind of worker request: awaited and unawaited posts, a read, and the feed.
  for (const path of ['/api/sessions/init', '/api/sessions/observations', '/api/context/inject', '/stream']) {
    assert.ok(requests.some(request => request.path === path), `${path} was not requested`);
  }
  return [...new Set(requests.map(request => request.token))];
}

for (const host of [undefined, '127.0.0.1', 'localhost', '::1', '[::1]']) {
  assert.deepEqual(await tokensSent(host, { ...token, ...port }), ['owned-token'], `loopback host ${host}`);
}
assert.deepEqual(await tokensSent(undefined, { env: { ...token, CLAUDE_MEM_WORKER_PORT: PORT } }), ['owned-token'], 'settings under env');
assert.deepEqual(await tokensSent(undefined, { ...elsewhere, ...port }, token), ['owned-token'], 'token in the data directory');

for (const host of ['host.docker.internal', 'worker.example.com', '127.0.0.1.example.com', '192.168.1.20']) {
  assert.deepEqual(await tokensSent(host, { ...token, ...port }), [null], `other machine ${host}`);
}
assert.deepEqual(await tokensSent(undefined, { ...token, CLAUDE_MEM_WORKER_PORT: '38124' }), [null], 'another loopback port');
assert.deepEqual(await tokensSent(undefined, { ...elsewhere, ...port, ...token }), [null], 'token the worker does not read');
assert.deepEqual(await tokensSent(undefined, port), [null], 'no token');
process.exit(0);
