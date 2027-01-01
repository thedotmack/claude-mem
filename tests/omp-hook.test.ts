import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { homedir, tmpdir } from 'os';
import { basename, join } from 'path';
import { pathToFileURL } from 'url';
import registerClaudeMemHook from '../omp/hooks/claude-mem.ts';
import { getDefaultWorkerPort } from '../src/shared/install-port.js';

type HookHandler = (...args: unknown[]) => unknown;

type CapturedRequest = {
  url: URL;
  path: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
};

type Reply = { status?: number; body?: Record<string, unknown> };

// Records every request; `replyFor` decides the response per path (default 200 {}).
function installFetchCapture(
  requests: CapturedRequest[],
  replyFor: (path: string) => Reply = () => ({}),
): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      url,
      path: url.pathname,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    const reply = replyFor(url.pathname);
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as typeof fetch;
}

// Flush every pending microtask. The compact/shutdown summaries are detached
// chains (void pendingInit.then(...) -> fetch -> .then), so counting individual
// `await Promise.resolve()` calls is fragile; this suite uses no wall-clock
// sleeps.
async function drainMicrotasks(): Promise<void> {
  for (let index = 0; index < 40; index += 1) {
    await Promise.resolve();
  }
}

// Same capture as installFetchCapture, except /api/sessions/init hangs until
// releaseInit() is called (then answers `initReply`), so a test can observe
// exactly what the hook sends while session init is still in flight.
function installDeferredInitCapture(
  requests: CapturedRequest[],
  initReply: Record<string, unknown> = {},
): { releaseInit: () => void } {
  let releaseInit = (): void => {};
  const initGate = new Promise<void>(resolve => {
    releaseInit = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const isInit = url.pathname === '/api/sessions/init';
    if (isInit) await initGate;
    requests.push({
      url,
      path: url.pathname,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(isInit ? initReply : {}), { status: 200 });
  }) as typeof fetch;
  return { releaseInit };
}

// Records each request as it is sent; each init reply is held until
// releaseNextInit() answers the oldest one still waiting.
function installHeldInitCapture(requests: CapturedRequest[]): { releaseNextInit: () => void } {
  const heldInits: Array<() => void> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      url,
      path: url.pathname,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (url.pathname === '/api/sessions/init') await new Promise<void>(resolve => heldInits.push(resolve));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  return { releaseNextInit: () => heldInits.shift()?.() };
}

// The breaker is module state: once its 30 s window has passed, one
// successful request closes it again for the tests that follow.
async function closeBreaker(handlers: Record<string, HookHandler>): Promise<void> {
  const afterTheBreakerWindow = Date.now() + 31_000;
  const nowSpy = spyOn(Date, 'now').mockReturnValue(afterTheBreakerWindow);
  globalThis.fetch = (async () => new Response('', { status: 200 })) as typeof fetch;
  await handlers.context?.({ messages: [] }, { cwd: '/tmp/omp-close-breaker' });
  nowSpy.mockRestore();
  await handlers.session_shutdown?.();
}

function registerHook(): Record<string, HookHandler> {
  const handlers: Record<string, HookHandler> = {};
  registerClaudeMemHook({
    on(event, handler) {
      handlers[event] = handler as HookHandler;
    },
  } as unknown as Parameters<typeof registerClaudeMemHook>[0]);
  return handlers;
}

const ENV_KEYS = [
  'CLAUDE_MEM_WORKER_URL', 'CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST',
  'CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_WORKER_PORT', 'CLAUDE_MEM_WORKER_HOST',
  'CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES', 'CLAUDE_MEM_RULES_INJECT_MODE',
  'CLAUDE_MEM_RUNTIME', 'CLAUDE_MEM_LOCAL_API_TOKEN',
  'CLAUDE_MEM_SERVER_URL', 'CLAUDE_MEM_SERVER_API_KEY', 'CLAUDE_MEM_SERVER_PROJECT_ID',
  'CLAUDE_MEM_SERVER_BETA_URL', 'CLAUDE_MEM_SERVER_BETA_API_KEY', 'CLAUDE_MEM_SERVER_BETA_PROJECT_ID',
  'CLAUDE_MEM_EXCLUDED_PROJECTS', 'CLAUDE_MEM_SKIP_TOOLS', 'CLAUDE_MEM_INTERNAL', 'CLAUDE_MEM_OBSERVER_ENABLED',
] as const;

describe('OMP Claude Mem hook', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let dataDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    // Each test reads settings.json from its own data dir.
    dataDir = mkdtempSync(join(tmpdir(), 'omp-hook-data-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
    for (const key of ENV_KEYS) {
      if (key !== 'CLAUDE_MEM_DATA_DIR') delete process.env[key];
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('sends the session cwd on init and leaves naming the project to the worker', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'name my project' }, { cwd: 'C:\\work\\acme' });
    await drainMicrotasks();

    const init = requests.find(request => request.path === '/api/sessions/init');
    expect(init?.body).toMatchObject({ prompt: 'name my project', platformSource: 'omp', cwd: 'C:\\work\\acme' });
    expect(init?.body.project).toBeUndefined();
  });

  it('reads the worker port and host from settings.json', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_PORT: '45678',
      CLAUDE_MEM_WORKER_HOST: '127.0.0.2',
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();

    expect(requests[0]?.url.host).toBe('127.0.0.2:45678');
  });

  // CLAUDE_MEM_WORKER_URL overrides host and port for every client (docs/public/configuration.mdx).
  it.each([
    ['https://worker.example.com/', 'worker.example.com', '', 'https://worker.example.com', null],
    ['https://worker.example.com', 'worker.example.com', 'worker.example.com', 'https://worker.example.com', 'omp-secret'],
    ['https://other.example.com', 'worker.example.com', 'worker.example.com', 'https://other.example.com', null],
    ['http://127.0.0.1:45678', '127.0.0.1', '', 'http://127.0.0.1:45678', 'omp-secret'],
    // An SSH forward to another machine's worker.
    ['http://127.0.0.1:45999', '127.0.0.1', '', 'http://127.0.0.1:45999', null],
  ])('sends everything to CLAUDE_MEM_WORKER_URL %s (host %s, token host %s)', async (workerUrl, host, tokenHost, origin, token) => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_URL: workerUrl, CLAUDE_MEM_WORKER_PORT: '45678', CLAUDE_MEM_WORKER_HOST: host,
      CLAUDE_MEM_LOCAL_API_TOKEN: 'omp-secret', CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST: tokenHost,
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-url' });
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toContain('/api/sessions/init');
    for (const request of requests) {
      expect(request.url.origin).toBe(origin);
      expect(request.headers.get('x-claude-mem-token')).toBe(token);
    }
  });

  it('never falls back to host and port, or to plain http elsewhere, for an unusable CLAUDE_MEM_WORKER_URL', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_URL: 'http://worker.example.com' }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-url' });
    await drainMicrotasks();

    for (const request of requests) expect(request.url.protocol).toBe('invalid:');
  });

  // Local API token mode (#5141): the worker refuses a request without the token.
  it.each([
    ['127.0.0.1', 'omp-secret'],
    ['localhost', 'omp-secret'],
    ['::1', 'omp-secret'],
    ['worker.example.com', null],
    ['127.0.0.1.example.com', null],
  ])('sends the settings.json local API token to a worker on this machine only: %s', async (host, token) => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_PORT: '45678', CLAUDE_MEM_WORKER_HOST: host, CLAUDE_MEM_LOCAL_API_TOKEN: ' omp-secret ',
    }));
    // The worker reads the token from settings.json alone, so the environment cannot replace it.
    process.env.CLAUDE_MEM_LOCAL_API_TOKEN = 'from-the-environment';
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.context?.({ messages: [{ role: 'user', content: 'hi' }] }, { cwd: '/tmp/omp-token' });
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-token' });
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toContain('/api/context/inject');
    expect(requests.map(request => request.path)).toContain('/api/sessions/init');
    for (const request of requests) expect(request.headers.get('x-claude-mem-token')).toBe(token);
  });

  it.each([['0.0.0.0', '127.0.0.1:45678'], ['::', '[::1]:45678']])('reaches a worker bound to %s over loopback, with the token', async (host, reached) => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_PORT: '45678', CLAUDE_MEM_WORKER_HOST: host, CLAUDE_MEM_LOCAL_API_TOKEN: 'omp-secret',
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-wildcard' });
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toContain('/api/sessions/init');
    for (const request of requests) {
      expect(request.url.host).toBe(reached);
      expect(request.headers.get('x-claude-mem-token')).toBe('omp-secret');
    }
  });

  it('sends the token from the data folder that the home settings name, as the worker reads it', () => {
    const home = mkdtempSync(join(tmpdir(), 'omp-hook-home-'));
    const save = (folder: string, settings: Record<string, unknown>) => {
      mkdirSync(join(home, folder));
      writeFileSync(join(home, folder, 'settings.json'), JSON.stringify(settings));
    };
    save('.claude-mem', { CLAUDE_MEM_DATA_DIR: '~/memory data', CLAUDE_MEM_LOCAL_API_TOKEN: 'stale' });
    save('memory data', { CLAUDE_MEM_LOCAL_API_TOKEN: 'omp-secret' });
    // Bun fixes homedir() when the process starts, so this home needs its own process.
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_MEM_DATA_DIR;
    try {
      const child = Bun.spawnSync([process.execPath, '-e', `
        import register from ${JSON.stringify(pathToFileURL(join(import.meta.dir, '../omp/hooks/claude-mem.ts')).href)};
        const tokens = {};
        globalThis.fetch = async (input, init) => {
          tokens[new URL(String(input)).pathname] = new Headers(init?.headers).get('x-claude-mem-token');
          return new Response('{}');
        };
        const handlers = {};
        register({ on(event, handler) { handlers[event] = handler; } });
        await handlers.session_start();
        await handlers.context({ messages: [{ role: 'user', content: 'hi' }] }, { cwd: '/tmp/omp-home' });
        await handlers.before_agent_start({ prompt: 'p' }, { cwd: '/tmp/omp-home' });
        await new Promise(resolve => setTimeout(resolve, 0));
        console.log(JSON.stringify(tokens));
      `], { env, stderr: 'pipe' });
      expect(child.exitCode, child.stderr.toString()).toBe(0);
      expect(JSON.parse(child.stdout.toString())).toMatchObject({
        '/api/context/inject': 'omp-secret', '/api/sessions/init': 'omp-secret',
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reads a numeric worker port from settings.json', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: 45678 }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();

    expect(requests[0]?.url.host).toBe('127.0.0.1:45678');
  });

  it('reads settings.json from a ~ data folder, as the worker does', async () => {
    const homeDataDir = mkdtempSync(join(homedir(), '.omp-hook-tilde-'));
    try {
      writeFileSync(join(homeDataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: 45679 }));
      process.env.CLAUDE_MEM_DATA_DIR = `~/${basename(homeDataDir)}`;
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests);
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
      await drainMicrotasks();

      expect(requests[0]?.url.host).toBe('127.0.0.1:45679');
    } finally {
      rmSync(homeDataDir, { recursive: true, force: true });
    }
  });

  it('reads settings nested under env, and lets the environment win', async () => {
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      env: { CLAUDE_MEM_WORKER_PORT: '45679' },
    }));
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();
    expect(requests[0]?.url.host).toBe('127.0.0.1:45679');

    process.env.CLAUDE_MEM_WORKER_PORT = '45680';
    await handlers.session_shutdown?.();
    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
    await drainMicrotasks();
    expect(requests.at(-1)?.url.host).toBe('127.0.0.1:45680');
  });

  it('defaults to the port the worker picks when there is no user id, as on Windows (#6477)', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
    try {
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests);
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'p' }, { cwd: '/tmp/omp-port' });
      await drainMicrotasks();

      const port = getDefaultWorkerPort(dataDir, { platform: 'win32', uid: null });
      expect(requests[0]?.url.host).toBe(`127.0.0.1:${port}`);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      if (getuid) Object.defineProperty(process, 'getuid', getuid);
    }
  });

  it('does not finalize a session whose init failed', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { status: 500 } : {}));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'worker is down' }, { cwd: '/tmp/omp-init-fails' });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('does not finalize a session the worker skipped for an excluded project', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (
      path === '/api/sessions/init' ? { body: { skipped: true, reason: 'project_excluded' } } : {}
    ));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'secret work' }, { cwd: '/tmp/omp-excluded' });
    await drainMicrotasks();
    // Once the worker says the checkout is excluded, nothing more is sent.
    await handlers.tool_result?.({ toolName: 'read', content: 'secret file' }, { cwd: '/tmp/omp-excluded' });
    await handlers.before_agent_start?.({ prompt: 'more secret work' }, { cwd: '/tmp/omp-excluded' });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('records every user prompt, not only the first (R5-6)', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    for (const prompt of ['first prompt', 'second prompt', 'third prompt']) {
      await handlers.before_agent_start?.({ prompt }, { cwd: '/tmp/omp-every-prompt' });
      await drainMicrotasks();
    }

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    expect(inits.map(request => request.body.prompt)).toEqual(['first prompt', 'second prompt', 'third prompt']);
    expect(new Set(inits.map(request => request.body.contentSessionId)).size).toBe(1);
  });

  it('never inits from a tool result that arrives before a prompt (R5-6)', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.tool_result?.(
      { toolName: 'read', input: { path: 'a.ts' }, content: 'file text' },
      { cwd: '/tmp/omp-tool-first' },
    );
    await drainMicrotasks();
    await handlers.before_agent_start?.({ prompt: 'the real prompt' }, { cwd: '/tmp/omp-tool-first' });
    await drainMicrotasks();

    // A prompt-less init would pin the session to "[media prompt]" and, being
    // the only init, keep the real prompt from ever being recorded.
    expect(requests.map(request => request.path)).toEqual(['/api/sessions/observations', '/api/sessions/init']);
    expect(requests[1]?.body).toMatchObject({
      contentSessionId: requests[0]?.body.contentSessionId,
      prompt: 'the real prompt',
    });
  });

  it('strips nested and cap-straddling private blocks from tool results before the cap', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-private-strip' };

    await handlers.session_start?.();
    // Nested same-name blocks: a lazy regex pairs the outer opener with the
    // inner closer and leaves `SECRET</private>` behind.
    await handlers.tool_result?.(
      { toolName: 'read', content: 'before <private>outer<private>inner</private>SECRET</private> after' },
      cwd,
    );
    // A block whose closer sits past the 1,000-char cap: capping first would
    // sever `</private>` and ship the private prefix unbalanced.
    await handlers.tool_result?.(
      { toolName: 'read', content: `${'a'.repeat(990)}<private>${'TOKEN'.repeat(10)}</private>tail` },
      cwd,
    );
    await drainMicrotasks();

    const responses = requests
      .filter(request => request.path === '/api/sessions/observations')
      .map(request => String(request.body.tool_response));
    expect(responses).toEqual(['before  after', `${'a'.repeat(990)}tail`]);
  });

  it.each([
    ['uppercase', 'before <PRIVATE>SECRET</PRIVATE> after', 'before  after'],
    ['capitalized', 'before <Private>SECRET</Private> after', 'before  after'],
    ['mismatched-case', 'before <PRIVATE>SECRET</private> after', 'before  after'],
    // Capping first severs the closer, and then the worker cannot strip the block either.
    ['cap-straddling capitalized', `${'a'.repeat(990)}<Private>${'TOKEN'.repeat(10)}</Private>tail`, `${'a'.repeat(990)}tail`],
    ['unclosed capitalized', 'explain how <Private> works', 'explain how <Private> works'],
  ])('treats a private tag in a tool result like its lowercase form: %s', async (_label, content, kept) => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.tool_result?.({ toolName: 'read', content }, { cwd: '/tmp/omp-private-case' });
    await drainMicrotasks();

    expect(requests.find(request => request.path === '/api/sessions/observations')?.body.tool_response).toBe(kept);
  });

  it('bounds every worker request with a timeout that counts as a breaker failure (R5-7)', async () => {
    // Every request's timeout has already elapsed: fetch rejects with the
    // signal's reason, as it does for a hung worker. A request with no signal
    // could never be cut short.
    const timeouts: number[] = [];
    const timeoutSpy = spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds: number) => {
      timeouts.push(milliseconds);
      return AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    });
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      paths.push(new URL(String(input)).pathname);
      throw init?.signal?.reason ?? new Error('unbounded request');
    }) as typeof fetch;
    const handlers = registerHook();
    const conversation = { messages: [{ role: 'user', content: 'hi' }] };
    const cwd = { cwd: '/tmp/omp-hung-worker' };

    try {
      await handlers.session_start?.();
      // A tool result before any prompt posts at once; the prompt's init and
      // the context fetch follow.
      await handlers.tool_result?.({ toolName: 'read', content: 'x' }, cwd);
      await drainMicrotasks();
      await handlers.before_agent_start?.({ prompt: 'p' }, cwd);
      await drainMicrotasks();
      expect(await handlers.context?.(conversation, cwd)).toBeUndefined();

      expect(paths).toEqual(['/api/sessions/observations', '/api/sessions/init', '/api/context/inject']);
      expect(timeouts).toEqual([5_000, 5_000, 5_000]);

      // Three timeouts opened the breaker: the next model call skips the worker.
      expect(await handlers.context?.(conversation, cwd)).toBeUndefined();
      expect(paths).toHaveLength(3);
    } finally {
      timeoutSpy.mockRestore();
      await closeBreaker(handlers);
    }
  });

  it('drops a tool result whose prompt the worker did not record', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { status: 500 } : {}));
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-init-failed' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'worker hiccup' }, cwd);
    await handlers.tool_result?.({ toolName: 'read', content: 'x' }, cwd);
    await drainMicrotasks();

    // Sent anyway, it would land under a prompt the worker never recorded.
    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('drops a tool result that was waiting on an init the worker excluded', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseInit } = installDeferredInitCapture(requests, { skipped: true, reason: 'project_excluded' });
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-excluded-in-flight' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'secret work' }, cwd);
    await handlers.tool_result?.({ toolName: 'read', content: 'secret file' }, cwd);
    releaseInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  // The worker's summary keeps the earlier work; only the unrecorded turn's
  // reply stays back. An enqueue time would drop the whole summary instead.
  for (const [label, laterInit, closingReply] of [
    ['a wholly private prompt', { body: { skipped: true, reason: 'private' } }, ''],
    ['an internal notification', { body: { skipped: true, reason: 'internal_protocol' } }, ''],
    ['a prompt the worker failed to record', { status: 500 }, ''],
    ['a repeated prompt', { body: { skipped: true, reason: 'duplicate' } }, 'later reply'],
  ] as const) {
    it(`summarizes with the right closing reply after ${label}`, async () => {
      const requests: CapturedRequest[] = [];
      let inits = 0;
      installFetchCapture(requests, path => (path === '/api/sessions/init' && ++inits > 1 ? laterInit : {}));
      const handlers = registerHook();
      const cwd = { cwd: '/tmp/omp-later-turn' };

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'public ask' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'public reply' }] });
      await handlers.before_agent_start?.({ prompt: 'later ask' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'later reply' }] });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
      expect(summaries.map(request => request.body.last_assistant_message)).toEqual([closingReply]);
      expect(summaries[0]?.body).not.toHaveProperty('enqueuedAtEpochMs');
    });
  }

  // What the worker answers to an init, by the prompt it was sent.
  const privateInit = (requests: CapturedRequest[]): Reply => (
    String(requests.at(-1)?.body.prompt).startsWith('<private>') ? { body: { skipped: true, reason: 'private' } } : {}
  );
  const sentReplies = (requests: CapturedRequest[]): unknown[] => requests
    .map(request => ({ ...request.body, ...(request.body.payload as object | undefined) }) as Record<string, unknown>)
    .filter(body => 'last_assistant_message' in body)
    .map(body => body.last_assistant_message);

  for (const mode of ['worker', 'server'] as const) {
    for (const ending of ['session_shutdown', 'session_switch', 'session_compact'] as const) {
      it(`sends the last public reply, not a private one, on ${ending} before the next reply (${mode} mode)`, async () => {
        if (mode === 'server') {
          writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
            CLAUDE_MEM_RUNTIME: 'server',
            CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
            CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
            CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
          }));
        }
        const requests: CapturedRequest[] = [];
        installFetchCapture(requests, path => (
          path === '/v1/sessions/start' ? { status: 201, body: { session: { id: 'srv-1' } } } : privateInit(requests)
        ));
        const handlers = registerHook();
        const cwd = { cwd: '/tmp/omp-cut-short' };

        await handlers.session_start?.();
        await handlers.before_agent_start?.({ prompt: 'public ask' }, cwd);
        await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'public reply' }] });
        await handlers.before_agent_start?.({ prompt: '<private>secret ask</private>' }, cwd);
        await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
        await handlers.before_agent_start?.({ prompt: 'next ask' }, cwd);
        await handlers[ending]?.();
        await drainMicrotasks();

        expect(sentReplies(requests)).toEqual(['public reply']);
      });
    }
  }

  // Compaction can rotate the session id before the turn has its reply.
  for (const [label, prompt, replies, tools] of [
    ['withholds the rest of a private turn', '<private>secret ask</private>', [''], 0],
    ['keeps the reply of a public turn', 'public ask', ['', 'late reply'], 1],
  ] as const) {
    it(`${label} that was compacted halfway`, async () => {
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, () => privateInit(requests));
      const handlers = registerHook();
      const cwd = { cwd: '/tmp/omp-compacted-halfway' };

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt }, cwd);
      await handlers.session_compact?.();
      await handlers.tool_result?.({ toolName: 'read', content: 'late tool' }, cwd);
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'late reply' }] });
      await handlers.before_agent_start?.({ prompt: 'next ask' }, cwd);
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(sentReplies(requests)).toEqual([...replies]);
      expect(requests.filter(request => request.path === '/api/sessions/observations')).toHaveLength(tools);
    });
  }

  it('sends no summary for a session whose only prompt was wholly private', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests, path => (path === '/api/sessions/init' ? { body: { skipped: true, reason: 'private' } } : {}));
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: '<private>secret ask</private>' }, { cwd: '/tmp/omp-private-only' });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual(['/api/sessions/init']);
  });

  it('records overlapping prompts in order and summarizes after both', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseNextInit } = installHeldInitCapture(requests);
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-overlapping-prompts' };

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, cwd);
    await handlers.before_agent_start?.({ prompt: 'second' }, cwd);
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'done' }] });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    // The second init waits for the first reply, so the worker can never
    // record the prompts out of order.
    expect(requests.map(request => request.body.prompt)).toEqual(['first']);

    releaseNextInit();
    await drainMicrotasks();
    releaseNextInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual([
      '/api/sessions/init',
      '/api/sessions/init',
      '/api/sessions/summarize',
    ]);
    expect(requests.map(request => request.body.prompt)).toEqual(['first', 'second', undefined]);
  });

  it('keeps live prompt and tool timestamps from before their queued delivery', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseNextInit } = installHeldInitCapture(requests);
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-telemetry-time' };
    const at = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(at);
    try {
      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'first' }, cwd);
      clock.mockReturnValue(at + 10);
      await handlers.before_agent_start?.({ prompt: 'second' }, cwd);
      clock.mockReturnValue(at + 20);
      await handlers.tool_result?.({ toolName: 'read', content: 'result' }, cwd);
      await drainMicrotasks();
      clock.mockReturnValue(at + 1000);
      releaseNextInit();
      await drainMicrotasks();
      releaseNextInit();
      await drainMicrotasks();
      const inits = requests.filter(request => request.path === '/api/sessions/init');
      expect(inits.map(request => request.body.telemetryPromptEpochMs)).toEqual([at, at + 10]);
      const tool = requests.find(request => request.path === '/api/sessions/observations');
      expect(tool?.body.telemetryToolEpochMs).toBe(at + 20);
      expect(tool?.body.tool_use_id).toBeUndefined();
    } finally { clock.mockRestore(); }
  });

  it('counts an init whose reply never finishes as a failure', async () => {
    const paths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      paths.push(new URL(String(input)).pathname);
      // Headers arrive, then the body fails, as when the timeout aborts it
      // mid-read.
      const stalledBody = new ReadableStream({
        start(controller) {
          controller.error(new DOMException('The operation timed out.', 'TimeoutError'));
        },
      });
      return new Response(stalledBody, { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();
    const cwd = { cwd: '/tmp/omp-stalled-reply' };

    try {
      await handlers.session_start?.();
      for (const prompt of ['one', 'two', 'three', 'four']) {
        await handlers.before_agent_start?.({ prompt }, cwd);
        await drainMicrotasks();
      }
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      // Three failed inits opened the breaker before the fourth, and a session
      // with no recorded prompt is never summarized.
      expect(paths).toEqual(['/api/sessions/init', '/api/sessions/init', '/api/sessions/init']);
    } finally {
      await closeBreaker(handlers);
    }
  });

  it('adds transient historical context without mutating or replacing the conversation', async () => {
    const requests: CapturedRequest[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push({ url, path: url.pathname, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: {} });
      return new Response('# memory', { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();

    await handlers.session_start?.();
    const original = Object.freeze([
      Object.freeze({ role: 'user', content: 'current request' }),
      Object.freeze({ role: 'assistant', content: 'earlier answer' }),
    ]);
    const event = { messages: original };
    const result = await handlers.context?.(event, { cwd: '/tmp/omp-context' }) as {
      messages: unknown[];
    };
    const again = await handlers.context?.(event, { cwd: '/tmp/omp-context' }) as typeof result;

    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe('/api/context/inject');
    expect(requests[0]?.url.searchParams.get('cwd')).toBe('/tmp/omp-context');
    expect(requests[0]?.url.searchParams.get('projects')).toBeNull();
    expect(requests[0]?.url.searchParams.get('platformSource')).toBe('omp');
    for (const response of [result, again]) {
      expect(response.messages).toHaveLength(original.length + 1);
      expect(response.messages[1]).toBe(original[0]);
      expect(response.messages[2]).toBe(original[1]);
      expect(response.messages[0]).toEqual({
        role: 'custom',
        customType: 'claude-mem:context',
        content: expect.stringContaining('# memory'),
        display: false,
        attribution: 'agent',
        timestamp: expect.any(Number),
      });
      expect((response.messages[0] as { content: string }).content).toContain('not the current task');
    }
    // The callback only returns a request-local view; cached recall must not
    // accumulate in the event OMP owns or replace any existing conversation.
    expect(event.messages).toBe(original);
    expect(original).toHaveLength(2);
    await handlers.session_shutdown?.();
  });

  it('inserts memory before the latest user message so the request ends on the user prompt', async () => {
    globalThis.fetch = (async () => new Response('# memory', { status: 200 })) as typeof fetch;
    const handlers = registerHook();

    await handlers.session_start?.();
    const original = Object.freeze([
      Object.freeze({ role: 'user', content: 'first request' }),
      Object.freeze({ role: 'assistant', content: 'earlier answer' }),
      Object.freeze({ role: 'user', content: 'latest request' }),
    ]);
    const event = { messages: original };
    const result = await handlers.context?.(event, { cwd: '/tmp/omp-context-order' }) as {
      messages: Array<{ role: string; customType?: string; content: string }>;
    };

    expect(result.messages.map(message => message.role)).toEqual(['user', 'assistant', 'custom', 'user']);
    expect(result.messages[0]).toBe(original[0]);
    expect(result.messages[1]).toBe(original[1]);
    expect(result.messages[2]).toMatchObject({
      role: 'custom',
      customType: 'claude-mem:context',
      content: expect.stringContaining('# memory'),
      display: false,
      attribution: 'agent',
      timestamp: expect.any(Number),
    });
    expect(result.messages[3]).toBe(original[2]);
    expect(event.messages).toBe(original);
    await handlers.session_shutdown?.();
  });

  for (const runtime of ['worker', 'server']) {
    it(`keeps ${runtime} recall in the sent prefix across tool calls, elapsed time and new prompts`, async () => {
      let reads = 0;
      const endpoint = runtime === 'server' ? '/v1/context' : '/api/context/inject';
      const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        fetch(request) {
          if (new URL(request.url).pathname !== endpoint) return new Response(null, { status: 404 });
          const context = `Work state, updated ${5 + reads++} minutes ago`;
          return runtime === 'server' ? Response.json({ context }) : new Response(context);
        },
      });
      process.env.CLAUDE_MEM_RUNTIME = runtime;
      process.env.CLAUDE_MEM_WORKER_PORT = String(server.port);
      process.env.CLAUDE_MEM_SERVER_URL = server.url.origin;
      process.env.CLAUDE_MEM_SERVER_API_KEY = 'test-only';
      process.env.CLAUDE_MEM_SERVER_PROJECT_ID = 'project';
      const handlers = registerHook();
      const ctx = { cwd: dataDir };
      const history = [{ role: 'user', content: 'one' }];
      const project = async () => {
        const result = await handlers.context?.({ messages: structuredClone(history) }, ctx) as {
          messages: Array<{ role: string; customType?: string; content: string }>;
        };
        return result.messages;
      };
      const clock = spyOn(Date, 'now').mockReturnValue(1_795_000_000_000);
      try {
        await handlers.session_start?.();
        const first = await project();
        expect(first[0].content).toContain('updated 5 minutes ago');
        history.push({ role: 'assistant', content: 'reading' }, { role: 'toolResult', content: 'contents' });
        expect(await project()).toEqual([...first, ...history.slice(1)]);
        history.push({ role: 'assistant', content: 'answer' }, { role: 'user', content: 'two' });
        const second = await project();
        expect(second).toEqual([...first, ...history.slice(1)]);
        clock.mockReturnValue(Date.now() + 61_000);
        expect(await project()).toEqual(second);
        expect(reads).toBe(1);

        await handlers.session_compact?.();
        const compacted = await project();
        expect(compacted.at(-2)?.content).toContain('updated 6 minutes ago');
        expect(compacted.at(-1)).toEqual(history.at(-1));
        expect(compacted.filter(m => m.customType === 'claude-mem:context')).toHaveLength(1);
      } finally {
        clock.mockRestore();
        await handlers.session_shutdown?.();
        server.stop(true);
      }
    });
  }

  it('discards a late recall after clear and retries an empty snapshot', async () => {
    const pending = Promise.withResolvers<Response>();
    let reads = 0;
    globalThis.fetch = (async () => {
      if (++reads === 1) return pending.promise;
      return new Response(reads === 2 ? '' : 'fresh memory');
    }) as typeof fetch;
    const handlers = registerHook();
    const project = () => handlers.context?.({ messages: [{ role: 'user', content: 'question' }] }, { cwd: dataDir });
    await handlers.session_start?.();
    try {
      const stale = project();
      await handlers.session_clear?.();
      expect(await project()).toBeUndefined();
      const fresh = await project();
      expect(fresh).toMatchObject({
        messages: [
          expect.objectContaining({ content: expect.stringContaining('fresh memory') }),
          { role: 'user', content: 'question' },
        ],
      });
      pending.resolve(new Response('old memory'));
      expect(await stale).toBeUndefined();
      expect(await project()).toEqual(fresh);
    } finally {
      await handlers.session_shutdown?.();
    }
  });

  it('inserts memory first when the conversation has no user message', async () => {
    globalThis.fetch = (async () => new Response('# memory', { status: 200 })) as typeof fetch;
    const handlers = registerHook();

    await handlers.session_start?.();
    const original = Object.freeze([
      Object.freeze({ role: 'assistant', content: 'earlier answer' }),
    ]);
    const result = await handlers.context?.({ messages: original }, { cwd: '/tmp/omp-context-no-user' }) as {
      messages: Array<{ role: string; customType?: string }>;
    };

    expect(result.messages.map(message => message.role)).toEqual(['custom', 'assistant']);
    expect(result.messages[0]).toMatchObject({
      role: 'custom',
      customType: 'claude-mem:context',
      content: expect.stringContaining('# memory'),
    });
    expect(result.messages[1]).toBe(original[0]);
    await handlers.session_shutdown?.();
  });

  for (const { label, fileValue, nested, envValue, expectedSource } of [
    { label: 'default', expectedSource: 'omp' },
    { label: 'disabled in settings', fileValue: 'false', expectedSource: 'omp' },
    { label: 'enabled in settings', fileValue: 'true', expectedSource: null },
    { label: 'enabled as a boolean in settings', fileValue: true, expectedSource: null },
    { label: 'enabled under env in settings', fileValue: 'true', nested: true, expectedSource: null },
    { label: 'environment disables file policy', fileValue: 'true', envValue: 'false', expectedSource: 'omp' },
    { label: 'environment enables file policy', fileValue: 'false', envValue: 'true', expectedSource: null },
    { label: 'empty environment overrides enabled file policy', fileValue: 'true', envValue: '', expectedSource: 'omp' },
  ]) {
    it(`honours the all-sources context policy: ${label}`, async () => {
      if (fileValue !== undefined) {
        const policy = { CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: fileValue };
        writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(nested ? { env: policy } : policy));
      }
      if (envValue !== undefined) process.env.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES = envValue;
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests);
      const handlers = registerHook();
      const cwd = '/tmp/omp policy & project';

      await handlers.session_start?.();
      await handlers.context?.({ messages: [] }, { cwd });
      await handlers.before_agent_start?.({ prompt: 'a real current prompt' }, { cwd });
      await drainMicrotasks();
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      const context = requests.find(request => request.path === '/api/context/inject');
      expect(context?.url.searchParams.get('platformSource')).toBe(expectedSource);
      expect(context?.url.searchParams.get('cwd')).toBe(cwd);
      expect(context?.url.searchParams.get('projects')).toBeNull();
      expect(requests.find(request => request.path === '/api/sessions/init')?.body).toMatchObject({
        cwd, platformSource: 'omp', prompt: 'a real current prompt',
      });
    });
  }

  for (const initialAllSources of [true, false]) {
    it(`refreshes same-cwd recall immediately when all-sources changes from ${initialAllSources}`, async () => {
      const settingsPath = join(dataDir, 'settings.json');
      writeFileSync(settingsPath, JSON.stringify({
        CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: initialAllSources,
      }));
      const requests: URL[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        requests.push(url);
        return new Response(url.searchParams.get('platformSource') === 'omp'
          ? 'OWNHOST-RECALL' : 'OTHERHOST-RECALL', { status: 200 });
      }) as typeof fetch;
      const handlers = registerHook();
      const cwd = '/tmp/omp-same-project-policy';
      const original = Object.freeze([Object.freeze({ role: 'user', content: 'current request' })]);
      const nowSpy = spyOn(Date, 'now').mockReturnValue(Date.now());

      try {
        await handlers.session_start?.();
        const before = await handlers.context?.({ messages: original }, { cwd }) as {
          messages: Array<{ content: string; customType?: string }>;
        };
        writeFileSync(settingsPath, JSON.stringify({
          CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: !initialAllSources,
        }));
        const after = await handlers.context?.({ messages: original }, { cwd }) as typeof before;
        const contextMessage = (result: typeof before) =>
          result.messages.find(message => message.customType === 'claude-mem:context');

        expect(contextMessage(before)?.content).toContain(initialAllSources ? 'OTHERHOST-RECALL' : 'OWNHOST-RECALL');
        expect(contextMessage(after)?.content).toContain(initialAllSources ? 'OWNHOST-RECALL' : 'OTHERHOST-RECALL');
        expect(contextMessage(after)?.content).not.toContain(initialAllSources ? 'OTHERHOST-RECALL' : 'OWNHOST-RECALL');
        expect(requests.map(url => url.searchParams.get('platformSource'))).toEqual(
          initialAllSources ? [null, 'omp'] : ['omp', null],
        );
        expect(requests.every(url => url.searchParams.get('cwd') === cwd)).toBe(true);
        expect(before.messages[1]).toBe(original[0]);
        expect(after.messages[1]).toBe(original[0]);
        expect(original).toHaveLength(1);
      } finally {
        nowSpy.mockRestore();
        await handlers.session_shutdown?.();
      }
    });
  }

  it('does not reuse another cwd memory when the next project has none', async () => {
    process.env.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES = 'true';
    const requests: URL[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requests.push(url);
      return new Response(requests.length === 1 ? 'first project memory' : '', { status: 200 });
    }) as typeof fetch;
    const handlers = registerHook();
    const original = [{ role: 'user', content: 'current project question' }];

    await handlers.session_start?.();
    expect(await handlers.context?.({ messages: original }, { cwd: '/tmp/omp-project-a' })).toBeDefined();
    expect(await handlers.context?.({ messages: original }, { cwd: '/tmp/omp-project-b' })).toBeUndefined();
    expect(requests.map(url => url.searchParams.get('cwd'))).toEqual([
      '/tmp/omp-project-a', '/tmp/omp-project-b',
    ]);
    expect(requests.every(url => !url.searchParams.has('platformSource'))).toBe(true);
    expect(original).toEqual([{ role: 'user', content: 'current project question' }]);
    await handlers.session_shutdown?.();
  });

  it('summarizes the previous session before rotating on compaction', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'before compaction' },
      { cwd: '/tmp/omp-hook-compaction-test' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'precompact answer' }],
    });
    await handlers.session_compact?.();
    await handlers.before_agent_start?.(
      { prompt: 'after compaction' },
      { cwd: '/tmp/omp-hook-compaction-test' },
    );
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    // Request order, not sort order: session ids are random, so only the order
    // the inits were sent in says which session came before the compaction.
    const initSessions = requests
      .filter(request => request.path === '/api/sessions/init')
      .map(request => String(request.body.contentSessionId));
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
    const summarySessions = summaries
      .map(request => String(request.body.contentSessionId))
      .sort();

    expect(initSessions).toHaveLength(2);
    expect(new Set(initSessions).size).toBe(2);
    expect(summarySessions).toEqual([...initSessions].sort());
    expect(summaries.find(request => request.body.contentSessionId === initSessions[0])?.body).toMatchObject({
      last_assistant_message: 'precompact answer',
      platformSource: 'omp',
    });
  });

  it('finalizes only the pre-compaction session when compaction is followed directly by shutdown', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'before compaction' },
      { cwd: '/tmp/omp-hook-compaction-shutdown-test' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'precompact answer' }],
    });
    await handlers.session_compact?.();
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    const initSession = String(
      requests.find(request => request.path === '/api/sessions/init')?.body.contentSessionId,
    );
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');

    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.body).toMatchObject({
      contentSessionId: initSession,
      last_assistant_message: 'precompact answer',
      platformSource: 'omp',
    });
  });

  it('keeps the session when OMP reloads the session file that is already open', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = '/owned/omp-reload';

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, { cwd });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'first answer' }] });
    await handlers.context?.({ messages: [] }, { cwd });
    // OMP's reload() calls switchSession(this.sessionFile): session_switch fires
    // with the open file as previousSessionFile, after the session manager
    // already points at that same file.
    await handlers.session_switch?.(
      { reason: 'resume', previousSessionFile: '/owned/s.jsonl' },
      { cwd, sessionManager: { getSessionFile: () => '/owned/s.jsonl' } },
    );
    await handlers.before_agent_start?.({ prompt: 'second' }, { cwd });
    await handlers.context?.({ messages: [] }, { cwd });
    await drainMicrotasks();

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    expect(inits.map(request => request.body.prompt)).toEqual(['first', 'second']);
    expect(new Set(inits.map(request => request.body.contentSessionId)).size).toBe(1);
    expect(requests.filter(request => request.path === '/api/sessions/summarize')).toEqual([]);
    // Same session, same cwd: the cached context is still valid.
    expect(requests.filter(request => request.path === '/api/context/inject')).toHaveLength(1);
  });

  it('rotates the session when OMP switches to another session file', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = '/owned/omp-switch';
    expect(handlers.session_branch).toBe(handlers.session_switch);

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first' }, { cwd });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'first answer' }] });
    await handlers.session_switch?.(
      { reason: 'resume', previousSessionFile: '/owned/s.jsonl' },
      { cwd, sessionManager: { getSessionFile: () => '/owned/other.jsonl' } },
    );
    await handlers.before_agent_start?.({ prompt: 'second' }, { cwd });
    await drainMicrotasks();

    const inits = requests.filter(request => request.path === '/api/sessions/init');
    const [firstId, secondId] = inits.map(request => request.body.contentSessionId);
    expect(inits.map(request => request.body.prompt)).toEqual(['first', 'second']);
    expect(firstId).not.toBe(secondId);
    const summaries = requests.filter(request => request.path === '/api/sessions/summarize');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.body).toMatchObject({
      contentSessionId: firstId,
      last_assistant_message: 'first answer',
      platformSource: 'omp',
    });
  });

  it('defers the shutdown summarize until session init has completed', async () => {
    const requests: CapturedRequest[] = [];
    const { releaseInit } = installDeferredInitCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.(
      { prompt: 'prompt that must reach the worker first' },
      { cwd: '/tmp/omp-hook-shutdown-init-race' },
    );
    await handlers.agent_end?.({
      messages: [{ role: 'assistant', content: 'shutdown answer' }],
    });
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    // Init is still in flight, so nothing may have been sent to the worker yet:
    // a summarize arriving first makes the worker INSERT the sdk_sessions row
    // with an empty user_prompt.
    expect(requests.map(request => request.path)).toEqual([]);

    releaseInit();
    await drainMicrotasks();

    expect(requests.map(request => request.path)).toEqual([
      '/api/sessions/init',
      '/api/sessions/summarize',
    ]);
    expect(requests[1]?.body).toMatchObject({
      contentSessionId: String(requests[0]?.body.contentSessionId),
      last_assistant_message: 'shutdown answer',
      platformSource: 'omp',
    });
  });

  it('installs into the agent dir OMP reads, honouring PI_CODING_AGENT_DIR', async () => {
    const agentDir = mkdtempSync(join(tmpdir(), 'omp-agent-dir-'));
    const saved = { agent: process.env.PI_CODING_AGENT_DIR, dev: process.env.CLAUDE_MEM_DEV_HOOK_SOURCE, profile: process.env.OMP_PROFILE };
    process.env.OMP_PROFILE = ''; // keep a caller's named profile outside this fixture
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.CLAUDE_MEM_DEV_HOOK_SOURCE = '1'; // resolve the hook from this checkout
    try {
      const { installOmpHooks, uninstallOmpHooks } = await import('../src/services/integrations/OmpHooksInstaller.js');
      const destination = join(agentDir, 'hooks', 'pre', 'claude-mem.ts');

      expect(await installOmpHooks()).toBe(0);
      expect(readFileSync(destination, 'utf-8')).toContain('export default function claudeMemBridge');
      expect(uninstallOmpHooks()).toBe(0);
      expect(existsSync(destination)).toBe(false);
    } finally {
      if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = saved.agent;
      if (saved.dev === undefined) delete process.env.CLAUDE_MEM_DEV_HOOK_SOURCE;
      else process.env.CLAUDE_MEM_DEV_HOOK_SOURCE = saved.dev;
      if (saved.profile === undefined) delete process.env.OMP_PROFILE;
      else process.env.OMP_PROFILE = saved.profile;
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it('registers only events the OMP HookAPI emits', () => {
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dir, 'fixtures', 'hosts', 'omp-hookapi.json'), 'utf-8'),
    ) as { events: string[] };
    const registered = Object.keys(registerHook());

    expect(registered.length).toBeGreaterThan(0);
    for (const event of registered) {
      expect(fixture.events).toContain(event);
    }
  });

  describe('server runtime (CLAUDE_MEM_RUNTIME=server)', () => {
    it('routes session start, tool events, context, and session end to /v1 with bearer auth', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com/',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
        CLAUDE_MEM_LOCAL_API_TOKEN: 'worker-only',
      }));
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, path => {
        if (path === '/v1/sessions/start') {
          return { status: 201, body: { session: { id: 'srv-sess-1', projectId: 'proj-123' } } };
        }
        if (path === '/v1/context') {
          return { status: 200, body: { observations: [], context: '# shared server memory' } };
        }
        return { status: 200, body: {} };
      });
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      const ctxResult = await handlers.context?.(
        { messages: [{ role: 'user', content: 'hi' }] },
        { cwd },
      ) as { messages: Array<{ role: string; customType?: string; content: string }> };
      await handlers.before_agent_start?.(
        { prompt: 'fix <private>secret</private> bug' },
        { cwd },
      );
      await handlers.tool_result?.(
        {
          toolName: 'read',
          toolCallId: 'call-42',
          input: { path: 'a.ts', note: 'keep <private>hidden</private> ok' },
          content: 'file contents',
        },
        { cwd },
      );
      await handlers.agent_end?.({
        messages: [{ role: 'assistant', content: 'fixed <private>token</private> it' }],
      });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests.map(r => `${r.method} ${r.url.origin}${r.path}`)).toEqual([
        'POST https://mem.example.com/v1/context',
        'POST https://mem.example.com/v1/sessions/start',
        'POST https://mem.example.com/v1/events',
        'POST https://mem.example.com/v1/events',
        'POST https://mem.example.com/v1/events',
        'POST https://mem.example.com/v1/sessions/srv-sess-1/end',
      ]);
      for (const req of requests) {
        expect(req.headers.get('authorization')).toBe('Bearer cmem_secret_key');
        expect(req.headers.get('x-claude-mem-token')).toBeNull();
      }

      // Context request & injection
      expect(requests[0]?.body).toEqual({
        projectId: 'proj-123',
        platformSource: 'omp',
        folderProjects: ['acme'],
      });
      expect(ctxResult.messages.find(message => message.customType === 'claude-mem:context')?.content)
        .toContain('# shared server memory');

      // Session start request
      const contentSessionId = String(requests[1]?.body.contentSessionId);
      expect(contentSessionId).toMatch(/^omp-/);
      expect(requests[1]?.body).toEqual({
        projectId: 'proj-123',
        externalSessionId: contentSessionId,
        contentSessionId,
        platformSource: 'omp',
        metadata: {
          prompt: 'fix  bug',
          cwd,
          project: 'acme',
        },
      });

      // Every prompt is also its own event, recorded without inference
      expect(requests[2]?.url.searchParams.get('generate')).toBe('false');
      expect(requests[2]?.body).toEqual({
        projectId: 'proj-123',
        serverSessionId: 'srv-sess-1',
        contentSessionId,
        platformSource: 'omp',
        sourceType: 'hook',
        eventType: 'user_prompt',
        occurredAtEpoch: expect.any(Number),
        payload: { prompt: 'fix  bug', cwd, platformSource: 'omp' },
      });

      // Tool event request
      expect(requests[3]?.url.searchParams.get('generate')).toBeNull();
      expect(requests[3]?.body).toMatchObject({
        projectId: 'proj-123',
        serverSessionId: 'srv-sess-1',
        contentSessionId,
        platformSource: 'omp',
        sourceType: 'hook',
        eventType: 'tool_use',
        occurredAtEpoch: expect.any(Number),
        payload: {
          tool_name: 'Read',
          tool_input: { path: 'a.ts', note: 'keep  ok' },
          tool_response: 'file contents',
          platformSource: 'omp',
          cwd,
          tool_use_id: 'call-42',
        },
      });

      // Assistant message event before session end
      expect(requests[4]?.body).toMatchObject({
        projectId: 'proj-123',
        serverSessionId: 'srv-sess-1',
        contentSessionId,
        platformSource: 'omp',
        sourceType: 'hook',
        eventType: 'assistant_message',
        occurredAtEpoch: expect.any(Number),
        payload: {
          last_assistant_message: 'fixed  it',
          platformSource: 'omp',
        },
      });

      // End session request
      expect(requests[5]?.body).toEqual({});
    });

    it('accepts legacy server-beta runtime and CLAUDE_MEM_SERVER_BETA_* settings when canonical keys are empty', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        env: {
          CLAUDE_MEM_RUNTIME: 'server-beta',
          CLAUDE_MEM_SERVER_URL: '',
          CLAUDE_MEM_SERVER_API_KEY: '',
          CLAUDE_MEM_SERVER_PROJECT_ID: '',
          CLAUDE_MEM_SERVER_BETA_URL: 'http://127.0.0.1:37877',
          CLAUDE_MEM_SERVER_BETA_API_KEY: 'beta-key',
          CLAUDE_MEM_SERVER_BETA_PROJECT_ID: 'beta-proj',
        },
      }));
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, path => (
        path === '/v1/sessions/start'
          ? { body: { session: { id: 'srv-beta-1' } } }
          : {}
      ));
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'hello' }, { cwd: '/tmp/repo' });
      await drainMicrotasks();

      expect(requests.map(r => r.path)).toEqual(['/v1/sessions/start', '/v1/events']);
      expect(requests[0]?.url.origin).toBe('http://127.0.0.1:37877');
      expect(requests[0]?.path).toBe('/v1/sessions/start');
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer beta-key');
      expect(requests[0]?.body.projectId).toBe('beta-proj');
    });

    for (const missing of ['CLAUDE_MEM_SERVER_URL', 'CLAUDE_MEM_SERVER_API_KEY', 'CLAUDE_MEM_SERVER_PROJECT_ID'] as const) {
      it(`falls back to the local worker when ${missing} is missing`, async () => {
        const cfg: Record<string, string> = {
          CLAUDE_MEM_RUNTIME: 'server',
          CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
          CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
          CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
          CLAUDE_MEM_WORKER_PORT: '45681',
        };
        delete cfg[missing];
        writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(cfg));
        const requests: CapturedRequest[] = [];
        installFetchCapture(requests);
        const handlers = registerHook();

        await handlers.session_start?.();
        await handlers.before_agent_start?.({ prompt: 'fallback' }, { cwd: '/tmp/fallback' });
        await drainMicrotasks();

        expect(requests).toHaveLength(1);
        expect(requests[0]?.url.host).toBe('127.0.0.1:45681');
        expect(requests[0]?.path).toBe('/api/sessions/init');
        expect(requests[0]?.headers.get('authorization')).toBeNull();
      });
    }

    it('lets environment variables override settings.json for runtime selection', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
        CLAUDE_MEM_WORKER_PORT: '45682',
      }));
      process.env.CLAUDE_MEM_RUNTIME = 'worker';
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests);
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'use worker' }, { cwd: '/tmp/env-override' });
      await drainMicrotasks();

      expect(requests[0]?.path).toBe('/api/sessions/init');
      expect(requests[0]?.url.host).toBe('127.0.0.1:45682');
    });

    it('omits platformSource from /v1/context when CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES=true', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
        CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'true',
      }));
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, () => ({ body: { observations: [], context: 'all-host memory' } }));
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.context?.({ messages: [] }, { cwd: '/work/acme' });

      expect(requests[0]?.path).toBe('/v1/context');
      expect(requests[0]?.body).toEqual({
        projectId: 'proj-123',
        folderProjects: ['acme'],
      });
    });

    it('does not finalize a server session when /v1/sessions/start fails', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
      }));
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, path => (
        path === '/v1/sessions/start' ? { status: 503 } : {}
      ));
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'server down' }, { cwd: '/tmp/srv-fail' });
      await handlers.tool_result?.({ toolName: 'read', content: 'x' }, { cwd: '/tmp/srv-fail' });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests.map(r => r.path)).toEqual(['/v1/sessions/start']);
    });

    it('finalizes the previous server session and rotates on compaction', async () => {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
      }));
      let nextServerId = 0;
      const requests: CapturedRequest[] = [];
      installFetchCapture(requests, path => {
        if (path === '/v1/sessions/start') {
          nextServerId += 1;
          return { status: 201, body: { session: { id: `srv-compact-${nextServerId}` } } };
        }
        return { status: 200, body: {} };
      });
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'before compact' }, { cwd: '/work/acme' });
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'pre-compact reply' }] });
      await handlers.session_compact?.();
      await handlers.before_agent_start?.({ prompt: 'after compact' }, { cwd: '/work/acme' });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      const ends = requests.filter(r => r.path.endsWith('/end')).map(r => r.path).sort();
      expect(ends).toEqual([
        '/v1/sessions/srv-compact-1/end',
        '/v1/sessions/srv-compact-2/end',
      ]);
      const assistantEvents = requests.filter(r => r.path === '/v1/events' && r.body.eventType === 'assistant_message');
      expect(assistantEvents).toHaveLength(1);
      expect(assistantEvents[0]?.body).toMatchObject({
        serverSessionId: 'srv-compact-1',
        payload: { last_assistant_message: 'pre-compact reply', platformSource: 'omp' },
      });
    });

    // Server events never pass through the worker's ingest gates, so the hook
    // applies them itself (#6367 review).
    function writeServerSettings(extra: Record<string, unknown> = {}): void {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_RUNTIME: 'server',
        CLAUDE_MEM_SERVER_URL: 'https://mem.example.com',
        CLAUDE_MEM_SERVER_API_KEY: 'cmem_secret_key',
        CLAUDE_MEM_SERVER_PROJECT_ID: 'proj-123',
        ...extra,
      }));
    }

    function installServerCapture(requests: CapturedRequest[]): void {
      installFetchCapture(requests, path => {
        if (path === '/v1/sessions/start') return { status: 201, body: { session: { id: 'srv-gate-1' } } };
        if (path === '/v1/context') return { body: { context: '# memory' } };
        return {};
      });
    }

    for (const [label, configure, cwd = '/work/private/secret-app'] of [
      ['a CLAUDE_MEM_EXCLUDED_PROJECTS glob in settings.json', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/private/**' })],
      ['the globs saved as a JSON list', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: ['other', '/work/private/**'] })],
      ['a folder-name pattern in the environment', () => {
        writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'nothing-matches' });
        process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = 'secret-*';
      }],
      ['CLAUDE_MEM_INTERNAL=1', () => {
        writeServerSettings();
        process.env.CLAUDE_MEM_INTERNAL = '1';
      }],
      ['a Windows path in another casing', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'C:\\work\\private\\**' }), 'c:\\Work\\private\\app'],
      ['a folder ending in a slash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/private/' }), '/work/private'],
      ['a home folder ending in a slash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '~/clients/acme/' }), join(homedir(), 'clients/acme')],
      ['a folder name ending in a slash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'secret-app/' })],
      ['a `dir/**` ending in a slash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/private/**/' }), '/work/private'],
      ['a Windows folder ending in a backslash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'C:\\work\\private\\' }), 'c:\\work\\private'],
      ['a working directory ending in a slash', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/private' }), '/work/private/'],
      ['the root folder', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/' }), '/'],
      ['a drive root', () => writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'C:\\' }), 'C:/'],
    ] as ReadonlyArray<readonly [string, () => void, string?]>) {
      it(`sends nothing to the server for an excluded checkout (${label})`, async () => {
        configure();
        const requests: CapturedRequest[] = [];
        installServerCapture(requests);
        const handlers = registerHook();

        await handlers.session_start?.();
        // A tool result before any prompt never waits on an init.
        await handlers.tool_result?.({ toolName: 'bash', content: 'early' }, { cwd });
        const ctxResult = await handlers.context?.({ messages: [] }, { cwd });
        await handlers.before_agent_start?.({ prompt: 'leak nothing' }, { cwd });
        await handlers.tool_result?.({ toolName: 'read', content: 'x' }, { cwd });
        await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'done' }] });
        await handlers.session_shutdown?.();
        await drainMicrotasks();

        expect(ctxResult).toBeUndefined();
        expect(requests).toEqual([]);
      });
    }

    it('still sends a checkout that no exclusion pattern matches', async () => {
      writeServerSettings({ CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/private/**,secret-*,/,/work/public/' });
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'public work' }, { cwd: '/work/public/app' });
      await drainMicrotasks();

      expect(requests.map(r => r.path)).toEqual(['/v1/sessions/start', '/v1/events']);
    });

    it('records every prompt as a user_prompt event with generate=false', async () => {
      writeServerSettings();
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'first ask' }, { cwd });
      await handlers.before_agent_start?.({ prompt: 'second ask' }, { cwd });
      await drainMicrotasks();

      const promptEvents = requests.filter(r => r.path === '/v1/events' && r.body.eventType === 'user_prompt');
      expect(promptEvents.map(r => r.url.searchParams.get('generate'))).toEqual(['false', 'false']);
      expect(promptEvents.map(r => (r.body.payload as { prompt: string }).prompt)).toEqual(['first ask', 'second ask']);
      expect(promptEvents.map(r => r.body.serverSessionId)).toEqual(['srv-gate-1', 'srv-gate-1']);
    });

    it('names the project the way the Claude Code hooks do: git root, or <repo>/<worktree>', async () => {
      const root = mkdtempSync(join(tmpdir(), 'omp-hook-git-'));
      try {
        const repo = join(root, 'acme-repo');
        const worktree = join(root, 'acme-feature');
        const git = (...args: string[]) => execFileSync('git', args, { stdio: 'ignore' });
        git('init', '-q', repo);
        git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
        git('-C', repo, 'worktree', 'add', '-q', '--detach', worktree);
        const subdir = join(repo, 'src', 'deep');
        mkdirSync(subdir, { recursive: true });

        writeServerSettings();
        const requests: CapturedRequest[] = [];
        installServerCapture(requests);
        const handlers = registerHook();

        for (const cwd of [subdir, worktree]) {
          await handlers.session_start?.();
          await handlers.context?.({ messages: [] }, { cwd });
          await handlers.before_agent_start?.({ prompt: 'name me' }, { cwd });
          await drainMicrotasks();
        }

        const contexts = requests.filter(r => r.path === '/v1/context').map(r => r.body.folderProjects);
        const starts = requests.filter(r => r.path === '/v1/sessions/start')
          .map(r => (r.body.metadata as { project?: string }).project);
        expect(contexts).toEqual([['acme-repo'], ['acme-repo/acme-feature']]);
        expect(starts).toEqual(['acme-repo', 'acme-repo/acme-feature']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it.each([
      ['text', ' BASH , todo_write'],
      ['a JSON list', [' BASH ', 'todo_write']],
    ])('drops tools listed in CLAUDE_MEM_SKIP_TOOLS (%s), by OMP or mapped name, in any case', async (_form, skipTools) => {
      writeServerSettings({ CLAUDE_MEM_SKIP_TOOLS: skipTools });
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'run things' }, { cwd });
      await handlers.tool_result?.({ toolName: 'bash', content: 'skipped (mapped to Bash)' }, { cwd });
      await handlers.tool_result?.({ toolName: 'todo_write', content: 'skipped (native name)' }, { cwd });
      await handlers.tool_result?.({ toolName: 'read', content: 'kept' }, { cwd });
      await drainMicrotasks();

      const tools = requests.filter(r => r.body.eventType === 'tool_use')
        .map(r => (r.body.payload as { tool_name: string }).tool_name);
      expect(tools).toEqual(['Read']);
    });

    it.each([
      ['text', 'false'],
      ['a JSON boolean', false],
    ])('sends no event and no session end when CLAUDE_MEM_OBSERVER_ENABLED is false (%s)', async (_form, enabled) => {
      writeServerSettings({ CLAUDE_MEM_OBSERVER_ENABLED: enabled });
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.context?.({ messages: [] }, { cwd });
      await handlers.before_agent_start?.({ prompt: 'deploy the app' }, { cwd });
      await handlers.tool_result?.({ toolName: 'read', content: 'file text' }, { cwd });
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'done' }] });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests.map(r => r.path)).toEqual(['/v1/context', '/v1/sessions/start']);
    });

    it('records nothing for a wholly private prompt: no start, prompt event or tool events', async () => {
      writeServerSettings();
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: '  <private>my token is abc</private>  ' }, { cwd });
      await handlers.tool_result?.({ toolName: 'read', content: 'private turn' }, { cwd });
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests).toEqual([]);
    });

    it('records nothing for a wholly private prompt whose tag is capitalized', async () => {
      writeServerSettings();
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: '<Private>my token is abc</Private>' }, { cwd });
      await handlers.tool_result?.({ toolName: 'read', content: 'private turn' }, { cwd });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests).toEqual([]);
    });

    it('drops a private later turn but still ends the session its public turn started', async () => {
      writeServerSettings();
      const requests: CapturedRequest[] = [];
      installServerCapture(requests);
      const handlers = registerHook();
      const cwd = '/work/acme';

      await handlers.session_start?.();
      await handlers.before_agent_start?.({ prompt: 'public ask' }, { cwd });
      await handlers.tool_result?.({ toolName: 'read', content: 'public turn' }, { cwd });
      await handlers.before_agent_start?.({ prompt: '<private>secret ask</private>' }, { cwd });
      await handlers.tool_result?.({ toolName: 'bash', content: 'private turn' }, { cwd });
      await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'private reply' }] });
      await handlers.session_shutdown?.();
      await drainMicrotasks();

      expect(requests.map(r => `${r.path} ${String(r.body.eventType ?? '')}`.trim())).toEqual([
        '/v1/sessions/start',
        '/v1/events user_prompt',
        '/v1/events tool_use',
        '/v1/sessions/srv-gate-1/end',
      ]);
      expect(JSON.stringify(requests.map(r => r.body))).not.toContain('secret ask');
    });
  });

  it('session_clear invalidates cached context without rotating contentSessionId', async () => {
    let contextFetches = 0;
    const requests: CapturedRequest[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/context/inject') {
        contextFetches += 1;
        return new Response(`# memory v${contextFetches}`, { status: 200 });
      }
      requests.push({
        url,
        path: url.pathname,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const handlers = registerHook();
    const cwd = '/work/acme';

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first ask' }, { cwd });
    await handlers.context?.({ messages: [] }, { cwd });
    await handlers.context?.({ messages: [] }, { cwd });
    expect(contextFetches).toBe(1);

    await handlers.session_clear?.();

    const refreshed = await handlers.context?.({ messages: [] }, { cwd }) as {
      messages: Array<{ content: string }>;
    };
    expect(contextFetches).toBe(2);
    expect(refreshed.messages[0].content).toContain('# memory v2');

    await handlers.before_agent_start?.({ prompt: 'after clear' }, { cwd });
    await drainMicrotasks();

    const initIds = requests
      .filter(r => r.path === '/api/sessions/init')
      .map(r => r.body.contentSessionId);
    expect(initIds).toHaveLength(2);
    expect(initIds[0]).toBe(initIds[1]);
    expect(requests.some(r => r.path === '/api/sessions/summarize')).toBe(false);
  });

  it('keeps the last reply for the summary when /clear is followed by shutdown', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'first ask' }, { cwd: '/work/acme' });
    await handlers.agent_end?.({ messages: [{ role: 'assistant', content: 'final answer' }] });
    await handlers.session_clear?.();
    await handlers.session_shutdown?.();
    await drainMicrotasks();

    const summaries = requests.filter(r => r.path === '/api/sessions/summarize');
    expect(summaries).toHaveLength(1);
    expect(summaries[0].body.last_assistant_message).toBe('final answer');
  });

  it('skips claude-mem MCP recall tools in tool_result to avoid recursive capture', async () => {
    const requests: CapturedRequest[] = [];
    installFetchCapture(requests);
    const handlers = registerHook();
    const cwd = '/work/acme';

    await handlers.session_start?.();
    await handlers.before_agent_start?.({ prompt: 'search prior work' }, { cwd });
    await handlers.tool_result?.({ toolName: 'mcp__claude-mem_search', content: 'hits' }, { cwd });
    await handlers.tool_result?.({ toolName: 'mcp__claude_mem_get_observations', content: 'obs' }, { cwd });
    await handlers.tool_result?.({ toolName: 'mcp__mcp-search_timeline', content: 'tl' }, { cwd });
    await handlers.tool_result?.({ toolName: 'mcp__plugin_claude-mem_mcp-search__search', content: 'hits' }, { cwd });
    await handlers.tool_result?.({ toolName: 'read', input: { path: 'a.ts' }, content: 'ok' }, { cwd });
    await drainMicrotasks();

    const obsTools = requests
      .filter(r => r.path === '/api/sessions/observations')
      .map(r => r.body.tool_name);
    expect(obsTools).toEqual(['Read']);
  });
});
