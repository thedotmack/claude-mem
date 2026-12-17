import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';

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
    const result = spawnSync('node', [runner, plugin, bunPath], { encoding: 'utf8', timeout: 30000 });
    expect({ status: result.status, error: result.error, stderr: result.stderr }).toMatchObject({ status: 0, error: undefined });
    expect(existsSync(join(plugin, 'node_modules', 'fixture-dependency', 'index.cjs'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
