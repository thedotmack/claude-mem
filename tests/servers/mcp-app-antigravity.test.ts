import { afterEach, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import express from 'express';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectSafeMcpToolNames } from './mcp-tool-name-assertions.js';

const MAIN_MCP_SERVER_PATH = fileURLToPath(new URL('../../src/servers/mcp-server.ts', import.meta.url));
const PLUGIN_MCP_SERVER_PATH = fileURLToPath(new URL('../../packages/antigravity-plugin/scripts/mcp-server.cjs', import.meta.url));

const ANTIGRAVITY_UI_CAPABILITY = 'com.google.antigravity/ui';
const PANEL_URI = 'ui://cmem/panel.html';
const HUB_URI = 'ui://cmem/hub.html';
const MCP_APP_MIME = 'text/html;profile=mcp-app';

const UI_ENTRY_TOOLS = ['memory_panel', 'memory_hub'] as const;
const UI_HELPER_TOOLS = ['cmem_ui_panel_state', 'cmem_ui_hub_search', 'cmem_ui_forget_observation'] as const;
const ALL_UI_TOOLS = [...UI_ENTRY_TOOLS, ...UI_HELPER_TOOLS] as const;

type RecordedRequest = {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: any;
};

type StubWorker = {
  url: string;
  port: number;
  requests: RecordedRequest[];
  setFailForgetWith503: (fail: boolean) => void;
};

const activeCleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (activeCleanups.length > 0) {
    const cleanup = activeCleanups.pop()!;
    await cleanup();
  }
});

async function startStubWorker(): Promise<StubWorker> {
  const requests: RecordedRequest[] = [];
  let failForgetWith503 = false;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    requests.push({
      method: req.method,
      path: req.path,
      query: req.query as Record<string, unknown>,
      body: req.body,
    });
    next();
  });

  const sampleObservations = [
    {
      id: 101,
      title: 'Use MCP RPC bridge in UI',
      subtitle: 'Zero direct localhost fetch',
      text: 'Route all panel and hub actions over MCP App postMessage RPC.',
      type: 'decision',
      project: 'demo-app',
      platformSource: 'antigravity',
      created_at: '2026-12-22T12:00:00Z',
    },
    {
      id: 102,
      title: 'Codex handoff check',
      subtitle: 'Cross-harness recall',
      text: 'Verified timeline retrieval from codex session.',
      type: 'discovery',
      project: 'demo-app',
      platformSource: 'codex',
      created_at: '2026-12-22T12:05:00Z',
    },
  ];

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', version: '17.18.1', uptimeSeconds: 42 });
  });
  app.get('/api/sync/status', (_req, res) => {
    res.json({ enabled: true, connected: true, pending: 0 });
  });
  app.get('/api/stats', (_req, res) => {
    res.json({ observations: 2, sessions: 1, prompts: 3 });
  });
  app.get('/api/observations', (_req, res) => {
    res.json({ observations: sampleObservations, items: sampleObservations, total: sampleObservations.length });
  });
  app.post('/api/observations/batch', (_req, res) => {
    res.json(sampleObservations);
  });
  app.get('/api/projects', (_req, res) => {
    res.json({ projects: ['demo-app', 'cmem'] });
  });
  app.get('/api/work-state', (_req, res) => {
    res.json({ entries: [{ list: 'active', fields: { task: 'Audit UI bridge', status: 'doing' } }] });
  });
  app.get('/api/teambrain/memories', (_req, res) => {
    res.json({ memories: [{ id: 'tb-1', title: 'Shared architecture note', platformSource: 'claude' }] });
  });
  app.get('/api/search', (req, res) => {
    if (req.query.format === 'json') {
      res.json({
        observations: sampleObservations,
        sessions: [{ id: 1, project: 'demo-app', platformSource: 'antigravity' }],
        prompts: [],
        totalResults: sampleObservations.length,
        viewer: req.query.viewer === 'true',
      });
      return;
    }
    res.json({
      content: [{ type: 'text', text: '# Search Index\n1. Use MCP RPC bridge in UI' }],
      observations: sampleObservations,
    });
  });
  app.get('/api/timeline', (_req, res) => {
    res.json({
      observations: sampleObservations,
      sessions: [{ id: 1, project: 'demo-app' }],
      prompts: [],
    });
  });
  app.post('/api/memory/save', (req, res) => {
    res.json({ id: 201, saved: true, title: req.body?.title ?? null });
  });
  app.delete('/api/observation/:id', (req, res) => {
    if (failForgetWith503) {
      res.status(503).json({
        error: 'Cannot delete observation: active Cloud Sync replica exists in sync_entity_heads',
      });
      return;
    }
    res.json({ deleted: true, id: Number(req.params.id) || req.params.id });
  });

  // Cloud / Server runtime /v1/* endpoints
  app.post('/v1/search', (_req, res) => {
    res.json({ observations: sampleObservations, results: sampleObservations });
  });
  app.post('/v1/timeline', (_req, res) => {
    res.json({ observations: sampleObservations });
  });
  app.post('/v1/observations/batch', (_req, res) => {
    res.json({ observations: sampleObservations });
  });

  const server: HttpServer = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  activeCleanups.push(
    () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(err => (err ? reject(err) : resolve()));
    }),
  );

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    setFailForgetWith503: (fail: boolean) => {
      failForgetWith503 = fail;
    },
  };
}

function makeIsolatedDataDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  activeCleanups.push(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows EBUSY on temp dir cleanup.
    }
  });
  return dir;
}

async function withMainMcpServer<T>(
  capabilities: ClientCapabilities,
  worker: StubWorker,
  fn: (client: Client) => Promise<T>,
  options: { runtime?: 'worker' | 'server'; extraEnv?: Record<string, string> } = {},
): Promise<T> {
  const dataDir = makeIsolatedDataDir('cmem-main-mcp-ui-');
  const runtime = options.runtime ?? 'worker';
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MAIN_MCP_SERVER_PATH],
    cwd: process.cwd(),
    stderr: 'pipe',
    env: {
      ...process.env,
      HOME: dataDir,
      USERPROFILE: dataDir,
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(worker.port),
      CLAUDE_MEM_WORKER_URL: worker.url,
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      CLAUDE_MEM_RUNTIME: runtime,
      ...(runtime === 'server'
        ? {
            CLAUDE_MEM_SERVER_URL: worker.url,
            CLAUDE_MEM_SERVER_API_KEY: 'ui-fixture-key',
            CLAUDE_MEM_SERVER_PROJECT_ID: 'demo-app',
          }
        : {}),
      DO_NOT_TRACK: '1',
      ...options.extraEnv,
    } as Record<string, string>,
  });
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'mcp-app-antigravity-test', version: '1.0.0' }, { capabilities });
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    const pid = transport.pid;
    await Promise.race([
      (async () => {
        await client.close().catch(() => {});
        await transport.close().catch(() => {});
      })(),
      new Promise<void>(resolve => {
        const t = setTimeout(() => {
          if (pid) {
            try { process.kill(pid, 'SIGKILL'); } catch {}
          }
          resolve();
        }, 3_000);
        t.unref();
      }),
    ]);
  }
}

class RawJsonRpcStdioClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (msg: any) => void; reject: (err: Error) => void }>();

  constructor(command: string, args: string[], env: Record<string, string>, cwd: string) {
    this.proc = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          entry.resolve(msg);
        }
      }
    });
    this.proc.on('exit', code => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`MCP process exited early with code ${code}`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for JSON-RPC response to ${method}`));
      }, 10_000);
      this.pending.set(id, {
        resolve: msg => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`);
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise<void>(resolve => {
      const t = setTimeout(() => {
        try { this.proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 1000);
      this.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

async function withPluginMcpServer<T>(
  capabilities: Record<string, unknown>,
  worker: StubWorker,
  fn: (rpc: RawJsonRpcStdioClient, initResult: any) => Promise<T>,
): Promise<T> {
  const dataDir = makeIsolatedDataDir('cmem-plugin-mcp-ui-');
  const systemEnv: Record<string, string> = {};
  for (const key of ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'ComSpec', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) systemEnv[key] = process.env[key]!;
  }
  const rpc = new RawJsonRpcStdioClient(
    'node',
    [PLUGIN_MCP_SERVER_PATH],
    {
      ...systemEnv,
      HOME: dataDir,
      USERPROFILE: dataDir,
      CLAUDE_MEM_DATA_DIR: join(dataDir, '.claude-mem'),
      CMEM_PLUGIN_DATA: join(dataDir, 'plugin-data'),
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(worker.port),
      CLAUDE_MEM_WORKER_URL: worker.url,
      CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity',
      CMEM_FORCE_BUILTIN_MCP: '1',
      CMEM_DISABLE_AUTO_BOOTSTRAP: '1',
    },
    dataDir,
  );
  try {
    const initResp = await rpc.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities,
      clientInfo: { name: 'antigravity-test-client', version: '1.0.0' },
    });
    expect(initResp.error).toBeUndefined();
    rpc.notify('notifications/initialized');
    return await fn(rpc, initResp.result);
  } finally {
    await rpc.close();
  }
}

function extractHtmlFromReadResult(readResult: any): string {
  const contents = readResult?.contents;
  expect(Array.isArray(contents)).toBe(true);
  expect(contents.length).toBeGreaterThan(0);
  expect(contents[0].mimeType).toBe(MCP_APP_MIME);
  expect(typeof contents[0].text).toBe('string');
  return contents[0].text;
}

function assertSafeSingleFileMcpAppHtml(html: string, expectedBridgeMarkers: string[]): void {
  expect(html.length).toBeGreaterThan(200);
  expect(html).toMatch(/<html[\s>]/i);
  expect(html).toMatch(/<style[\s>]/i);
  expect(html).toMatch(/<script[\s>]/i);

  // Zero direct localhost / browser network transports / external CDN assets
  expect(html).not.toContain('http://127.0.0.1');
  expect(html).not.toContain('http://localhost');
  expect(html).not.toContain('XMLHttpRequest');
  expect(html).not.toContain('WebSocket');
  expect(html).not.toContain('EventSource');
  expect(html).not.toMatch(/<script[^>]+src\s*=/i);
  expect(html).not.toMatch(/<link[^>]+href\s*=\s*["']https?:/i);

  // MCP App JSON-RPC postMessage bridge markers
  expect(html).toContain('postMessage');
  expect(html).toContain('ui/initialize');
  expect(html).toContain('tools/call');
  for (const marker of expectedBridgeMarkers) {
    expect(html).toContain(marker);
  }
}

describe('WS-3: Native Antigravity MCP App UI black-box contracts', () => {
  it('non-UI client (capabilities: {}) hides all UI tools, _meta, and ui:// resources on both servers', async () => {
    const worker = await startStubWorker();

    // 1. src/servers/mcp-server.ts
    await withMainMcpServer({}, worker, async client => {
      const listed = (await client.listTools()).tools as Array<{ name: string; _meta?: unknown }>;
      expectSafeMcpToolNames(listed);
      const names = new Set(listed.map(t => t.name));

      for (const uiTool of ALL_UI_TOOLS) {
        expect(names.has(uiTool)).toBe(false);
      }
      expect(listed.some(t => t.name.startsWith('cmem_ui_'))).toBe(false);
      expect(listed.some(t => t._meta !== undefined)).toBe(false);

      const resourcesList = await client.listResources();
      expect(resourcesList.resources).toEqual([]);

      await expect(client.readResource({ uri: PANEL_URI })).rejects.toThrow();
      await expect(client.readResource({ uri: HUB_URI })).rejects.toThrow();

      const helperCall = await client.callTool({ name: 'cmem_ui_panel_state', arguments: {} });
      expect(helperCall.isError).toBe(true);
    });

    // 2. packages/antigravity-plugin/scripts/mcp-server.cjs
    await withPluginMcpServer({}, worker, async rpc => {
      const toolsResp = await rpc.request('tools/list');
      expect(toolsResp.error).toBeUndefined();
      const tools = toolsResp.result.tools as Array<{ name: string; _meta?: unknown }>;
      expect(tools.map(t => t.name)).toEqual(['search', 'timeline', 'get_observations', 'save_memory']);
      expect(tools.some(t => t._meta !== undefined)).toBe(false);

      const resListResp = await rpc.request('resources/list');
      expect(resListResp.error).toBeUndefined();
      expect(resListResp.result).toEqual({ resources: [] });

      for (const uri of [PANEL_URI, HUB_URI]) {
        const readResp = await rpc.request('resources/read', { uri });
        expect(readResp.error).toBeDefined();
      }

      const helperResp = await rpc.request('tools/call', { name: 'cmem_ui_panel_state', arguments: {} });
      expect(helperResp.result?.isError).toBe(true);
    });
  }, 30_000);

  it.each([
    ['extensions capability', { extensions: { [ANTIGRAVITY_UI_CAPABILITY]: {} } }],
    ['experimental capability fallback', { experimental: { [ANTIGRAVITY_UI_CAPABILITY]: {} } }],
  ])('UI-capable client (%s) exposes entrypoints, app-only helpers, _meta, and ui:// resources on both servers', async (_label, capabilities) => {
    const worker = await startStubWorker();

    const checkToolsAndMeta = (tools: Array<{ name: string; _meta?: any }>) => {
      for (const tool of tools) {
        expect(tool.name.length).toBeLessThanOrEqual(27);
      }
      expectSafeMcpToolNames(tools);

      const byName = new Map(tools.map(t => [t.name, t]));
      for (const uiTool of ALL_UI_TOOLS) {
        expect(byName.has(uiTool)).toBe(true);
      }

      expect(byName.get('memory_panel')?._meta).toEqual({
        ui: { resourceUri: PANEL_URI },
        [ANTIGRAVITY_UI_CAPABILITY]: {
          entrypoints: [{ type: 'aux_pane', title: expect.any(String) }],
        },
      });
      expect(byName.get('memory_hub')?._meta).toEqual({
        ui: { resourceUri: HUB_URI },
        [ANTIGRAVITY_UI_CAPABILITY]: {
          entrypoints: [{ type: 'global', title: expect.any(String) }],
        },
      });
      for (const helper of UI_HELPER_TOOLS) {
        expect(byName.get(helper)?._meta).toEqual({
          ui: { visibility: ['app'] },
        });
      }
    };

    const checkResourcesList = (resources: Array<{ uri: string; mimeType?: string }>) => {
      const byUri = new Map(resources.map(r => [r.uri, r]));
      expect(byUri.get(PANEL_URI)?.mimeType).toBe(MCP_APP_MIME);
      expect(byUri.get(HUB_URI)?.mimeType).toBe(MCP_APP_MIME);
    };

    await withMainMcpServer(capabilities as ClientCapabilities, worker, async client => {
      checkToolsAndMeta((await client.listTools()).tools as Array<{ name: string; _meta?: any }>);
      checkResourcesList((await client.listResources()).resources);
    });

    await withPluginMcpServer(capabilities, worker, async rpc => {
      const toolsResp = await rpc.request('tools/list');
      checkToolsAndMeta(toolsResp.result.tools);
      const resResp = await rpc.request('resources/list');
      checkResourcesList(resResp.result.resources);
    });
  }, 30_000);

  it('serves valid single-file MCP App HTML with zero forbidden network calls and exact byte-for-byte parity between both servers', async () => {
    const worker = await startStubWorker();
    const uiCaps = { extensions: { [ANTIGRAVITY_UI_CAPABILITY]: {} } };

    let mainPanelHtml = '';
    let mainHubHtml = '';
    await withMainMcpServer(uiCaps, worker, async client => {
      mainPanelHtml = extractHtmlFromReadResult(await client.readResource({ uri: PANEL_URI }));
      mainHubHtml = extractHtmlFromReadResult(await client.readResource({ uri: HUB_URI }));
    });

    let pluginPanelHtml = '';
    let pluginHubHtml = '';
    await withPluginMcpServer(uiCaps, worker, async rpc => {
      const panelResp = await rpc.request('resources/read', { uri: PANEL_URI });
      expect(panelResp.error).toBeUndefined();
      pluginPanelHtml = extractHtmlFromReadResult(panelResp.result);

      const hubResp = await rpc.request('resources/read', { uri: HUB_URI });
      expect(hubResp.error).toBeUndefined();
      pluginHubHtml = extractHtmlFromReadResult(hubResp.result);
    });

    // Strict byte-for-byte parity between TS MCP server and standalone CJS plugin server
    expect(pluginPanelHtml).toBe(mainPanelHtml);
    expect(pluginHubHtml).toBe(mainHubHtml);

    assertSafeSingleFileMcpAppHtml(mainPanelHtml, ['ui/update-model-context', 'cmem_ui_panel_state', 'cmem_ui_forget_observation']);
    assertSafeSingleFileMcpAppHtml(mainHubHtml, ['cmem_ui_hub_search']);
  }, 30_000);

  it('executes memory_panel, memory_hub, and cmem_ui_* tools against stub worker and handles 503 sync-guard errors', async () => {
    const worker = await startStubWorker();
    const uiCaps = { extensions: { [ANTIGRAVITY_UI_CAPABILITY]: {} } };

    const verifyFunctionalCalls = async (
      callTool: (name: string, args: Record<string, unknown>) => Promise<any>,
    ) => {
      // 1. memory_panel initial hydration
      const panelInit = await callTool('memory_panel', { project: 'demo-app', limit: 5 });
      expect(panelInit.isError).toBeFalsy();
      expect(Array.isArray(panelInit.content)).toBe(true);
      expect(panelInit.structuredContent).toBeDefined();

      // 2. memory_hub initial hydration
      const hubInit = await callTool('memory_hub', { project: 'demo-app', query: 'MCP', limit: 5 });
      expect(hubInit.isError).toBeFalsy();
      expect(Array.isArray(hubInit.content)).toBe(true);
      expect(hubInit.structuredContent).toBeDefined();

      // 3. cmem_ui_panel_state
      const panelState = await callTool('cmem_ui_panel_state', { project: 'demo-app', limit: 10 });
      expect(panelState.isError).toBeFalsy();
      expect(panelState.structuredContent).toBeDefined();

      // 4. cmem_ui_hub_search must query /api/search with format=json&viewer=true
      const beforeSearchIdx = worker.requests.length;
      const hubSearch = await callTool('cmem_ui_hub_search', {
        query: 'MCP',
        project: 'demo-app',
        platformSource: 'codex',
        limit: 10,
      });
      expect(hubSearch.isError).toBeFalsy();
      expect(hubSearch.structuredContent).toBeDefined();
      const searchCalls = worker.requests.slice(beforeSearchIdx).filter(r => r.path === '/api/search');
      expect(searchCalls.length).toBeGreaterThanOrEqual(1);
      expect(searchCalls[0].query.format).toBe('json');
      expect(searchCalls[0].query.viewer).toBe('true');

      // 5. cmem_ui_forget_observation -> DELETE /api/observation/:id
      const beforeDeleteIdx = worker.requests.length;
      const deleted = await callTool('cmem_ui_forget_observation', { id: 101 });
      expect(deleted.isError).toBeFalsy();
      const deleteCalls = worker.requests.slice(beforeDeleteIdx).filter(r => r.method === 'DELETE' && r.path === '/api/observation/101');
      expect(deleteCalls).toHaveLength(1);

      // 6. 503 sync-guard rejection on DELETE /api/observation/:id
      worker.setFailForgetWith503(true);
      const blocked = await callTool('cmem_ui_forget_observation', { id: 101 });
      expect(blocked.isError).toBe(true);
      const blockedText = (blocked.content as Array<{ text?: string }>).map(c => c.text ?? '').join('\n');
      expect(blockedText).toMatch(/503|sync_entity_heads|replica|delete/i);
      worker.setFailForgetWith503(false);
    };

    await withMainMcpServer(uiCaps, worker, async client => {
      await verifyFunctionalCalls((name, args) => client.callTool({ name, arguments: args }));
    });

    await withPluginMcpServer(uiCaps, worker, async rpc => {
      await verifyFunctionalCalls(async (name, args) => {
        const resp = await rpc.request('tools/call', { name, arguments: args });
        expect(resp.error).toBeUndefined();
        return resp.result;
      });
    });

    // Server runtime contract: search/panel work via /v1/* and forget returns clear error
    await withMainMcpServer(
      uiCaps,
      worker,
      async client => {
        const beforeIdx = worker.requests.length;
        const panel = await client.callTool({ name: 'cmem_ui_panel_state', arguments: {} });
        expect(panel.isError).toBeFalsy();
        const hub = await client.callTool({ name: 'cmem_ui_hub_search', arguments: { query: 'MCP' } });
        expect(hub.isError).toBeFalsy();
        expect(worker.requests.slice(beforeIdx).some(r => r.path === '/v1/search')).toBe(true);

        const forget = await client.callTool({ name: 'cmem_ui_forget_observation', arguments: { id: 101 } });
        expect(forget.isError).toBe(true);
      },
      { runtime: 'server' },
    );
  }, 45_000);
});
