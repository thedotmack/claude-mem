// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runObserverCommand } from '../../src/cli/observer-gaps.js';
import { LOCAL_API_TOKEN_HEADER } from '../../src/shared/local-api-token.js';
import { HARD_CAP_RECOVERY_MAX_PAID_SENDS } from '../../src/services/sqlite/observer-coverage.js';

let dir: string, settingsPath: string, server: ReturnType<typeof Bun.serve>;
let requests: [string, string, string | null, unknown, string | null][], respond: (req: Request) => Response;
const headers = { 'Content-Type': 'application/x-ndjson; charset=utf-8' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'observer-titans-'));
  settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, '{}');
  requests = [];
  respond = () => new Response('{"result":{"failed":0}}\n', { headers });
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    requests.push([
      req.method,
      new URL(req.url).pathname,
      req.headers.get('content-type'),
      await req.json(),
      req.headers.get(LOCAL_API_TOKEN_HEADER),
    ]);
    return respond(req);
  } });
});

afterEach(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

/** Pass null to use the worker address from settings.json. */
async function run(args: string[], workerBaseUrl: string | null = server.url.href) {
  let out = '', err = '';
  const stdout = spyOn(process.stdout, 'write').mockImplementation(chunk => { out += String(chunk); return true; });
  const stderr = spyOn(process.stderr, 'write').mockImplementation(chunk => { err += String(chunk); return true; });
  try {
    const code = await runObserverCommand('backfill-titans', args, workerBaseUrl === null ? { settingsPath } : { settingsPath, workerBaseUrl });
    return { code, out, err };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

test('previews by default over one POST and separates streamed progress from the final JSON', async () => {
  respond = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"progress":{"scanned":1}}\n{"pro'));
      setImmediate(() => {
        controller.enqueue(new TextEncoder().encode('gress":{"scanned":2}}\r\n{"result":{"failed":0,"eligible":1}}'));
        controller.close();
      });
    },
  }), { headers });
  const result = await run([]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual({ failed: 0, eligible: 1 });
  expect(result.err).toBe('{"scanned":1}\n{"scanned":2}\n');
  expect(requests).toEqual([['POST', '/api/observer/backfill-titans', 'application/json', { apply: false }, null]]);
});

test('applies on the configured observer, with or without a per-run request limit, and never names a local model', async () => {
  expect((await run(['--apply'])).code).toBe(0);
  expect((await run(['--apply', '--limit=4'])).code).toBe(0);
  expect((await run(['--apply', '--max-paid-sends', String(HARD_CAP_RECOVERY_MAX_PAID_SENDS)])).code).toBe(0);
  expect(requests.map(r => r[3])).toEqual([
    { apply: true }, { apply: true, limit: 4 }, { apply: true, maxPaidSends: HARD_CAP_RECOVERY_MAX_PAID_SENDS },
  ]);
});

test('help and invalid or ambiguous spend options never contact the worker', async () => {
  const help = await run(['--help']);
  expect(help.code).toBe(0);
  expect(help.out).toContain('Claude-Mem observer');
  expect(help.out).not.toContain('Ollama');
  expect(help.out).toContain('Cloud Sync');
  for (const args of [
    ['--apply', '--max-paid-sends', String(HARD_CAP_RECOVERY_MAX_PAID_SENDS + 1)],
    ['--max-paid-sends=5'], ['--model=local'], ['--limit=5'], ['--apply', '--limit', '0'],
    ['--apply', '--model=x'], ['--apply', '--apply'],
    ['--apply', '--max-paid-sends=1.5'], ['--apply', '--max-paid-sends=0'], ['--apply', '--other'],
  ]) expect((await run(args)).code).toBe(1);
  expect(requests).toHaveLength(0);
});

test('rejects remote worker settings, unsafe overrides, unreadable settings and capture opt-outs', async () => {
  for (const url of ['https://example.invalid', 'https://x.localhost', 'http://person@localhost', server.url.href + 'other']) {
    expect((await run(['--apply'], url)).code).toBe(1);
  }
  for (const settings of [
    { CLAUDE_MEM_RUNTIME: 'server' }, { CLAUDE_MEM_WORKER_URL: server.url.href },
    { CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'false' }, { CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: 'false' },
    { CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false' }, { CLAUDE_MEM_OBSERVER_ENABLED: 'false' },
  ]) {
    writeFileSync(settingsPath, JSON.stringify(settings));
    expect((await run(['--apply'])).code).toBe(1);
  }
  writeFileSync(settingsPath, '{');
  expect((await run([])).code).toBe(1);
  expect(requests).toHaveLength(0);
});

test('never follows redirects or retries and rejects an incomplete report', async () => {
  respond = () => Response.redirect(server.url.href + 'redirect', 307);
  expect((await run(['--apply', '--max-paid-sends=1'])).code).toBe(1);
  for (const body of ['{"progress":{"scanned":1}}\n', '{"error":"stopped"}', 'broken', '{"result":{}}']) {
    respond = () => new Response(body, { headers });
    const result = await run([]);
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
  }
  expect(requests).toHaveLength(5);
  respond = () => new Response('{"result":{"failed":2,"stored":1}}\n', { headers });
  expect(await run(['--apply'])).toMatchObject({ code: 2, out: '{"failed":2,"stored":1}\n' });
  respond = () => new Response('{"result":{"failed":0,"stopped":true}}\n', { headers });
  expect((await run(['--apply'])).code).toBe(2);
});

test('sends X-Claude-Mem-Token from settings.json to the configured local worker and omits it for other loopback ports', async () => {
  const token = 'titans-local-api-secret';
  const envKeys = ['CLAUDE_MEM_WORKER_HOST', 'CLAUDE_MEM_WORKER_PORT', 'CLAUDE_MEM_LOCAL_API_TOKEN'] as const;
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  for (const k of envKeys) delete process.env[k];
  respond = (req) => req.headers.get(LOCAL_API_TOKEN_HEADER) === token
    ? new Response('{"result":{"failed":0,"eligible":2}}\n', { headers })
    : new Response('{"error":"Unauthorized"}', { status: 401, headers: { 'Content-Type': 'application/json' } });

  try {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(server.port),
      CLAUDE_MEM_LOCAL_API_TOKEN: token,
    }));
    process.env.CLAUDE_MEM_LOCAL_API_TOKEN = 'wrong-env-override';

    const ok = await run([], null);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out)).toEqual({ failed: 0, eligible: 2 });
    expect(requests.at(-1)?.[4]).toBe(token);

    // Explicit workerBaseUrl targeting a different loopback port must not receive the token.
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: String(server.port === 37777 ? 37778 : 37777),
      CLAUDE_MEM_LOCAL_API_TOKEN: token,
    }));
    const refused = await run([], server.url.href);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('HTTP 401');
    expect(requests.at(-1)?.[4]).toBeNull();
  } finally {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  }
});
