import { describe, expect, it } from 'bun:test';
import express from 'express';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES,
  isAntigravityMemoryBoardEnabled,
  MEMORY_BOARD_MIME_TYPE,
  MEMORY_BOARD_RESOURCE_URI,
} from '../../src/servers/mcp-memory-board.js';
import { isRecursiveMemoryTool } from '../../src/shared/memory-retrieval-tools.js';
import { MCP_TOOL_FEATURES } from '../../src/services/telemetry/usage.js';
import { expectSafeMcpToolNames } from './mcp-tool-name-assertions.js';

const mcpServerPath = fileURLToPath(new URL('../../src/servers/mcp-server.ts', import.meta.url));
const builtBoardHtmlPath = fileURLToPath(new URL('../../plugin/ui/memory-board.html', import.meta.url));

interface StubWorkerState {
  backupEnabled: boolean;
  savedPayloads: Array<Record<string, unknown>>;
  deletedIds: number[];
  searchQueries: Array<Record<string, unknown>>;
}

async function withBoardServer(
  envOverrides: Record<string, string>,
  run: (client: Client, workerState: StubWorkerState, port: number) => Promise<void>,
): Promise<void> {
  const workerState: StubWorkerState = {
    backupEnabled: false,
    savedPayloads: [],
    deletedIds: [],
    searchQueries: [],
  };
  const app = express();
  app.use(express.json());
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', version: '18.4.0', ai: { provider: 'gemini' } });
  });
  app.get('/api/stats', (_req, res) => {
    const addr = server.address() as { port: number };
    res.json({
      worker: { version: '18.4.0', uptime: 100, activeSessions: 1, sseClients: 0, port: addr.port },
      database: { size: 204800, observations: 2, sessions: 1, summaries: 1, firstObservationAt: '2026-12-21T00:00:00Z' },
    });
  });
  app.get('/api/projects', (_req, res) => {
    res.json({ projects: ['demo', 'global'], sources: ['antigravity-cli'], projectsBySource: { 'antigravity-cli': ['demo', 'global'] } });
  });
  app.get('/api/backup/status', (_req, res) => {
    res.json({ configured: workerState.backupEnabled, lastRestore: null });
  });
  app.post('/api/backup/run', (_req, res) => {
    if (!workerState.backupEnabled) {
      res.status(400).json({ error: 'Backups are not enabled (set CLAUDE_MEM_BACKUP_ENABLED to "true" and restart the worker)' });
      return;
    }
    res.json({ success: true, snapshot: { name: 'claude-mem-20261231.db', bytes: 204800 } });
  });
  app.get('/api/observations', (_req, res) => {
    res.json({
      items: [
        {
          id: 42,
          project: 'demo',
          platform_source: 'antigravity-cli',
          type: 'decision',
          title: 'Use MCP Apps for Antigravity panel',
          subtitle: 'Native sidebar view',
          narrative: 'Served as a single HTML document over ui:// resource.',
          facts: '["Runs in isolated iframe","Uses worker HTTP API"]',
          concepts: '["mcp-app","antigravity"]',
          created_at: '2026-12-31T03:00:00Z',
          created_at_epoch: 1798686000000,
        },
      ],
      hasMore: false,
    });
  });
  app.get('/api/summaries', (_req, res) => {
    res.json({
      items: [
        {
          id: 7,
          project: 'demo',
          platform_source: 'antigravity-cli',
          request: 'Add native memory board',
          investigated: 'Checked MCP server and worker routes',
          learned: 'Antigravity reads ui:// resources via MCP Apps',
          completed: 'Implemented TS memory board',
          next_steps: 'Run test suite',
          notes: '',
          created_at: '2026-12-31T03:05:00Z',
          created_at_epoch: 1798686300000,
        },
      ],
      hasMore: false,
    });
  });
  app.get('/api/sessions', (_req, res) => {
    res.json({
      sessions: [
        {
          content_session_id: 'sess-1',
          project: 'demo',
          platform_source: 'antigravity-cli',
          custom_title: null,
          summary_title: 'Auth refactor session',
          first_prompt: 'Refactor OAuth token refresh',
          started_at_epoch: 1798686000000,
          item_count: 5,
        },
        {
          content_session_id: 'sess-2',
          project: 'global',
          platform_source: 'antigravity-cli',
          custom_title: null,
          summary_title: 'Docs cleanup',
          first_prompt: 'Update README',
          started_at_epoch: 1798685000000,
          item_count: 2,
        },
      ],
      hasMore: false,
    });
  });
  app.get('/api/search', (req, res) => {
    workerState.searchQueries.push(req.query as Record<string, unknown>);
    res.json({
      observations: [
        {
          id: 99,
          project: 'demo',
          platform_source: 'antigravity-cli',
          type: 'bugfix',
          title: 'Fix auth token refresh',
          subtitle: '',
          narrative: 'Handled expired refresh tokens.',
          facts: ['Adds retry guard'],
          concepts: ['auth'],
          created_at: '2026-12-31T03:10:00Z',
          created_at_epoch: 1798686600000,
        },
      ],
      sessions: [],
      prompts: [],
      totalResults: 1,
    });
  });
  app.post('/api/memory/save', (req, res) => {
    workerState.savedPayloads.push(req.body);
    res.json({ success: true, id: 101 });
  });
  app.delete('/api/observation/:id', (req, res) => {
    const id = Number(req.params.id);
    workerState.deletedIds.push(id);
    res.json({ success: true, id: String(id), kind: 'observation' });
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-board-test-')));
  let htmlPath = builtBoardHtmlPath;
  if (!existsSync(htmlPath)) {
    htmlPath = join(dataDir, 'memory-board.html');
    writeFileSync(htmlPath, `<!doctype html><html><body><div id="app"></div>${'<!-- fixture -->'.repeat(80)}</body></html>`, 'utf-8');
  }

  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
    CLAUDE_MEM_DATA_DIR: dataDir,
    CLAUDE_MEM_WORKER_PORT: String(port),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_WORKER_AUTOSTART: 'false',
    DO_NOT_TRACK: '1',
    CLAUDE_MEM_LOG_LEVEL: 'ERROR',
    CLAUDE_MEM_RUNTIME: 'worker',
    CLAUDE_MEM_MEMORY_BOARD_HTML: htmlPath,
    ...envOverrides,
  };
  if (!('CLAUDE_MEM_PLATFORM_SOURCE' in envOverrides)) {
    delete env.CLAUDE_MEM_PLATFORM_SOURCE;
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpServerPath],
    cwd: dataDir,
    stderr: 'pipe',
    env,
  });
  const client = new Client({ name: 'memory-board-test', version: '1.0.0' });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    await run(client, workerState, port);
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe('Antigravity MCP App memory board gating and recursion guard', () => {
  it('enables only for Antigravity platforms in worker runtime unless disabled', () => {
    expect(isAntigravityMemoryBoardEnabled({}, 'worker')).toBe(false);
    expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: 'claude' }, 'worker')).toBe(false);
    expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' }, 'server')).toBe(false);
    expect(
      isAntigravityMemoryBoardEnabled(
        { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli', CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'true' },
        'worker',
      ),
    ).toBe(false);

    for (const source of ['antigravity-cli', 'antigravity', 'agy', 'antigravity-ide']) {
      expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: source }, 'worker')).toBe(true);
    }
  });

  it('classifies memory board tools as recursive memory tools and tracks open_memory_board telemetry', () => {
    for (const toolName of ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES) {
      expect(isRecursiveMemoryTool(toolName)).toBe(true);
      expect(isRecursiveMemoryTool(`mcp__claude-mem__${toolName}`)).toBe(true);
    }
    expect(MCP_TOOL_FEATURES as readonly string[]).toContain('open_memory_board');
  });
});

describe('Antigravity MCP App memory board end-to-end stdio integration', () => {
  it('does not advertise memory board tools or resources on non-Antigravity hosts', async () => {
    await withBoardServer({}, async (client) => {
      const listed = await client.listTools();
      const names = new Set(listed.tools.map((t) => t.name));
      for (const toolName of ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES) {
        expect(names.has(toolName)).toBe(false);
      }
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
    });
  }, 30_000);

  it('advertises UI resource, entrypoints, app-only tools, and round-trips through worker HTTP API', async () => {
    await withBoardServer({ CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' }, async (client, workerState, port) => {
      expect(client.getServerCapabilities()?.resources).toBeDefined();

      const listed = await client.listTools();
      expectSafeMcpToolNames(listed.tools);

      const byName = new Map(listed.tools.map((t) => [t.name, t as Record<string, any>]));
      const openTool = byName.get('open_memory_board');
      expect(openTool).toBeDefined();
      expect(openTool?._meta?.ui?.resourceUri).toBe(MEMORY_BOARD_RESOURCE_URI);
      expect(openTool?._meta?.['com.google.antigravity/ui']?.entrypoints).toEqual([
        { type: 'global', title: 'Claude-Mem' },
        { type: 'aux_pane', title: 'Claude-Mem' },
      ]);

      for (const appTool of ['app_fetch_dashboard', 'app_add_memory', 'app_delete_memory', 'app_trigger_backup']) {
        expect(byName.get(appTool)?._meta?.ui?.visibility).toEqual(['app']);
      }

      const resources = await client.listResources();
      expect(resources.resources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            uri: MEMORY_BOARD_RESOURCE_URI,
            mimeType: MEMORY_BOARD_MIME_TYPE,
          }),
        ]),
      );

      const readRes = await client.readResource({ uri: MEMORY_BOARD_RESOURCE_URI });
      expect(readRes.contents).toHaveLength(1);
      const htmlBlock = readRes.contents[0] as { uri: string; mimeType?: string; text?: string };
      expect(htmlBlock.mimeType).toBe(MEMORY_BOARD_MIME_TYPE);
      expect(htmlBlock.text).toContain('<!doctype html>');
      expect(htmlBlock.text!.length).toBeGreaterThan(1000);

      // Entrypoint launch with empty arguments {}
      const openRes = (await client.callTool({ name: 'open_memory_board', arguments: {} })) as {
        content: Array<{ type: string; text: string }>;
        structuredContent: Record<string, any>;
      };
      expect(openRes.structuredContent.worker.online).toBe(true);
      expect(openRes.structuredContent.worker.port).toBe(port);
      expect(openRes.structuredContent.worker.viewerUrl).toBe(`http://localhost:${port}`);
      expect(openRes.structuredContent.stats.observations).toBe(2);
      expect(openRes.structuredContent.observations[0].facts).toEqual([
        'Runs in isolated iframe',
        'Uses worker HTTP API',
      ]);

      // Search mode routes to /api/search?format=json and filters sessions
      const searchRes = (await client.callTool({
        name: 'app_fetch_dashboard',
        arguments: { query: 'auth', project: 'demo' },
      })) as { structuredContent: Record<string, any> };
      expect(workerState.searchQueries).toHaveLength(1);
      expect(workerState.searchQueries[0].query).toBe('auth');
      expect(workerState.searchQueries[0].format).toBe('json');
      expect(searchRes.structuredContent.observations[0].id).toBe(99);
      expect(searchRes.structuredContent.sessions).toHaveLength(1);
      expect(searchRes.structuredContent.sessions[0].contentSessionId).toBe('sess-1');

      // Add manual memory via /api/memory/save
      const addRes = (await client.callTool({
        name: 'app_add_memory',
        arguments: { title: 'Test preference', narrative: 'Prefer concise diffs', type: 'preference', project: 'demo' },
      })) as { structuredContent: Record<string, any> };
      expect(addRes.structuredContent).toEqual({ ok: true, id: 101 });
      expect(workerState.savedPayloads).toHaveLength(1);
      expect(workerState.savedPayloads[0]).toMatchObject({
        title: 'Test preference',
        text: 'Prefer concise diffs',
        project: 'demo',
      });

      // Delete observation via DELETE /api/observation/:id
      const delRes = (await client.callTool({
        name: 'app_delete_memory',
        arguments: { id: 42 },
      })) as { structuredContent: Record<string, any> };
      expect(delRes.structuredContent).toEqual({ ok: true, id: 42 });
      expect(workerState.deletedIds).toEqual([42]);

      // Backup trigger when disabled vs enabled
      const backupOff = (await client.callTool({ name: 'app_trigger_backup', arguments: {} })) as {
        structuredContent: Record<string, any>;
      };
      expect(backupOff.structuredContent.ok).toBe(false);
      expect(backupOff.structuredContent.configured).toBe(false);

      workerState.backupEnabled = true;
      const backupOn = (await client.callTool({ name: 'app_trigger_backup', arguments: {} })) as {
        structuredContent: Record<string, any>;
      };
      expect(backupOn.structuredContent.ok).toBe(true);
      expect(backupOn.structuredContent.snapshot?.name).toBe('claude-mem-20261231.db');
    });
  }, 30_000);
});
