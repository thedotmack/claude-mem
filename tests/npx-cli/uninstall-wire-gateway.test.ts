import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'child_process';
import { buildSync } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { disconnectWireGatewayAgents } from '../../src/npx-cli/commands/uninstall.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';
import { paths } from '../../src/shared/paths.js';
import * as workerUtils from '../../src/shared/worker-utils.js';

// An agent connected to the wire gateway cannot reach its provider once
// claude-mem is gone, so uninstall runs the gateway's own `disconnect --all`
// first. An install that never used the gateway must not run anything. The
// data dir is read when paths.ts loads, so each case runs in a child process.
const UNINSTALL_COMMAND = path.resolve(import.meta.dir, '../../src/npx-cli/commands/uninstall.ts');

describe('uninstall: agents connected to the wire gateway', () => {
  let tmp: string;
  let plugin: string;
  let dataDir: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'uninstall-wire-'));
    plugin = path.join(tmp, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin');
    dataDir = path.join(tmp, 'data');
    mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    mkdirSync(path.join(dataDir, 'wire-gateway'), { recursive: true });
    writeFileSync(path.join(plugin, 'scripts', 'worker-service.cjs'), '');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  function run(): { status: string; output: string } {
    const child = Bun.spawnSync([process.execPath, '-e', [
      `const uninstall = await import(${JSON.stringify(UNINSTALL_COMMAND)});`,
      'console.log(JSON.stringify(uninstall.disconnectWireGatewayAgents()));',
    ].join('\n')], {
      cwd: tmp,
      env: {
        ...process.env, HOME: tmp, USERPROFILE: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'), CLAUDE_MEM_DATA_DIR: dataDir,
        // The Windows workflow does not put its Bun on PATH.
        BUN_INSTALL: path.dirname(path.dirname(process.execPath)),
      },
    });
    if (child.exitCode !== 0) throw new Error(`child exited with ${child.exitCode}: ${child.stderr.toString()}`);
    return JSON.parse(child.stdout.toString().trim().split(/\r?\n/).at(-1)!);
  }

  function writeGatewayScript(source: string): void {
    writeFileSync(path.join(plugin, 'scripts', 'wire-gateway-service.cjs'), source);
  }

  it('runs nothing when the gateway was never used', () => {
    writeGatewayScript('process.exit(7);');
    expect(run()).toEqual({ status: 'not-used', output: '' });
  });

  it('disconnects every agent while the plugin is still there', () => {
    writeFileSync(path.join(dataDir, 'wire-gateway', 'routes.json'), '{"version":1,"routes":{}}');
    writeGatewayScript('console.log(process.argv.slice(2).join(" "));');
    expect(run()).toEqual({ status: 'disconnected', output: 'disconnect --all' });
  });

  it('reports a failed disconnect with what the gateway said', () => {
    writeFileSync(path.join(dataDir, 'wire-gateway', 'routes.json'), '{"version":1,"routes":{}}');
    writeGatewayScript('console.error("Could not disconnect Codex"); process.exit(1);');
    expect(run()).toEqual({ status: 'failed', output: 'Could not disconnect Codex' });
  });

  it('says when the gateway script is gone', () => {
    writeFileSync(path.join(dataDir, 'wire-gateway', 'routes.json'), '{"version":1,"routes":{}}');
    expect(run().status).toBe('gateway-missing');
  });

  // `npm install -g bun` leaves only a bun.cmd shim on PATH, and Node refuses to
  // start a .cmd file directly: uninstall stopped with `spawnSync … EINVAL`.
  it('starts an npm bun.cmd through cmd.exe', () => {
    const routes = path.join(dataDir, 'wire-gateway', 'routes.json');
    writeFileSync(routes, '{"version":1,"routes":{}}');
    writeGatewayScript('');
    const shim = 'C:\\Users\\Jo Doe\\npm\\bun.cmd';
    const comSpec = 'C:\\Windows\\System32\\cmd.exe';
    const originalPlatform = process.platform;
    const originalComSpec = process.env.ComSpec;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    process.env.ComSpec = comSpec;
    const spawnSync = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: 0, stdout: 'Disconnected Codex', stderr: '' } as never);
    const spies = [
      spawnSync,
      spyOn(paths, 'wireGatewayRoutes').mockReturnValue(routes),
      spyOn(setupRuntime, 'getBunPath').mockReturnValue(shim),
      spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue({ root: plugin, version: null, missingDependencies: [] }),
    ];
    try {
      expect(disconnectWireGatewayAgents()).toEqual({ status: 'disconnected', output: 'Disconnected Codex' });
      const line = [shim, path.join(plugin, 'scripts', 'wire-gateway-service.cjs'), 'disconnect', '--all'].map(arg => `"${arg}"`).join(' ');
      expect(spawnSync.mock.calls).toEqual([
        [comSpec, ['/d', '/s', '/c', `"${line}"`], expect.objectContaining({ cwd: plugin, windowsHide: true, windowsVerbatimArguments: true })],
      ] as never);
    } finally {
      for (const spy of spies) spy.mockRestore();
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      if (originalComSpec === undefined) delete process.env.ComSpec;
      else process.env.ComSpec = originalComSpec;
    }
  });

  // The npm CLI runs on Node, and Bun's own spawnSync does start a .cmd file, so
  // only Node shows the failure.
  it.if(process.platform === 'win32')('disconnects through Node with a Bun installed by npm', () => {
    writeFileSync(path.join(dataDir, 'wire-gateway', 'routes.json'), '{"version":1,"routes":{}}');
    const npmFolder = path.join(tmp, 'npm folder');
    mkdirSync(npmFolder);
    writeFileSync(path.join(npmFolder, 'bun.cmd'), `@echo off\r\n"${process.execPath}" %*\r\n`);
    const runner = path.join(tmp, 'runner.mjs');
    buildSync({
      stdin: {
        contents: `import { disconnectWireGatewayAgents } from ${JSON.stringify(UNINSTALL_COMMAND)};\nconsole.log(JSON.stringify(disconnectWireGatewayAgents()));`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      external: ['bun:sqlite'],
      format: 'esm',
      outfile: runner,
      banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
    });
    const throughNode = () => {
      const child = childProcess.spawnSync(Bun.which('node')!, [runner], {
        cwd: tmp,
        encoding: 'utf-8',
        env: {
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          PATH: `${npmFolder};${path.join(process.env.SystemRoot!, 'System32')}`,
          TEMP: tmp,
          USERPROFILE: tmp,
          CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'),
          CLAUDE_MEM_DATA_DIR: dataDir,
        },
      });
      if (child.status !== 0) throw new Error(`child exited with ${child.status}: ${child.stderr}`);
      return JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1)!);
    };

    writeGatewayScript('console.log(process.argv.slice(2).join(" "));');
    expect(throughNode()).toEqual({ status: 'disconnected', output: 'disconnect --all' });
    writeGatewayScript('console.error("Could not disconnect Codex"); process.exit(1);');
    expect(throughNode()).toEqual({ status: 'failed', output: 'Could not disconnect Codex' });
  }, 60_000);
});
