import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const INSTALL_SH = path.join(import.meta.dir, '..', 'openclaw', 'install.sh');
const SCRIPT = readFileSync(INSTALL_SH, 'utf8');
const UID_DEFAULT_PORT = 37700 + ((process.getuid!() % 100) + 100) % 100;

function extract(name: string): string {
  const match = SCRIPT.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'));
  if (!match) throw new Error(`${name}() not found in openclaw/install.sh`);
  return match[0];
}

/** Runs install.sh functions alone under set -euo pipefail, against a throwaway HOME. */
function run(home: string, functions: string[], call: string, env: Record<string, string> = {}) {
  const { CLAUDE_MEM_WORKER_PORT: _port, CLAUDE_MEM_DATA_DIR: _dataDir, WORKER_PORT: _workerPort, ...inherited } = process.env;
  const result = spawnSync('bash', ['-c', `set -euo pipefail\nsuccess() { :; }\ninfo() { :; }\n${functions.map(extract).join('\n')}\n${call}`], {
    env: { ...inherited, HOME: home, AI_PROVIDER: 'claude', AI_PROVIDER_API_KEY: '', ...env },
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr };
}

const temps: string[] = [];
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function newHome(settings?: unknown): string {
  const home = mkdtempSync(path.join(tmpdir(), 'openclaw-port-'));
  temps.push(home);
  mkdirSync(path.join(home, '.claude-mem'));
  if (settings !== undefined) writeFileSync(path.join(home, '.claude-mem', 'settings.json'), JSON.stringify(settings));
  return home;
}

function resolvePort(home: string, env: Record<string, string> = {}): string {
  const result = run(home, ['resolve_worker_port'], 'resolve_worker_port', env);
  expect(result.status).toBe(0);
  return result.stdout;
}

describe('openclaw install.sh resolve_worker_port', () => {
  it('uses a valid environment override first', () => {
    expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: '39000' }), { CLAUDE_MEM_WORKER_PORT: '41000' })).toBe('41000');
  });

  it('reads flat and nested settings, as a string or a number', () => {
    expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: '39000' }))).toBe('39000');
    expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: 39001 }))).toBe('39001');
    expect(resolvePort(newHome({ env: { CLAUDE_MEM_WORKER_PORT: '39002' } }))).toBe('39002');
  });

  it('honors CLAUDE_MEM_DATA_DIR', () => {
    const dataDir = newHome({ CLAUDE_MEM_WORKER_PORT: '39003' });
    expect(resolvePort(newHome(), { CLAUDE_MEM_DATA_DIR: path.join(dataDir, '.claude-mem') })).toBe('39003');
  });

  it('skips garbage and out-of-range values', () => {
    expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: '39000' }), { CLAUDE_MEM_WORKER_PORT: 'abc' })).toBe('39000');
    expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: '39000' }), { CLAUDE_MEM_WORKER_PORT: '80' })).toBe('39000');
    for (const invalid of ['37700abc', '70000', 80, true]) {
      expect(resolvePort(newHome({ CLAUDE_MEM_WORKER_PORT: invalid }))).toBe(String(UID_DEFAULT_PORT));
    }
  });

  it('falls back to 37700 + (uid % 100) with no settings', () => {
    expect(resolvePort(newHome())).toBe(String(UID_DEFAULT_PORT));
  });
});

describe('openclaw install.sh write_settings worker port', () => {
  const settingsOf = (home: string) => JSON.parse(readFileSync(path.join(home, '.claude-mem', 'settings.json'), 'utf8'));

  it('seeds the resolved port on a fresh install', () => {
    const home = newHome();
    expect(run(home, ['write_settings'], 'write_settings', { WORKER_PORT: '39010' }).status).toBe(0);
    expect(settingsOf(home).CLAUDE_MEM_WORKER_PORT).toBe('39010');
  });

  it('keeps a port already in settings', () => {
    const home = newHome({ CLAUDE_MEM_WORKER_PORT: '39011' });
    expect(run(home, ['write_settings'], 'write_settings', { WORKER_PORT: '39010' }).status).toBe(0);
    expect(settingsOf(home).CLAUDE_MEM_WORKER_PORT).toBe('39011');
  });

  it('leaves the port out when none was resolved, and refuses a non-number', () => {
    const home = newHome();
    expect(run(home, ['write_settings'], 'write_settings').status).toBe(0);
    expect('CLAUDE_MEM_WORKER_PORT' in settingsOf(home)).toBe(false);
    expect(run(newHome(), ['write_settings'], 'write_settings', { WORKER_PORT: '39x' }).status).not.toBe(0);
  });
});

describe('openclaw install.sh configure_memory_slot worker port', () => {
  function homeWithConfig(config?: unknown): { home: string; configPath: string } {
    const home = newHome();
    const configPath = path.join(home, '.openclaw', 'openclaw.json');
    if (config !== undefined) {
      mkdirSync(path.dirname(configPath), { recursive: true });
      writeFileSync(configPath, JSON.stringify(config));
    }
    return { home, configPath };
  }
  const entryConfigOf = (configPath: string) => JSON.parse(readFileSync(configPath, 'utf8')).plugins.entries['claude-mem'].config;
  const withEntry = (config: unknown) => ({ plugins: { slots: {}, entries: { 'claude-mem': { enabled: true, config } } } });

  it('writes the resolved port into a new config', () => {
    const { home, configPath } = homeWithConfig();
    expect(run(home, ['configure_memory_slot'], 'configure_memory_slot', { WORKER_PORT: '39020' }).status).toBe(0);
    expect(entryConfigOf(configPath).workerPort).toBe(39020);
  });

  it('rewrites the legacy 37777 and a missing port, and keeps a port the user chose', () => {
    for (const [config, expected] of [
      [{ workerPort: 37777, syncMemoryFile: true }, 39021],
      [{ syncMemoryFile: true }, 39021],
      [{ workerPort: 41234 }, 41234],
    ] as const) {
      const { home, configPath } = homeWithConfig(withEntry(config));
      expect(run(home, ['configure_memory_slot'], 'configure_memory_slot', { WORKER_PORT: '39021' }).status).toBe(0);
      expect(entryConfigOf(configPath).workerPort).toBe(expected);
    }
  });

  it('leaves the port alone when none was resolved', () => {
    const { home, configPath } = homeWithConfig(withEntry({ workerPort: 37777 }));
    expect(run(home, ['configure_memory_slot'], 'configure_memory_slot').status).toBe(0);
    expect(entryConfigOf(configPath).workerPort).toBe(37777);

    const fresh = homeWithConfig();
    expect(run(fresh.home, ['configure_memory_slot'], 'configure_memory_slot').status).toBe(0);
    expect('workerPort' in entryConfigOf(fresh.configPath)).toBe(false);
  });
});
