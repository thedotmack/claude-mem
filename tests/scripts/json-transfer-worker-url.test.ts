import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const originalFetch = globalThis.fetch;
const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
const originalNoMain = process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN;
const root = join(import.meta.dir, '../..');
const importEntry = pathToFileURL(join(root, 'scripts/import-memories.ts')).href;

const ZERO_STATS = {
  sessionsImported: 0, sessionsSkipped: 0, summariesImported: 0, summariesSkipped: 0,
  observationsImported: 0, observationsSkipped: 0, promptsImported: 0, promptsSkipped: 0,
};

describe('JSON transfer honors CLAUDE_MEM_WORKER_URL (#6528)', () => {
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

  function setup(settings: Record<string, unknown>): string {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-transfer-'));
    process.env.CLAUDE_MEM_DATA_DIR = tempDir;
    process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify(settings));
    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );
    return tempDir;
  }

  it('export: sends search and parent lookups to the explicit URL, path prefix included', async () => {
    setup({
      CLAUDE_MEM_WORKER_URL: 'https://worker.example/mem/',
      CLAUDE_MEM_WORKER_HOST: '::1',
      CLAUDE_MEM_WORKER_PORT: '41001',
    });

    const requested: string[] = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      const url = String(input);
      if (url.startsWith('https://worker.example/mem/api/search?')) {
        return new Response(JSON.stringify({
          observations: [{ memory_session_id: 'memory-a' }],
          sessions: [], prompts: [],
        }), { status: 200 });
      }
      if (url === 'https://worker.example/mem/api/sdk-sessions/batch') {
        return new Response(JSON.stringify([{ memory_session_id: 'memory-a' }]), { status: 200 });
      }
      return new Response('unexpected url', { status: 500 });
    }) as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await exportMemories('needle', join(tempDir!, 'export.json'));

    expect(requested[0]).toStartWith('https://worker.example/mem/api/search?');
    expect(requested[1]).toBe('https://worker.example/mem/api/sdk-sessions/batch');
    expect(requested.some(url => url.includes('41001'))).toBe(false);
  });

  it('export: an invalid explicit URL stops the transfer before any request', async () => {
    setup({
      CLAUDE_MEM_WORKER_URL: 'ftp://worker.example/mem',
      CLAUDE_MEM_WORKER_PORT: '41001',
    });

    let fetchCalled = false;
    globalThis.fetch = mock(async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir!, 'export.json')))
      .rejects.toThrow('CLAUDE_MEM_WORKER_URL must use http or https');
    expect(fetchCalled).toBe(false);
  });

  it('export: falls back to host and port when the explicit URL is unset', async () => {
    setup({
      CLAUDE_MEM_WORKER_HOST: '::1',
      CLAUDE_MEM_WORKER_PORT: '41001',
    });

    const requested: string[] = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response(JSON.stringify({ observations: [], sessions: [], prompts: [] }), { status: 200 });
    }) as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await exportMemories('needle', join(tempDir!, 'export.json'));

    expect(requested[0]).toStartWith('http://[::1]:41001/api/search?');
  });

  function runImportChild(dataDir: string, inputPath: string): { exitCode: number | null; stdout: string; stderr: string } {
    const child = Bun.spawnSync([process.execPath, '-e', `
      const recorded = [];
      globalThis.fetch = async (url) => {
        recorded.push(String(url));
        if (String(url).endsWith('/api/stats')) return Response.json({});
        return Response.json({ success: true, stats: ${JSON.stringify(ZERO_STATS)}, rejected: {} });
      };
      process.argv = [process.execPath, 'import-memories.ts', ${JSON.stringify(inputPath)}];
      try {
        await import(${JSON.stringify(importEntry)});
      } finally {
        console.log('RECORDED:' + JSON.stringify(recorded));
      }
    `], {
      cwd: root,
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(dataDir, 'config') },
      stdout: 'pipe', stderr: 'pipe',
    });
    return {
      exitCode: child.exitCode,
      stdout: child.stdout.toString(),
      stderr: child.stderr.toString(),
    };
  }

  it('import: readiness check and write go to the explicit URL, path prefix included', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-transfer-'));
    try {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_WORKER_URL: 'https://worker.example/mem/',
        CLAUDE_MEM_WORKER_HOST: '::1',
        CLAUDE_MEM_WORKER_PORT: '41001',
      }));
      const input = join(dataDir, 'export.json');
      writeFileSync(input, JSON.stringify({ observations: [] }));

      const { exitCode, stdout } = runImportChild(dataDir, input);

      expect(exitCode).toBe(0);
      const recorded = JSON.parse(stdout.split('RECORDED:')[1]!) as string[];
      expect(recorded[0]).toBe('https://worker.example/mem/api/stats');
      expect(recorded[1]).toBe('https://worker.example/mem/api/import');
      expect(recorded.every(url => url.startsWith('https://worker.example/mem/'))).toBe(true);
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('import: an invalid explicit URL exits nonzero before any request', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-transfer-'));
    try {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_WORKER_URL: 'not an absolute URL',
        CLAUDE_MEM_WORKER_PORT: '41001',
      }));
      const input = join(dataDir, 'export.json');
      writeFileSync(input, JSON.stringify({ observations: [] }));

      const child = Bun.spawnSync([process.execPath, '-e', `
        globalThis.fetch = async () => { throw new Error('a request was made'); };
        process.argv = [process.execPath, 'import-memories.ts', ${JSON.stringify(input)}];
        await import(${JSON.stringify(importEntry)});
      `], {
        cwd: root,
        env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(dataDir, 'config') },
        stdout: 'pipe', stderr: 'pipe',
      });

      expect(child.exitCode).toBe(1);
      expect(child.stderr.toString()).toContain('CLAUDE_MEM_WORKER_URL must be an absolute http(s) URL');
      expect(child.stdout.toString()).not.toContain('RECORDED');
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('import: falls back to host and port when the explicit URL is unset', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-transfer-'));
    try {
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_WORKER_HOST: '::1',
        CLAUDE_MEM_WORKER_PORT: '41001',
      }));
      const input = join(dataDir, 'export.json');
      writeFileSync(input, JSON.stringify({ observations: [] }));

      const { exitCode, stdout, stderr } = runImportChild(dataDir, input);

      expect(exitCode, stderr).toBe(0);
      const recorded = JSON.parse(stdout.split('RECORDED:')[1]!) as string[];
      expect(recorded[0]).toBe('http://[::1]:41001/api/stats');
      expect(recorded[1]).toBe('http://[::1]:41001/api/import');
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
});

