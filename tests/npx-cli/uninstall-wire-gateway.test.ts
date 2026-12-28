import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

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
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'), CLAUDE_MEM_DATA_DIR: dataDir },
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
});
