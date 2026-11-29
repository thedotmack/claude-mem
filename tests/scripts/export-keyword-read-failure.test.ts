import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const originalFetch = globalThis.fetch;
const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
const originalNoMain = process.env.CLAUDE_MEM_EXPORT_MEMORIES_NO_MAIN;

describe('export-memories refuses a partial keyword read', () => {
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

  it('preserves a previous export when the worker reports a failed keyword read', async () => {
    const tempDir = setup({ CLAUDE_MEM_WORKER_PORT: '45678' });
    const outputFile = join(tempDir, 'export.json');
    const previous = '{"previous":"last successful export"}';
    writeFileSync(outputFile, previous);

    let batchCalled = false;
    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        // What a failed keyword read looks like on the wire: HTTP 200, the
        // rows accumulated before the throw (here none), and the marker.
        return new Response(JSON.stringify({
          observations: [],
          sessions: [],
          prompts: [],
          totalResults: 0,
          query: 'needle',
          keywordReadFailed: true,
        }), { status: 200 });
      }
      batchCalled = true;
      return new Response('unexpected url', { status: 500 });
    }) as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', outputFile)).rejects.toThrow('failed keyword read');

    expect(batchCalled).toBe(false);
    expect(readFileSync(outputFile, 'utf8')).toBe(previous);
  });

  it('still exports a genuine zero-match search that carries no failure marker', async () => {
    const tempDir = setup({ CLAUDE_MEM_WORKER_PORT: '45678' });
    const outputFile = join(tempDir, 'export.json');

    globalThis.fetch = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        return new Response(JSON.stringify({
          observations: [],
          sessions: [],
          prompts: [],
          totalResults: 0,
          query: 'needle',
        }), { status: 200 });
      }
      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('unexpected url', { status: 500 });
    }) as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await exportMemories('needle', outputFile);

    const exported = JSON.parse(readFileSync(outputFile, 'utf-8'));
    expect(exported.totalObservations).toBe(0);
    expect(exported.totalSummaries).toBe(0);
    expect(exported.totalPrompts).toBe(0);
  });
});
