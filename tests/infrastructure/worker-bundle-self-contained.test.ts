import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

// Exercises the worker produced by `npm run build` (CI's full `bun test tests`
// step runs after the build). The committed worker only picks up bundled Zod at
// the next release rebuild, so this test stays out of the pre-build
// "Verify committed plugin bundles" step.
//
// Runs `hook codex file-context` through bun-runner.js from a plugin cache that
// holds only the given built scripts and no installed dependencies.
function runCodexHookFromCache(scriptsToCopy: string[]) {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'cm-codex-bundle-'));
  try {
    // An ancestor node_modules disables Bun's implicit package auto-install.
    mkdirSync(path.join(sandbox, 'node_modules'));
    const pluginRoot = path.join(sandbox, 'cache', 'claude-mem');
    const scripts = path.join(pluginRoot, 'scripts');
    mkdirSync(scripts, { recursive: true });
    for (const script of ['bun-runner.js', ...scriptsToCopy]) {
      cpSync(path.join(projectRoot, 'plugin', 'scripts', script), path.join(scripts, script));
    }
    cpSync(path.join(projectRoot, 'plugin', 'package.json'), path.join(pluginRoot, 'package.json'));
    const dataDir = path.join(sandbox, 'data');
    mkdirSync(dataDir);
    writeFileSync(path.join(dataDir, 'settings.json'), '{}');

    return spawnSync('node', [
      path.join(scripts, 'bun-runner.js'),
      path.join(scripts, 'worker-service.cjs'),
      'hook', 'codex', 'file-context',
    ], {
      cwd: sandbox,
      env: {
        ...process.env,
        CLAUDE_PLUGIN_ROOT: pluginRoot,
        CLAUDE_CONFIG_DIR: path.join(sandbox, 'config'),
        CLAUDE_MEM_DATA_DIR: dataDir,
        CLAUDE_MEM_CODEX_HOOK: '1',
      },
      input: JSON.stringify({
        cwd: sandbox,
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: path.join(sandbox, 'example.md') },
      }),
      encoding: 'utf-8',
      timeout: 15_000,
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

describe('Worker bundle is self-contained', () => {
  it('runs a Codex hook from a plugin cache without node_modules', () => {
    const hook = runCodexHookFromCache(['worker-service.cjs', 'worker-dependencies.cjs']);
    expect(hook.stderr).toBe('');
    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout)).toEqual({ continue: true });
  });

  // bun-runner.js is pointed at worker-service.cjs, as hooks.json does, but the
  // cache holds only hook-service.cjs: the hook can only succeed if it was
  // routed to the hook-only bundle and that bundle runs on its own.
  it('runs the same Codex hook through the hook-only bundle', () => {
    const hook = runCodexHookFromCache(['hook-service.cjs']);
    expect(hook.stderr).toBe('');
    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout)).toEqual({ continue: true });
  });

  it('shares MCP error types between worker-service.cjs and worker-dependencies.cjs for request timeout checks', async () => {
    const workerSource = readFileSync(path.join(projectRoot, 'plugin', 'scripts', 'worker-service.cjs'), 'utf-8');
    expect(workerSource).toContain('require("./worker-dependencies.cjs")["@modelcontextprotocol/sdk/types.js"]');

    interface BundledClient {
      connect(transport: MockTransport): Promise<void>;
      callTool(
        params: { name: string; arguments: Record<string, unknown> },
        resultSchema?: unknown,
        options?: { timeout: number },
      ): Promise<unknown>;
      close(): Promise<void>;
    }
    interface MockTransport {
      onmessage?: (message: unknown) => void;
      onclose?: () => void;
      onerror?: (error: Error) => void;
      start: () => Promise<void>;
      close: () => Promise<void>;
      send: (message: unknown) => Promise<void>;
    }
    interface WorkerDepsBundle {
      '@modelcontextprotocol/sdk/client/index.js': {
        Client: new (info: { name: string; version: string }) => BundledClient;
      };
      '@modelcontextprotocol/sdk/types.js': {
        McpError: new (...args: unknown[]) => Error & { code: number };
        ErrorCode: { RequestTimeout: number };
      };
    }

    const req = createRequire(import.meta.url);
    // Loading the built CommonJS bundle dynamically; shape is verified by assertions below.
    const deps = req(path.join(projectRoot, 'plugin', 'scripts', 'worker-dependencies.cjs')) as WorkerDepsBundle;
    const { Client } = deps['@modelcontextprotocol/sdk/client/index.js'];
    const { McpError, ErrorCode } = deps['@modelcontextprotocol/sdk/types.js'];

    const client = new Client({ name: 'bundle-timeout-test', version: '1.0.0' });
    const transport: MockTransport = {
      async start() {},
      async close() {},
      async send(message: unknown) {
        if (
          message && typeof message === 'object'
          && 'method' in message && message.method === 'initialize'
          && 'id' in message
          && 'params' in message && message.params && typeof message.params === 'object'
          && 'protocolVersion' in message.params
        ) {
          const id = message.id;
          const protocolVersion = message.params.protocolVersion;
          queueMicrotask(() => {
            transport.onmessage?.({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: 'mock-chroma', version: '1.0.0' },
              },
            });
          });
        }
        // Intentionally never answer tools/call so Client triggers a real RequestTimeout.
      },
    };

    await client.connect(transport);
    try {
      let caught: unknown;
      try {
        await client.callTool(
          { name: 'chroma_add_documents', arguments: {} },
          undefined,
          { timeout: 25 },
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(McpError);
      const code = caught instanceof McpError ? caught.code : undefined;
      expect(code).toBe(ErrorCode.RequestTimeout);
    } finally {
      await client.close();
    }
  });

  it('leaves no second copy of the shared packages in worker-service.cjs', () => {
    const nodeModules = (bundle: string): string[] =>
      (JSON.parse(readFileSync(path.join(projectRoot, 'plugin', 'scripts', `${bundle}.cjs.map`), 'utf-8')).sources as string[])
        .filter(source => source.includes('node_modules/'));
    const shared = new Set(nodeModules('worker-dependencies'));

    expect(shared.size).toBeGreaterThan(0);
    expect(nodeModules('worker-service').filter(source => shared.has(source))).toEqual([]);
  });
});
