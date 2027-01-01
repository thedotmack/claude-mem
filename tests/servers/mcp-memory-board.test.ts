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
  failSearchType: '' | 'observations' | 'sessions';
  failObservations: boolean;
  failSave: boolean;
  failDelete: boolean;
  failVersionCheck: boolean;
  latestPromotedVersion: string;
  versionCheckQueries: Array<Record<string, unknown>>;
  statsHits: number;
  projectsHits: number;
  observationQueries: Array<Record<string, unknown>>;
  summaryQueries: Array<Record<string, unknown>>;
  sessionQueries: Array<Record<string, unknown>>;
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
    failSearchType: '',
    failObservations: false,
    failSave: false,
    failDelete: false,
    failVersionCheck: false,
    latestPromotedVersion: '18.4.0',
    versionCheckQueries: [],
    statsHits: 0,
    projectsHits: 0,
    observationQueries: [],
    summaryQueries: [],
    sessionQueries: [],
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
    workerState.statsHits++;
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
    workerState.projectsHits++;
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
  app.get('/api/version/check', (req, res) => {
    workerState.versionCheckQueries.push(req.query as Record<string, unknown>);
    if (workerState.failVersionCheck) {
      res.status(502).json({ error: 'promoted release unreachable', currentVersion: '18.4.0' });
      return;
    }
    const latest = workerState.latestPromotedVersion;
    const updateAvailable = latest !== '18.4.0';
    res.json({
      status: updateAvailable ? 'update-available' : 'up-to-date',
      currentVersion: '18.4.0',
      latestVersion: latest,
      updateAvailable,
      checkedAt: '2027-01-01T00:00:00.000Z',
      releaseUrl: `https://github.com/thedotmack/claude-mem/releases/tag/v${latest}`,
      updateCommand: 'npx claude-mem update',
    });
  });
  app.get('/api/observations', (req, res) => {
    workerState.observationQueries.push(req.query as Record<string, unknown>);
    if (workerState.failObservations) {
      res.status(500).json({ error: 'observations query failed' });
      return;
    }
    if (req.query.cursor === 'obs-page-2') {
      res.json({
        items: [
          {
            id: 41,
            project: 'demo',
            platform_source: 'antigravity-cli',
            type: 'discovery',
            title: 'Older observation on page 2',
            subtitle: '',
            narrative: 'Loaded via keyset cursor pagination.',
            facts: ['Cursor paging avoids deep OFFSET scans'],
            concepts: ['pagination'],
            created_at: '2026-12-30T10:00:00Z',
            created_at_epoch: 1798624800000,
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
      return;
    }
    const fifteenFacts = Array.from({ length: 15 }, (_, i) => `Fact #${i + 1}`);
    // The 500-unit preview reserves one unit for the ellipsis.
    fifteenFacts[0] = 'a'.repeat(498) + '🚀 more';
    fifteenFacts[1] = 'a'.repeat(497) + '🚀 more';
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
      hasMore: true,
      nextCursor: 'obs-page-2',
    });
  });
  app.get('/api/summaries', (req, res) => {
    workerState.summaryQueries.push(req.query as Record<string, unknown>);
    if (req.query.cursor === 'sum-page-2') {
      res.json({
        items: [
          {
            id: 6,
            project: 'demo',
            platform_source: 'antigravity-cli',
            request: 'Earlier summary',
            investigated: '',
            learned: '',
            completed: 'Page 2 summary',
            next_steps: '',
            notes: '',
            created_at: '2026-12-30T09:00:00Z',
            created_at_epoch: 1798621200000,
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
      return;
    }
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
      hasMore: true,
      nextCursor: 'sum-page-2',
    });
  });
  app.get('/api/sessions', (req, res) => {
    workerState.sessionQueries.push(req.query as Record<string, unknown>);
    const offset = Number(req.query.offset) || 0;
    if (offset >= 2) {
      res.json({
        sessions: [
          {
            content_session_id: 'sess-3',
            project: 'demo',
            platform_source: 'antigravity-cli',
            custom_title: 'Older auth session',
            summary_title: null,
            first_prompt: 'Verify auth pagination for İstemci',
            started_at_epoch: 1798620000000,
            item_count: 3,
          },
        ],
        hasMore: false,
      });
      return;
    }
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
          summary_title: 'Docs cleanup for Café',
          first_prompt: 'Update README',
          started_at_epoch: 1798685000000,
          item_count: 2,
        },
      ],
      hasMore: true,
    });
  });
  app.get('/api/search', (req, res) => {
    workerState.searchQueries.push(req.query as Record<string, unknown>);
    const reqType = typeof req.query.type === 'string' ? req.query.type : '';
    if (workerState.failSearch || (workerState.failSearchType && reqType === workerState.failSearchType)) {
      res.status(500).json({ error: `${reqType || 'search'} index unavailable` });
      return;
    }
    const reqLimit = Number(req.query.limit) || 20;
    const reqOffset = Number(req.query.offset) || 0;
    const obsType = typeof req.query.obs_type === 'string' ? req.query.obs_type : '';
    if (reqType === 'sessions') {
      res.json({
        observations: [],
        sessions: [
          {
            id: 501,
            project: 'demo',
            platform_source: 'antigravity-cli',
            request: 'Auth token refresh',
            investigated: 'Checked expiry window',
            learned: 'Retry once on 401',
            completed: 'Shipped refresh guard',
            next_steps: '',
            notes: '',
            created_at: '2026-12-31T03:00:00Z',
            created_at_epoch: 1798686000000,
          },
        ],
        prompts: [],
        totalResults: 1,
      });
      return;
    }
    const rows = reqOffset > 0
      ? [
          {
            id: 98,
            project: 'demo',
            platform_source: 'antigravity-cli',
            type: obsType || 'bugfix',
            title: 'Second page search hit',
            subtitle: '',
            narrative: 'Loaded from search offset pagination.',
            facts: [],
            concepts: ['auth'],
            created_at: '2026-12-30T03:10:00Z',
            created_at_epoch: 1798600200000,
          },
        ]
      : [
          {
            id: 99,
            project: 'demo',
            platform_source: 'antigravity-cli',
            type: obsType || 'bugfix',
            title: 'Fix auth token refresh',
            subtitle: '',
            narrative: 'Handled expired refresh tokens.',
            facts: ['Adds retry guard'],
            concepts: ['auth'],
            created_at: '2026-12-31T03:10:00Z',
            created_at_epoch: 1798686600000,
          },
          ...(reqLimit > 1
            ? [
                {
                  id: 98,
                  project: 'demo',
                  platform_source: 'antigravity-cli',
                  type: obsType || 'bugfix',
                  title: 'Second page search hit',
                  subtitle: '',
                  narrative: 'Extra lookahead row for hasMore detection.',
                  facts: [],
                  concepts: ['auth'],
                  created_at: '2026-12-30T03:10:00Z',
                  created_at_epoch: 1798600200000,
                },
              ]
            : []),
        ];
    res.json({
      observations: rows,
      sessions: [],
      prompts: [],
      totalResults: rows.length,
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

        for (const appTool of [
          'app_fetch_dashboard',
          'app_add_memory',
          'app_delete_memory',
          'app_trigger_backup',
          'app_check_update',
        ]) {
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
        expect(openRes.structuredContent.observations[0].facts[0]).toBe('a'.repeat(498) + '…');
        expect(openRes.structuredContent.observations[0].facts[1]).toBe('a'.repeat(497) + '🚀…');
        expect(openRes.structuredContent.observations[0].factsOmittedCount).toBe(3);
        expect(openRes.structuredContent.observations[0].concepts).toEqual(['mcp-app', 'antigravity']);
        expect(openRes.structuredContent.pagination).toEqual({
          observationsHasMore: true,
          observationsNextCursor: 'obs-page-2',
          observationsNextOffset: 1,
          summariesHasMore: true,
          summariesNextCursor: 'sum-page-2',
          summariesNextOffset: 1,
          sessionsHasMore: true,
          sessionsNextOffset: 2,
        });
        expect(workerState.observationQueries[0].cursor).toBe('');
        expect(workerState.summaryQueries[0].cursor).toBe('');

        // Single-section keyset pagination does NOT re-fetch stats/projects
        const statsHitsBeforePage = workerState.statsHits;
        const projectsHitsBeforePage = workerState.projectsHits;
        const obsPage2 = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'observations', cursor: 'obs-page-2' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(obsPage2.isError).toBeFalsy();
        expect(workerState.statsHits).toBe(statsHitsBeforePage);
        expect(workerState.projectsHits).toBe(projectsHitsBeforePage);
        expect(obsPage2.structuredContent.section).toBe('observations');
        expect(obsPage2.structuredContent.observations[0].id).toBe(41);
        expect(obsPage2.structuredContent.hasMore).toBe(false);

        const sumPage2 = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'summaries', cursor: 'sum-page-2' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(sumPage2.isError).toBeFalsy();
        expect(sumPage2.structuredContent.summaries[0].id).toBe(6);
        expect(sumPage2.structuredContent.hasMore).toBe(false);

        // Sessions offset pagination preserves raw offset even with query filtering
        const sesPage2 = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'sessions', offset: 2, query: 'auth' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(sesPage2.isError).toBeFalsy();
        expect(sesPage2.structuredContent.sessions[0].contentSessionId).toBe('sess-3');
        expect(sesPage2.structuredContent.nextOffset).toBe(3);

        // Page fetch failure returns isError: true with real error message
        workerState.failObservations = true;
        const obsPageFail = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'observations', cursor: 'obs-page-2' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(obsPageFail.isError).toBe(true);
        expect(obsPageFail.structuredContent.error).toContain('observations query failed');
        workerState.failObservations = false;

        // Observation type-only filter routes observations to /api/search?viewer=true&obs_type=... while keeping summaries
        const typeOnlyRes = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { obsType: 'decision', project: 'demo', limit: 1 },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(typeOnlyRes.isError).toBeFalsy();
        expect(workerState.searchQueries[0]).toMatchObject({
          format: 'json',
          viewer: 'true',
          type: 'observations',
          obs_type: 'decision',
          project: 'demo',
          limit: '2',
          offset: '0',
        });
        expect(typeOnlyRes.structuredContent.observations).toHaveLength(1);
        expect(typeOnlyRes.structuredContent.observations[0].id).toBe(99);
        expect(typeOnlyRes.structuredContent.pagination.observationsHasMore).toBe(true);
        expect(typeOnlyRes.structuredContent.pagination.observationsNextOffset).toBe(1);
        expect(typeOnlyRes.structuredContent.summaries).toHaveLength(1);

        // Search mode routes to /api/search?format=json&viewer=true and filters sessions
        const searchRes = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'auth', project: 'demo', limit: 1 },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(searchRes.isError).toBeFalsy();
        expect(workerState.searchQueries[1]).toMatchObject({
          query: 'auth',
          format: 'json',
          viewer: 'true',
          project: 'demo',
        });
        expect(searchRes.structuredContent.observations).toHaveLength(1);
        expect(searchRes.structuredContent.observations[0].id).toBe(99);
        expect(searchRes.structuredContent.pagination.observationsHasMore).toBe(true);
        expect(searchRes.structuredContent.sessions).toHaveLength(1);
        expect(searchRes.structuredContent.sessions[0].contentSessionId).toBe('sess-1');
        expect(searchRes.structuredContent.pagination.sessionsNextOffset).toBe(2);

        // Offset pagination under search mode fetches next slice
        const searchPage2 = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'observations', query: 'auth', project: 'demo', limit: 1, offset: 1 },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(searchPage2.isError).toBeFalsy();
        expect(searchPage2.structuredContent.observations[0].id).toBe(98);
        expect(searchPage2.structuredContent.hasMore).toBe(false);
        expect(searchPage2.structuredContent.nextOffset).toBe(2);

        const byTitle = await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'Cafe\u0301' },
        });
        expect(byTitle.structuredContent).toMatchObject({ sessions: [{ contentSessionId: 'sess-2' }] });

        const byPrompt = await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { section: 'sessions', offset: 2, query: 'istemci' },
        });
        expect(byPrompt.structuredContent).toMatchObject({ sessions: [{ contentSessionId: 'sess-3' }] });

        // Each word may be in another field and order: 'Docs cleanup for Café' opened with 'Update README'.
        const byWords = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'readme docs' },
        })) as { structuredContent: Record<string, any> };
        expect(byWords.structuredContent.sessions.map((session: any) => session.contentSessionId)).toEqual(['sess-2']);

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

        // When obsType + query run separate requests, a failure in one section stays scoped to that section
        workerState.failSearchType = 'observations';
        const obsFailOnly = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'auth', obsType: 'bugfix' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(obsFailOnly.isError).toBe(true);
        expect(obsFailOnly.structuredContent.errors.observations).toContain('observations index unavailable');
        expect(obsFailOnly.structuredContent.errors.summaries).toBeUndefined();
        expect(obsFailOnly.structuredContent.errors.search).toBeUndefined();
        expect(obsFailOnly.structuredContent.summaries).toHaveLength(1);
        expect(obsFailOnly.structuredContent.summaries[0].id).toBe(501);

        workerState.failSearchType = 'sessions';
        const sumFailOnly = (await client.callTool({
          name: 'app_fetch_dashboard',
          arguments: { query: 'auth', obsType: 'bugfix' },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(sumFailOnly.isError).toBe(true);
        expect(sumFailOnly.structuredContent.errors.summaries).toContain('sessions index unavailable');
        expect(sumFailOnly.structuredContent.errors.observations).toBeUndefined();
        expect(sumFailOnly.structuredContent.errors.search).toBeUndefined();
        expect(sumFailOnly.structuredContent.observations).toHaveLength(2);
        workerState.failSearchType = '';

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

        // Update check (up-to-date, update-available with force, and failure with isError: true)
        const updateUpToDate = (await client.callTool({ name: 'app_check_update', arguments: {} })) as {
          isError?: boolean;
          structuredContent: Record<string, any>;
        };
        expect(updateUpToDate.isError).toBeFalsy();
        expect(updateUpToDate.structuredContent).toMatchObject({
          ok: true,
          status: 'up-to-date',
          currentVersion: '18.4.0',
          latestVersion: '18.4.0',
          updateAvailable: false,
        });

        workerState.latestPromotedVersion = '18.5.0';
        const updateAvailable = (await client.callTool({
          name: 'app_check_update',
          arguments: { force: true },
        })) as { isError?: boolean; structuredContent: Record<string, any> };
        expect(updateAvailable.isError).toBeFalsy();
        expect(workerState.versionCheckQueries[1]).toEqual({ force: 'true' });
        expect(updateAvailable.structuredContent).toMatchObject({
          ok: true,
          status: 'update-available',
          currentVersion: '18.4.0',
          latestVersion: '18.5.0',
          updateAvailable: true,
          updateCommand: 'npx claude-mem update',
        });

        workerState.failVersionCheck = true;
        const updateFail = (await client.callTool({ name: 'app_check_update', arguments: {} })) as {
          isError?: boolean;
          structuredContent: Record<string, any>;
        };
        expect(updateFail.isError).toBe(true);
        expect(updateFail.structuredContent).toMatchObject({
          ok: false,
          currentVersion: '18.4.0',
          error: 'promoted release unreachable',
        });
        workerState.failVersionCheck = false;
      },
    );
  }, 30_000);
});
