import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

const scripts = join(import.meta.dir, '..', '..', 'plugin', 'scripts');
const launcher = join(scripts, 'ensure-launcher.cjs');
const node = Bun.which('node')!;
let home: string;
let root: string;
let setup: string;
let marker: string;
let env: Record<string, string>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dependency-recovery-'));
  root = join(home, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.4.0');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  setup = join(root, 'scripts', 'version-check.js');
  copyFileSync(join(scripts, 'version-check.js'), setup);
  marker = join(root, '.dependency-self-heal-attempted');
  env = {
    HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: root, CLAUDE_MEM_LAUNCHER: 'node',
    CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    PATH: [home, '/usr/bin', '/bin'].join(delimiter),
  };
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'claude-mem-plugin', version: '17.4.0', type: 'module', dependencies: { 'shell-quote': '1.11.0' },
  }));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(script = launcher) {
  const child = spawnSync(node, [script], {
    cwd: home, env, encoding: 'utf8', timeout: 5_000,
    input: '{"hook_event_name":"SessionStart","source":"compact"}',
  });
  expect(child.status).toBe(0);
  if (child.stdout) expect(Object.keys(JSON.parse(child.stdout))).toEqual(['systemMessage']);
  return child;
}

function age(file: string, minutes: number) {
  const past = new Date(Date.now() - minutes * 60_000);
  utimesSync(file, past, past);
}

function fakeBun(install: string) {
  writeFileSync(join(home, 'bun'), [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo 1.4.0; exit 0; fi',
    'echo install >> "$PWD/calls"',
    install, '',
  ].join('\n'), { mode: 0o755 });
}

const install = [
  'mkdir -p node_modules/shell-quote',
  'echo \'{"main":"index.js"}\' > node_modules/shell-quote/package.json',
  'echo "module.exports = {}" > node_modules/shell-quote/index.js',
].join('\n');
const calls = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').length;

it('reports a manifest without its runtime entry point even when an ancestor resolves', () => {
  for (const base of [home, root]) {
    const dir = join(base, 'node_modules', 'shell-quote');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"main":"index.js"}');
    if (base === home) writeFileSync(join(dir, 'index.js'), '');
  }
  // A missing installer must remain fail-open and produce a single actionable notice.
  rmSync(setup);
  expect(run().stdout).toContain('plugin dependencies are missing (shell-quote)');
});

describe.skipIf(process.platform === 'win32')('SessionStart dependency recovery with a POSIX fake Bun', () => {
  it('retries a transient failure after a cooldown, without reinstalling on a healthy compact', () => {
    fakeBun('exit 42');
    expect(run().stdout).toContain('plugin dependencies are missing');
    expect(run().stdout).toContain('plugin dependencies are missing');
    expect(calls()).toBe(1);
    fakeBun(install);
    age(marker, 6);
    expect(run().stdout).toBe('');
    expect(existsSync(marker)).toBe(false);
    expect(run().stdout).toBe('');
    expect(calls()).toBe(2);
  });

  it('recovers an interrupted legacy marker, preserving a new attempt long enough for its installer', () => {
    writeFileSync(marker, '');
    fakeBun(install);
    expect(run().stdout).toContain('plugin dependencies are missing');
    expect(existsSync(join(root, 'calls'))).toBe(false);
    age(marker, 6);
    expect(run().stdout).toBe('');
    expect(calls()).toBe(1);
  });

  it('reclaims an abandoned lock after the orphan grace period and protects a live owner', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    mkdirSync(lock);
    const token = (pid: number) => join(lock, pid + '-12345678-1234-1234-1234-123456789abc');
    writeFileSync(token(process.pid), '');
    age(token(process.pid), 6);
    expect(run().stdout).toContain('in progress');
    expect(existsSync(token(process.pid))).toBe(true);
    rmSync(token(process.pid));
    const exited = spawnSync(node, ['-e', 'process.exit(0)']);
    writeFileSync(token(exited.pid), '');
    expect(run().stdout).toContain('in progress');
    expect(existsSync(join(root, 'calls'))).toBe(false);
    age(token(exited.pid), 6);
    expect(run().stdout).toBe('');
    expect(existsSync(lock)).toBe(false);
    expect(calls()).toBe(1);
  });

  it('reclaims an over-age lock even when its PID belongs to a live process', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    const owner = join(lock, process.pid + '-12345678-1234-1234-1234-123456789abc');
    mkdirSync(lock);
    writeFileSync(owner, '');
    age(owner, 9);
    expect(run().stdout).toContain('in progress');
    expect(existsSync(join(root, 'calls'))).toBe(false);
    age(owner, 11);
    expect(run().stdout).toBe('');
    expect(existsSync(lock)).toBe(false);
    expect(calls()).toBe(1);
  });

  it('Setup reports a repair in progress instead of sending the user to a second installer', () => {
    fakeBun(install);
    const lock = join(root, '.dependency-repair.lock');
    mkdirSync(lock);
    writeFileSync(join(lock, process.pid + '-12345678-1234-1234-1234-123456789abc'), '');
    const { stderr } = run(setup);
    expect(stderr).toContain('repair is already in progress (missing: shell-quote)');
    expect(stderr).not.toContain('npx claude-mem');
    expect(existsSync(join(root, 'calls'))).toBe(false);
  });

  it('does not trust exit zero with a broken JS tree, or record installation success', () => {
    fakeBun(install.split('\n').slice(0, 2).join('\n'));
    expect(run().stdout).toContain('plugin dependencies are missing (shell-quote)');
    expect(existsSync(join(root, '.install-version'))).toBe(false);
  });

  it('concurrent Setup and compact hooks never launch a second installer', async () => {
    fakeBun([
      'i=0',
      'while [ ! -f release ]; do',
      '  i=$((i + 1))',
      '  [ "$i" -lt 200 ] || exit 1',
      '  sleep 0.05',
      'done',
      install,
    ].join('\n'));
    const first = Bun.spawn([node, launcher], { cwd: home, env, stdout: 'pipe', stderr: 'pipe' });
    try {
      for (let i = 0; i < 300 && !existsSync(join(root, 'calls')); i++) await Bun.sleep(10);
      expect(existsSync(join(root, 'calls'))).toBe(true);
      expect(run().stdout).toContain('in progress');
      run(setup);
    } finally {
      writeFileSync(join(root, 'release'), '');
      await first.exited;
    }
    expect(await first.exited).toBe(0);
    expect(calls()).toBe(1);
    expect(run().stdout).toBe('');
  }, 15_000);

  it('repairs a broken zod exports map and verifies it without stale resolver caches', () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '17.4.0', dependencies: { zod: '^4' } }));
    const zod = join(root, 'node_modules', 'zod');
    mkdirSync(zod, { recursive: true });
    writeFileSync(join(zod, 'package.json'), '{"exports":{}}');
    fakeBun([
      'echo \'{"exports":{".":"./index.js","./v3":"./index.js","./v4":"./index.js","./v4-mini":"./index.js"}}\' > node_modules/zod/package.json',
      'echo "module.exports = {}" > node_modules/zod/index.js',
    ].join('\n'));
    expect(run().stdout).toBe('');
    expect(calls()).toBe(1);
    expect(existsSync(join(root, '.install-version'))).toBe(true);
    expect(run().stdout).toBe('');
    expect(calls()).toBe(1);
  });
});
