import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../../src/shared/worker-http-limits.js';

const originalFetch = globalThis.fetch;
const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
const originalNoMain = process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN;

describe('export-memories script', () => {
  let tempDir: string | undefined;
  const consoleSpies: ReturnType<typeof spyOn>[] = [];

  afterEach(() => {
    globalThis.fetch = originalFetch;

    if (originalDataDir === undefined) {
      delete process.env.CLAUDE_MEM_DATA_DIR;
    } else {
      process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    }

    if (originalNoMain === undefined) {
      delete process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN;
    } else {
      process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN = originalNoMain;
    }

    consoleSpies.splice(0).forEach(spy => spy.mockRestore());

    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
    tempDir = undefined;

    mock.restore();
  });

  function setup(settings?: Record<string, unknown>): string {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-export-'));
    process.env.CLAUDE_MEM_DATA_DIR = tempDir;
    process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN = '1';
    if (settings) writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings));
    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );
    return tempDir;
  }

  it('loads settings from CLAUDE_MEM_DATA_DIR and sends canonical memorySessionIds', async () => {
    const tempDir = setup({
      CLAUDE_MEM_WORKER_PORT: '45678',
    });

    let batchBody: unknown;
    let searchSignal: unknown;
    let batchSignal: unknown;
    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        searchSignal = init?.signal;
        return new Response(JSON.stringify({
          observations: [
            { memory_session_id: 'memory-a' },
            { memory_session_id: 'memory-b' },
          ],
          sessions: [
            { memory_session_id: 'memory-a' },
          ],
          prompts: [],
        }), { status: 200 });
      }

      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        batchSignal = init?.signal;
        batchBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify([
          { memory_session_id: 'memory-a' },
          { memory_session_id: 'memory-b' },
        ]), { status: 200 });
      }

      return new Response('unexpected url', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    const outputFile = join(tempDir, 'export.json');

    await exportMemories('needle', outputFile, 'project-a');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(searchSignal).toBeInstanceOf(AbortSignal);
    expect(batchSignal).toBeInstanceOf(AbortSignal);
    expect(batchBody).toEqual({ memorySessionIds: ['memory-a', 'memory-b'] });
    expect(batchBody).not.toHaveProperty('sdkSessionIds');

    const exported = JSON.parse(readFileSync(outputFile, 'utf-8'));
    expect(exported.query).toBe('needle');
    expect(exported.project).toBe('project-a');
    expect(exported.totalSessions).toBe(2);
  });

  it('splits large parent lookups by encoded bytes and keeps one copy of each session in time order', async () => {
    const dir = setup();
    const output = join(dir, 'history.json');
    const ids = Array.from({ length: 6000 }, (_, i) => `${i}-${'文'.repeat(300)}`);
    const prompts = [{ id: 11 }, { id: 12 }];
    const atMs = Date.UTC(2026, 6, 1, 12);
    const received: string[] = [], promptIds: number[] = [];
    let requests = 0;
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/search?')) return Response.json({
        observations: ids.map(memory_session_id => ({ memory_session_id })), sessions: [], prompts,
      });
      const body = String(init?.body);
      if (Buffer.byteLength(body) > WORKER_JSON_BODY_LIMIT_BYTES) return new Response('Too large', { status: 413 });
      const batch = JSON.parse(body);
      received.push(...batch.memorySessionIds);
      promptIds.push(...(batch.promptIds ?? []));
      requests++;
      // The later prompt batch adds a higher ID at the same instant as the legacy seconds row.
      const common = { id: 1, started_at_epoch: atMs / 1000 };
      return Response.json(batch.promptIds
        ? [{ id: 3, started_at_epoch: atMs }, common]
        : [common, { id: 2, started_at_epoch: atMs - 1 }]);
    }) as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await exportMemories('', output);
    expect(requests).toBeGreaterThan(1);
    expect(received).toEqual(ids);
    expect(promptIds).toEqual([11, 12]);
    const archive = JSON.parse(readFileSync(output, 'utf8'));
    expect(archive.totalSessions).toBe(3);
    expect(archive.sessions).toEqual([
      { id: 3, started_at_epoch: atMs },
      { id: 1, started_at_epoch: atMs / 1000 },
      { id: 2, started_at_epoch: atMs - 1 },
    ]);
  });

  it('keeps the previous archive if a later parent lookup fails', async () => {
    const dir = setup();
    const output = join(dir, 'history.json');
    writeFileSync(output, 'previous archive');
    const bytes = WORKER_JSON_BODY_LIMIT_BYTES - Buffer.byteLength(JSON.stringify({ memorySessionIds: [''] }));
    const observations = [{ memory_session_id: 'a'.repeat(bytes) }, { memory_session_id: 'b' }];
    const sizes: number[] = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/search?')) return Response.json({ observations, sessions: [], prompts: [] });
      sizes.push(Buffer.byteLength(String(init?.body)));
      return sizes.length === 1 ? Response.json([]) : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await expect(exportMemories('', output)).rejects.toThrow('Failed to fetch SDK sessions: 503');
    expect(sizes).toEqual([WORKER_JSON_BODY_LIMIT_BYTES, Buffer.byteLength(JSON.stringify({ memorySessionIds: ['b'] }))]);
    expect(readFileSync(output, 'utf8')).toBe('previous archive');
  });

  it('rejects a single oversized reference without sending it or exposing it in the error', async () => {
    const dir = setup();
    const output = join(dir, 'history.json');
    const search = mock(async () => Response.json({
      observations: [{ memory_session_id: 'x'.repeat(WORKER_JSON_BODY_LIMIT_BYTES) }], sessions: [], prompts: [],
    }));
    globalThis.fetch = search as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await expect(exportMemories('', output)).rejects.toThrow(/^A session reference exceeds the worker request limit\.$/);
    expect(search).toHaveBeenCalledTimes(1);
    expect(existsSync(output)).toBe(false);
  });

  it('brackets an IPv6 worker host in the request URL', async () => {
    const tempDir = setup({
      CLAUDE_MEM_WORKER_HOST: '::1',
      CLAUDE_MEM_WORKER_PORT: '45678',
    });

    const requested: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response('{}', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow();
    expect(requested[0]).toStartWith('http://[::1]:45678/api/search?');
  });

  it.each([
    ['45678abc', 'Invalid CLAUDE_MEM_WORKER_PORT'],
    ['', 'Invalid CLAUDE_MEM_WORKER_PORT in settings.json: missing'],
    [45678, 'Invalid CLAUDE_MEM_WORKER_PORT in settings.json: missing'],
  ])('rejects worker port %p before fetching', async (port, error) => {
    const tempDir = setup({ CLAUDE_MEM_WORKER_PORT: port });
    const fetchMock = mock(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails the export when SDK session metadata cannot be fetched', async () => {
    const tempDir = setup({
      CLAUDE_MEM_WORKER_PORT: '45678',
    });

    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        return new Response(JSON.stringify({
          observations: [{ memory_session_id: 'memory-a' }],
          sessions: [],
          prompts: [],
        }), { status: 200 });
      }

      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        return new Response('worker unavailable', {
          status: 503,
          statusText: 'Service Unavailable',
        });
      }

      return new Response('unexpected url', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    const outputFile = join(tempDir, 'export.json');

    await expect(exportMemories('needle', outputFile)).rejects.toThrow(
      'Failed to fetch SDK sessions: 503 Service Unavailable worker unavailable',
    );
    expect(existsSync(outputFile)).toBe(false);
  });

  it('keeps the request deadline active while reading the response body', async () => {
    const tempDir = setup();
    const output = join(tempDir, 'export.json');
    const originalTimeout = globalThis.setTimeout;
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((fn, delay, ...args) =>
      originalTimeout(fn, delay === 30_000 ? 5 : delay, ...args)) as typeof setTimeout);
    try {
      globalThis.fetch = mock(async (_url, init) => new Response(new ReadableStream({
        start(controller) {
          const finish = originalTimeout(() => controller.close(), 100);
          init!.signal!.addEventListener('abort', () => {
            clearTimeout(finish);
            controller.error(init!.signal!.reason);
          }, { once: true });
        }
      }))) as typeof fetch;
      const { exportMemories } = await import('../../scripts/export-memories.ts');
      await expect(exportMemories('needle', output)).rejects.toThrow('Worker request timed out');
      expect(existsSync(output)).toBe(false);
    } finally {
      timer.mockRestore();
    }
  });

  it('fails deterministically when a worker request times out', async () => {
    const tempDir = setup({
      CLAUDE_MEM_WORKER_PORT: '45678',
    });

    const fetchMock = mock(async () => {
      throw new DOMException('The operation was aborted.', 'AbortError');
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(
      'Worker request timed out after 30000ms',
    );
  });
});
