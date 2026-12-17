import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';

function buildRunner(root: string): string {
  const runner = join(root, 'runner.mjs');
  buildSync({
    stdin: {
      contents: 'import { installPluginDependencies } from "./src/npx-cli/install/setup-runtime.ts"; await installPluginDependencies(process.argv[2], process.argv[3]);',
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    external: ["bun:sqlite"],
    format: 'esm',
    outfile: runner,
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  });
  return runner;
}

// The npm CLI runs on Node, not Bun. Exercise the real Node child-process
// implementation against a local package, with a shim on Windows and no
// network or Cloud Sync account required.
it('installs real dependencies through the Node installer (Windows .cmd shim)', () => {
  const root = mkdtempSync(join(tmpdir(), 'node installer bun shim '));
  try {
    const plugin = join(root, 'plugin');
    const dependency = join(root, 'dependency');
    mkdirSync(plugin);
    mkdirSync(dependency);
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', main: 'index.cjs' }));
    writeFileSync(join(dependency, 'index.cjs'), 'module.exports = 42;\n');
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: 'claude-mem-plugin', private: true, dependencies: { 'fixture-dependency': 'file:../dependency' } }));
    const lock = spawnSync(process.execPath, ['install', '--lockfile-only', '--ignore-scripts'], { cwd: plugin, encoding: 'utf8', timeout: 20000 });
    expect({ status: lock.status, error: lock.error, stderr: lock.stderr }).toMatchObject({ status: 0, error: undefined });
    let bunPath = process.execPath;
    if (process.platform === 'win32') {
      bunPath = join(root, 'bun.cmd');
      writeFileSync(bunPath, '@echo off\r\n"' + process.execPath + '" %*\r\n');
    }
    const runner = buildRunner(root);
    const result = spawnSync('node', [runner, plugin, bunPath], { encoding: 'utf8', timeout: 30000 });
    expect({ status: result.status, error: result.error, stderr: result.stderr }).toMatchObject({ status: 0, error: undefined });
    expect(existsSync(join(plugin, 'node_modules', 'fixture-dependency', 'index.cjs'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

// A real cmd.exe starts a child which would continue writing after the
// installer deadline if only the wrapper were killed. No mocks: the runner
// uses Node, the target uses Bun, and taskkill must terminate the actual PID.
it.skipIf(process.platform !== 'win32')('terminates the Windows shim child before returning on timeout', () => {
  const root = mkdtempSync(join(tmpdir(), 'node installer timeout '));
  const pidFile = join(root, 'child.pid');
  const lateFile = join(root, 'late-write');
  let pid: number | undefined;
  try {
    writeFileSync(join(root, 'package.json'), '{}');
    const script = join(root, 'slow.cjs');
    writeFileSync(script, [
      'const fs = require("node:fs");',
      'fs.writeFileSync(' + JSON.stringify(pidFile) + ', String(process.pid));',
      'setTimeout(() => fs.writeFileSync(' + JSON.stringify(lateFile) + ', "orphan survived"), 10000);',
    ].join('\n'));
    const shim = join(root, 'bun.cmd');
    writeFileSync(shim, '@echo off\r\n"' + process.execPath + '" "' + script + '"\r\n');
    const runner = buildRunner(root);
    const result = spawnSync('node', [runner, root, shim], {
      encoding: 'utf8',
      timeout: 25000,
      env: { ...process.env, CLAUDE_MEM_INSTALL_TIMEOUT_MS: '3000' },
    });
    expect(existsSync(pidFile)).toBe(true);
    pid = Number(readFileSync(pidFile, 'utf8'));
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Bun install timed out');
    expect(result.stderr).not.toContain('process-tree cleanup failed');
    expect(existsSync(lateFile)).toBe(false);
    let alive = true;
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      alive = false;
    }
    expect(alive).toBe(false);
  } finally {
    if (pid === undefined && existsSync(pidFile)) pid = Number(readFileSync(pidFile, 'utf8'));
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ } }
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
