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
        // No Claude login or Anthropic setup from the host (ANTHROPIC_BASE_URL reads as a gateway): each case
        // signs in explicitly, as on CI.
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ANTHROPIC_') && key !== 'CLAUDE_CODE_OAUTH_TOKEN')),
          CLAUDE_MEM_QUICK_INSTALL_FIXTURE_CHILD: import.meta.path,
        },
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
  'CLAUDE_MEM_QUICK_INSTALL', 'CLAUDE_MEM_CHOOSE_AGENTS', 'CI', 'CLAUDE_MEM_ONLINE_OPTIN',
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_MEM_ENV_FILE', 'CLAUDE_MEM_WORKER_PORT'];
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
delete process.env.CODEX_HOME;
delete process.env.KIMI_CODE_HOME;
delete process.env.OPENCODE_CONFIG_DIR;
// The email opt-in skips itself under CI; clear it so "not asked" proves the quick path, not the CI guard.
delete process.env.CI;
delete process.env.CLAUDE_MEM_ONLINE_OPTIN;
// No Claude login leaks in from the machine running the tests; cases that need one write it in the fixture.
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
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
process.env.CLAUDE_MEM_ENV_FILE = join(fixture, 'claude-mem.env');
// A port no real worker uses, so nothing here can reach one running on this machine.
process.env.CLAUDE_MEM_WORKER_PORT = '47391';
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
const ideDetection = { ...await import('../../src/npx-cli/commands/ide-detection.js') };
// Captured before mocking: the mock replaces the module's live export.
const realDetectInstalledIDEs = ideDetection.detectInstalledIDEs;
mock.module('../../src/npx-cli/commands/ide-detection.js', () => ({
  ...ideDetection,
  detectInstalledIDEs: () => { detections++; events.push('detect'); return realDetectInstalledIDEs(); },
}));
const packageVersion = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'package.json'), 'utf8')).version;
const readVersion = spyOn(cliPaths, 'readPluginVersion').mockReturnValue(packageVersion);

/** Every question the installer asks, by its message. */
let asked: string[] = [];
/** What the agent picker answers; null keeps its preselection. */
let pickerAnswer: string[] | null = null;
/** Runs while the agent picker is open (the picker can install Claude Code). */
let duringPicker: (() => void) | null = null;
/** What the agent picker preselected, the last time it was shown. */
let pickerInitial: string[] | null = null;
/** How many times the installer ran agent detection. */
let detections = 0;
/** Banner and detection, in the order they happened. */
const events: string[] = [];
/** Titles of every task batch the run reached. */
const taskTitles: string[] = [];
/** 'boundary' stops the run at its first task batch; 'skip' lets it continue past every batch without running it. */
let tasksMode: 'boundary' | 'skip' = 'boundary';
/** Answer the provider question by cancelling it. */
let cancelProvider = false;
/** Whether the fake worker answers its health check. */
let workerUp = false;
/** Note titles, in order. */
const notes: string[] = [];
let browserSetupRuns = 0;
const lines: string[] = [];
const reachedTasks = new Error('OWNED_TASK_BOUNDARY');
mock.module('@clack/prompts', () => ({
  ...prompts,
  intro: () => {},
  note: (message: string, title?: string) => { lines.push(message); notes.push(title ?? ''); },
  multiselect: async (options: { message: string; initialValues: string[] }) => {
    asked.push(options.message);
    if (options.message !== 'Which agents do you use?') return cancelProvider ? null : options.initialValues;
    pickerInitial = [...options.initialValues];
    duringPicker?.();
    return pickerAnswer ?? options.initialValues;
  },
  select: async (options: { message: string; initialValue: unknown }) => { asked.push(options.message); return options.initialValue; },
  text: async (options: { message: string }) => { asked.push(options.message); return ''; },
  password: async (options: { message: string }) => { asked.push(options.message); return 'never-used'; },
  confirm: async (options: { message: string }) => { asked.push(options.message); return true; },
  tasks: async (batch: Array<{ title: string }>) => {
    taskTitles.push(...batch.map(task => task.title));
    if (tasksMode === 'boundary') throw reachedTasks;
    // The worker "starts" with the run's worker batch; before that no worker answers, so the pre-install stop
    // has nothing to wait for.
    if (batch.some(task => task.title.startsWith('Starting worker'))) workerUp = true;
  },
  log: Object.fromEntries(['info', 'success', 'warn', 'error', 'message', 'step'].map(key => [key, (value: string) => lines.push(value)])),
}));
mock.module('../../src/npx-cli/banner.js', () => ({ ...banner, playBanner: async () => { events.push('banner'); } }));
mock.module('../../src/npx-cli/install/usage-summary.js', () => ({ ...usage, readUsageSummary: async () => null }));
mock.module('../../src/shared/worker-spawn-gate.js', () => ({ ...spawnGate, holdSpawnLock: async () => () => {} }));
mock.module('../../src/npx-cli/install/browser-setup.js', () => ({
  ...browserSetup,
  runBrowserSetup: async () => { browserSetupRuns++; throw new Error('BROWSER_SETUP_OPENED'); },
}));
// The only HTTP a run may make here is the worker health check, answered as a ready worker.
const http = spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request) => {
  if (workerUp && String(input instanceof Request ? input.url : input).endsWith('/api/health')) {
    return new Response(JSON.stringify({ port: 47391 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error('Unexpected HTTP from quick install test');
});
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
/** Cursor is detected only by its own folder, so its absence means it is uninstalled (Pi and DSH also look on PATH). */
const cursorDir = join(hostHome, '.cursor');
const envFilePath = join(fixture, 'claude-mem.env');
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
  rmSync(join(data, 'installer-provider.json'), { force: true });
  rmSync(join(claudeDir, '.credentials.json'), { force: true });
  rmSync(envFilePath, { force: true });
  delete process.env.CLAUDE_MEM_QUICK_INSTALL;
  delete process.env.CLAUDE_MEM_CHOOSE_AGENTS;
  tasksMode = 'boundary'; cancelProvider = false; notes.length = 0; workerUp = false; duringPicker = null;
  events.length = 0; taskTitles.length = 0;
  rmSync(cursorDir, { recursive: true, force: true });
  asked = []; browserSetupRuns = 0; lines.length = 0; pickerAnswer = null; pickerInitial = null; detections = 0;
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
  mock.module('../../src/npx-cli/commands/ide-detection.js', () => ideDetection);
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

/** A Claude login with no `claude` on PATH, so Claude Code is not detected as an agent. */
function signInClaude(): void {
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(join(claudeDir, '.credentials.json'), '{}');
}
function installClaudeCode(options: { signedIn?: boolean } = {}): void {
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (options.signedIn !== false) {
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, '.credentials.json'), '{}');
  }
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
    const options: { provider?: string; providerSource?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    // Kept, to be repaired: never switched to the Claude account.
    expect(options).toMatchObject({ provider: 'gemini', providerSource: 'persisted' });
    const env = savedEnv();
    expect(env.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(env.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('keep-sync-token');
  });

  it('asks only for the missing key of a saved provider, never the provider list, and keeps Cloud Sync', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    markInstalled({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'gemini', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
    tasksMode = 'skip';
    await runInstallCommand({});
    expect(asked.filter(question => question !== 'Share anonymous usage data?' && !/telemetry|usage/i.test(question)))
      .toEqual(['Paste your Gemini API key:']);
    const env = savedEnv();
    expect(env).toMatchObject({ CLAUDE_MEM_PROVIDER: 'gemini', CLAUDE_MEM_GEMINI_API_KEY: 'never-used', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
  });

  it('asks only for the missing Anthropic key of a saved API-key Claude setup', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    markInstalled({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
    tasksMode = 'skip';
    await runInstallCommand({});
    expect(asked).toContain('Paste your Anthropic API key:');
    expect(asked).not.toContain('Which agents do you use?');
    expect(asked.some(question => question.startsWith('Select Provider'))).toBe(false);
    expect(readFileSync(envFilePath, 'utf8')).toContain('ANTHROPIC_API_KEY=never-used');
    expect(savedEnv()).toMatchObject({ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
  });

  it('keeps a saved Codex provider with no Codex login and names `codex login`, asking nothing', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CODEX_HOME = join(fixture, 'codex-home');
    try {
      markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
      writeSettings({ CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
      tasksMode = 'skip';
      const options: { provider?: string; providerSource?: string } = {};
      await runInstallCommand(options);
      expect(options).toMatchObject({ provider: 'codex', providerSource: 'persisted' });
      expect(asked.some(question => question.startsWith('Select Provider'))).toBe(false);
      expect(lines.join('\n')).toContain('Run `codex login`');
      expect(savedEnv()).toMatchObject({ CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token' });
    } finally { delete process.env.CODEX_HOME; }
  });

  it('keeps a saved Claude subscription setup whose login is missing and names the sign-in, asking nothing', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode({ signedIn: false });
    markInstalled({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1' });
    tasksMode = 'skip';
    const options: { provider?: string; providerSource?: string } = {};
    await runInstallCommand(options);
    expect(options).toMatchObject({ provider: 'claude', providerSource: 'persisted' });
    expect(asked.some(question => question.startsWith('Select Provider'))).toBe(false);
    expect(lines.join('\n')).toContain('which is not signed in here');
    expect(savedEnv().CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('keep-sync-token');
    // Memory cannot start until that sign-in, so the closing says so instead of "Memory is on".
    expect(notes).not.toContain('Memory is on');
    expect(notes).toContain('Next Steps');
    expect(lines.join('\n')).toContain('Sign in to Claude Code to start memory: run `claude`, then /login.');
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

  it('warns about a missing Claude Code only for the fallback, not when other agents are connected', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['cursor'], detected: ['cursor'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(lines.join('\n')).toContain('Connecting Pi and DeepSeek Harness…');
    expect(lines.join('\n')).not.toContain('No supported agents detected');
  });

  it('does not set up a recorded agent that was uninstalled, and names it', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi', 'cursor'], detected: ['pi', 'dsh', 'cursor'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi…');
    expect(output).toContain('Skipping Cursor: no longer installed. It reconnects');
    expect(asked).toEqual([]);
  });

  it('names the gone agents and connects nothing, with no empty picker, when Claude Code is turned off', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['cursor'], detected: ['cursor', 'claude-code', 'pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    const output = lines.join('\n');
    expect(asked).toEqual([]);
    expect(output).toContain('Skipping Cursor: no longer installed');
    expect(output).toContain('No agents to connect. To pick some, run: npx claude-mem install --quick --choose-agents');
    expect(output).not.toContain('Connecting');
  });

  it('does not guess Claude Code, or record it, when every recorded agent is gone', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['cursor'], detected: ['cursor', 'pi', 'dsh'] });
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    const output = lines.join('\n');
    expect(asked).not.toContain('Which agents do you use?');
    expect(output).toContain('Skipping Cursor: no longer installed');
    expect(output).toContain('No agents to connect. To pick some, run: npx claude-mem install --quick --choose-agents');
    expect(JSON.parse(readFileSync(agentRecordPath, 'utf8')).connected).toEqual(['cursor']);
  });

  it('never counts an agent that was only ticked, never detected, as uninstalled', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    markInstalled({ connected: ['pi', 'dsh', 'cursor'], detected: ['pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi, DeepSeek Harness and Cursor…');
    expect(output).not.toContain('Skipping');
  });

  it('keeps a recorded agent detected through PATH, even when a thin PATH hides it', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    rmSync(piDir, { recursive: true, force: true });
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi and DeepSeek Harness…');
    expect(output).not.toContain('Skipping');
  });

  it('keeps a recorded agent the picker could not show as installed connected, not turned off', async () => {
    // The ordinary terminal flow's picker (quick install off), the same branch --choose-agents uses.
    markInstalled({ connected: ['pi', 'cursor'], detected: ['pi', 'dsh', 'cursor'] });
    pickerAnswer = ['pi'];
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    // DeepSeek Harness was shown ticked and unticked, so it is off; Cursor, not shown as installed, stays connected.
    expect(JSON.parse(readFileSync(agentRecordPath, 'utf8'))).toEqual({ connected: ['pi', 'cursor'], detected: ['pi', 'dsh', 'cursor'], off: ['dsh'] });
  });

  it('never records a guessed Claude Code the picker preselected and the person unticked as off', async () => {
    rmSync(piDir, { recursive: true, force: true });
    rmSync(dshDir, { recursive: true, force: true });
    pickerAnswer = ['cursor'];
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    // Nothing was detected, so Claude Code was preselected only as a guess.
    expect(pickerInitial).toEqual(['claude-code']);
    const record = JSON.parse(readFileSync(agentRecordPath, 'utf8'));
    expect(record.connected).toEqual(['cursor']);
    expect(record.off).toBeUndefined();
  });

  it('does not say memory is on when the provider chosen this run is Claude with no sign-in', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode({ signedIn: false });
    tasksMode = 'skip';
    // Fresh machine, provider given on the command line: not a saved provider, so no repair ran.
    await runInstallCommand({ provider: 'claude' });
    expect(notes).not.toContain('Memory is on');
    expect(notes).toContain('Next Steps');
    expect(lines.join('\n')).toContain('Sign in to Claude Code to start memory: run `claude`, then /login.');
  });

  it('prints no quick-install-off line for the env opt-in with --choose-agents', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    await expect(runInstallCommand({ provider: 'claude', chooseAgents: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toContain('Which agents do you use?');
    expect(lines.join('\n')).not.toContain('Quick install is off');
  });

  it('turns off a recorded agent left unticked in the picker, and a later quick install never reconnects it', async () => {
    mkdirSync(cursorDir, { recursive: true });
    markInstalled({ connected: ['pi', 'dsh', 'cursor'], detected: ['pi', 'dsh', 'cursor'] });
    pickerAnswer = ['pi', 'dsh'];
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    expect(JSON.parse(readFileSync(agentRecordPath, 'utf8'))).toEqual({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh', 'cursor'], off: ['cursor'] });
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    lines.length = 0; taskTitles.length = 0; asked = [];
    await runInstallCommand({ provider: 'claude' });
    expect(asked).not.toContain('Which agents do you use?');
    expect(lines.join('\n')).not.toContain('Cursor');
    expect(JSON.parse(readFileSync(agentRecordPath, 'utf8')).off).toEqual(['cursor']);
  });

  it('shows the banner before detecting agents', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(events[0]).toBe('banner');
    expect(events).toContain('detect');
  });

  it('does not count a plain defaults settings file as an earlier setup', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    const { SettingsDefaultsManager } = await import('../../src/shared/SettingsDefaultsManager.js');
    writeSettings({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_WORKER_PORT: '47391' });
    const options: { provider?: string; providerSource?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    // A fresh machine: no picker, and the signed-in Claude Code default applies.
    expect(asked).toEqual([]);
    expect(options).toMatchObject({ provider: 'claude', providerSource: 'default' });
  });

  it('keeps a saved Claude provider on an installed machine with Cloud Sync, made before the marker existed', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    markInstalled({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.example.invalid' });
    const options: { provider?: string; providerSource?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(asked).toEqual([]);
    expect(options).toMatchObject({ provider: 'claude', providerSource: 'persisted' });
    expect(savedEnv().CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('keep-sync-token');
  });

  it('does not default to Claude when Claude Code is installed but not signed in', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode({ signedIn: false });
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(options.provider).toBeUndefined();
  });

  it('treats saved Cloud Sync settings as an existing setup even with the plugin files gone', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    writeSettings({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-sync-token', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1' });
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(options.provider).toBeUndefined();
    // No record of what was turned off on that setup: the picker is shown once.
    expect(asked).toEqual(['Which agents do you use?']);
    expect(savedEnv().CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe('keep-sync-token');
  });

  it('preselects the recorded choice when the picker shows, leaving a turned-off agent unticked', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CLAUDE_MEM_CHOOSE_AGENTS = '1';
    markInstalled({ connected: ['pi'], detected: ['pi', 'dsh'] });
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(pickerInitial).toEqual(['pi']);
  });

  it('detects agents once per quick install', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(detections).toBe(1);
  });

  it('update takes its agents from the record, not the Claude Code fallback', async () => {
    // A server runtime refuses Pi, which makes the agent list the update chose observable before any task runs.
    markInstalled({ connected: ['pi'], detected: ['pi', 'claude-code'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_RUNTIME: 'server' });
    await expect(runInstallCommand({ update: true })).rejects.toThrow('EXIT_1');
    expect(lines.join('\n')).toContain('require --runtime worker');
  });

  it('asks the provider question again after a fresh run was cancelled there', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    rmSync(settingsPath, { force: true });
    tasksMode = 'skip';
    cancelProvider = true;
    await expect(runInstallCommand({})).rejects.toThrow('EXIT_1');
    const providerQuestion = asked[asked.length - 1];
    expect(providerQuestion).not.toBe('Which agents do you use?');
    // The run left settings.json behind; its default provider is not a choice.
    asked = [];
    await expect(runInstallCommand({})).rejects.toThrow('EXIT_1');
    expect(asked).toContain(providerQuestion);
  });

  it('does not treat a defaults settings file as a saved provider choice', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    const { SettingsDefaultsManager } = await import('../../src/shared/SettingsDefaultsManager.js');
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    writeSettings({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_WORKER_PORT: '47391' });
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(options.provider).toBeUndefined();
    // Once a run records finishing the Claude choice, it is kept.
    writeFileSync(join(data, 'installer-provider.json'), JSON.stringify({ provider: 'claude' }));
    const again: { provider?: string; providerSource?: string } = {};
    await expect(runInstallCommand(again)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(again).toMatchObject({ provider: 'claude', providerSource: 'persisted' });
  });

  it('detects again after the picker, which can install Claude Code', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CLAUDE_MEM_CHOOSE_AGENTS = '1';
    pickerAnswer = ['claude-code'];
    duringPicker = () => installClaudeCode();
    const options: { provider?: string } = {};
    await expect(runInstallCommand(options)).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(options.provider).toBe('claude');
    expect(detections).toBe(2);
  });

  it('leaves auto-memory alone on an earlier setup whose plugin files are gone', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    installClaudeCode();
    writeFileSync(agentRecordPath, JSON.stringify({ connected: ['claude-code'], detected: ['claude-code'] }));
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    expect(lines.join('\n')).not.toContain('leaving native auto-memory enabled');
  });

  it('update skips a recorded agent that was uninstalled and names it', async () => {
    markInstalled({ connected: ['pi', 'cursor'], detected: ['pi', 'cursor'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    await expect(runInstallCommand({ update: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(lines.join('\n')).toContain('Skipping Cursor: no longer installed');
    expect(detections).toBe(1);
  });

  it('update refreshes nothing, with no Claude Code guess, for a record that names no agent', async () => {
    markInstalled({ connected: [], detected: ['claude-code'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    tasksMode = 'skip';
    await runInstallCommand({ update: true });
    expect(taskTitles.some(title => title.startsWith('Claude Code'))).toBe(false);
  });

  it('update still copies the new plugin files when no recorded agent is left to refresh', async () => {
    markInstalled({ connected: ['cursor'], detected: ['cursor'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    tasksMode = 'skip';
    await runInstallCommand({ update: true });
    expect(lines.join('\n')).toContain('Skipping Cursor: no longer installed');
    expect(taskTitles).toContain('Copying plugin files to marketplace');
    expect(taskTitles).toContain('Installing marketplace dependencies');
  });

  it('says why --quick does not apply to update', async () => {
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    await expect(runInstallCommand({ update: true, quick: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(lines.join('\n')).toContain('Quick install is off for this run: `update` keeps its own flow.');
  });

  it('update runs no detection when no recorded agent can be counted as gone', async () => {
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    await expect(runInstallCommand({ update: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    expect(detections).toBe(0);
  });

  it('an auto-update run skips the gone check and detection, and refreshes what is recorded', async () => {
    markInstalled({ connected: ['pi', 'cursor'], detected: ['pi', 'cursor'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    process.env.CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE = '1';
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    } finally { delete process.env.CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE; }
    expect(lines.join('\n')).not.toContain('Skipping');
    expect(detections).toBe(0);
  });

  it('update never counts an agent whose folder follows an env var (Codex CLI) as gone', async () => {
    markInstalled({ connected: ['pi', 'codex-cli', 'cursor'], detected: ['pi', 'codex-cli', 'cursor'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    await expect(runInstallCommand({ update: true })).rejects.toThrow('OWNED_TASK_BOUNDARY');
    const output = lines.join('\n');
    expect(output).toContain('Skipping Cursor: no longer installed');
    expect(output).not.toContain('Codex');
  });

  it('never adds Copilot in VS Code as new while the Copilot CLI is recorded', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    // `copilot` is not on PATH in this run, so ~/.copilot makes Copilot in VS Code read as detected.
    const copilotHome = join(hostHome, '.copilot');
    const priorCopilotHome = process.env.COPILOT_HOME;
    delete process.env.COPILOT_HOME;
    mkdirSync(copilotHome, { recursive: true });
    try {
      markInstalled({ connected: ['pi', 'dsh', 'copilot-cli'], detected: ['pi', 'dsh', 'copilot-cli'] });
      await expect(runInstallCommand({})).rejects.toThrow('OWNED_TASK_BOUNDARY');
    } finally {
      rmSync(copilotHome, { recursive: true, force: true });
      if (priorCopilotHome !== undefined) process.env.COPILOT_HOME = priorCopilotHome;
    }
    const output = lines.join('\n');
    expect(output).toContain('Connecting Pi, DeepSeek Harness and Copilot CLI…');
    expect(output).not.toContain('Copilot in VS Code');
  });

  it('update refreshes nothing, and does not guess Claude Code, when every recorded agent is gone', async () => {
    markInstalled({ connected: ['cursor'], detected: ['cursor'] });
    writeSettings({ CLAUDE_MEM_PROVIDER: 'claude' });
    tasksMode = 'skip';
    await runInstallCommand({ update: true });
    expect(lines.join('\n')).toContain('Skipping Cursor: no longer installed');
    expect(taskTitles.some(title => title.startsWith('Claude Code'))).toBe(false);
    expect(taskTitles.some(title => title.startsWith('OpenCode'))).toBe(false);
  });

  it('does not call a Claude Code fallback working when Claude Code is not installed', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    rmSync(piDir, { recursive: true, force: true });
    rmSync(dshDir, { recursive: true, force: true });
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    expect(lines.join('\n')).not.toContain('Your memory is working in Claude Code');
    expect(lines.join('\n')).toContain('Claude Code connects once installed.');
    expect(notes).not.toContain('Memory is on');
    expect(notes).toContain('Next Steps');
    // The fallback is a guess, so it is not written into the record as a choice.
    expect(existsSync(agentRecordPath)).toBe(false);
  });

  it('leaves any connected agent that is not installed out of the working list', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    signInClaude();
    // Pi is kept from the record (its detection also looks on PATH) but is not installed here.
    rmSync(piDir, { recursive: true, force: true });
    markInstalled({ connected: ['pi', 'dsh'], detected: ['pi', 'dsh'] });
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    const output = lines.join('\n');
    expect(output).toContain('Your memory is working in DeepSeek Harness.');
    expect(output).toContain('Pi connects once installed.');
  });

  it('keeps an agent the person unticked in a picker preselected from the record turned off', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    process.env.CLAUDE_MEM_CHOOSE_AGENTS = '1';
    // Pi is not installed but kept (PATH-detected), so it is shown ticked; Cursor is gone, so it is shown unticked.
    rmSync(piDir, { recursive: true, force: true });
    markInstalled({ connected: ['pi', 'dsh', 'cursor'], detected: ['pi', 'dsh', 'cursor'] });
    pickerAnswer = ['dsh'];
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    expect(pickerInitial).toEqual(['pi', 'dsh']);
    expect(JSON.parse(readFileSync(agentRecordPath, 'utf8')).connected).toEqual(['dsh', 'cursor']);
  });

  for (const [name, setup] of [
    ['an Anthropic API key in ~/.claude-mem/.env', () => writeFileSync(envFilePath, 'ANTHROPIC_API_KEY=keep-anthropic-key\n')],
    ['a gateway auth method in settings', () => {
      writeSettings({ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'gateway' });
      writeFileSync(envFilePath, 'ANTHROPIC_BASE_URL=https://gateway.example.invalid\n');
    }],
  ] as const) {
    it(`never runs the Claude subscription default over ${name}`, async () => {
      process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
      installClaudeCode();
      setup();
      writeFileSync(agentRecordPath, JSON.stringify({ connected: ['claude-code', 'pi', 'dsh'], detected: ['claude-code', 'pi', 'dsh'] }));
      const settingsBefore = readFileSync(settingsPath, 'utf8');
      const envBefore = existsSync(envFilePath) ? readFileSync(envFilePath, 'utf8') : null;
      tasksMode = 'skip';
      const options: { provider?: string; providerSource?: string } = {};
      await runInstallCommand(options);
      expect(asked).toEqual([]);
      expect(options).toMatchObject({ provider: 'claude', providerSource: 'persisted' });
      expect(existsSync(envFilePath) ? readFileSync(envFilePath, 'utf8') : null).toBe(envBefore);
      expect(savedEnv().CLAUDE_MEM_CLAUDE_AUTH_METHOD).toBe(JSON.parse(settingsBefore).CLAUDE_MEM_CLAUDE_AUTH_METHOD);
      expect(lines.join('\n')).not.toContain('Disabled cloud sync and saved local Anthropic Max configuration');
    });
  }

  it('says memory is on once the worker is ready and the agents are set up', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    signInClaude();
    tasksMode = 'skip';
    await runInstallCommand({ provider: 'claude' });
    expect(notes).toContain('Memory is on');
    expect(lines.join('\n')).toContain('Your memory is working in Pi and DeepSeek Harness.');
  });

  it('leaves a machine saved on the server runtime on the ordinary flow', async () => {
    writeSettings({ CLAUDE_MEM_RUNTIME: 'server' });
    await expect(runInstallCommand({ provider: 'claude', quick: true })).rejects.toThrow();
    expect(asked).toContain('Which agents do you use?');
    expect(lines.join('\n')).toContain('Quick install is off for this run: this machine uses the server runtime');
  });

  it('prints no quick-install-off line for the env setting alone, only for a flag on the command line', async () => {
    process.env.CLAUDE_MEM_QUICK_INSTALL = '1';
    writeSettings({ CLAUDE_MEM_RUNTIME: 'server' });
    await expect(runInstallCommand({ provider: 'claude' })).rejects.toThrow();
    expect(asked).toContain('Which agents do you use?');
    expect(lines.join('\n')).not.toContain('Quick install is off');
  });
});

}
