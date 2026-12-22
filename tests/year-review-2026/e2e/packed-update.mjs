// Validation branch only. node packed-update.mjs <built archive> <bun path> [verified prior archive]
// Exercise the shipped updater without installing into the developer's or runner's own profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const prior = '17.17.0';
const digest = '8b46e48f8800c1ac6434ac661d200de03436f3f72b8ff3ecb00b8a52e103333c';
const [, , file, bun, previous] = process.argv;
assert.ok(file && bun && existsSync(bun));
const win = process.platform === 'win32';
const root = mkdtempSync(join(tmpdir(), 'cm-stage-'));
const home = join(root, 'Test User');
const config = join(home, '.claude');
const data = join(home, '.claude-mem');
const bin = join(root, 'tools');
const plugins = join(config, 'plugins');
const cache = join(plugins, 'cache', 'thedotmack', 'claude-mem');
const installed = join(plugins, 'installed_plugins.json');
const known = join(plugins, 'known_marketplaces.json');
const market = join(plugins, 'marketplaces', 'thedotmack');
const old = join(cache, prior);
const marker = join(root, 'dependency-attempt');
const json = (p, value) => writeFileSync(p, JSON.stringify(value) + '\n');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const copy = (from, to) => cpSync(from, to, { recursive: true, verbatimSymlinks: true });
function unpack(archive, folder) {
  const dir = join(root, folder);
  mkdirSync(dir);
  execFileSync('tar', ['-xzf', basename(archive), '-C', dir], { cwd: dirname(archive), timeout: 60000 });
  return join(dir, 'package');
}
async function oldPackage() {
  if (previous) return readFileSync(previous);
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Pass the verified predecessor locally');
  const response = await fetch('https://registry.npmjs.org/claude-mem/-/claude-mem-17.17.0.tgz', {
    signal: AbortSignal.timeout(45000),
    redirect: 'error',
  });
  assert.ok(response.ok);
  return Buffer.from(await response.arrayBuffer());
}
async function portForTest() {
  const service = createServer();
  await new Promise((ok, fail) => service.once('error', fail).listen(0, '127.0.0.1', ok));
  const { port } = service.address();
  await new Promise((ok) => service.close(ok));
  return port;
}
let child;
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((ok) => child.once('exit', ok));
  child.kill('SIGTERM');
  if (!(await Promise.race([exited.then(() => true), delay(8000, false, { ref: false })]))) {
    child.kill('SIGKILL');
    await exited;
  }
}
try {
  const bytes = await oldPackage();
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest);
  const bundle = join(root, 'prior.tgz');
  writeFileSync(bundle, bytes);
  const origin = unpack(bundle, 'previous');
  const product = unpack(resolve(file), 'candidate');
  const target = read(join(product, 'package.json')).version;
  assert.equal(read(join(origin, 'package.json')).version, prior);
  assert.equal(target, '17.18.2');
  for (const dir of [data, bin, market, cache, join(root, 'tmp')]) mkdirSync(dir, { recursive: true });
  for (const name of ['plugin', '.claude-plugin', 'package.json']) copy(join(origin, name), join(market, name));
  copy(join(origin, 'plugin'), old);
  // The hosted build may resolve native dependencies from the repository
  // root. Prepare the prior plugin using its own frozen dependency graph.
  const lock = readFileSync(join(old, 'bun.lock'));
  execFileSync(bun, ['install', '--frozen-lockfile', '--ignore-scripts', '--no-env-file'], {
    cwd: old,
    timeout: 120000,
    windowsHide: true,
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH,
      TMPDIR: join(root, 'tmp'),
      TEMP: join(root, 'tmp'),
      TMP: join(root, 'tmp'),
      BUN_INSTALL_CACHE_DIR: join(root, 'deps'),
      DO_NOT_TRACK: '1',
      CI: 'true',
      ...(win ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } : {}),
    },
  });
  assert.ok(existsSync(join(old, 'node_modules', 'sharp', 'package.json')));
  assert.deepEqual(readFileSync(join(old, 'bun.lock')), lock);
  const stamp = '2026-12-10T00:00:00Z';
  json(installed, {
    version: 2,
    plugins: {
      'claude-mem@thedotmack': [
        { scope: 'user', version: prior, installPath: old, installedAt: stamp, lastUpdated: stamp },
      ],
    },
  });
  json(known, {
    thedotmack: {
      source: { source: 'github', repo: 'thedotmack' },
      installLocation: market,
      autoUpdate: false,
      lastUpdated: stamp,
    },
  });
  json(join(config, 'settings.json'), { enabledPlugins: { 'claude-mem@thedotmack': true } });
  const port = await portForTest();
  const settings = {
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_WORKER_PORT: String(port),
    CLAUDE_MEM_SEARCH_BY_MEANING: 'false',
    CLAUDE_MEM_EMBEDDING_MODEL: 'disabled',
    CLAUDE_MEM_ANNOUNCEMENTS: '0',
    CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
    CLAUDE_MEM_TELEMETRY: '0',
    CLAUDE_MEM_FORBID_REAL_AUTO_UPDATE: '1',
    CLAUDE_MEM_AUTO_UPDATE: 'false',
  };
  json(join(data, 'settings.json'), settings);
  const temp = join(root, 'tmp');
  const env = {
    ...settings,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_MEM_DATA_DIR: data,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    BUN_TMPDIR: temp,
    BUN_INSTALL: join(home, '.bun'),
    CI: 'true',
    DO_NOT_TRACK: '1',
    CMEM_REVIEW_NO_OPEN: '1',
    npm_config_offline: 'true',
    npm_config_fetch_retries: '0',
    npm_config_update_notifier: 'false',
    ...(win
      ? {
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          PATHEXT: '.COM;.EXE;.BAT;.CMD',
          APPDATA: join(home, 'AppData', 'Roaming'),
          LOCALAPPDATA: join(home, 'AppData', 'Local'),
          PATH: bin + ';' + join(process.env.SystemRoot, 'System32'),
        }
      : { PATH: bin + ':/usr/bin:/bin' }),
  };
  // Only the installer sees the unavailable package manager. Launch the actual
  // worker with the CI runtime, first warm and again with a fresh process.
  const shim = win
    ? '@echo off\r\nif "%~1"=="--version" (echo 1.4.4& exit /b 0)\r\nif "%~1"=="install" echo install>>"%CM_INSTALL_MARK%"\r\nexit /b 41\r\n'
    : '#!/bin/sh\ncase "$1" in --version) echo 1.4.4; exit 0;; install) echo install >> "$CM_INSTALL_MARK";; esac\nexit 41\n';
  writeFileSync(join(bin, win ? 'bun.cmd' : 'bun'), shim, { mode: 0o755 });
  async function health() {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/api/health', {
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      });
      if (!r.ok) return null;
      const h = await r.json();
      return h.initPhase?.phase === 'ready' ? h.version : null;
    } catch {
      return null;
    }
  }
  async function start() {
    const item = read(installed).plugins['claude-mem@thedotmack'][0];
    assert.equal(item.installPath, old);
    assert.equal(item.version, prior);
    assert.equal(await health(), null);
    child = spawn(bun, ['--no-env-file', join(item.installPath, 'scripts', 'worker-service.cjs'), '--daemon'], {
      cwd: home,
      env: { ...env, CLAUDE_PLUGIN_ROOT: item.installPath },
      windowsHide: true,
      stdio: 'ignore',
    });
    for (let n = 0; n < 160; n++) {
      await delay(150);
      if (child.exitCode !== null || child.signalCode !== null) break;
      if ((await health()) === prior) return child.pid;
    }
    throw new Error('The clean prior worker did not reach ready');
  }
  const warm = await start();
  const evidence = [
    installed,
    known,
    join(old, 'scripts', 'worker-service.cjs'),
    join(old, 'node_modules', 'sharp', 'package.json'),
    join(market, 'package.json'),
    join(market, 'plugin', '.claude-plugin', 'plugin.json'),
  ];
  const fingerprint = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const before = evidence.map(fingerprint);
  const cli = join(product, 'dist', 'npx-cli', 'index.js');
  const proc = spawn(process.execPath, [cli, 'update'], {
    cwd: root,
    windowsHide: true,
    env: { ...env, CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE: '1', CM_INSTALL_MARK: marker },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 75000,
  });
  for (const stream of [proc.stdout, proc.stderr]) stream.resume();
  const code = await new Promise((ok, fail) => {
    proc.once('error', fail);
    proc.once('close', ok);
  });
  assert.equal(code, 1, 'Unexpected installer result ' + code);
  assert.ok(existsSync(marker), 'Dependency step was not exercised');
  assert.match(readFileSync(marker, 'utf8'), /^install/);
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  assert.equal(child.pid, warm);
  assert.equal(await health(), prior);
  assert.ok(!existsSync(join(cache, target)));
  assert.deepEqual(evidence.map(fingerprint), before);
  await stop();
  const cold = await start();
  assert.notEqual(cold, warm);
  console.log(
    'PASS packed ' +
      target +
      ' failed safely on ' +
      process.platform +
      ' with ' +
      prior +
      ' ready before, after and on cold restart',
  );
} finally {
  await stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
