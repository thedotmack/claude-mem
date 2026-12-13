import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';

const scriptsDir = path.resolve(import.meta.dir, '../../plugin/scripts');
const require = createRequire(import.meta.url);

// Like worker-bundle-self-contained.test.ts, this reads what `npm run build`
// produced, so it runs after the build.
describe('worker-dependencies.cjs', () => {
  // ChromaMcpManager leaves a timed-out Chroma write running instead of killing
  // it mid-commit. It recognises that timeout with `instanceof McpError`, which
  // only works while the MCP client and the check load the same class.
  it('throws an MCP client timeout the worker recognises', async () => {
    const dependencies = require(path.join(scriptsDir, 'worker-dependencies.cjs'));
    const { Client } = dependencies['@modelcontextprotocol/sdk/client/index.js'];
    const { ErrorCode, McpError } = dependencies['@modelcontextprotocol/sdk/types.js'];
    const client = new Client({ name: 'timeout-test', version: '1.0.0' });
    await client.connect({
      async start() {},
      async close() {},
      async send(message: { id?: number; method?: string }) {
        if (message.method !== 'initialize') return; // never answers the tool call
        queueMicrotask(() => client.transport.onmessage({
          jsonrpc: '2.0',
          id: message.id,
          result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'silent', version: '1' } },
        }));
      },
    });

    const error = await client.callTool({ name: 'chroma_add_documents', arguments: {} }, undefined, { timeout: 20 })
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(McpError);
    expect((error as { code: number }).code).toBe(ErrorCode.RequestTimeout);
  });

  it('leaves no second copy of the shared packages in worker-service.cjs', () => {
    const nodeModules = (bundle: string): string[] =>
      (JSON.parse(readFileSync(path.join(scriptsDir, `${bundle}.cjs.map`), 'utf-8')).sources as string[])
        .filter(source => source.includes('node_modules/'));
    const shared = new Set(nodeModules('worker-dependencies'));

    expect(shared.size).toBeGreaterThan(0);
    expect(nodeModules('worker-service').filter(source => shared.has(source))).toEqual([]);
  });
});
