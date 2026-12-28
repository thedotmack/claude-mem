import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Codex legacy receipts require matching source, checkout, session and freshness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-codex-receipt-'));
  const checkout = join(dir, 'fixture');
  const subdirectory = join(checkout, 'sub');
  mkdirSync(subdirectory, { recursive: true });
  execFileSync('git', ['init', '-q', checkout]);
  // Worker listings retain raw seconds or milliseconds, including at page boundaries.
  const since = 1_700_000_000_000;
  const record = { id: 7, project: 'fixture', platform_source: 'codex', content_session_id: 'test-turn', created_at_epoch: since / 1000 };
  const requests: URL[] = [];
  const staleMarker = join(dir, 'oauth-stale.marker');
  writeFileSync(staleMarker, 'test notice');
  let showCapture = true;
  let showDetail = false;
  let includeAllSources = false;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const url = new URL(request.url);
      requests.push(url);
      switch (url.pathname) {
        case '/api/prompts':
          return Response.json({ items: [{ ...record, id: 6, project: 'foreign' }, record] });
        case '/api/tool-uses':
          return Response.json({ toolUses: [
            { ...record, id: 8, platform_source: 'cursor' },
            { ...record, id: 9, created_at_epoch: since - 1 },
            { ...record, id: 10, created_at_epoch: since + 500 },
          ] });
        case '/api/observations':
          if (!showCapture) return Response.json({ items: [] });
          if (url.searchParams.get('limit') === '50' && url.searchParams.get('offset') === '0') {
            return Response.json({ items: [{ ...record, id: 40 }], hasMore: true });
          }
          return Response.json({ items: [
            { ...record, id: 11, content_session_id: 'other-turn', files_modified: '["fixture.md"]', facts: '["MARZIPAN-6419"]' },
            { ...record, id: 12, files_modified: '["another.md"]', facts: '["MARZIPAN-6419"]' },
            { ...record, id: 13, files_modified: '["fixture.md"]', title: 'Read the fixture' },
            { ...record, id: 14, files_modified: '["sub/fixture.md"]', title: 'Set the test label', facts: '["MARZIPAN-6419"]' },
          ] });
        case '/api/context/inject':
          return new Response(showDetail && !Number(url.searchParams.get('reserveChars'))
            ? 'The exact detail MARZIPAN-6419 is in fixture.md'
            : 'Started with the observation title only');
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  const entry = new URL('../../src/npx-cli/commands/connection.ts', import.meta.url).href;
  const runChecker = async (...options: string[]) => {
    const args = ['codex', '--project', 'fixture', '--since', String(since), '--session', 'test-turn',
      '--file', './fixture.md', '--fact', 'MARZIPAN-6419', '--startup', ...options];
    const child = Bun.spawn([
      process.execPath, '-e', `const {runConnectionCommand} = await import(${JSON.stringify(entry)});
      await runConnectionCommand(${JSON.stringify(args)});`,
    ], {
      cwd: subdirectory,
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir,
        CLAUDE_MEM_CONTEXT_PROJECTS: 'current', CLAUDE_MEM_PROVIDER: 'claude',
        CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: String(includeAllSources), CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: String(server.port), CLAUDE_MEM_AUTO_UPDATE: 'false', DO_NOT_TRACK: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { stdout, stderr, status };
  };
  try {
    showDetail = true;
    const { stdout, stderr, status } = await runChecker('--json');
    if (status !== 0) throw new Error(stderr || stdout);
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual({
      session: { id: null, contentSessionId: 'test-turn', startedAtEpoch: null },
      prompt: { id: 7, createdAtEpoch: since },
      tool: { id: 10, createdAtEpoch: since + 500 },
      observation: { id: 12, createdAtEpoch: since },
      pendingMessages: null,
      fileObservation: { id: 14, title: 'Set the test label', narrative: null, facts: ['MARZIPAN-6419'] },
      startupPreview: 'detail-missing',
      recallReadiness: 'context-pending',
    });
    for (const path of ['/api/tool-uses', '/api/observations']) {
      const query = requests.find(url => url.pathname === path)!.searchParams;
      expect(query.get('project')).toBe('fixture');
      expect(query.get('platformSource')).toBe('codex');
      expect(query.get('contentSessionId')).toBe('test-turn');
    }
    const startup = requests.find(url => url.pathname === '/api/context/inject')!.searchParams;
    expect(Number(startup.get('reserveChars'))).toBeGreaterThan(0);
    expect(startup.get('platformSource')).toBe('codex');
    expect(startup.get('projects')).toBe('fixture');
    expect(startup.toString()).not.toContain('MARZIPAN-6419');

    showCapture = false;
    const expired = await runChecker('--json', '--wait', '1');
    expect(expired.status).toBe(2);
    expect(JSON.parse(expired.stdout).recallReadiness).toBe('capture-pending');

    showCapture = true;
    showDetail = false;
    rmSync(staleMarker);
    includeAllSources = true;
    const makeReady = setTimeout(() => { showDetail = true; }, 500);
    try {
      const ready = await runChecker('--wait', '3');
      expect(ready.status).toBe(0);
      expect(ready.stdout).toContain('Claude-Mem recall readiness — Ready.');
      expect(requests.filter(url => url.pathname === '/api/context/inject').at(-1)?.searchParams.has('platformSource')).toBe(false);
      expect(requests.some(url => url.searchParams.get('offset') === '50')).toBe(true);
    } finally {
      clearTimeout(makeReady);
    }
  } finally {
    server.stop(true);
    rmSync(dir, { force: true, recursive: true });
  }
});
