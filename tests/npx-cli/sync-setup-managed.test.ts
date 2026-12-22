import { expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A TeamBrain seat's access covers sync, so its saved connection is used as it is: setup must not
// send a seat back to device approval, which would refuse it and never reach the import.
it.each(['cloud_sync', 'teambrain_seat'])('a managed worker completes import for a %s plan and explains missing local Codex capture without restarting it', async plan => {
  const home = mkdtempSync(join(tmpdir(), 'cmem-managed-sync-'));
  const workspace = join(home, 'project');
  const data = join(home, 'data');
  mkdirSync(workspace); mkdirSync(data);
  const posts: string[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    const route = new URL(req.url).pathname;
    if (req.method === 'POST') posts.push(route);
    if (route === '/api/sync/status') return Response.json({ configured: true, hub: { reachable: true } });
    if (route === '/api/sync/setup/import-prompts') return Response.json({ eligible: 2, confirmed: 2, queued: 0, failed: 0, skippedSources: 0, detectedAgents: ['Codex'] });
    return Response.json({ status: 'ok' });
  } });
  try {
    const account = randomUUID();
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_PRO_PLAN: plan, CLAUDE_MEM_CLOUD_SYNC_USER_ID: account }));
    const entry = join(import.meta.dir, '../../src/npx-cli/index.ts');
    const child = Bun.spawn([process.execPath, entry, 'sync', 'setup', '--agent', 'codex-cli', '--account', account], {
      cwd: workspace, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, HOME: home, USERPROFILE: home,
        CLAUDE_CONFIG_DIR: join(home, 'claude'), CLAUDE_MEM_DATA_DIR: data, CLAUDE_MEM_TELEMETRY: '0', DO_NOT_TRACK: '1',
        CLAUDE_MEM_WORKER_URL: '', CLAUDE_MEM_WORKER_SCRIPT_PATH: '', CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: String(server.port), CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      },
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stderr }).toMatchObject({ code: 0 });
    expect(posts).toEqual(['/api/sync/setup/import-prompts']);
    expect(stdout).toContain('2 confirmed synced');
    expect(stdout).toContain('Future capture still needs the local agent plugin');
    expect(stdout).toContain('--setup defer --no-auto-start');
  } finally {
    await server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

it.each(['connected', 'old', 'html', 'redirect', 'wrong', 'offline'])(
  'sync connect checks the local owner without importing or pairing when worker state is %s',
  async scenario => {
    const home = mkdtempSync(join(tmpdir(), 'cmem-verify-'));
    const data = join(home, '.claude-mem');
    mkdirSync(data);
    const id = randomUUID();
    const original = JSON.stringify({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: id, CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'private-test-value' });
    writeFileSync(join(data, 'settings.json'), original);
    const posts: string[] = [];
    let owner: string | undefined;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === 'POST') posts.push(path);
      if (path !== '/api/sync/setup/verify') return Response.json({ status: 'ok' });
      owner = (await req.json() as { expectedAccount: string }).expectedAccount;
      if (scenario === 'old') return new Response(null, { status: 404 });
      if (scenario === 'html') return new Response('<html>private-worker-page</html>');
      if (scenario === 'redirect') return Response.redirect(new URL('/unexpected', req.url), 307);
      if (scenario === 'wrong') return new Response(null, { status: 409 });
      return Response.json({ configured: true, hub: { reachable: scenario !== 'offline' } });
    } });
    try {
      const entry = join(import.meta.dir, '../../src/npx-cli/index.ts');
      const child = Bun.spawn([process.execPath, entry, 'sync', 'connect', '--account', id], {
        cwd: home, stdout: 'pipe', stderr: 'pipe',
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, DO_NOT_TRACK: '1',
          CLAUDE_MEM_DATA_DIR: data, CLAUDE_MEM_WORKER_PORT: String(server.port),
          CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_AUTOSTART: 'false',
          CMEM_PRO_ORIGIN: server.url.origin },
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(owner).toBe(id);
      expect(posts).toEqual(['/api/sync/setup/verify']);
      expect(code).toBe(scenario === 'connected' ? 0 : 1);
      if (scenario === 'connected') expect(out).toContain('already connected');
      if (scenario === 'html' || scenario === 'old') expect(err).toContain('npx claude-mem@latest update');
      expect(out + err).not.toMatch(/private-test-value|private-worker-page|Device code/);
      expect(readFileSync(join(data, 'settings.json'), 'utf8')).toBe(original);
    } finally {
      await server.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000,
);
