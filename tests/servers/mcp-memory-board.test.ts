import { describe, expect, it } from 'bun:test';
import express from 'express';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import {
  ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES,
  clientSupportsMcpUi,
  isAntigravityMemoryBoardEnabled,
  isAntigravityPanelDisabled,
  MCP_UI_EXTENSION_ID,
  MEMORY_BOARD_MIME_TYPE,
  MEMORY_BOARD_RESOURCE_URI,
} from '../../src/servers/mcp-memory-board.js';
import { isRecursiveMemoryTool } from '../../src/shared/memory-retrieval-tools.js';
import { MCP_TOOL_FEATURES } from '../../src/services/telemetry/usage.js';
import { validateSettings } from '../../src/services/worker/http/routes/settings-validation.js';
import { expectSafeMcpToolNames } from './mcp-tool-name-assertions.js';

const mcpServerPath = fileURLToPath(new URL('../../src/servers/mcp-server.ts', import.meta.url));
const builtBoardHtmlPath = fileURLToPath(new URL('../../plugin/ui/memory-board.html', import.meta.url));

const UI_CLIENT_CAPABILITIES: ClientCapabilities = {
  extensions: {
    [MCP_UI_EXTENSION_ID]: {
      mimeTypes: [MEMORY_BOARD_MIME_TYPE],
    },
  },
};

interface StubWorkerState {
  backupEnabled: boolean;
  failHealth: boolean;
  failStats: boolean;
  failSearch: boolean;
  failSave: boolean;
  failDelete: boolean;
  savedPayloads: Array<Record<string, unknown>>;
  deletedIds: number[];
  searchQueries: Array<Record<string, unknown>>;
}

async function withBoardServer(
  options: {
    env?: Record<string, string>;
    clientCapabilities?: ClientCapabilities;
    settings?: Record<string, string>;
  },
  run: (client: Client, workerState: StubWorkerState, port: number) => Promise<void>,
): Promise<void> {
  const workerState: StubWorkerState = {
    backupEnabled: false,
    failHealth: false,
    failStats: false,
    failSearch: false,
    failSave: false,
    failDelete: false,
    savedPayloads: [],
    deletedIds: [],
    searchQueries: [],
  };
  const app = express();
  app.use(express.json());
  app.get('/api/health', (_req, res) => {
    if (workerState.failHealth) {
      res.status(503).json({ error: 'worker restarting' });
      return;
    }
    res.json({ status: 'ok', version: '18.4.0', ai: { provider: 'gemini' } });
  });
  app.get('/api/stats', (_req, res) => {
    if (workerState.failStats) {
      res.status(500).json({ error: 'stats query failed' });
      return;
    }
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
    const fifteenFacts = Array.from({ length: 15 }, (_, i) => `Fact #${i + 1}`);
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
          facts: JSON.stringify(fifteenFacts),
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
    if (workerState.failSearch) {
      res.status(500).json({ error: 'search index unavailable' });
      return;
    }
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
    if (workerState.failSave) {
      res.status(500).json({ error: 'database write failed' });
      return;
    }
    res.json({ success: true, id: 101 });
  });
  app.delete('/api/observation/:id', (req, res) => {
    const id = Number(req.params.id);
    if (workerState.failDelete) {
      res.status(503).json({ error: 'cloud sync unavailable' });
      return;
    }
    workerState.deletedIds.push(id);
    res.json({ success: true, id: String(id), kind: 'observation' });
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-board-test-')));

  writeFileSync(
    join(dataDir, 'settings.json'),
    JSON.stringify({
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      ...(options.settings ?? {}),
    }),
    'utf-8',
  );

  const envOverrides = options.env ?? {};
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
    CLAUDE_MEM_DATA_DIR: dataDir,
    CLAUDE_MEM_WORKER_PORT: String(port),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_WORKER_AUTOSTART: 'false',
    DO_NOT_TRACK: '1',
    CLAUDE_MEM_LOG_LEVEL: 'ERROR',
    CLAUDE_MEM_RUNTIME: 'worker',
    ...envOverrides,
  };
  if (!('CLAUDE_MEM_PLATFORM_SOURCE' in envOverrides)) {
    delete env.CLAUDE_MEM_PLATFORM_SOURCE;
  }
  if (!('CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED' in envOverrides)) {
    delete env.CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED;
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpServerPath],
    cwd: dataDir,
    stderr: 'pipe',
    env,
  });
  const client = new Client(
    { name: 'memory-board-test', version: '1.0.0' },
    { capabilities: options.clientCapabilities ?? {} },
  );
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

describe('Antigravity MCP App memory board gating, settings, and recursion guard', () => {
  it('checks client io.modelcontextprotocol/ui capability accurately', () => {
    expect(clientSupportsMcpUi(undefined)).toBe(false);
    expect(clientSupportsMcpUi({})).toBe(false);
    expect(clientSupportsMcpUi({ extensions: {} })).toBe(false);
    expect(clientSupportsMcpUi({ extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: ['text/plain'] } } })).toBe(false);
    expect(clientSupportsMcpUi({ extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: [] } } })).toBe(false);
    expect(clientSupportsMcpUi({ extensions: { [MCP_UI_EXTENSION_ID]: {} } })).toBe(true);
    expect(clientSupportsMcpUi(UI_CLIENT_CAPABILITIES)).toBe(true);
  });

  it('requires BOTH Antigravity platform AND io.modelcontextprotocol/ui in worker runtime unless disabled', () => {
    expect(isAntigravityMemoryBoardEnabled({}, 'worker', UI_CLIENT_CAPABILITIES)).toBe(false);
    expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: 'claude' }, 'worker', UI_CLIENT_CAPABILITIES)).toBe(false);
    expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' }, 'worker', {})).toBe(false);
    expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' }, 'server', UI_CLIENT_CAPABILITIES)).toBe(false);
    expect(
      isAntigravityMemoryBoardEnabled(
        { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' },
        'worker',
        UI_CLIENT_CAPABILITIES,
        true,
      ),
    ).toBe(false);

    for (const source of ['antigravity-cli', 'antigravity', 'agy', 'antigravity-ide']) {
      expect(isAntigravityMemoryBoardEnabled({ CLAUDE_MEM_PLATFORM_SOURCE: source }, 'worker', UI_CLIENT_CAPABILITIES)).toBe(true);
    }
  });

  it('reads CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED from settings.json with env override and validates it', () => {
    expect(isAntigravityPanelDisabled({ CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'false' }, {})).toBe(false);
    expect(isAntigravityPanelDisabled({ CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'true' }, {})).toBe(true);
    expect(
      isAntigravityPanelDisabled(
        { CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'true' },
        { CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'false' },
      ),
    ).toBe(false);

    expect(validateSettings({ CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'true' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'false' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'yes' }).valid).toBe(false);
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
  it('hides panel tools and resources on non-Antigravity hosts (even if client advertises UI capability)', async () => {
    await withBoardServer({ clientCapabilities: UI_CLIENT_CAPABILITIES }, async (client) => {
      const listed = await client.listTools();
      const names = new Set(listed.tools.map((t) => t.name));
      for (const toolName of ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES) {
        expect(names.has(toolName)).toBe(false);
      }
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
    });
  }, 30_000);

  it('hides all panel tools (including delete) in Antigravity CLI when io.modelcontextprotocol/ui is absent', async () => {
    await withBoardServer(
      {
        env: { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' },
        clientCapabilities: {},
      },
      async (client) => {
        const listed = await client.listTools();
        const names = new Set(listed.tools.map((t) => t.name));
        for (const toolName of ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES) {
          expect(names.has(toolName)).toBe(false);
        }

        const resources = await client.listResources();
        expect(resources.resources).toEqual([]);

        // Calling a panel tool directly must fail with isError: true
        const refusedDelete = await client.callTool({ name: 'app_delete_memory', arguments: { id: 42 } });
        expect(refusedDelete.isError).toBe(true);
      },
    );
  }, 30_000);

  it('hides panel tools when CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED is true in settings.json', async () => {
    await withBoardServer(
      {
        env: { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' },
        clientCapabilities: UI_CLIENT_CAPABILITIES,
        settings: { CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'true' },
      },
      async (client) => {
        const listed = await client.listTools();
        const names = new Set(listed.tools.map((t) => t.name));
        for (const toolName of ANTIGRAVITY_MEMORY_BOARD_TOOL_NAMES) {
          expect(names.has(toolName)).toBe(false);
        }
        expect(client.getServerCapabilities()?.resources).toBeUndefined();
      },
    );
  }, 30_000);

  it('advertises UI resource, entrypoints, app-only tools, reports omitted facts and errors with isError', async () => {
    await withBoardServer(
      {
        env: { CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity-cli' },
        clientCapabilities: UI_CLIENT_CAPABILITIES,
      },
      async (client, workerState, port) => {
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

        // app_add_memory must not advertise an unused category/type picker
        expect(Object.keys(byName.get('app_add_memory')?.inputSchema?.properties ?? {})).toEqual([
          'title',
          'project',
          'narrative',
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

        if (existsSync(builtBoardHtmlPath)) {
          const readRes = await client.readResource({ uri: MEMORY_BOARD_RESOURCE_URI });
          expect(readRes.contents).toHaveLength(1);
          const htmlBlock = readRes.contents[0] as { uri: string; mimeType?: string; text?: string };
          expect(htmlBlock.mimeType).toBe(MEMORY_BOARD_MIME_TYPE);
          expect(htmlBlock.text).toContain('<!doctype html>');
          expect(htmlBlock.text!.length).toBeGreaterThan(1000);
        }

        // Entrypoint launch with empty arguments {} and >12 facts truncation notice
        const openRes = (await client.callTool({ name: 'open_memory_board', arguments: {} })) as {
          isError?: boolean;
          content: Array<{ type: string; text: string }>;
          structuredContent: Record<string, any>;
        };
        expect(openRes.isError).toBeFalsy();
        expect(openRes.structuredContent.worker.online).toBe(true);
        expect(openRes.structuredContent.worker.port).toBe(port);
        expect(openRes.structuredContent.worker.viewerUrl).toBe(`http://localhost:${port}`);
        expect(openRes.structuredContent.stats.observations).toBe(2);
        expect(openRes.structuredContent.observations[0].facts).toHaveLength(12);
        expect(openRes.structuredContent.observations[0].factsOmittedCount).toBe(3);

        // Search mode routes to /api/search?format=json and filters sessions
        const searchRes = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'auth', project: 'demo' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(searchRes.isError).toBeFalsy();
        expect(workerState.searchQueries).toHaveLength(1);
        expect(workerState.searchQueries[0].query).toBe('auth');
        expect(workerState.searchQueries[0].format).toBe('json');
        expect(searchRes.structuredContent.observations[0].id).toBe(99);
        expect(searchRes.structuredContent.sessions).toHaveLength(1);
        expect(searchRes.structuredContent.sessions[0].contentSessionId).toBe('sess-1');

        // Failed search & failed stats surface real errors + isError: true instead of fake 0 / empty
        workerState.failStats = true;
        workerState.failSearch = true;
        const failedDash = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'auth' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(failedDash.isError).toBe(true);
        expect(failedDash.structuredContent.stats.observations).toBeNull();
        expect(failedDash.structuredContent.errors.stats).toContain('stats query failed');
        expect(failedDash.structuredContent.errors.search).toContain('search index unavailable');
        workerState.failStats = false;
        workerState.failSearch = false;

        // Add manual memory via /api/memory/save (success and failure isError)
        const addRes = (await client.callTool({
          name: 'app_add_memory',
          arguments: { title: 'Test preference', narrative: 'Prefer concise diffs', project: 'demo' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(addRes.isError).toBeFalsy();
        expect(addRes.structuredContent).toEqual({ ok: true, id: 101 });
        expect(workerState.savedPayloads[0]).toMatchObject({
          title: 'Test preference',
          text: 'Prefer concise diffs',
          project: 'demo',
        });

        workerState.failSave = true;
        const addFail = (await client.callTool({
          name: 'app_add_memory',
          arguments: { title: 'Fail test', narrative: 'Should preserve text' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(addFail.isError).toBe(true);
        expect(addFail.structuredContent.ok).toBe(false);
        expect(addFail.structuredContent.error).toContain('database write failed');
        workerState.failSave = false;

        // Delete observation (success and failure isError)
        const delRes = (await client.callTool({
          name: 'app_delete_memory',
          arguments: { id: 42 },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(delRes.isError).toBeFalsy();
        expect(delRes.structuredContent).toEqual({ ok: true, id: 42 });
        expect(workerState.deletedIds).toEqual([42]);

        workerState.failDelete = true;
        const delFail = (await client.callTool({
          name: 'app_delete_memory',
          arguments: { id: 42 },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(delFail.isError).toBe(true);
        expect(delFail.structuredContent.ok).toBe(false);
        expect(delFail.structuredContent.error).toContain('cloud sync unavailable');
        workerState.failDelete = false;

        // Backup trigger when disabled (isError: true) vs enabled (ok)
        const backupOff = (await client.callTool({ name: 'app_trigger_backup', arguments: {} })) as {
          isError?: boolean;
          structuredContent: Record<string, any>;
        };
        expect(backupOff.isError).toBe(true);
        expect(backupOff.structuredContent.ok).toBe(false);
        expect(backupOff.structuredContent.configured).toBe(false);

        workerState.backupEnabled = true;
        const backupOn = (await client.callTool({ name: 'app_trigger_backup', arguments: {} })) as {
          isError?: boolean;
          structuredContent: Record<string, any>;
        };
        expect(backupOn.isError).toBeFalsy();
        expect(backupOn.structuredContent.ok).toBe(true);
        expect(backupOn.structuredContent.snapshot?.name).toBe('claude-mem-20261231.db');
      },
    );
  }, 30_000);
});
