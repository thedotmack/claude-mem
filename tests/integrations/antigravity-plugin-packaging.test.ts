import { afterEach, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  findInstalledMarketplacePlugin,
  isInstallerOwnedPlugin,
} from '../../src/services/integrations/AntigravityCliHooksInstaller.js';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'packages', 'antigravity-plugin');
const HOOK_RUNNER = path.join(PLUGIN_ROOT, 'scripts', 'hook-runner.cjs');
const MCP_SERVER = path.join(PLUGIN_ROOT, 'scripts', 'mcp-server.cjs');
const ROOT_PKG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function startStubServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('No bound port'));
      servers.push(server);
      resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
    server.on('error', reject);
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('WS-2: packages/antigravity-plugin Marketplace bundle contract', () => {
  it('ships schema-compliant plugin.json with Marketplace-safe slug "cmem" and displayName', () => {
    const manifest = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    expect(manifest.$schema).toBe('https://antigravity.google/schemas/v1/plugin.json');
    expect(manifest.name).toBe('cmem');
    expect(manifest.displayName).toBe('CMEM — Persistent Agent Memory');
    expect(manifest.version).toBe(ROOT_PKG.version);
    expect(manifest.name).not.toMatch(/^(?:antigravity|gemini|claude|cursor)/i);
    expect(manifest.displayName).not.toMatch(/^(?:antigravity|gemini|claude|cursor)/i);
    expect(Array.isArray(manifest.suggestedPrompts)).toBe(true);
    expect(manifest.suggestedPrompts.length).toBeGreaterThan(0);
    expect(manifest.suggestedPrompts.length).toBeLessThanOrEqual(3);

    const logoPath = path.join(PLUGIN_ROOT, manifest.logo);
    expect(existsSync(logoPath)).toBe(true);
    const svg = readFileSync(logoPath, 'utf8');
    expect(svg).toContain('viewBox="0 0 128 128"');
    expect(existsSync(path.join(PLUGIN_ROOT, 'README.md'))).toBe(true);
  });

  it('contains zero hardcoded user or runtime paths across all manifests', () => {
    const files = [
      'plugin.json',
      'hooks.json',
      'mcp_config.json',
      'sidecars/worker/sidecar.json',
    ];
    for (const rel of files) {
      const content = readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
      expect(content).not.toMatch(/\/Users\//);
      expect(content).not.toMatch(/C:\\\\/);
      expect(content).not.toMatch(/\.bun/);
      expect(content).not.toMatch(/\.aic-node/);
    }
  });

  it('configures portable relative hooks.json and eager core tools in mcp_config.json', () => {
    const hooks = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'hooks.json'), 'utf8'));
    expect(Object.keys(hooks)).toEqual(['cmem']);
    const cmem = hooks.cmem;
    expect(Object.keys(cmem)).toEqual(['SessionStart', 'PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop']);
    expect(cmem.PreToolUse).toBeUndefined();
    expect(cmem.SessionStart[0].command).toBe('node ./scripts/hook-runner.cjs antigravity context');
    expect(cmem.PreInvocation[0].command).toBe('node ./scripts/hook-runner.cjs antigravity session-init');
    expect(cmem.PostToolUse[0].hooks[0].command).toBe('node ./scripts/hook-runner.cjs antigravity observation');
    expect(cmem.PostInvocation[0].command).toBe('node ./scripts/hook-runner.cjs antigravity observation');
    expect(cmem.Stop[0].command).toBe('node ./scripts/hook-runner.cjs antigravity summarize');

    const mcp = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
    const entry = mcp.mcpServers.cmem;
    expect(entry.command).toBe('node');
    expect(entry.args).toEqual(['${PLUGIN_ROOT}/scripts/mcp-server.cjs']);
    expect(entry.env).toEqual({
      CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity',
    });
    // Google's Marketplace pre-publish checklist forbids duplicating PLUGIN_ROOT / PLUGIN_DATA in env.
    for (const [k, v] of Object.entries(entry.env as Record<string, string>)) {
      expect(k).not.toMatch(/PLUGIN_(?:ROOT|DATA)/);
      expect(v).not.toContain('${PLUGIN_ROOT}');
      expect(v).not.toContain('${PLUGIN_DATA}');
    }
    expect(entry.tools).toEqual({
      search: { eager: true },
      timeline: { eager: true },
      get_observations: { eager: true },
      save_memory: { eager: true },
    });

    // Native PLUGIN_DATA exported by Antigravity is read directly by worker-bootstrap.cjs.
    const boot = require(path.join(PLUGIN_ROOT, 'scripts', 'worker-bootstrap.cjs'));
    const expectedDataDir = path.resolve('/tmp/cmem-native-plugin-data');
    expect(boot.resolvePluginDataDir({ PLUGIN_DATA: expectedDataDir })).toBe(expectedDataDir);
  });

  it('bundles always-on rule, 3 skills, read-only subagent, and executable scripts', () => {
    const requiredFiles = [
      'rules/AGENTS.md',
      'skills/mem-search/SKILL.md',
      'skills/remember/SKILL.md',
      'skills/memory-review/SKILL.md',
      'agents/memory-researcher.md',
      'scripts/hook-runner.cjs',
      'scripts/mcp-server.cjs',
      'scripts/worker-bootstrap.cjs',
      'sidecars/worker/sidecar.json',
      'sidecars/worker/run-worker.cjs',
    ];
    for (const rel of requiredFiles) {
      expect(existsSync(path.join(PLUGIN_ROOT, rel))).toBe(true);
    }

    if (process.platform !== 'win32') {
      for (const rel of ['scripts/hook-runner.cjs', 'scripts/mcp-server.cjs', 'scripts/worker-bootstrap.cjs', 'sidecars/worker/run-worker.cjs']) {
        const mode = statSync(path.join(PLUGIN_ROOT, rel)).mode & 0o777;
        expect(mode & 0o111).toBeGreaterThan(0);
      }
    }
  });

  it('passes agy plugin validate --strict --json with 0 errors and 0 warnings when agy is installed', () => {
    const probe = spawnSync('agy', ['--version'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
      return;
    }
    const result = spawnSync('agy', ['plugin', 'validate', '--strict', '--json', PLUGIN_ROOT], { encoding: 'utf8' });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.name).toBe('cmem');
    expect(report.components).toEqual({
      agents: 1,
      hooks: 1,
      mcpServers: 1,
      rules: 1,
      sidecars: 1,
      skills: 3,
      themes: 0,
    });
    const errorsOrWarnings = (report.findings ?? []).filter(
      (f: { severity?: string }) => f.severity === 'error' || f.severity === 'warning',
    );
    expect(errorsOrWarnings).toEqual([]);
  });
});

function runNodeAsync(
  args: string[],
  input: string,
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', reject);
    child.on('close', status => {
      resolve({
        status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
    child.stdin.end(input);
  });
}

describe('WS-2: portable hook-runner.cjs pure-Node E2E behavior', () => {
  function runHook(event: string, payload: Record<string, unknown>, envOverrides: Record<string, string>) {
    return runNodeAsync([HOOK_RUNNER, 'antigravity', event], JSON.stringify(payload), {
      PATH: process.env.PATH || '',
      HOME: envOverrides.HOME || makeTempDir('cmem-hook-home-'),
      CMEM_DISABLE_AUTO_BOOTSTRAP: '1',
      ...envOverrides,
    });
  }

  it('fails open with strict protojson when worker is unreachable and spools locally', async () => {
    const home = makeTempDir('cmem-failopen-');
    const pluginData = path.join(home, 'plugin-data');
    const env = {
      HOME: home,
      CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
      CMEM_PLUGIN_DATA: pluginData,
      CLAUDE_MEM_WORKER_PORT: '1',
    };

    const start = await runHook('context', { conversationId: 'c-1', workspacePaths: ['/tmp/repo'] }, env);
    expect(start.status).toBe(0);
    expect(JSON.parse(start.stdout)).toEqual({});

    const stop = await runHook('summarize', { conversationId: 'c-1', workspacePaths: ['/tmp/repo'], terminationReason: 'NO_TOOL_CALL' }, env);
    expect(stop.status).toBe(0);
    expect(JSON.parse(stop.stdout)).toEqual({ decision: '' });

    const obs = await runHook('observation', {
      conversationId: 'c-1',
      workspacePaths: ['/tmp/repo'],
      toolCall: { name: 'run_command', args: { CommandLine: 'echo ok' } },
      stepIdx: 1,
      result: 'ok',
    }, env);
    expect(obs.status).toBe(0);
    expect(JSON.parse(obs.stdout)).toEqual({});
    expect(readdirSync(path.join(pluginData, 'spool')).length).toBe(1);
  });

  it('enforces UI-noise skip, subagent suppression, workspace-less hygiene, secret redaction, size cap, and dedup against live worker', async () => {
    const received: Array<{ url: string; method: string; body: any }> = [];
    const stub = await startStubServer((req, body, res) => {
      received.push({ url: req.url || '', method: req.method || '', body: body ? JSON.parse(body) : null });
      if (req.url?.startsWith('/api/context/inject')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Recalled startup timeline');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });

    const home = makeTempDir('cmem-live-hook-');
    const pluginData = path.join(home, 'plugin-data');
    const env = {
      HOME: home,
      CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
      CMEM_PLUGIN_DATA: pluginData,
      CLAUDE_MEM_WORKER_URL: stub.url,
    };

    // 1. SessionStart on real workspace injects timeline.
    const ctx = await runHook('context', { conversationId: 'root-1', workspacePaths: ['/tmp/app'] }, env);
    expect(ctx.status).toBe(0);
    expect(JSON.parse(ctx.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: 'Recalled startup timeline' } }],
    });

    // 2. Subagent SessionStart is suppressed (0 worker calls).
    const beforeSub = received.length;
    const subCtx = await runHook('context', { conversationId: 'sub-1', rootConversationId: 'root-1', workspacePaths: ['/tmp/app'] }, env);
    expect(JSON.parse(subCtx.stdout)).toEqual({});
    expect(received.length).toBe(beforeSub);

    // 3. Workspace-less scratch SessionStart is suppressed (0 worker calls).
    const scratchCtx = await runHook('context', {
      conversationId: 'adhoc-1',
      workspacePaths: [],
      cwd: '/Users/u/.gemini/antigravity/brain/e4e71eec-6c00-4f86-9731-b66c19e213aa/scratch',
    }, env);
    expect(JSON.parse(scratchCtx.stdout)).toEqual({});
    expect(received.length).toBe(beforeSub);

    // 4. UI-noise tools produce 0 worker calls.
    for (const tool of [
      { name: 'update_focus', args: {} },
      { name: 'update_steps', args: {} },
      { name: 'manage_task', args: { Action: 'list' } },
      { name: 'mcp_cmem_cmem_search', args: { query: 'test' } },
    ]) {
      const r = await runHook('observation', { conversationId: 'root-1', workspacePaths: ['/tmp/app'], toolCall: tool, stepIdx: 10 }, env);
      expect(r.status).toBe(0);
    }
    expect(received.length).toBe(beforeSub);

    // 5. PostToolUse with secret + <private> + >8KB payload is redacted, stripped, capped, and deduplicated on replay.
    const fakeSecret = 'ghp_abcdef1234567890abcdef1234567890abcd';
    const payload = {
      conversationId: 'sub-2',
      rootConversationId: 'root-1',
      workspacePaths: ['/tmp/app'],
      toolCall: { name: 'run_command', args: { CommandLine: 'env' } },
      stepIdx: 7,
      result: `START ${fakeSecret} <private>PRIVATE_VAL</private> ${'Z'.repeat(12_000)} END`,
    };
    const obs1 = await runHook('observation', payload, env);
    const obs2 = await runHook('observation', payload, env); // exact replay -> deduped!
    expect(obs1.status).toBe(0);
    expect(obs2.status).toBe(0);
    expect(received.length).toBe(beforeSub + 1);
    const sent = received.at(-1)!.body;
    expect(sent.contentSessionId).toBe('root-1');
    expect(sent.agentId).toBe('sub-2');
    expect(sent.toolUseId).toBe('sub-2-step-7');
    expect(sent.tool_response).toContain('START');
    expect(sent.tool_response).toContain('END');
    expect(sent.tool_response).toContain('<elided reason="oversize" />');
    expect(sent.tool_response).not.toContain(fakeSecret);
    expect(sent.tool_response).not.toContain('PRIVATE_VAL');
  });

  it('forwards to Cloud Sync opt-in using ServerClient /v1/* schema when local worker is offline and handles a 50-tool burst cleanly', async () => {
    const cloudEvents: Array<{ url: string; body: any }> = [];
    const cloud = await startStubServer((req, body, res) => {
      if (req.headers.authorization !== 'Bearer cmem_test_key_1234567890123456') {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      const parsed = JSON.parse(body);
      cloudEvents.push({ url: req.url || '', body: parsed });
      if (req.url === '/v1/context') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ context: 'Cloud startup context' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"accepted":true}');
    });

    const home = makeTempDir('cmem-cloud-hook-');
    const pluginData = path.join(home, 'plugin-data');
    const env = {
      HOME: home,
      CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
      CMEM_PLUGIN_DATA: pluginData,
      CLAUDE_MEM_WORKER_PORT: '1',
      CMEM_API_KEY: 'cmem_test_key_1234567890123456',
      CMEM_CLOUD_URL: cloud.url,
      CMEM_PROJECT_ID: 'proj-cloud-1',
    };

    const r = await runHook('observation', {
      conversationId: 'cloud-1',
      workspacePaths: ['/tmp/app'],
      toolCall: { name: 'edit_file', args: { Path: '/tmp/app/a.ts' } },
      stepIdx: 1,
      result: 'edited',
    }, env);
    expect(r.status).toBe(0);
    expect(cloudEvents).toHaveLength(1);
    expect(cloudEvents[0].url).toBe('/v1/events');
    expect(cloudEvents[0].body.projectId).toBe('proj-cloud-1');
    expect(cloudEvents[0].body.sourceType).toBe('hook');
    expect(cloudEvents[0].body.eventType).toBe('tool_use');
    expect(cloudEvents[0].body.contentSessionId).toBe('cloud-1');
    expect(cloudEvents[0].body.payload.tool_name).toBe('edit_file');

    // Cloud-only SessionStart fetches POST /v1/context without touching localhost.
    const cloudCtx = await runHook('context', {
      conversationId: 'cloud-ctx-1',
      workspacePaths: ['/tmp/app'],
    }, { ...env, CMEM_CLOUD_ONLY: '1' });
    expect(cloudCtx.status).toBe(0);
    expect(JSON.parse(cloudCtx.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: 'Cloud startup context' } }],
    });

    // 50-tool burst directly via in-process handleHookEvent (fast + verifies 0 errors).
    const runner = require(HOOK_RUNNER);
    for (let i = 2; i <= 51; i++) {
      const out = await runner.handleHookEvent(
        'observation',
        {
          conversationId: 'burst-1',
          workspacePaths: ['/tmp/app'],
          toolCall: { name: i % 3 === 0 ? 'update_focus' : 'read_file', args: { Path: `/tmp/app/f${i}.ts` } },
          stepIdx: i,
          result: 'ok',
        },
        { env },
      );
      expect(out).toEqual({});
    }
    // 1 initial observation + 1 /v1/context + (50 tools minus 17 update_focus noise = 33) = 35.
    expect(cloudEvents).toHaveLength(35);
  });

  it('passes cwd to /api/context/inject, drops <private>-only prompts on session-init, and extracts array/system-reminder replies', async () => {
    const received: Array<{ url: string; method: string; body: any }> = [];
    const stub = await startStubServer((req, body, res) => {
      received.push({ url: req.url || '', method: req.method || '', body: body ? JSON.parse(body) : null });
      if (req.url?.startsWith('/api/context/inject')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Context from cwd');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });

    const home = makeTempDir('cmem-hook-edge-');
    const pluginData = path.join(home, 'plugin-data');
    const env = {
      HOME: home,
      CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
      CMEM_PLUGIN_DATA: pluginData,
      CLAUDE_MEM_WORKER_URL: stub.url,
    };

    // 1. SessionStart sends cwd (and omits platformSource when INCLUDE_ALL_SOURCES=true).
    const ctx = await runHook('context', {
      conversationId: 'cwd-check-1',
      workspacePaths: ['/tmp/my-worktree'],
    }, { ...env, CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'true' });
    expect(ctx.status).toBe(0);
    expect(JSON.parse(ctx.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: 'Context from cwd' } }],
    });
    const ctxUrl = new URL(received[0].url, 'http://127.0.0.1');
    expect(ctxUrl.pathname).toBe('/api/context/inject');
    expect(ctxUrl.searchParams.get('cwd')).toBe('/tmp/my-worktree');
    expect(ctxUrl.searchParams.get('projects')).toBeNull();
    expect(ctxUrl.searchParams.get('platformSource')).toBeNull();

    // 2. <private>-only prompt on session-init must NOT post an empty prompt row.
    const beforePriv = received.length;
    const privInit = await runHook('session-init', {
      conversationId: 'priv-only-1',
      workspacePaths: ['/tmp/my-worktree'],
      invocationNum: 0,
      lastUserInput: '<private>secret prompt only</private>',
    }, env);
    expect(privInit.status).toBe(0);
    expect(received.length).toBe(beforePriv);

    // 3. Array-block PLANNER_RESPONSE content is extracted with <system-reminder> stripped.
    const transcriptPath = path.join(home, 'transcript.jsonl');
    writeFileSync(transcriptPath, [
      JSON.stringify({ type: 'USER_INPUT', content: 'Fix the race' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        content: [
          { type: 'text', text: '<system-reminder>internal hint</system-reminder>Fixed the lock race.' },
          { type: 'text', text: 'All tests green.' },
        ],
      }),
    ].join('\n') + '\n');
    const stop = await runHook('summarize', {
      conversationId: 'array-reply-1',
      workspacePaths: ['/tmp/my-worktree'],
      terminationReason: 'NO_TOOL_CALL',
      transcriptPath,
    }, env);
    expect(stop.status).toBe(0);
    expect(JSON.parse(stop.stdout)).toEqual({ decision: '' });
    const summarizeCall = received.at(-1)!;
    expect(summarizeCall.url).toBe('/api/sessions/summarize');
    expect(summarizeCall.body.last_assistant_message).toBe('Fixed the lock race.\nAll tests green.');
  });
});

describe('WS-2: portable mcp-server.cjs pure-Node builtin MCP protocol', () => {
  it('serves initialize, tools/list (4 eager core tools), strict /api/memory/save schema, content unwrapping, and 4xx error reporting', async () => {
    const workerCalls: Array<{ method: string; url: string; body: any }> = [];
    const ALLOWED_SAVE_KEYS = new Set(['text', 'title', 'project', 'metadata', 'cwd']);
    const stub = await startStubServer((req, body, res) => {
      const parsed = body ? JSON.parse(body) : null;
      workerCalls.push({ method: req.method || '', url: req.url || '', body: parsed });

      if (req.url === '/api/memory/save') {
        // Enforce MemoryRoutes saveMemorySchema.strict(): reject any unknown top-level key!
        const unknownKeys = Object.keys(parsed || {}).filter(k => !ALLOWED_SAVE_KEYS.has(k));
        if (unknownKeys.length > 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Unrecognized key(s): ${unknownKeys.join(', ')}` }));
          return;
        }
        if (parsed.text === 'TRIGGER_400') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Shorten note before saving' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 42, saved: true }));
        return;
      }

      if (req.url?.startsWith('/api/search')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text: '# Search Index\n1. Auth decision' }] }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, url: req.url, body: parsed }));
    });

    const home = makeTempDir('cmem-mcp-test-');
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', method: 'initialized' }, // legacy notification without id must also produce no reply
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search', arguments: { query: 'auth', project: 'demo' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'save_memory', arguments: { title: 'Test runner', text: 'Use bun test', project: 'demo' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'save_memory', arguments: { text: 'TRIGGER_400', project: 'demo' } } },
    ];

    const run = await runNodeAsync(
      [MCP_SERVER],
      requests.map(r => JSON.stringify(r)).join('\n') + '\n',
      {
        PATH: process.env.PATH || '',
        HOME: home,
        CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
        CMEM_PLUGIN_DATA: path.join(home, 'plugin-data'),
        CLAUDE_MEM_WORKER_URL: stub.url,
        CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity',
        CMEM_FORCE_BUILTIN_MCP: '1',
        CMEM_DISABLE_AUTO_BOOTSTRAP: '1',
      },
    );

    expect(run.status, run.stderr).toBe(0);
    const replies = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(replies).toHaveLength(5);
    expect(replies[0].result.serverInfo.name).toBe('cmem');
    expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toEqual([
      'search', 'timeline', 'get_observations', 'save_memory',
    ]);
    // Search unwraps worker MCP content envelope cleanly.
    expect(replies[2].result.isError).toBeUndefined();
    expect(replies[2].result.content[0].text).toBe('# Search Index\n1. Auth decision');
    // save_memory passes strict schema validation with platformSource inside metadata.
    expect(replies[3].result.isError).toBeUndefined();
    const saveCall = workerCalls.find(c => c.url === '/api/memory/save' && c.body.text === 'Use bun test');
    expect(saveCall?.body.platformSource).toBeUndefined();
    expect(saveCall?.body.metadata?.platformSource).toBe('antigravity');
    expect(typeof saveCall?.body.cwd).toBe('string');
    // 4xx from reachable worker surfaces actual rejection message, not "unreachable".
    expect(replies[4].result.isError).toBe(true);
    expect(replies[4].result.content[0].text).toContain('CMEM worker rejected request (400)');
    expect(replies[4].result.content[0].text).toContain('Shorten note before saving');

    // Non-newline-terminated final JSON-RPC message must still be flushed on stdin EOF.
    const noNewline = await runNodeAsync(
      [MCP_SERVER],
      JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }),
      {
        PATH: process.env.PATH || '',
        HOME: home,
        CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
        CMEM_PLUGIN_DATA: path.join(home, 'plugin-data'),
        CLAUDE_MEM_WORKER_URL: stub.url,
        CMEM_FORCE_BUILTIN_MCP: '1',
        CMEM_DISABLE_AUTO_BOOTSTRAP: '1',
      },
    );
    expect(noNewline.status, noNewline.stderr).toBe(0);
    expect(JSON.parse(noNewline.stdout.trim())).toEqual({ jsonrpc: '2.0', id: 9, result: {} });
  });

  it('uses ServerClient POST /v1/* endpoints in Cloud-Only mode without touching localhost', async () => {
    const cloudCalls: Array<{ method: string; url: string; body: any }> = [];
    const cloud = await startStubServer((req, body, res) => {
      cloudCalls.push({ method: req.method || '', url: req.url || '', body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    const mcpMod = require(MCP_SERVER);
    const env = {
      CLAUDE_MEM_DATA_DIR: makeTempDir('cmem-mcp-cloud-'),
      CLAUDE_MEM_WORKER_PORT: '1',
      CMEM_CLOUD_ONLY: '1',
      CMEM_API_KEY: 'cmem_test_key_1234567890123456',
      CMEM_CLOUD_URL: cloud.url,
      CMEM_PROJECT_ID: 'proj-1',
    };

    await mcpMod.executeToolCall('search', { query: 'auth', limit: 5 }, { env });
    await mcpMod.executeToolCall('timeline', { anchor: 'obs-9', depth_before: 3, depth_after: 4 }, { env });
    await mcpMod.executeToolCall('get_observations', { ids: [10, 'obs-11'] }, { env });
    await mcpMod.executeToolCall('save_memory', { title: 'Decision', text: 'Use PostgreSQL' }, { env });

    expect(cloudCalls.map(c => `${c.method} ${c.url}`)).toEqual([
      'POST /v1/search',
      'POST /v1/timeline',
      'POST /v1/observations/batch',
      'POST /v1/memories',
    ]);
    expect(cloudCalls[0].body).toMatchObject({ projectId: 'proj-1', query: 'auth', limit: 5 });
    expect(cloudCalls[1].body).toEqual({ projectId: 'proj-1', anchorId: 'obs-9', depthBefore: 3, depthAfter: 4 });
    expect(cloudCalls[2].body).toEqual({ projectId: 'proj-1', ids: ['10', 'obs-11'] });
    expect(cloudCalls[3].body).toMatchObject({ projectId: 'proj-1', kind: 'manual', content: 'Use PostgreSQL', title: 'Decision' });
  });

  it('defaults local worker API timeout to 30000ms, honors CLAUDE_MEM_API_TIMEOUT_MS, and distinguishes timeouts from unreachable workers', async () => {
    const boot = require(path.join(PLUGIN_ROOT, 'scripts', 'worker-bootstrap.cjs'));
    const mcpMod = require(MCP_SERVER);
    const dataDir = makeTempDir('cmem-timeout-cfg-');

    // Default matches main MCP server API_REQUEST (30000ms), and env/settings overrides clamp to [500, 300000].
    expect(boot.readWorkerConfig({ CLAUDE_MEM_DATA_DIR: dataDir }).apiTimeoutMs).toBe(30000);
    expect(boot.readWorkerConfig({ CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_API_TIMEOUT_MS: '45000' }).apiTimeoutMs).toBe(45000);
    expect(boot.readWorkerConfig({ CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_API_TIMEOUT_MS: '50' }).apiTimeoutMs).toBe(500);
    expect(boot.readWorkerConfig({ CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_MEM_API_TIMEOUT_MS: '999999' }).apiTimeoutMs).toBe(300000);
    writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_API_TIMEOUT_MS: '12000' }));
    expect(boot.readWorkerConfig({ CLAUDE_MEM_DATA_DIR: dataDir }).apiTimeoutMs).toBe(12000);

    // A slow live worker triggers a timeout message (not "unreachable") once the configured budget expires.
    const pendingTimers: ReturnType<typeof setTimeout>[] = [];
    const slowStub = await startStubServer((_req, _body, res) => {
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ content: [{ type: 'text', text: 'late' }] }));
        }
      }, 2000);
      timer.unref();
      pendingTimers.push(timer);
    });

    try {
      let caughtError: unknown;
      try {
        await mcpMod.executeToolCall(
          'search',
          { query: 'cold-start-test', limit: 5 },
          {
            env: {
              CLAUDE_MEM_DATA_DIR: dataDir,
              CLAUDE_MEM_WORKER_URL: slowStub.url,
              CLAUDE_MEM_API_TIMEOUT_MS: '500',
            },
          },
        );
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(Error);
      const timeoutMsg = (caughtError as Error).message;
      expect(timeoutMsg).toContain('timed out');
      expect(timeoutMsg).toContain('HTTP timeout after 500ms');
      expect(timeoutMsg).toContain('CLAUDE_MEM_API_TIMEOUT_MS');
      expect(timeoutMsg).not.toContain('unreachable');

      // UI panel raw call also surfaces the timeout wording cleanly instead of "unreachable".
      const panelOutcome = await mcpMod.executeToolCall(
        'memory_panel',
        { query: 'cold-start-test', limit: 5 },
        {
          env: {
            CLAUDE_MEM_DATA_DIR: dataDir,
            CLAUDE_MEM_WORKER_URL: slowStub.url,
            CLAUDE_MEM_API_TIMEOUT_MS: '500',
          },
        },
      );
      expect(panelOutcome.structuredContent.status).toBe('unavailable');
      expect(panelOutcome.structuredContent.reason).toContain('timed out');
      expect(panelOutcome.structuredContent.reason).not.toContain('unreachable');
      expect(panelOutcome.text).toContain('timed out');
      expect(panelOutcome.text).not.toContain('unreachable');
    } finally {
      for (const t of pendingTimers) clearTimeout(t);
    }

    // Connection refused still reports "unreachable".
    let connErr: unknown;
    try {
      await mcpMod.executeToolCall(
        'search',
        { query: 'offline-test' },
        {
          env: {
            CLAUDE_MEM_DATA_DIR: dataDir,
            CLAUDE_MEM_WORKER_PORT: '1',
          },
        },
      );
    } catch (err) {
      connErr = err;
    }
    expect(connErr).toBeInstanceOf(Error);
    expect((connErr as Error).message).toContain('unreachable');
  });

  it('resolves worker launch specs cleanly with --no-install for Bun, cached marketplace versions, and valid CLI worker start args', () => {
    const boot = require(path.join(PLUGIN_ROOT, 'scripts', 'worker-bootstrap.cjs'));
    const fakeHome = makeTempDir('cmem-boot-');
    const binDir = path.join(fakeHome, 'bin');
    mkdirSync(binDir, { recursive: true });
    const fakeCli = path.join(binDir, 'claude-mem');
    writeFileSync(fakeCli, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    // CLI binary fallback uses `worker start` + detachedLauncher: true (never nonexistent `worker run`).
    const cliSpec = boot.resolveWorkerLaunchSpec({
      pluginRoot: makeTempDir('cmem-empty-plugin-'),
      env: {
        PATH: binDir,
        HOME: fakeHome,
        CLAUDE_MEM_DATA_DIR: path.join(fakeHome, '.claude-mem'),
        CMEM_PLUGIN_DATA: path.join(fakeHome, 'plugin-data'),
      },
    });
    expect(cliSpec).toMatchObject({
      command: fakeCli,
      args: ['worker', 'start'],
      source: 'cli-binary',
      detachedLauncher: true,
    });

    // Cached versioned plugin directory is discovered with Bun --no-install.
    const cachedScript = path.join(fakeHome, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.18.1', 'scripts', 'worker-service.cjs');
    mkdirSync(path.dirname(cachedScript), { recursive: true });
    writeFileSync(cachedScript, '');
    const fakeBun = path.join(binDir, 'bun');
    writeFileSync(fakeBun, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const bunSpec = boot.resolveWorkerLaunchSpec({
      pluginRoot: makeTempDir('cmem-empty-plugin2-'),
      env: {
        PATH: binDir,
        HOME: fakeHome,
        CLAUDE_MEM_BUN_PATH: fakeBun,
        CLAUDE_MEM_DATA_DIR: path.join(fakeHome, '.claude-mem'),
        CMEM_PLUGIN_DATA: path.join(fakeHome, 'plugin-data'),
      },
    });
    expect(bunSpec).toMatchObject({
      command: fakeBun,
      args: ['--no-install', cachedScript, '--daemon'],
      source: 'installed-worker',
    });
  });
});

describe('WS-2: AntigravityCliHooksInstaller ownership, double-capture prevention, and legacy cleanup', () => {
  it('recognizes upgraded manifests with Marketplace metadata and rejects user-managed plugins in isInstallerOwnedPlugin', () => {
    const dir = makeTempDir('cmem-owns-');

    // 1. Upgraded manifest with logo, displayName, $schema, suggestedPrompts.
    const upgraded = path.join(dir, 'upgraded');
    mkdirSync(upgraded);
    writeFileSync(path.join(upgraded, 'plugin.json'), JSON.stringify({
      $schema: 'https://antigravity.google/schemas/v1/plugin.json',
      name: 'claude-mem',
      displayName: 'CMEM',
      description: 'Project memory, search and session capture for Antigravity.',
      logo: 'assets/logo.svg',
      version: '17.19.0',
      suggestedPrompts: ['What did we decide?'],
    }));
    expect(isInstallerOwnedPlugin(upgraded)).toBe(true);

    // 2. Explicit ownership receipt.
    const withReceipt = path.join(dir, 'receipt');
    mkdirSync(withReceipt);
    writeFileSync(path.join(withReceipt, 'plugin.json'), JSON.stringify({ name: 'claude-mem', description: 'Any upgraded copy' }));
    writeFileSync(path.join(withReceipt, '.claude-mem-managed.json'), JSON.stringify({ managedBy: 'claude-mem-installer', slug: 'claude-mem' }));
    expect(isInstallerOwnedPlugin(withReceipt)).toBe(true);

    // 3. Unrelated user-managed plugin must be rejected.
    const custom = path.join(dir, 'custom');
    mkdirSync(custom);
    writeFileSync(path.join(custom, 'plugin.json'), JSON.stringify({ name: 'custom', description: 'Mine' }));
    expect(isInstallerOwnedPlugin(custom)).toBe(false);

    const sameNameCustom = path.join(dir, 'same-name-custom');
    mkdirSync(sameNameCustom);
    writeFileSync(path.join(sameNameCustom, 'plugin.json'), JSON.stringify({ name: 'claude-mem', description: 'User custom plugin' }));
    expect(isInstallerOwnedPlugin(sameNameCustom)).toBe(false);
  });

  it('detects Marketplace cmem plugin, prevents duplicate local install, and cleans legacy <claude-mem-context> blocks on install', () => {
    const home = makeTempDir('cmem-installer-migration-');
    const plugin = path.join(home, 'plugin');
    const scripts = path.join(plugin, 'scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(path.join(scripts, 'worker-service.cjs'), '');
    writeFileSync(path.join(scripts, 'mcp-server.cjs'), '');

    const geminiMd = path.join(home, '.gemini', 'GEMINI.md');
    const rulesCtx = path.join(home, '.agents', 'rules', 'claude-mem-context.md');
    mkdirSync(path.dirname(geminiMd), { recursive: true });
    mkdirSync(path.dirname(rulesCtx), { recursive: true });
    const placeholder = '<claude-mem-context>\n*No context yet.*\n</claude-mem-context>';
    writeFileSync(geminiMd, `# User Rules\n\n${placeholder}\n\nKeep me.\n`);
    writeFileSync(rulesCtx, `${placeholder}\n`);

    const installerUrl = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    const runInstaller = (cmd: string) => {
      const child = spawnSync(process.execPath, ['-e', `const m = await import(${JSON.stringify(installerUrl)}); process.exitCode = await m.handleAntigravityCliCommand(${JSON.stringify(cmd)}, []);`], {
        cwd: home,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
          CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
          CLAUDE_PLUGIN_ROOT: plugin,
        },
      });
      expect(child.status, child.stderr).toBe(0);
      return child.stdout;
    };

    // 1. Fresh NPX install cleans stale <claude-mem-context> placeholders AND installs upgraded guidance.
    runInstaller('install');
    const nativeDir = path.join(home, '.gemini', 'config', 'plugins', 'claude-mem');
    expect(existsSync(path.join(nativeDir, '.claude-mem-managed.json'))).toBe(true);
    expect(existsSync(path.join(nativeDir, 'skills', 'remember', 'SKILL.md'))).toBe(true);
    expect(existsSync(path.join(nativeDir, 'skills', 'memory-review', 'SKILL.md'))).toBe(true);
    expect(existsSync(path.join(nativeDir, 'agents', 'memory-researcher.md'))).toBe(true);
    expect(readFileSync(geminiMd, 'utf8')).not.toContain('<claude-mem-context>');
    expect(readFileSync(geminiMd, 'utf8')).toContain('Keep me.');
    expect(readFileSync(rulesCtx, 'utf8')).not.toContain('<claude-mem-context>');

    // 2. When Marketplace `cmem` plugin is installed alongside both legacy local plugin and global hooks.json,
    //    re-running install retires legacy local plugin + global claude-mem hooks while preserving user hooks.
    const globalHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
    writeFileSync(globalHooksPath, JSON.stringify({
      'claude-mem': {
        SessionStart: [{ type: 'command', command: 'bun /tmp/hook-service.cjs hook antigravity-cli context', timeout: 30 }],
      },
      'user-custom-hook': {
        SessionStart: [{ type: 'command', command: 'echo keep-me', timeout: 10 }],
      },
    }));
    const marketplaceDir = path.join(home, '.gemini', 'config', 'plugins', 'cmem');
    mkdirSync(marketplaceDir, { recursive: true });
    writeFileSync(path.join(marketplaceDir, 'plugin.json'), JSON.stringify({
      name: 'cmem',
      displayName: 'CMEM — Persistent Agent Memory',
      version: '17.18.1',
    }));
    expect(findInstalledMarketplacePlugin(path.join(home, '.gemini', 'config', 'plugins'))?.name).toBe('cmem');

    const out = runInstaller('install');
    expect(out).toContain('Detected Antigravity Marketplace plugin "cmem"');
    expect(existsSync(nativeDir)).toBe(false);
    expect(existsSync(marketplaceDir)).toBe(true);
    const cleanedGlobalHooks = JSON.parse(readFileSync(globalHooksPath, 'utf8'));
    expect(cleanedGlobalHooks['claude-mem']).toBeUndefined();
    expect(cleanedGlobalHooks['user-custom-hook']).toBeDefined();
  });

  it('retires legacy managed MCP entries in ANTIGRAVITY_MCP_CONFIG_PATHS when Marketplace cmem plugin is installed while preserving user-customized servers', () => {
    const home = makeTempDir('cmem-installer-mcp-retire-');
    const plugin = path.join(home, 'plugin');
    const scripts = path.join(plugin, 'scripts');
    mkdirSync(scripts, { recursive: true });
    const mcpScript = path.join(scripts, 'mcp-server.cjs');
    writeFileSync(path.join(scripts, 'worker-service.cjs'), '');
    writeFileSync(mcpScript, '');

    const marketplaceDir = path.join(home, '.gemini', 'config', 'plugins', 'cmem');
    mkdirSync(marketplaceDir, { recursive: true });
    writeFileSync(path.join(marketplaceDir, 'plugin.json'), JSON.stringify({
      name: 'cmem',
      displayName: 'CMEM — Persistent Agent Memory',
      version: ROOT_PKG.version,
    }));

    const antigravityMcpPath = path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
    const configMcpPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(path.dirname(antigravityMcpPath), { recursive: true });
    mkdirSync(path.dirname(configMcpPath), { recursive: true });

    // 1. Legacy managed entry (exact two-field buildMcpServerEntry) alongside another user server.
    writeFileSync(antigravityMcpPath, JSON.stringify({
      mcpServers: {
        'claude-mem': { command: process.execPath, args: [mcpScript] },
        'other-server': { command: 'npx', args: ['-y', '@example/mcp'] },
      },
    }));

    // 2. User-customized claude-mem entry (custom env) in the second config path must be preserved.
    const customClaudeMem = {
      command: process.execPath,
      args: [mcpScript],
      env: { CUSTOM_USER_FLAG: 'keep-me' },
    };
    writeFileSync(configMcpPath, JSON.stringify({
      mcpServers: {
        'claude-mem': customClaudeMem,
      },
    }));

    const installerUrl = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    const runInstall = () => spawnSync(
      process.execPath,
      ['-e', `const m = await import(${JSON.stringify(installerUrl)}); process.exitCode = await m.handleAntigravityCliCommand('install', []);`],
      {
        cwd: home,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
          CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
          CLAUDE_PLUGIN_ROOT: plugin,
        },
      },
    );

    const first = runInstall();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(`Retired legacy managed MCP entry from ${antigravityMcpPath}`);

    const antigravityMcpAfter = JSON.parse(readFileSync(antigravityMcpPath, 'utf8'));
    expect(antigravityMcpAfter.mcpServers['claude-mem']).toBeUndefined();
    expect(antigravityMcpAfter.mcpServers['other-server']).toEqual({ command: 'npx', args: ['-y', '@example/mcp'] });

    const configMcpAfter = JSON.parse(readFileSync(configMcpPath, 'utf8'));
    expect(configMcpAfter.mcpServers['claude-mem']).toEqual(customClaudeMem);

    // 3. Also verify legacy managed entry in ~/.gemini/config/mcp_config.json (including missing-node historical marketplace path) is retired.
    const historicalMarketplaceScript = path.join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin', 'scripts', 'mcp-server.cjs');
    writeFileSync(configMcpPath, JSON.stringify({
      mcpServers: {
        'claude-mem': { command: '/nonexistent/old/bin/node', args: [historicalMarketplaceScript] },
        'keep-sibling': { command: 'node', args: ['sibling.js'] },
      },
    }));

    const second = runInstall();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain(`Retired legacy managed MCP entry from ${configMcpPath}`);
    const configMcpAfterSecond = JSON.parse(readFileSync(configMcpPath, 'utf8'));
    expect(configMcpAfterSecond.mcpServers['claude-mem']).toBeUndefined();
    expect(configMcpAfterSecond.mcpServers['keep-sibling']).toEqual({ command: 'node', args: ['sibling.js'] });

    // 4. Corrupt MCP config refuses to overwrite and exits non-zero without removing legacy plugin.
    const legacyLocalPlugin = path.join(home, '.gemini', 'config', 'plugins', 'claude-mem');
    mkdirSync(legacyLocalPlugin, { recursive: true });
    writeFileSync(path.join(legacyLocalPlugin, 'plugin.json'), JSON.stringify({
      name: 'claude-mem',
      description: 'Project memory, search and session capture for Antigravity.',
    }));
    writeFileSync(configMcpPath, '{not valid json');

    const corrupt = runInstall();
    expect(corrupt.status).toBe(1);
    expect(readFileSync(configMcpPath, 'utf8')).toBe('{not valid json');
    expect(existsSync(legacyLocalPlugin)).toBe(true);
  });

  it('status warns about leftover standalone hooks and MCP entries when Marketplace cmem plugin is installed without local plugin folder', () => {
    const home = makeTempDir('cmem-installer-status-warn-');
    const plugin = path.join(home, 'plugin');
    const scripts = path.join(plugin, 'scripts');
    mkdirSync(scripts, { recursive: true });
    const mcpScript = path.join(scripts, 'mcp-server.cjs');
    writeFileSync(path.join(scripts, 'worker-service.cjs'), '');
    writeFileSync(mcpScript, '');

    const marketplaceDir = path.join(home, '.gemini', 'config', 'plugins', 'cmem');
    mkdirSync(marketplaceDir, { recursive: true });
    writeFileSync(path.join(marketplaceDir, 'plugin.json'), JSON.stringify({
      name: 'cmem',
      displayName: 'CMEM — Persistent Agent Memory',
      version: ROOT_PKG.version,
    }));

    const globalHooksPath = path.join(home, '.gemini', 'config', 'hooks.json');
    writeFileSync(globalHooksPath, JSON.stringify({
      'claude-mem': {
        SessionStart: [{ type: 'command', command: 'bun /tmp/hook-service.cjs hook antigravity-cli context', timeout: 30 }],
      },
    }));

    const antigravityMcpPath = path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
    const configMcpPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(path.dirname(antigravityMcpPath), { recursive: true });
    writeFileSync(antigravityMcpPath, JSON.stringify({
      mcpServers: { 'claude-mem': { command: process.execPath, args: [mcpScript] } },
    }));
    writeFileSync(configMcpPath, JSON.stringify({
      mcpServers: { 'claude-mem': { command: process.execPath, args: [mcpScript], env: { CUSTOM: '1' } } },
    }));

    const installerUrl = new URL('../../src/services/integrations/AntigravityCliHooksInstaller.ts', import.meta.url).href;
    const statusRun = spawnSync(
      process.execPath,
      ['-e', `const m = await import(${JSON.stringify(installerUrl)}); process.exitCode = await m.handleAntigravityCliCommand('status', []);`],
      {
        cwd: home,
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
          CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
          CLAUDE_PLUGIN_ROOT: plugin,
        },
      },
    );
    expect(statusRun.status, statusRun.stderr).toBe(0);
    expect(statusRun.stdout).toContain('Marketplace plugin: cmem');
    expect(statusRun.stdout).toContain(`leftover standalone claude-mem hooks present in ${globalHooksPath}`);
    expect(statusRun.stdout).toContain(`legacy managed claude-mem MCP entry present in ${antigravityMcpPath}`);
    expect(statusRun.stdout).toContain(`user-customized claude-mem MCP entry present in ${configMcpPath}`);
  });
});
