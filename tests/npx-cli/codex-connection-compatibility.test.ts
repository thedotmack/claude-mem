import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Codex legacy receipts require matching source, checkout, session and freshness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-codex-receipt-'));
  const record = { id: 7, project: 'fixture', platform_source: 'codex', content_session_id: 'test-turn', created_at_epoch: 500 };
  const requests: URL[] = [];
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
            { ...record, id: 9, created_at_epoch: 99 },
            { ...record, id: 10 },
          ] });
        case '/api/observations':
          return Response.json({ items: [
            { ...record, id: 11, content_session_id: 'other-turn', files_modified: '["fixture.md"]', facts: '["MARZIPAN-6419"]' },
            { ...record, id: 12, files_modified: '["another.md"]', facts: '["MARZIPAN-6419"]' },
            { ...record, id: 13, files_modified: '["fixture.md"]', title: 'Read the fixture' },
            { ...record, id: 14, files_modified: '["fixture.md"]', title: 'Set the test label', facts: '["MARZIPAN-6419"]' },
          ] });
        case '/api/context/inject':
          return new Response('Started with the observation title only');
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  const entry = new URL('../../src/npx-cli/commands/connection.ts', import.meta.url).href;
  try {
    const child = Bun.spawn([
      process.execPath, '-e', `const {runConnectionCommand} = await import(${JSON.stringify(entry)});
      await runConnectionCommand(['codex', '--project', 'fixture', '--since', '100', '--session', 'test-turn',
        '--file', 'fixture.md', '--fact', 'MARZIPAN-6419', '--startup', '--json']);`,
    ], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir, CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: String(server.port), CLAUDE_MEM_AUTO_UPDATE: 'false', DO_NOT_TRACK: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (status !== 0) throw new Error(stderr || stdout);
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual({
      session: { id: null, contentSessionId: 'test-turn', startedAtEpoch: null },
      prompt: { id: 7, createdAtEpoch: 500 },
      tool: { id: 10, createdAtEpoch: 500 },
      observation: { id: 12, createdAtEpoch: 500 },
      pendingMessages: null,
      fileObservation: { id: 14, title: 'Set the test label', narrative: null, facts: ['MARZIPAN-6419'] },
      startupPreview: 'detail-missing',
    });
    for (const path of ['/api/tool-uses', '/api/observations']) {
      const query = requests.find(url => url.pathname === path)!.searchParams;
      expect(query.get('project')).toBe('fixture');
      expect(query.get('platformSource')).toBe('codex');
      expect(query.get('contentSessionId')).toBe('test-turn');
    }
    const startup = requests.find(url => url.pathname === '/api/context/inject')!.searchParams;
    expect(startup.get('platformSource')).toBe('codex');
    expect(startup.get('projects')).toBe('fixture');
    expect(startup.toString()).not.toContain('MARZIPAN-6419');
  } finally {
    server.stop(true);
    rmSync(dir, { force: true, recursive: true });
  }
});
