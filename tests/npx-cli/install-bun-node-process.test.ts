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
      contents: `
        import { installPluginDependencies, verifyCriticalModules } from "./src/npx-cli/install/setup-runtime.ts";
        if (process.argv[3]) await installPluginDependencies(process.argv[2], process.argv[3]);
        else verifyCriticalModules(process.argv[2], { staged: true });
      `,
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

it('loads staged sharp outside the installer and rejects an unusable native decoder', () => {
  const root = mkdtempSync(join(tmpdir(), 'node staged decoder '));
  try {
    const sharp = join(root, 'node_modules', 'sharp');
    mkdirSync(sharp, { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { sharp: '1.0.0' } }));
    writeFileSync(join(sharp, 'package.json'), '{"name":"sharp","main":"index.cjs"}');
    const module = join(sharp, 'index.cjs');
    writeFileSync(module, 'require("node:fs").writeFileSync(__dirname + "/caller.pid", String(process.pid));');
    const runner = buildRunner(root);
    const check = () => spawnSync('node', [runner, root], { encoding: 'utf8', timeout: 15_000 });
    const result = check();
    expect({ status: result.status, stderr: result.stderr }).toMatchObject({ status: 0 });
    expect(Number(readFileSync(join(sharp, 'caller.pid'), 'utf8'))).not.toBe(result.pid);
    rmSync(join(sharp, 'caller.pid'));
    const incomplete = join(root, 'incomplete');
    mkdirSync(incomplete);
    writeFileSync(join(incomplete, 'package.json'), JSON.stringify({ dependencies: { sharp: '1.0.0' } }));
    const ancestorOnly = spawnSync('node', [runner, incomplete], { encoding: 'utf8', timeout: 15_000 });
    expect(ancestorOnly.stderr).toContain('missing dependencies: sharp');
    expect(existsSync(join(sharp, 'caller.pid'))).toBe(false);
    writeFileSync(module, 'throw new Error("missing native decoder");');
    const failed = check();
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('sharp (native decoder)');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);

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
