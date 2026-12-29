import { expect, it } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Local API token mode (#5141): the worker refuses a request without the token.
it('OpenClaw sends the settings.json local API token to this machine\'s worker only', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'owned-openclaw-token-')));
  try {
    const child = Bun.spawn([process.execPath, 'tests/fixtures/openclaw/local-api-token.ts', home], {
      // The environment cannot replace the token the worker reads from its file.
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_MEM_LOCAL_API_TOKEN: 'from-the-environment' },
      stdout: 'pipe', stderr: 'pipe', timeout: 8000,
    });
    const [output, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(exit, output).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 10000);

it('OpenClaw TeamBrain commands authenticate against a token-protected local worker', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'owned-openclaw-teambrain-token-')));
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.headers.get('x-claude-mem-token') !== 'owned-token') {
        return Response.json({ error: 'Unauthorized', message: 'Missing or invalid local API token' }, { status: 401 });
      }
      seen.push(`${req.method} ${url.pathname}`);
      if (req.method === 'GET' && url.pathname === '/api/teambrain/status') {
        return Response.json({
          configured: true,
          selectedTeamId: 'team-1',
          teams: [{ id: 'team-1', name: 'Acme Eng', role: 'admin', broadcasting: true }],
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/teambrain/brief') {
        return new Response(`Brief for ${url.searchParams.get('project')}`);
      }
      if (req.method === 'GET' && url.pathname === '/api/teambrain/board') {
        return Response.json({ lists: [], findings: [] });
      }
      if (req.method === 'POST' && url.pathname === '/api/teambrain/search') {
        if (!req.headers.get('content-type')?.includes('application/json')) {
          return Response.json({ error: 'Missing Content-Type' }, { status: 400 });
        }
        const body = await req.json() as { query?: string; limit?: number };
        return new Response(`Match for ${body.query} (limit ${body.limit})`);
      }
      return new Response('Not found', { status: 404 });
    },
  });
  try {
    const child = Bun.spawn([process.execPath, 'tests/fixtures/openclaw/local-api-token.ts', home, String(server.port)], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_MEM_LOCAL_API_TOKEN: 'from-the-environment' },
      stdout: 'pipe', stderr: 'pipe', timeout: 10000,
    });
    const [output, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(exit, output).toBe(0);
    expect(seen).toEqual([
      'GET /api/teambrain/status',
      'GET /api/teambrain/brief',
      'GET /api/teambrain/status',
      'GET /api/teambrain/board',
      'POST /api/teambrain/search',
    ]);
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
