import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

describe('smart tools without a required argument', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-smart-required-'));
  // The file tools refuse a workspace that is the home directory itself.
  const project = join(dir, 'project');
  const client = new Client({ name: 'smart-required-arguments-test', version: '1.0.0' }, { capabilities: {} });

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>).map(block => block.text).join('\n');
    return { isError: result.isError === true, text };
  };

  beforeAll(async () => {
    mkdirSync(project);
    writeFileSync(join(project, 'price.py'), 'def gross(net):\n    return net * 1.2\n');
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, '../../src/servers/mcp-server.ts')],
      cwd: project,
      env: { ...process.env as Record<string, string>, HOME: dir, USERPROFILE: dir,
        CLAUDE_MEM_DATA_DIR: join(dir, 'data'), CLAUDE_MEM_RUNTIME: 'server', CLAUDE_MEM_TELEMETRY_ENABLED: 'false' },
      stderr: 'pipe',
    }));
  }, 30_000);

  afterAll(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names query when smart_search is called without it', async () => {
    for (const args of [{}, { path: '.' }, { query: 5 }]) {
      expect(await call('smart_search', args))
        .toEqual({ isError: true, text: 'Tool execution failed: Missing required argument: query' });
    }
  }, 60_000);

  it('names symbol_name when smart_unfold is called without it', async () => {
    expect(await call('smart_unfold', { file_path: 'price.py' }))
      .toEqual({ isError: true, text: 'Tool execution failed: Missing required argument: symbol_name' });
  }, 60_000);

  it('still accepts an empty query', async () => {
    const { isError, text } = await call('smart_search', { query: '' });
    expect(isError).toBe(false);
    expect(text).toContain('🔍 Smart Search: ""');
  }, 60_000);
});
