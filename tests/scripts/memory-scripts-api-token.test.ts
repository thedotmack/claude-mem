import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dir, '../..');

// With a local API token set, the worker answers 401 to any request without it.
it.each([
  ['export-memories.ts', (data: string) => ['a query', join(data, 'out.json')]],
  ['import-memories.ts', (data: string) => [join(data, 'in.json')]],
  ['check-pending-queue.ts', () => ['--process']],
])('%s sends the local API token on every request', (script, scriptArgs) => {
  const data = mkdtempSync(join(tmpdir(), 'memory-scripts-token-'));
  try {
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_LOCAL_API_TOKEN: 'local-secret' }));
    writeFileSync(join(data, 'in.json'), JSON.stringify({ observations: [{ title: 'fixture' }] }));
    const entry = join(root, 'scripts', script);
    const child = Bun.spawnSync([process.execPath, '-e', `
      process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(scriptArgs(data))}];
      globalThis.fetch = async (url, init) => {
        const token = new Headers(init?.headers).get('X-Claude-Mem-Token');
        console.log('TOKEN ' + token + ' ' + new URL(url).pathname);
        return Response.json({ observations: [{ memory_session_id: 'm' }], sessions: [], prompts: [], stats: {}, queueDepth: 1 });
      };
      await import(${JSON.stringify(pathToFileURL(entry).href)});
    `], { cwd: root, env: { ...process.env, CLAUDE_MEM_DATA_DIR: data, CLAUDE_CONFIG_DIR: join(data, 'config') } });
    const requests = child.stdout.toString().split('\n').filter(line => line.startsWith('TOKEN '));
    expect(requests.length, child.stderr.toString()).toBeGreaterThan(1);
    expect(requests.filter(line => !line.startsWith('TOKEN local-secret '))).toEqual([]);
  } finally { rmSync(data, { recursive: true, force: true }); }
});
