import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { selectRunnableWindowsRuntime, windowsRuntimePathCandidates } from '../../src/npx-cli/install/tool-path.js';
import { downloadRuntimeAsset, installRuntimeRelease, runtimeFailureStage } from '../../src/npx-cli/install/setup-runtime.js';
import { installFailurePhase } from '../../src/npx-cli/install/error-reporter.js';
import { scrubProperties } from '../../src/services/telemetry/scrub.js';

describe('Windows runtime discovery', () => {
  for (const tool of ['bun', 'uv'] as const) {
    it(`skips a broken ${tool}.exe and finds a later native executable or shim`, () => {
      const stale = `C:\\stale\\${tool}.exe`;
      const shim = `C:\\npm\\${tool}.cmd`;
      const native = `C:\\working\\${tool}.exe`;
      const visited: string[] = [];
      expect(selectRunnableWindowsRuntime([stale, shim, native], [], candidate => {
        visited.push(candidate); return candidate === native;
      })).toBe(native);
      expect(visited).toEqual([stale, native]);
      expect(selectRunnableWindowsRuntime([stale, shim], [], path => path === shim)).toBe(shim);
      expect(selectRunnableWindowsRuntime([stale], [shim], () => false)).toBeNull();
    });
    it(`enumerates Unicode PATH directories without using the current directory for ${tool}`, () => {
      const unicode = `C:\\用户 名\\${tool}.exe`;
      const cwd = `C:\\repo\\${tool}.exe`;
      expect(windowsRuntimePathCandidates(tool, '"C:\\用户 名";C:\\repo;.;relative', 'C:\\repo', path => [unicode, cwd].includes(path))).toEqual([unicode]);
    });
  }
  it('tries the original shim if its resolved version-manager binary is broken', () => {
    const shim = 'C:\\Volta\\bin\\bun.cmd';
    expect(selectRunnableWindowsRuntime([shim], [], candidate => candidate === shim, () => 'C:\\Volta\\broken\\bun.exe')).toBe(shim);
  });
  it('does not claim unexecutable common-path files are valid', () => {
    expect(selectRunnableWindowsRuntime([], ['C:\\home\\.bun\\bin\\bun.exe'], () => false)).toBeNull();
  });
});

// Actually run the compiled installer discovery under Node on Windows, with
// corrupt native files, valid spaced/Unicode shims and no ambient tool PATH.
it.skipIf(process.platform !== 'win32')('Node Windows runtime discovery survives broken exe and Unicode paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime discovery '));
  try {
    const broken = join(root, 'broken');
    const healthy = join(root, '用户 tool');
    const common = join(root, 'common');
    for (const dir of [broken, healthy, common]) mkdirSync(dir);
    for (const tool of ['bun', 'uv']) {
      writeFileSync(join(broken, tool + '.exe'), 'not a portable executable');
      writeFileSync(join(common, tool + '.exe'), 'also broken');
      writeFileSync(join(healthy, tool + '.cmd'), '@echo off\r\n"' + process.execPath + '" --version\r\n');
    }
    const runner = join(root, 'probe.cjs');
    buildSync({ stdin: { contents: 'import { getToolPath } from "./src/npx-cli/install/tool-path.ts"; console.log(JSON.stringify(["bun","uv"].map(tool => getToolPath(tool,[process.argv[2]+"/"+tool+".exe"]))));', resolveDir: process.cwd(), loader:'ts' }, bundle:true, platform:'node', format:'cjs', outfile:runner });
    const node = spawnSync('node', ['-p', 'process.execPath'], { encoding:'utf8' });
    expect(node.status).toBe(0);
    const run = (path: string) => spawnSync(node.stdout.trim(), [runner, common], {
      encoding: 'utf8', timeout: 25000, cwd: root,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path')), PATH: path },
    });
    const result = run(broken + ';' + healthy);
    expect({ status: result.status, error: result.error }).toEqual({ status: 0, error: undefined });
    expect(JSON.parse(result.stdout)).toEqual([join(healthy,'bun.cmd'), join(healthy,'uv.cmd')]);
    const missing = run(broken);
    expect(missing.status).toBe(0);
    expect(JSON.parse(missing.stdout)).toEqual([null, null]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

describe('runtime downloads and diagnosis', () => {
  it('recovers one transient 503 using only the remaining shared download deadline', async () => {
    let now = 1000;
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const signal = spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms));
    const fetch = spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      now += 400;
      return new Response('busy', { status: 503 });
    }).mockResolvedValueOnce(new Response('verified later'));
    try {
      expect((await downloadRuntimeAsset('https://example.invalid/release', 1000)).toString()).toBe('verified later');
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(signal.mock.calls).toEqual([[1000], [600]]);
      expect(fetch.mock.calls[0][1]?.signal).not.toBe(fetch.mock.calls[1][1]?.signal);
    } finally { fetch.mockRestore(); signal.mockRestore(); clock.mockRestore(); }
  });
  it('never starts a retry after the shared deadline expires', async () => {
    let now = 1000;
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const signal = spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms));
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      now += 1000;
      return new Response('busy', { status: 503 });
    });
    try {
      await expect(downloadRuntimeAsset('https://example.invalid/release', 1000)).rejects.toThrow('timed out');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(signal.mock.calls).toEqual([[1000]]);
    } finally { fetch.mockRestore(); signal.mockRestore(); clock.mockRestore(); }
  });
  it('does not retry 404, server Retry-After, or certificate failures', async () => {
    for (const response of [new Response('missing', { status: 404 }), new Response('wait', { status: 503, headers: { 'retry-after': '60' } })]) {
      const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(response);
      try { await expect(downloadRuntimeAsset('https://example.invalid/release', 1000)).rejects.toThrow('HTTP'); expect(fetch).toHaveBeenCalledTimes(1); }
      finally { fetch.mockRestore(); }
    }
    const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } }));
    try { await expect(downloadRuntimeAsset('https://example.invalid/release', 1000)).rejects.toThrow(); expect(fetch).toHaveBeenCalledTimes(1); }
    finally { fetch.mockRestore(); }
  });
  it('retries a connection reset, but never loops after two failed reads', async () => {
    const error = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(error);
    try { await expect(downloadRuntimeAsset('https://example.invalid/release', 1000)).rejects.toThrow('fetch failed'); expect(fetch).toHaveBeenCalledTimes(2); }
    finally { fetch.mockRestore(); }
  });
  it('distinguishes missing checksum and failed asset downloads without exporting messages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runtime stage'));
    try {
      const secret = 'C:\\Users\\private\\secret';
      for (const [checksum, expected] of [[undefined, 'runtime_checksum_download'], ['bad', 'runtime_checksum_invalid'], ['0'.repeat(64) + '  bun-windows-x64.zip\n', 'runtime_asset_download']] as const) {
        let error: unknown;
        try {
          await installRuntimeRelease('bun', join(root, 'bun.exe'), async url => {
            if (url.endsWith('SHASUMS256.txt') && checksum !== undefined) return Buffer.from(checksum);
            throw new Error(secret);
          }, 'win32', 'x64', 'glibc');
        } catch (cause) { error = cause; }
        expect(runtimeFailureStage(new Error('wrapper', { cause: error }))).toBe(expected);
      }
      expect(runtimeFailureStage(new Error(secret))).toBeUndefined();
      expect(installFailurePhase(secret)).toBeUndefined();
      expect(scrubProperties({ phase: installFailurePhase('setup-runtime'), stage: 'runtime_asset_download', message: secret })).toEqual({ phase: 'setup-runtime', stage: 'runtime_asset_download' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// The published CLI runs on Node, whereas Bun's own fetch already uses the
// proxy environment. Run the bundle outside the checkout with only loopback
// servers. No configured proxy or network service is needed on the test host.
it('routes Node runtime downloads through the configured proxy and honors NO_PROXY', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime proxy '));
  try {
    const runner = join(root, 'download.mjs');
    buildSync({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import assert from 'node:assert/strict';
          import { createServer } from 'node:http';
          import { once } from 'node:events';
          import { downloadRuntimeAsset } from './src/npx-cli/install/setup-runtime.ts';
          const listen = async server => {
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            return 'http://127.0.0.1:' + server.address().port;
          };
          const origin = createServer((req, res) => res.end('direct'));
          const proxy = createServer();
          const destinations = [];
          proxy.on('connect', (req, socket) => {
            destinations.push(req.url);
            socket.end('HTTP/1.1 407 Proxy Authentication Required\\r\\nContent-Length: 0\\r\\n\\r\\n');
          });
          try {
            const endpoint = await listen(origin);
            const proxyURL = await listen(proxy);
            const download = () => downloadRuntimeAsset('https://127.0.0.1:' + origin.address().port + '/bun.zip', 3000);
            for (const variable of ['HTTPS_PROXY', 'http_proxy']) {
              process.env[variable] = proxyURL;
              await assert.rejects(download());
              assert.equal(destinations.pop(), '127.0.0.1:' + origin.address().port);
              delete process.env[variable];
            }
            process.env.HTTP_PROXY = proxyURL;
            process.env.NO_PROXY = '127.0.0.1';
            assert.equal((await downloadRuntimeAsset(endpoint, 3000)).toString(), 'direct');
            assert.equal(destinations.length, 0);
            delete process.env.NO_PROXY;
            process.env.HTTP_PROXY = 'http://user:private-value@invalid:bad-port';
            await assert.rejects(downloadRuntimeAsset(endpoint, 3000), error => {
              assert.match(error.message, /proxy/i);
              return !String(error.stack).includes('private-value');
            });
            assert.equal((await (await fetch(endpoint)).text()), 'direct');
          } finally {
            origin.closeAllConnections();
            origin.close();
            proxy.close();
          }
        `,
      },
      platform: 'node', format: 'esm', bundle: true, minify: true, external: ['bun:sqlite'], outfile: runner,
      banner: { js: 'import { createRequire as makeRequire } from "node:module"; const require = makeRequire(import.meta.url);' },
    });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:https?_proxy|all_proxy|no_proxy|node_use_env_proxy|node_options)$/i.test(key)));
    const result = spawnSync('node', [runner], { cwd: root, env, encoding: 'utf8', timeout: 15000 });
    expect({ status: result.status, error: result.error, stderr: result.stderr }).toEqual({
      status: 0, error: undefined, stderr: '',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
