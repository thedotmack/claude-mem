// Run after npm run build. Exercise the package's stdio command without a model or a real user profile.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const plugin = read('integrations/agent-plugins/plugin.json');
const config = read('integrations/agent-plugins/mcp.json');
const entry = config.mcpServers[plugin.name];

test('the portable package uses the existing CLI without extra servers or credentials', () => {
  assert.equal(plugin.name, 'claude-mem');
  assert.equal(plugin.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(config.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.deepEqual(config.mcpServers, {
    'claude-mem': { type: 'stdio', command: 'claude-mem', args: ['mcp'] },
  });
});

test('the packaged command forwards a scoped search and surfaces worker failures', async t => {
  const home = mkdtempSync(join(tmpdir(), 'agent-plugins-'));
  const queries = [];
  const worker = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname !== '/api/search') return res.end('{}');
    queries.push(url.searchParams);
    if (queries.length > 1) {
      res.writeHead(503);
      return res.end('unavailable');
    }
    res.end(JSON.stringify({ content: [{ type: 'text', text: 'Restore the blue canary' }] }));
  });
  worker.listen(0, '127.0.0.1');
  await once(worker, 'listening');
  const client = new Client({ name: 'agent-plugins-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    worker.close();
    rmSync(home, { recursive: true, force: true });
  });
  const bin = resolve(read('package.json').bin[entry.command]);
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [bin, ...entry.args],
    cwd: home,
    env: {
      HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: home,
      CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:' + worker.address().port,
      CLAUDE_MEM_WORKER_AUTOSTART: 'false', CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
    },
  }));
  const search = () => client.callTool({ name: 'search', arguments: { project: 'plugin-fixture', query: 'restore' } });
  const found = await search();
  assert.match(found.content[0].text, /Restore the blue canary/);
  assert.equal(queries[0].get('project'), 'plugin-fixture');
  assert.equal(queries[0].get('query'), 'restore');
  assert.equal((await search()).isError, true);
});
