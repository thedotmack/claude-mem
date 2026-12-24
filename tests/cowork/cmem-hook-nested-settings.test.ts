import { expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOOK = join(import.meta.dir, '../../cowork/scripts/cmem-hook.mjs');

it('Cowork signs in with a cloud-sync token saved inside the env block of settings.json', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cowork-nested-settings-'));
  const authorizations: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    request.resume();
    response.writeHead(202, { 'content-type': 'application/json' });
    response.end('{"accepted":1}');
  });
  try {
    mkdirSync(join(home, '.claude-mem'));
    writeFileSync(join(home, '.claude-mem', 'settings.json'), JSON.stringify({
      env: { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'nested-token' },
    }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) => {
      const child = execFile('node', [HOOK, 'observation'], {
        env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, CMEM_API_BASE: `http://127.0.0.1:${port}` },
        timeout: 10_000,
      }, error => error ? reject(error) : resolve());
      child.stdin!.end(JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_use_id: 't' }));
    });
    expect(authorizations).toEqual(['Bearer nested-token']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});
