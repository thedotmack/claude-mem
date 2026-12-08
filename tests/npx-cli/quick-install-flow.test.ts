import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The quick install switch, driven through the public install command up to its first task batch (the same
// boundary as combined-installer-boundaries.test.ts). Import-time TTY/settings constants and module mocks need
// a fresh process, so the ordinary suite spawns this file once as a child.
if (process.env.CLAUDE_MEM_QUICK_INSTALL_FIXTURE_CHILD !== import.meta.path) {
  describe('isolated quick install fixture', () => {
    it('passes every case in a fresh Bun process', () => {
      const child = Bun.spawnSync({
        cmd: [process.execPath, 'test', '--timeout', '30000', import.meta.path],
        cwd: join(import.meta.dir, '..', '..'),
        env: { ...process.env, CLAUDE_MEM_QUICK_INSTALL_FIXTURE_CHILD: import.meta.path },
        stdout: 'pipe', stderr: 'pipe', timeout: 180_000,
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      expect(child.exitCode).toBe(0);
    }, 210_000);
  });
} else {
const fixture = mkdtempSync(join(tmpdir(), 'cmem-quick-install-'));
const hostHome = join(fixture, 'host-home');
mkdirSync(hostHome, { recursive: true });
const realOs = { ...await import('node:os') };
const scopedOs = { ...realOs, homedir: () => hostHome };
const originalOsDefault = Object.getOwnPropertyDescriptor(realOs, 'default');
if (originalOsDefault) {
  Object.defineProperty(scopedOs, 'default', {
    ...originalOsDefault,
    value: { ...originalOsDefault.value, homedir: scopedOs.homedir },
  });
}
mock.module('os', () => scopedOs);
mock.module('node:os', () => scopedOs);
const keys = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'DSH_HOME', 'PATH',
  'CODEX_HOME', 'KIMI_CODE_HOME', 'OPENCODE_CONFIG_DIR', 'GROK_BOT_AGENT_DATA',
  'CLAUDE_MEM_QUICK_INSTALL', 'CLAUDE_MEM_CHOOSE_AGENTS', 'CI', 'CLAUDE_MEM_ONLINE_OPTIN'];
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
delete process.env.CODEX_HOME;
delete process.env.KIMI_CODE_HOME;
delete process.env.OPENCODE_CONFIG_DIR;
// The email opt-in skips itself under CI; clear it so "not asked" proves the quick path, not the CI guard.
delete process.env.CI;
delete process.env.CLAUDE_MEM_ONLINE_OPTIN;
const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
const data = join(fixture, 'data');
const claudeDir = join(fixture, 'claude');
const piDir = join(fixture, 'pi');
const dshDir = join(fixture, 'dsh');
const bin = join(fixture, 'bin');
mkdirSync(data, { recursive: true });
mkdirSync(bin, { recursive: true });
process.env.CLAUDE_MEM_DATA_DIR = data;
process.env.CLAUDE_CONFIG_DIR = claudeDir;
process.env.PI_CODING_AGENT_DIR = piDir;
process.env.DSH_HOME = dshDir;
process.env.GROK_BOT_AGENT_DATA = join(fixture, 'grok-bot');
process.env.PATH = bin + (process.platform === 'win32' ? ';' + previous.PATH : ':/usr/bin:/bin');

const childProcess = await import('node:child_process');
const realExecFileSync = childProcess.execFileSync;
const commandEnvironment = spyOn(childProcess, 'execFileSync').mockImplementation(
  ((file: string, args: string[], options: any) => realExecFileSync(file, args, {
    ...options, env: { ...process.env, ...options?.env },
  })) as typeof childProcess.execFileSync,
);

const prompts = await import('@clack/prompts');
const banner = await import('../../src/npx-cli/banner.js');
const usage = await import('../../src/npx-cli/install/usage-summary.js');
const spawnGate = await import('../../src/shared/worker-spawn-gate.js');
const cliPaths = await import('../../src/npx-cli/utils/paths.js');
const browserSetup = await import('../../src/npx-cli/install/browser-setup.js');
const packageVersion = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')).version;
const readVersion = spyOn(cliPaths, 'readPluginVersion').mockReturnValue(packageVersion);

/** Every question the installer asks, by its message. */
let asked: string[] = [];
/** What the agent picker answers; null keeps its preselection. */
let pickerAnswer: string[] | null = null;
let browserSetupRuns = 0;
const lines: string[] = [];
const reachedTasks = new Error('OWNED_TASK_BOUNDARY');
mock.module('@clack/prompts', () => ({
  ...prompts,
  intro: () => {},
  note: (message: string) => lines.push(message),
  multiselect: async (options: { message: string; initialValues: string[] }) => {
    asked.push(options.message);
    return pickerAnswer ?? options.initialValues;
  },
  select: async (options: { message: string; initialValue: unknown }) => { asked.push(options.message); return options.initialValue; },
  text: async (options: { message: string }) => { asked.push(options.message); return ''; },
  password: async (options: { message: string }) => { asked.push(options.message); return 'never-used'; },
  confirm: async (options: { message: string }) => { asked.push(options.message); return true; },
  tasks: async () => { throw reachedTasks; },
  log: Object.fromEntries(['info', 'success', 'warn', 'error', 'message', 'step'].map(key => [key, (value: string) => lines.push(value)])),
}));
mock.module('../../src/npx-cli/banner.js', () => ({ ...banner, playBanner: async () => {} }));
mock.module('../../src/npx-cli/install/usage-summary.js', () => ({ ...usage, readUsageSummary: async () => null }));
mock.module('../../src/shared/worker-spawn-gate.js', () => ({ ...spawnGate, holdSpawnLock: async () => () => {} }));
mock.module('../../src/npx-cli/install/browser-setup.js', () => ({
  ...browserSetup,
  runBrowserSetup: async () => { browserSetupRuns++; throw new Error('BROWSER_SETUP_OPENED'); },
}));
const http = spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Unexpected HTTP from quick install test'); });
const exit = spyOn(process, 'exit').mockImplementation((code?: string | number | null): never => {
  throw new Error('EXIT_' + code);
});
const { runInstallCommand } = await import('../../src/npx-cli/commands/install.js');
const settingsPath = join(data, 'settings.json');
const installedPluginJson = join(claudeDir, 'plugins', 'marketplaces', 'thedotmack', 'plugin', '.claude-plugin', 'plugin.json');

function writeSettings(env: Record<string, string>): void {
  writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_WORKER_AUTOSTART: "false", ...env }, null, 2) + "\n");
}
const agentRecordPath = join(data, 'installed-agents.json');
function markInstalled(record?: { connected: string[]; detected: string[] }): void {
  mkdirSync(join(installedPluginJson, '..'), { recursive: true });
  writeFileSync(installedPluginJson, JSON.stringify({ version: '0.0.1' }));
  if (record) writeFileSync(agentRecordPath, JSON.stringify(record));
}
function savedEnv(): Record<string, string> {
  return existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
}

beforeEach(() => {
  for (const root of [piDir, dshDir]) { rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true }); }
  rmSync(join(bin, 'claude'), { force: true });
  rmSync(join(claudeDir, 'plugins'), { recursive: true, force: true });
  rmSync(agentRecordPath, { force: true });
  delete process.env.CLAUDE_MEM_QUICK_INSTALL;
  delete process.env.CLAUDE_MEM_CHOOSE_AGENTS;
  asked = []; browserSetupRuns = 0; lines.length = 0; pickerAnswer = null;
  writeSettings({});
});
afterAll(() => {
  commandEnvironment.mockRestore();
  readVersion.mockRestore();
  exit.mockRestore(); http.mockRestore();
  mock.module('@clack/prompts', () => prompts);
  mock.module('../../src/npx-cli/banner.js', () => banner);
  mock.module('../../src/npx-cli/install/usage-summary.js', () => usage);
  mock.module('../../src/shared/worker-spawn-gate.js', () => spawnGate);
  mock.module('../../src/npx-cli/install/browser-setup.js', () => browserSetup);
  mock.module('os', () => realOs);
  mock.module('node:os', () => realOs);
  if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  rmSync(fixture, { recursive: true, force: true });
});

function installClaudeCode(): void {
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

describe('quick install switch', () => {
  it('is off by default: a plain interactive install still asks for an email on its way to browser setup', async () => {
    // From source, the browser catalog cannot resolve the packaged plugin, so the run stops there; the email
    // question has already been asked by then, which is the default flow this switch leaves alone.
    await expect(runInstallCommand({})).rejects.toThrow();
    expect(asked).toEqual(['Your work email (press Enter to skip):']);
  });

  it('asks nothing before installing: detected agents, worker runtime, no email, no browser page', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    expect(browserSetupRuns).toBe(0);
    expect(lines.join('\n')).toMatch(/Connecting .*Pi.*/);
    expect(savedEnv().CLAUDE_MEM_RUNTIME).toBe('worker');
  });

  it('turns on with --quick too', async () => {
    await expect(runInstallCommand({ quick: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
  });

  it('brings the agent picker back with CLAUDE_MEM_CHOOSE_AGENTS=1', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CLAUDE_MEM_CHOOSE_AGENTS = '1';
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual(['Which agents do you use?']);
  });

  it('updates an existing install in place, keeping its saved provider and key, without the overwrite question', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    writeSettings({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'owned-personal-provider-key',
      CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://provider.example.invalid/api',
    });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    const env = savedEnv();
    expect(env.CLAUDE_MEM_PROVIDER).toBe('openrouter');
    expect(env.CLAUDE_MEM_OPENROUTER_API_KEY).toBe('owned-personal-provider-key');
  });

  it('connects an agent installed since the last install, and says so', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi'], detected: ['pi'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi…');
    expect(output).toContain('Also connecting DeepSeek Harness…');
  });

  it('keeps an agent the person turned off turned off', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi'], detected: ['pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi…');
    expect(output).not.toContain('DeepSeek Harness');
  });

  it('reinstalls with nothing new exactly as before', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi and DeepSeek Harness…');
    expect(output).not.toContain('Also connecting');
  });

  it('asks once on a reinstall made before the record existed, instead of guessing', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled();
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual(['Which agents do you use?']);
  });

  it('defaults a fresh install to the Claude account when Claude Code is installed and connected', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    const options = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    expect(options).toMatchObject({ provider: 'claude', providerSource: 'default' });
  });

  it('decides the provider after the picker: unticking Claude Code drops the Claude default', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CLAUDE_MEM_CHOOSE_AGENTS = '1';
    installClaudeCode();
    pickerAnswer = ['pi'];
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual(['Which agents do you use?']);
    expect(options.provider).toBeUndefined();
  });

  it('never swaps a saved provider missing its key for the Claude account', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    markInstalled({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] });
    writeSettings({
      CLAUDE_MEM_PROVIDER: 'gemini',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token',
    });
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(options.provider).toBeUndefined();
    const env = savedEnv();
    expect(env.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(env.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('keep-sync-token');
  });

  it('honors the agent record when the plugin files are gone', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    writeFileSync(agentRecordPath, JSON.stringify({ connected: ['pi'], detected: ['pi', 'dsh'] }));
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi…');
    expect(output).not.toContain('DeepSeek Harness');
  });

  it('warns about a missing Claude Code only for the fallback, not when recorded agents are kept', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    rmSync(piDir, { recursive: true, force: true });
    rmSync(dshDir, { recursive: true, force: true });
    markInstalled({ connected: ['pi'], detected: ['pi'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(lines.join('\n')).not.toContain('No supported agents detected');
  });

  it('leaves a machine saved on the server runtime on the ordinary flow', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    writeSettings({ CLAUDE_MEM_RUNTIME: 'server' });
    await expect(runInstallCommand({ provider: 'claude' })).rejects.toThrow();
    expect(asked).toContain('Which agents do you use?');
  });
});

}
