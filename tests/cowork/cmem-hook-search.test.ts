import { describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOOK = join(import.meta.dir, '../../cowork/scripts/cmem-hook.mjs');

describe('Cowork search command', () => {
  it.each([
    [['auth bug'], { query: 'auth bug', limit: 20 }],
    [['auth', 'bug'], { query: 'auth bug', limit: 20 }],
    [['auth bug', '--limit', '5'], { query: 'auth bug', limit: 5 }],
    [['--limit', '5', 'auth', 'bug'], { query: 'auth bug', limit: 5 }],
  ])('search %j asks for the whole query', async (args, expected) => {
    const home = mkdtempSync(join(tmpdir(), 'cowork-search-'));
    const asked: unknown[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        asked.push(JSON.parse(body).params.arguments);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'one result' }] } }));
      });
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const out = await new Promise<string>((resolve, reject) => {
        execFile('node', [HOOK, 'search', ...args], {
          env: {
            PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home,
            CMEM_API_BASE: `http://127.0.0.1:${port}`, CMEM_API_KEY: 'test-key',
          },
          timeout: 10_000,
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      expect(asked).toEqual([expected]);
      expect(out.trim()).toBe('one result');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });
});
