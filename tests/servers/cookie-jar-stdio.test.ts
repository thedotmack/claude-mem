import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the installed Node bundle with an isolated account and no network.
// The fake gh accepts only the precise read-only commands for the approved run.
it.skipIf(process.platform === 'win32')('returns the approved status through the shipped stdio transport', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-cookie-jar-'));
  const bundle = join(import.meta.dir, '../../plugin/scripts/mcp-server.cjs');
  const shim = join(dir, 'fixture.cjs');
  const client = new Client({ name: 'stdio fixture', version: '1' });
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_AUTOSTART: 'false', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'test-only', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'test-owner',
    }));
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
case "$*" in
  "api --hostname github.com --method GET user") echo '{"login":"example"}';;
  "api --hostname github.com --method GET repos/demo/repo/actions/runs/99")
    echo '{"id":99,"repository":{"full_name":"demo/repo"},"status":"completed","conclusion":"success"}';;
  *) exit 1;;
esac
`, { mode: 0o700 });
    writeFileSync(shim, `
      const assert = require('node:assert/strict');
      let saved;
      const createdAt = Date.now();
      const steps = ['request', 'status', 'use', 'receipt'];
      global.fetch = async (url, init) => {
        assert.equal(url, 'https://cmem.ai/api/cookie-jar/agent');
        assert.equal(init.headers.Authorization, 'Bearer test-only');
        assert.equal(init.headers['X-User-Id'], 'test-owner');
        const data = JSON.parse(init.body);
        assert.equal(data.op, steps.shift());
        if (data.op === 'request') saved = data;
        assert.equal(saved.terms.agent, 'stdio fixture');
        assert.equal(saved.terms.githubUser, 'example');
        assert.equal(data.id, saved.id);
        assert.equal(data.nonce, saved.nonce);
        return Response.json({
          id: saved.id, terms: saved.terms, state: data.op === 'request' ? 'pending' : 'approved',
          createdAt, expiresAt: createdAt + 60_000, reads: steps.length ? 0 : 1,
          lastReadAt: steps.length ? null : Date.now(),
        });
      };
    `);
    await client.connect(new StdioClientTransport({
      command: 'node', args: ['--require', shim, bundle], cwd: dir,
      env: {
        HOME: dir, PATH: dir + ':' + process.env.PATH, CLAUDE_MEM_RUNTIME: 'worker', DO_NOT_TRACK: '1',
        CLAUDE_MEM_DATA_DIR: dir, CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      },
    }));
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(result.isError, text).not.toBe(true);
      expect(text).not.toContain('nonce');
      expect(text).not.toContain('test-only');
      return JSON.parse(text);
    }
    const request = await call('cookie_jar_request', { repo: 'demo/repo', runId: '99', minutes: 15, purpose: 'Test' });
    expect(request.state).toBe('pending');
    const read = await call('cookie_jar_read', { id: request.id });
    expect(read.run).toEqual({ status: 'completed', conclusion: 'success' });
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
