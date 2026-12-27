import { describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { WORK_STATE_RULE, mcpServerInstructions } from '../../src/shared/memory-instructions.js';

// #4606: behavioral check of CLAUDE_MEM_WORK_STATE_ENABLED through the real stdio
// transport. A stub worker records every request, so the test sees whether a
// work_state_* call reached the worker, not only what the server answered.
async function withServer(
  env: Record<string, string>,
  run: (client: Client, workStateHits: () => string[], workStateWrites: () => Array<Record<string, unknown>>) => Promise<void>,
  options: { cwd?: string; pwd?: string; clientName?: string; roots?: Array<{ uri: string; name?: string }>; workStateText?: string } = {},
): Promise<void> {
  const hits: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { hits.push(`${req.method} ${req.path}`); next(); });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/work-state/entries', (req, res) => { writes.push(req.body); res.json({ entries: [] }); });
  app.get('/api/work-state', (_req, res) => options.workStateText === undefined
    ? res.json({ entries: [] }) : res.type('text').send(options.workStateText));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-work-state-'));
  // A switch exported in the developer's shell must not leak into the child:
  // each test sets the value it means to check.
  const inherited = { ...process.env };
  delete inherited.CLAUDE_MEM_WORK_STATE_ENABLED;
  delete inherited.CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, '..', '..', 'src', 'servers', 'mcp-server.ts')],
    cwd: options.cwd ?? process.cwd(),
    stderr: 'pipe',
    env: {
      ...inherited,
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_WORKER_PORT: String(port),
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      CLAUDE_MEM_RUNTIME: 'worker',
      ...env,
      DO_NOT_TRACK: '1',
      ...(options.pwd ? { PWD: options.pwd } : {}),
    } as Record<string, string>,
  });
  const client = new Client(
    { name: options.clientName ?? 'work-state-switch-fixture', version: '1' },
    options.roots ? { capabilities: { roots: { listChanged: true } } } : {},
  );
  if (options.roots) {
    client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: options.roots! }));
  }
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    await run(client, () => hits.filter(hit => hit.includes('/api/work-state')), () => writes);
  } finally {
    await client.close();
    await transport.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const workStateCalls = [
  { name: 'work_state_write', arguments: { list: 'switch-fixture', fields: { task: 'Check the switch', status: 'doing' } } },
  { name: 'work_state_read', arguments: { list: 'switch-fixture' } },
];

describe('CLAUDE_MEM_WORK_STATE_ENABLED over stdio (#4606)', () => {
  it('carries work-state truncation metadata and complete-export guidance over MCP', async () => {
    await withServer({}, async client => {
      const result = await client.callTool(workStateCalls[1]) as CallToolResult;
      expect(result._meta).toEqual({ 'claude-mem/truncated': true });
      const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
      expect(text).toContain('/api/work-state/export');
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(32 * 1024);
    }, { workStateText: '任務'.repeat(10_000) });
  }, 20_000);

  it('turned off: tools/list hides both work_state tools and tools/call rejects them without reaching the worker', async () => {
    await withServer({ CLAUDE_MEM_WORK_STATE_ENABLED: 'false' }, async (client, workStateHits) => {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).not.toContain('work_state_write');
      expect(names).not.toContain('work_state_read');
      expect(names).toContain('dumb_search');

      for (const call of workStateCalls) {
        const result = await client.callTool(call) as CallToolResult;
        expect(result.isError).toBe(true);
        const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        expect(text).toContain('Work state is turned off (CLAUDE_MEM_WORK_STATE_ENABLED=false).');
      }
      expect(workStateHits()).toEqual([]);
    });
  }, 20_000);

  it('uses Antigravity PWD when the MCP process was launched from its plugin root', async () => {
    const pluginRoot = join(import.meta.dir, '..', '..', 'src');
    const project = mkdtempSync(join(tmpdir(), 'antigravity-project-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()).toEqual([{
          cwd: project,
          list: 'switch-fixture',
          fields: { task: 'Check the switch', status: 'doing' },
        }]);
      }, { cwd: pluginRoot, pwd: project, clientName: 'agy' });
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 20_000);

  it('prefers client roots over Antigravity PWD and the plugin launch directory', async () => {
    const pluginRoot = join(import.meta.dir, '..', '..', 'src');
    const pwdProject = mkdtempSync(join(tmpdir(), 'antigravity-pwd-'));
    const clientProject = mkdtempSync(join(tmpdir(), 'antigravity-root-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()[0]?.cwd).toBe(clientProject);
      }, {
        cwd: pluginRoot,
        pwd: pwdProject,
        clientName: 'agy',
        roots: [{ uri: pathToFileURL(clientProject).href, name: 'current project' }],
      });
    } finally {
      rmSync(pwdProject, { recursive: true, force: true });
      rmSync(clientProject, { recursive: true, force: true });
    }
  }, 20_000);

  it('a client without the roots capability keeps main behavior: the launch directory, and no Antigravity tool-use record', async () => {
    const project = realpathSync(mkdtempSync(join(tmpdir(), 'stdio-launch-project-')));
    const stalePwd = mkdtempSync(join(tmpdir(), 'stdio-stale-pwd-'));
    try {
      await withServer({}, async (client, _workStateHits, workStateWrites) => {
        await client.callTool(workStateCalls[0]);
        expect(workStateWrites()).toEqual([{
          cwd: project,
          list: 'switch-fixture',
          fields: { task: 'Check the switch', status: 'doing' },
        }]);
      }, { cwd: project, pwd: stalePwd });
    } finally {
      rmSync(project, { recursive: true, force: true });
      rmSync(stalePwd, { recursive: true, force: true });
    }
  }, 20_000);

  it('on by default: both tools are listed and calls reach the worker', async () => {
    await withServer({}, async (client, workStateHits) => {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).toContain('work_state_write');
      expect(names).toContain('work_state_read');

      for (const call of workStateCalls) {
        await client.callTool(call);
      }
      expect(workStateHits().length).toBeGreaterThanOrEqual(2);
    });
  }, 20_000);
});

// The work-state rule and the memory-use guidance moved out of the SessionStart
// block, which is the memory timeline alone now, into the instructions this
// server sends the host at initialize.
describe('MCP server instructions over stdio', () => {
  it('hands the host the work-state rule, then the memory guidance, at initialize', async () => {
    await withServer({}, async (client) => {
      // withServer sets CLAUDE_MEM_WORKER_AUTOSTART=false, so the server omits npx claude-mem restart.
      expect(client.getInstructions()).toBe(mcpServerInstructions({
        runtime: 'worker',
        workStateEnabled: true,
        memoryInstructionsEnabled: true,
        workerManagedExternally: true,
      }));
      expect(client.getInstructions()).not.toContain('npx claude-mem restart');
      expect(client.getInstructions()).toStartWith('# Work state: your to-do lists and working state');
      expect(client.getInstructions()).toContain('Search Claude-Mem first');
      const search = (await client.listTools()).tools.find(tool => tool.name === 'search');
      expect(search?.description).toContain('Search Claude-Mem first');
    });
    await withServer({ CLAUDE_MEM_WORKER_AUTOSTART: 'true' }, async (client) => {
      expect(client.getInstructions()).toBe(mcpServerInstructions({
        runtime: 'worker',
        workStateEnabled: true,
        memoryInstructionsEnabled: true,
        workerManagedExternally: false,
      }));
      expect(client.getInstructions()).toContain('npx claude-mem restart');
    });
  }, 30_000);

  it('leaves out each part its setting turns off', async () => {
    await withServer({ CLAUDE_MEM_WORK_STATE_ENABLED: 'false' }, async (client) => {
      expect(client.getInstructions()).toStartWith('# claude-mem memory use');
      expect(client.getInstructions()).not.toContain('# Work state');
    });
    await withServer({ CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'false' }, async (client) => {
      expect(client.getInstructions()).toBe(WORK_STATE_RULE);
      const search = (await client.listTools()).tools.find(tool => tool.name === 'search');
      expect(search?.description).not.toContain('Search Claude-Mem first');
    });
    await withServer({ CLAUDE_MEM_WORK_STATE_ENABLED: 'false', CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'false' }, async (client) => {
      expect(client.getInstructions()).toBeUndefined();
    });
  }, 60_000);
});
