import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { bypassProxyForLoopback } from '../../src/shared/loopback-proxy-bypass.js';

/**
 * A proxy named by HTTP_PROXY cannot reach this machine's worker. The real hook and
 * worker-service entry points run against a fake worker, beside a proxy that must stay unused.
 */

const root = join(import.meta.dir, '..', '..');
const PROXY_VARIABLES = /^(https?|all|no)_proxy$/i;

let dataDirectory: string;
let worker: ReturnType<typeof Bun.serve>;
let proxy: ReturnType<typeof Bun.serve>;
let workerRequests: string[];
let proxyRequests: string[];

async function run(args: string[], proxyEnvironment: Record<string, string>, stdin = ''): Promise<string> {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !PROXY_VARIABLES.test(name)));
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: root,
    env: {
      ...(inherited as Record<string, string>),
      CLAUDE_CONFIG_DIR: dataDirectory,
      CLAUDE_MEM_DATA_DIR: dataDirectory,
      CLAUDE_MEM_WORKER_URL: `http://127.0.0.1:${worker.port}`,
      CLAUDE_MEM_RUNTIME: 'worker',
      CLAUDE_MEM_TELEMETRY: '0',
      ...proxyEnvironment,
    },
    stdin: new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return stdout;
}

beforeEach(() => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'claude-mem-loopback-proxy-'));
  workerRequests = [];
  proxyRequests = [];
  worker = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      workerRequests.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ status: 'ok', pid: 4242, version: 'test', uptime: 1 });
    },
  });
  proxy = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      proxyRequests.push(`${request.method} ${request.url}`);
      return new Response('cannot reach that address', { status: 502 });
    },
  });
});

afterEach(() => {
  worker.stop(true);
  proxy.stop(true);
  rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

describe('worker requests with HTTP_PROXY set', () => {
  const prompt = JSON.stringify({
    session_id: 'loopback-proxy', cwd: root, prompt: 'keep this on my machine', hook_event_name: 'UserPromptSubmit',
  });

  for (const [label, extra] of [
    ['no NO_PROXY', {}],
    ['NO_PROXY=localhost', { NO_PROXY: 'localhost' }],
    ['no_proxy=corp.example', { no_proxy: 'corp.example' }],
  ] as const) {
    it(`saves a prompt without asking the proxy (${label})`, async () => {
      await run(['src/cli/hook-entry.ts', 'hook', 'claude-code', 'session-init'],
        { HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, ...extra }, prompt);
      expect(proxyRequests).toEqual([]);
      expect(workerRequests).toContain('POST /api/sessions/init');
    }, 30_000);
  }

  it('finds the running worker from the worker-service commands', async () => {
    const stdout = await run(['src/services/worker-service.ts', 'start'], { http_proxy: `http://127.0.0.1:${proxy.port}` });
    expect(proxyRequests).toEqual([]);
    expect(JSON.parse(stdout.trim().split('\n').pop()!).status).toBe('ready');
  }, 30_000);

  it('reaches the worker from the client the Pi extension uses', async () => {
    const script = `
      const { createHarnessWorkerClient } = await import('./src/integrations/harness-worker.ts');
      const worker = createHarnessWorkerClient({ startIfNeeded: false });
      await worker.ready();
      await worker.post('/api/sessions/init', { prompt: 'keep this on my machine' });
    `;
    await run(['-e', script], { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` });
    expect(proxyRequests).toEqual([]);
    expect(workerRequests).toEqual(['GET /api/health', 'POST /api/sessions/init']);
  }, 30_000);

  it('reaches the worker from the OpenCode plugin', async () => {
    const script = `
      const { createCore } = await import('./src/integrations/opencode-plugin/core.ts');
      await createCore({ directory: process.cwd() }).captureUserPrompt('loopback-proxy', 'keep this on my machine');
    `;
    await run(['-e', script], { HTTP_PROXY: `http://127.0.0.1:${proxy.port}` });
    expect(proxyRequests).toEqual([]);
    expect(workerRequests).toEqual(['POST /api/sessions/init']);
  }, 30_000);

  for (const [label, extra] of [
    ['no NO_PROXY', {}],
    ['no_proxy=corp.example', { no_proxy: 'corp.example' }],
  ] as const) {
    it(`reaches the worker from the OMP hook (${label})`, async () => {
      const script = `
        const { default: register } = await import('./omp/hooks/claude-mem.ts');
        const handlers = {};
        register({ on: (event, handler) => { handlers[event] = handler; } });
        const ctx = { cwd: process.cwd() };
        await handlers.session_start();
        await handlers.before_agent_start({ prompt: 'keep this on my machine' }, ctx);
        await handlers.context({ messages: [{ role: 'user', content: 'keep this on my machine' }] }, ctx);
      `;
      await run(['-e', script], {
        HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, CLAUDE_MEM_WORKER_PORT: String(worker.port), ...extra,
      });
      expect(proxyRequests).toEqual([]);
      expect(workerRequests.sort()).toEqual(['GET /api/context/inject', 'POST /api/sessions/init']);
    }, 30_000);
  }
});

describe('bypassProxyForLoopback', () => {
  it('adds the loopback names once, beside the hosts already listed', () => {
    const env: NodeJS.ProcessEnv = { HTTP_PROXY: 'http://proxy.example:8080', no_proxy: 'corp.example, localhost' };
    bypassProxyForLoopback(env);
    bypassProxyForLoopback(env);
    expect(env).toEqual({ HTTP_PROXY: 'http://proxy.example:8080', no_proxy: 'corp.example,localhost,127.0.0.1,::1' });
  });

  it('keeps NO_PROXY=* as it is, which child processes honour only when it stands alone', () => {
    const env: NodeJS.ProcessEnv = { HTTP_PROXY: 'http://proxy.example:8080', NO_PROXY: '*' };
    bypassProxyForLoopback(env);
    expect(env).toEqual({ HTTP_PROXY: 'http://proxy.example:8080', NO_PROXY: '*' });
  });

  it('leaves an environment without a proxy alone', () => {
    const env: NodeJS.ProcessEnv = { HTTPS_PROXY: 'http://proxy.example:8080' };
    bypassProxyForLoopback(env);
    expect(env).toEqual({ HTTPS_PROXY: 'http://proxy.example:8080' });
  });
});
