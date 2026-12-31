import { describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CLAUDE_CODE_MCP_INSTRUCTIONS_MAX_CHARS, mcpServerInstructions } from '../../src/shared/memory-instructions.js';
import { renderRulesAndToolsFile } from '../../src/services/context/RulesAndToolsFile.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

// team_brief / team_search through the real stdio transport, against a stub
// worker that records every request: whether a call reached the worker is
// part of what is checked, not only what the server answered.
async function withServer(
  env: Record<string, string>,
  run: (client: Client, teamBrainHits: () => Array<{ path: string; query: unknown; body: unknown }>, dataDir: string) => Promise<void>,
): Promise<void> {
  const hits: Array<{ path: string; query: unknown; body: unknown }> = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { hits.push({ path: req.path, query: { ...req.query }, body: req.body }); next(); });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/teambrain/brief', (req, res) => res.type('text/plain').send(`BRIEF for ${String(req.query.project)}`));
  app.post('/api/teambrain/search', (req, res) => res.type('text/plain').send(`SEARCH for ${String(req.body?.query)}`));
  app.get('/api/teambrain/requests', (_req, res) => res.type('text/plain').send('REQUESTS'));
  app.post('/api/teambrain/requests/answer', (_req, res) => res.type('text/plain').send('CLOSED'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-tools-'));
  // A TeamBrain setting exported in the developer's shell must not leak into the child.
  const inherited = { ...process.env };
  for (const key of ['CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID']) {
    delete inherited[key];
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, '..', '..', 'src', 'servers', 'mcp-server.ts')],
    cwd: process.cwd(),
    stderr: 'pipe',
    env: {
      ...inherited,
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_WORKER_PORT: String(port),
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      CLAUDE_MEM_RUNTIME: 'worker',
      ...env,
    } as Record<string, string>,
  });
  const client = new Client({ name: 'teambrain-tools-fixture', version: '1' });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    await run(client, () => hits.filter(hit => hit.path.startsWith('/api/teambrain/')), dataDir);
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function text(result: CallToolResult): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

const teamBrainCalls = [
  { name: 'team_brief', arguments: { project: 'my-app' } },
  { name: 'team_search', arguments: { query: 'who owns the auth refactor' } },
];

describe('team_brief / team_search MCP tools', () => {
  it('not joined: tools/list hides both and tools/call answers inert without reaching the worker', async () => {
    await withServer({}, async (client, teamBrainHits) => {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).not.toContain('team_brief');
      expect(names).not.toContain('team_search');
      expect(names).toContain('search');
      expect(names).toContain('dumb_search');
      expect(names).not.toContain('mem_search');

      for (const call of teamBrainCalls) {
        const result = await client.callTool(call) as CallToolResult;
        expect(result.isError).toBe(true);
        expect(text(result)).toContain('TeamBrain is not set up on this install.');
        expect(text(result)).toContain('npx claude-mem teambrain join <invite-link>');
      }
      expect(teamBrainHits()).toEqual([]);
    });
  }, 20_000);

  it('joined: both are listed read-only and proxy through the worker routes', async () => {
    await withServer({
      CLAUDE_MEM_TEAMBRAIN_URL: 'https://cmem.ai',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1',
    }, async (client, teamBrainHits) => {
      const tools = (await client.listTools()).tools;
      for (const name of ['team_brief', 'team_search']) {
        expect(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
      }

      const brief = await client.callTool(teamBrainCalls[0]) as CallToolResult;
      expect(brief.isError).toBeFalsy();
      expect(text(brief)).toBe('BRIEF for my-app');

      const search = await client.callTool(teamBrainCalls[1]) as CallToolResult;
      expect(search.isError).toBeFalsy();
      expect(text(search)).toBe('SEARCH for who owns the auth refactor');

      const id = '22222222-2222-4222-8222-222222222222';
      const requests = await client.callTool({ name: 'team_requests', arguments: {} }) as CallToolResult;
      expect(text(requests)).toBe('REQUESTS');
      const answer = tools.find(tool => tool.name === 'team_request_answer');
      expect(answer?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      const closed = await client.callTool({ name: 'team_request_answer', arguments: { id, outcome: 'given' } }) as CallToolResult;
      expect(text(closed)).toBe('CLOSED');
      expect(teamBrainHits().splice(2)).toMatchObject([
        { path: '/api/teambrain/requests' }, { path: '/api/teambrain/requests/answer', body: { id, outcome: 'given' } },
      ]);

      const defaulted = await client.callTool({ name: 'team_brief', arguments: {} }) as CallToolResult;
      expect(text(defaulted)).toStartWith('BRIEF for ');

      const filteredSearch = await client.callTool({
        name: 'team_search',
        arguments: { query: 'auth', project: 'acme/web', limit: 5 },
      }) as CallToolResult;
      expect(filteredSearch.isError).toBeFalsy();

      const hits = teamBrainHits().filter(hit => !hit.path.startsWith('/api/teambrain/requests'));
      expect(hits[0]).toMatchObject({ path: '/api/teambrain/brief', query: { project: 'my-app' } });
      expect(hits[1]).toMatchObject({ path: '/api/teambrain/search', body: { query: 'who owns the auth refactor' } });
      expect((hits[2].query as { project?: string }).project).toBeTruthy();
      expect(hits[3]).toMatchObject({ path: '/api/teambrain/search', body: { query: 'auth', limit: 5, project: 'acme/web' } });
    });
  }, 20_000);

  it('activates team_brief and team_search immediately after settings.json joins without restarting MCP', async () => {
    await withServer({}, async (client, teamBrainHits, dataDir) => {
      const before = (await client.listTools()).tools.map(tool => tool.name);
      expect(before).not.toContain('team_brief');
      expect(before).not.toContain('team_search');

      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_TEAMBRAIN_URL: 'https://cmem.ai',
        CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'team_1',
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token',
        CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1',
      }));

      const afterJoin = (await client.listTools()).tools.map(tool => tool.name);
      expect(afterJoin).toContain('team_brief');
      expect(afterJoin).toContain('team_search');

      const search = await client.callTool({ name: 'team_search', arguments: { query: 'live reload' } }) as CallToolResult;
      expect(search.isError).toBeFalsy();
      expect(text(search)).toBe('SEARCH for live reload');
      expect(teamBrainHits()).toHaveLength(1);

      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_TEAMBRAIN_URL: '' }));
      const afterLeave = (await client.listTools()).tools.map(tool => tool.name);
      expect(afterLeave).not.toContain('team_brief');
      expect(afterLeave).not.toContain('team_search');
    });
  }, 20_000);

  it('documents team_brief and team_search in mcpServerInstructions and RULES-AND-TOOLS within the host cap', () => {
    ModeManager.getInstance().loadMode('code');
    for (const language of [undefined, 'zh'] as const) {
      const instructions = mcpServerInstructions({
        runtime: 'worker',
        language,
        workStateEnabled: true,
        memoryInstructionsEnabled: true,
        repoIndexEnabled: true,
      });
      expect(instructions).toContain('team_brief');
      expect(instructions).toContain('team_search');
      expect(instructions.length).toBeLessThanOrEqual(CLAUDE_CODE_MCP_INSTRUCTIONS_MAX_CHARS);
    }
    const rulesFile = renderRulesAndToolsFile(true);
    expect(rulesFile).toContain('team_brief');
    expect(rulesFile).toContain('team_search');
  });
});
