import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dir, '../..');
let home: string;
let data: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'memory-scripts-token-'));
  data = join(home, 'data');
  mkdirSync(join(home, '.claude-mem'));
  mkdirSync(data);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Run a script against a stubbed worker and return each request as "token method origin/path". */
function requestsOf(script: string, args: string[]): string[] {
  const entry = join(root, 'scripts', script);
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, 'config') };
  for (const name of Object.keys(env)) if (name.startsWith('CLAUDE_MEM_')) delete env[name];
  const child = Bun.spawnSync([process.execPath, '-e', `
    process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(args)}];
    const replies = {
      '/api/search': { observations: [{ memory_session_id: 'm' }], sessions: [], prompts: [] },
      '/api/sdk-sessions/batch': [],
      '/api/import': { stats: {} },
      '/api/processing-status': { queueDepth: 1 },
    };
    globalThis.fetch = async (url, init) => {
      const { origin, pathname } = new URL(url);
      console.log('REQUEST ' + new Headers(init?.headers).get('X-Claude-Mem-Token') + ' ' + (init?.method ?? 'GET') + ' ' + origin + pathname);
      return Response.json(replies[pathname] ?? {});
    };
    await import(${JSON.stringify(pathToFileURL(entry).href)});
  `], { cwd: root, env });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
  return child.stdout.toString().split('\n').filter(line => line.startsWith('REQUEST ')).map(line => line.slice('REQUEST '.length));
}

const saveSettings = (worker: Record<string, string>) => {
  writeFileSync(join(home, '.claude-mem', 'settings.json'), JSON.stringify({ CLAUDE_MEM_DATA_DIR: data }));
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_LOCAL_API_TOKEN: 'local-secret', CLAUDE_MEM_WORKER_PORT: '45678', ...worker }));
};

// With a local API token set, the worker answers 401 to any request without it.
it.each([
  ['export-memories.ts', () => ['a query', join(home, 'out.json')], ['GET', '/api/search', 'POST', '/api/sdk-sessions/batch']],
  ['import-memories.ts', () => [join(home, 'in.json')], ['GET', '/api/stats', 'POST', '/api/import']],
  ['check-pending-queue.ts', () => ['--process'], ['GET', '/api/health', 'GET', '/api/processing-status', 'POST', '/api/processing']],
])('%s sends the local API token on every request', (script, args, expected) => {
  saveSettings({});
  writeFileSync(join(home, 'in.json'), JSON.stringify({ observations: [{ title: 'fixture' }] }));
  const requests = requestsOf(script, args());
  expect(requests.flatMap(line => line.replace('local-secret ', '').replace('http://127.0.0.1:45678', '').split(' '))).toEqual(expected);
  expect(requests.every(line => line.startsWith('local-secret '))).toBe(true);
});

it('sends the token to a worker on port 80', () => {
  saveSettings({ CLAUDE_MEM_WORKER_PORT: '80' });
  expect(requestsOf('check-pending-queue.ts', [])[0]).toBe('local-secret GET http://127.0.0.1/api/health');
});

it('keeps the token from a remote worker the user has not named', () => {
  saveSettings({ CLAUDE_MEM_WORKER_HOST: 'worker.example' });
  writeFileSync(join(home, 'in.json'), JSON.stringify({ observations: [{ title: 'fixture' }] }));
  expect(requestsOf('import-memories.ts', [join(home, 'in.json')])).toEqual([
    'null GET http://worker.example:45678/api/stats', 'null POST http://worker.example:45678/api/import',
  ]);
});
