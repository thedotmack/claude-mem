// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getAdvertisedMcpToolsForRuntime, WORKER_ONLY_TOOL_NAMES } from '../../src/servers/mcp-tool-visibility.js';
import { MCP_TOOL_FEATURES } from '../../src/services/telemetry/usage.js';

// The built bundle is what plugin installs run (CI builds before the lanes).
const MCP_SERVER_PATH = join(import.meta.dir, '..', '..', 'plugin', 'scripts', 'mcp-server.cjs');

type Tool = { name: string; inputSchema: { properties?: Record<string, any>; required?: string[] }; annotations?: { readOnlyHint?: boolean } };

describe('top of mind MCP tools (contract names and inputs)', () => {
  let dataDirectory: string;
  let client: Client;
  let tools: Tool[];

  beforeAll(async () => {
    dataDirectory = mkdtempSync(join(tmpdir(), 'mcp-top-of-mind-'));
    writeFileSync(join(dataDirectory, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_AUTOSTART: 'false' }));
    const environment = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    client = new Client({ name: 'top-of-mind-test', version: '0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [MCP_SERVER_PATH],
      cwd: dataDirectory,
      env: { ...environment, CLAUDE_MEM_DATA_DIR: dataDirectory },
    }));
    tools = (await client.listTools()).tools as Tool[];
  }, 30_000);

  afterAll(async () => {
    await client?.close();
    rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('top_of_mind takes an optional prompt and project', () => {
    const tool = tools.find(candidate => candidate.name === 'top_of_mind');
    expect(tool).toBeDefined();
    expect(Object.keys(tool!.inputSchema.properties ?? {}).sort()).toEqual(['project', 'prompt']);
    expect(tool!.inputSchema.required ?? []).toEqual([]);
    // With a prompt it asks a model and records what it showed, so it is not read-only.
    expect(tool!.annotations?.readOnlyHint).not.toBe(true);
  });

  it('top_of_mind_mark takes a rule, a tool or a how node of the graph', () => {
    const tool = tools.find(candidate => candidate.name === 'top_of_mind_mark');
    expect(tool).toBeDefined();
    const properties = tool!.inputSchema.properties ?? {};
    expect(Object.keys(properties).sort()).toEqual([
      'event', 'kind', 'links', 'narrative', 'node', 'observation', 'parent', 'pinned', 'skill', 'sources', 'status', 'text', 'title',
    ]);
    expect([...(tool!.inputSchema.required ?? [])].sort()).toEqual(['kind']);
    expect(properties.kind.enum).toEqual(['rule', 'tool', 'how']);
    expect(properties.pinned.type).toBe('boolean');
    expect(properties.status.enum).toEqual(['on', 'off']);
    expect(properties.event.enum).toEqual(['repeat', 'correction']);
    expect(tool!.annotations?.readOnlyHint).toBe(false);
  });

  it('are worker tools, hidden in the server runtime, and counted by name in telemetry', () => {
    for (const name of ['top_of_mind', 'top_of_mind_mark']) {
      expect(WORKER_ONLY_TOOL_NAMES as readonly string[]).toContain(name);
      expect(MCP_TOOL_FEATURES as readonly string[]).toContain(name);
    }
    const advertised = getAdvertisedMcpToolsForRuntime([{ name: 'top_of_mind' }, { name: 'top_of_mind_mark' }, { name: 'search' }], 'server');
    expect(advertised.map(tool => tool.name)).toEqual(['search']);
  });
});
