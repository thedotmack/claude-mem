import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

// Import-time TTY/settings constants and module mocks require a fresh process.
// The ordinary full-suite test spawns this same file once; the child retains
// every fixture case without leaking its mocks into sibling suites.
if (process.env.CLAUDE_MEM_INSTALLER_FIXTURE_CHILD !== import.meta.path) {
  describe('isolated installer fixture', () => {
    it('passes every case in a fresh Bun process', () => {
      const child = Bun.spawnSync({
        cmd: [process.execPath, 'test', '--timeout', '10000', import.meta.path],
        cwd: join(import.meta.dir, '..', '..'),
        env: { ...process.env, CLAUDE_MEM_INSTALLER_FIXTURE_CHILD: import.meta.path },
        stdout: 'pipe', stderr: 'pipe', timeout: 45_000,
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      expect(child.exitCode).toBe(0);
      expect(child.success).toBe(true);
    }, 50_000);
  });
} else {
// Run this file alone in a fresh Bun process, separate from the TTY suite.
// install.ts caches isInteractive at import: set false before every public import.
const fixture = mkdtempSync(join(tmpdir(), 'cmem-combined-install-non-tty-'));
const keys = [
  'CLAUDE_MEM_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_MEM_ENV_FILE',
  'PI_CODING_AGENT_DIR', 'DSH_HOME', 'PATH', 'CLAUDE_MEM_SERVER_DATABASE_URL',
  'CLAUDE_MEM_OPENROUTER_API_KEY', 'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_BASE_URL', 'CLAUDE_MEM_GEMINI_API_KEY', 'CLAUDE_MEM_GEMINI_API_KEYS',
  'DO_NOT_TRACK', 'OPENCODE_CONFIG_DIR',
];
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const priorTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: false });
const data = join(fixture, 'data');
const bin = join(fixture, 'bin');
const packageRoot = join(fixture, 'package');
mkdirSync(join(packageRoot, 'plugin', '.claude-plugin'), { recursive: true });
writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ version: '0.0.0-test' }));
writeFileSync(join(packageRoot, 'plugin', '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '0.0.0-test' }));
for (const name of ['LICENSE', 'NOTICE']) writeFileSync(join(packageRoot, name), name);
mkdirSync(data, { recursive: true });
mkdirSync(bin, { recursive: true });
process.env.CLAUDE_MEM_DATA_DIR = data;
process.env.CLAUDE_CONFIG_DIR = join(fixture, 'claude');
process.env.CLAUDE_MEM_ENV_FILE = join(data, '.env');
process.env.PI_CODING_AGENT_DIR = join(fixture, 'pi');
process.env.DSH_HOME = join(fixture, 'dsh');
process.env.PATH = bin + (process.platform === 'win32' ? ';' : ':')
  + (process.platform === 'win32' ? previous.PATH : '/usr/bin:/bin');
process.env.CLAUDE_MEM_SERVER_DATABASE_URL = 'postgresql://owned-test.invalid/never-contacted';
for (const key of keys.slice(7)) delete process.env[key];
process.env.DO_NOT_TRACK = '1';
const openCodeDir = join(fixture, 'opencode');
process.env.OPENCODE_CONFIG_DIR = openCodeDir;
const settingsPath = join(data, 'settings.json');
const personalSettings = {
  CLAUDE_MEM_PROVIDER: 'openrouter',
  CLAUDE_MEM_OPENROUTER_API_KEY: 'owned-personal-openrouter-key',
  CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://provider.example.invalid/api',
  CLAUDE_MEM_GEMINI_API_KEY: 'owned-personal-gemini-key',
  CLAUDE_MEM_RUNTIME: 'worker',
  CLAUDE_MEM_SERVER_URL: 'http://127.0.0.1:37878',
  CLAUDE_MEM_SERVER_API_KEY: 'keep-server-key',
  CLAUDE_MEM_SERVER_PROJECT_ID: 'keep-server-project',
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'keep-account-token',
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'keep-account-user',
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.example.invalid',
  CLAUDE_MEM_WORKER_AUTOSTART: 'false',
};
// Provision valid personal credentials before imports; imports may seed/migrate
// owned settings or write markers. Command assertions begin after those imports.
writeFileSync(settingsPath, JSON.stringify({ theme: 'keep-peer', env: personalSettings }) + '\n', { mode: 0o600 });
let bootstrapCalls = 0;
let keyPersistenceCalls = 0;
let taskBoundaryCalls = 0;
let runtimeTaskCalls = 0;
let integrationCalls = 0;
let httpCalls = 0;
let allowInstall = false;
const lines: string[] = [];
// Keep source-vs-bundle version lookup from masking the provider getter path.
const installPaths = { ...await import('../../src/npx-cli/utils/paths.js') };
mock.module('../../src/npx-cli/utils/paths.js', () => ({
  ...installPaths,
  readPluginVersion: () => '0.0.0-test',
  npmPackageRootDirectory: () => packageRoot,
  npmPackagePluginDirectory: () => join(packageRoot, 'plugin'),
}));
const prompts = { ...await import('@clack/prompts') };
const banner = { ...await import('../../src/npx-cli/banner.js') };
const usage = { ...await import('../../src/npx-cli/install/usage-summary.js') };
const spawnGate = { ...await import('../../src/shared/worker-spawn-gate.js') };
const runtime = { ...await import('../../src/npx-cli/install/setup-runtime.js') };
const npmInstall = { ...await import('../../src/npx-cli/install/npm-install-helper.js') };
const launcher = { ...await import('../../src/launcher/install-launcher.js') };
mock.module('../../src/npx-cli/install/npm-install-helper.js', () => ({
  ...npmInstall, runNpmStrict: async () => ({ code: 0, stdout: '', stderr: '' }),
}));
mock.module('../../src/launcher/install-launcher.js', () => ({
  ...launcher, ensureLauncherOnPath: () => ({ status: 'bun-not-found' }),
}));
mock.module('../../src/npx-cli/utils/prune-cache.js', () => ({
  prunePluginCacheSafely: async () => ({ removed: [], failed: [], retainedForLiveWorker: false, keptByProcessNameOverride: [] }),
  describePrunedVersion: (version: string) => version,
  describeProcessNameOverride: () => '',
  // npx-cache.ts, which uninstall.ts loads, imports these two.
  isDirectChildPath: () => false,
  isVersionDirectoryName: () => false,
}));
mock.module('@clack/prompts', () => ({
  ...prompts,
  tasks: async () => { taskBoundaryCalls++; throw new Error('Unexpected interactive tasks'); },
}));
mock.module('../../src/npx-cli/banner.js', () => ({ ...banner, playBanner: async () => {} }));
mock.module('../../src/npx-cli/install/usage-summary.js', () => ({ ...usage, readUsageSummary: async () => null }));
mock.module('../../src/shared/worker-spawn-gate.js', () => ({
  ...spawnGate,
  holdSpawnLock: async () => {
    taskBoundaryCalls++;
    if (allowInstall) return () => {};
    throw new Error('Unexpected installer task boundary');
  },
}));
mock.module('../../src/npx-cli/install/setup-runtime.js', () => ({
  ...runtime,
  getBunPath: () => null,
  ensureBun: async () => {
    runtimeTaskCalls++;
    if (allowInstall) return { bunPath: process.execPath, version: '1.3.9' };
    throw new Error('Unexpected runtime setup');
  },
  ensureUv: async () => {
    throw new Error('Core runtime must not depend on uv');
  },
  isInstallCurrent: () => true,
  provisionTreeSitterCli: async () => {},
  writeInstallMarker: () => {},
}));
mock.module('../../src/services/hooks/server-bootstrap.js', () => ({
  bootstrapServerApiKey: async () => {
    bootstrapCalls++;
    return { rawKey: 'owned-test-key', projectId: 'owned-test-project', apiKeyId: 'owned-test-id' };
  },
  revokeServerApiKey: async () => { throw new Error('Unexpected server-key revocation'); },
  persistServerSettings: () => { keyPersistenceCalls++; return true; },
}));
mock.module('../../src/services/integrations/PiInstaller.js', () => ({
  installPiExtension: () => {
    integrationCalls++;
    if (allowInstall) return 0;
    throw new Error('Unexpected Pi install');
  },
}));
mock.module('../../src/services/integrations/DeepSeekHarnessInstaller.js', () => ({
  installDeepSeekHarness: async () => { integrationCalls++; throw new Error('Unexpected DSH install'); },
}));
const http = spyOn(globalThis, 'fetch').mockImplementation(async () => {
  httpCalls++;
  throw new Error('Unexpected HTTP from non-TTY boundary test');
});
const exit = spyOn(process, 'exit').mockImplementation((code?: string | number | null): never => {
  throw new Error('EXIT_' + code);
});
const stderr = spyOn(console, 'error').mockImplementation((...values: unknown[]) => { lines.push(values.map(String).join(' ')); });
const stdout = spyOn(console, 'log').mockImplementation((...values: unknown[]) => { lines.push(values.map(String).join(' ')); });
const { SettingsDefaultsManager } = await import('../../src/shared/SettingsDefaultsManager.js');
const { INITIAL_SETUP_STATE } = await import('../../src/shared/setup-state.js');
const loadSettings = spyOn(SettingsDefaultsManager, 'loadFromFile');
const { runInstallCommand } = await import('../../src/npx-cli/commands/install.js');
let original: Buffer;
// The mode the fixture provisions, captured after setup: Windows cannot
// express POSIX owner-only bits, so the refusal check asserts the installer
// left the mode untouched rather than a hardcoded 0o600.
let provisionedMode: number;
beforeEach(() => {
  original = Buffer.from(JSON.stringify({
    theme: 'keep-peer',
    permissions: { allow: ['keep-account-peer'] },
    env: { ...SettingsDefaultsManager.getAllDefaults(), ...personalSettings },
  }, null, 2) + '\n');
  writeFileSync(settingsPath, original, { mode: 0o600 });
  chmodSync(settingsPath, 0o600);
  provisionedMode = statSync(settingsPath).mode & 0o7777;
  // Reset after import effects and fixture setup. Observe only the public call.
  loadSettings.mockClear(); exit.mockClear(); http.mockClear();
  stderr.mockClear(); stdout.mockClear(); lines.length = 0;
  bootstrapCalls = 0; keyPersistenceCalls = 0; taskBoundaryCalls = 0;
  runtimeTaskCalls = 0; integrationCalls = 0; httpCalls = 0;
  allowInstall = false;
});
afterAll(() => {
  loadSettings.mockRestore(); exit.mockRestore(); http.mockRestore();
  stderr.mockRestore(); stdout.mockRestore();
  mock.module('@clack/prompts', () => prompts);
  mock.module('../../src/npx-cli/banner.js', () => banner);
  mock.module('../../src/npx-cli/install/usage-summary.js', () => usage);
  mock.module('../../src/shared/worker-spawn-gate.js', () => spawnGate);
  mock.module('../../src/npx-cli/install/setup-runtime.js', () => runtime);
  mock.module('../../src/npx-cli/utils/paths.js', () => installPaths);
  if (priorTTY) Object.defineProperty(process.stdin, 'isTTY', priorTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  rmSync(fixture, { recursive: true, force: true });
});

describe('non-TTY public installer refusal before personal provider getters', () => {
  for (const ide of ['pi', 'pi-mono', 'dsh', 'deepseek-harness']) {
    for (const requestedRuntime of ['server', 'server-beta'] as const) {
      for (const provider of ['openrouter', 'gemini'] as const) {
        it('refuses ' + ide + '/' + requestedRuntime + '/' + provider + ' before provider/settings loading', async () => {
          expect(process.stdin.isTTY).toBe(false);
          // An explicit personal provider reaches the real private getSetting ->
          // public loadFromFile path without the early host/runtime refusal.
          // A valid persisted provider with no explicit choice returns earlier;
          // claude/host bypass getters, so neither can prove this regression.
          await expect(runInstallCommand({
            ide, runtime: requestedRuntime, provider,
            serverUrl: 'https://never.example.invalid', noAutoStart: true,
          })).rejects.toThrow('EXIT_1');
          expect(exit).toHaveBeenCalledWith(1);
          expect(lines.join('\n')).toContain('require --runtime worker');
          expect(loadSettings).not.toHaveBeenCalled();
          expect(readFileSync(settingsPath)).toEqual(original);
          expect(statSync(settingsPath).mode & 0o7777).toBe(provisionedMode);
          expect(bootstrapCalls).toBe(0); expect(keyPersistenceCalls).toBe(0);
          expect(taskBoundaryCalls).toBe(0); expect(runtimeTaskCalls).toBe(0);
          expect(integrationCalls).toBe(0); expect(httpCalls).toBe(0);
          expect(http).not.toHaveBeenCalled();
        });
      }
    }
  }
});

it('keeps a persisted OpenRouter account without making an OAuth request', async () => {
  allowInstall = true;
  await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true });
  expect(process.stdin.isTTY).toBe(false);
  expect(runtimeTaskCalls).toBe(1);
  expect(integrationCalls).toBe(1);
  expect(lines.join('\n')).toContain('Kept existing account (no login this run)');
  expect(lines.join('\n')).toContain('claude-mem installed successfully!');
  expect(httpCalls).toBe(0);
  expect(http).not.toHaveBeenCalled();
  const stored = JSON.parse(readFileSync(settingsPath, 'utf8')).env;
  for (const key of ['CLAUDE_MEM_PROVIDER', 'CLAUDE_MEM_OPENROUTER_API_KEY', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN']) {
    expect(stored[key]).toBe(personalSettings[key as keyof typeof personalSettings]);
  }
});

describe('non-TTY install without a cmem.ai account (#7796)', () => {
  const settingsWith = (env: Record<string, string>) => {
    const document = JSON.parse(original.toString());
    for (const key of Object.keys(personalSettings)) {
      if (/CLOUD_SYNC|_PROVIDER$|_API_KEY$|_BASE_URL$/.test(key)) document.env[key] = '';
    }
    Object.assign(document.env, env);
    writeFileSync(settingsPath, JSON.stringify(document));
  };
  const personalKeys = {
    openrouter: { CLAUDE_MEM_OPENROUTER_API_KEY: 'owned-personal-openrouter-key' },
    gemini: { CLAUDE_MEM_GEMINI_API_KEY: 'owned-personal-gemini-key' },
  };

  for (const provider of ['openrouter', 'gemini'] as const) {
    for (const choice of ['explicit', 'saved'] as const) {
      it(`installs with ${choice} ${provider} and a personal key without a sign-in`, async () => {
        allowInstall = true;
        settingsWith({ ...personalKeys[provider], ...(choice === 'saved' ? { CLAUDE_MEM_PROVIDER: provider } : {}) });
        await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true, ...(choice === 'explicit' ? { provider } : {}) });
        expect(lines.join('\n')).toContain('claude-mem installed successfully!');
        expect(http).not.toHaveBeenCalled();
        expect(JSON.parse(readFileSync(settingsPath, 'utf8')).env.CLAUDE_MEM_PROVIDER).toBe(provider);
      });
    }
  }

  for (const provider of ['openrouter', 'gemini'] as const) {
    const vendor = provider.toUpperCase();
    it(`installs with explicit ${provider} and keys only in the rotation pool`, async () => {
      allowInstall = true;
      settingsWith({ [`CLAUDE_MEM_${vendor}_API_KEYS`]: 'key-one\nkey-two' });
      await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true, provider });
      expect(http).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(settingsPath, 'utf8')).env.CLAUDE_MEM_PROVIDER).toBe(provider);
    });

    it(`installs with explicit ${provider} and a key only in .env, without copying it`, async () => {
      allowInstall = true;
      settingsWith({});
      const envFile = process.env.CLAUDE_MEM_ENV_FILE!;
      writeFileSync(envFile, `${vendor}_API_KEY=owned-env-key\n`);
      try {
        await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true, provider });
        expect(http).not.toHaveBeenCalled();
        const settings = readFileSync(settingsPath, 'utf8');
        expect(JSON.parse(settings).env.CLAUDE_MEM_PROVIDER).toBe(provider);
        expect(settings).not.toContain('owned-env-key');
      } finally {
        rmSync(envFile, { force: true });
      }
    });
  }

  it('stops explicit codex at once instead of waiting for a browser', async () => {
    allowInstall = true;
    settingsWith({});
    await expect(runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true, provider: 'codex' }))
      .rejects.toThrow('EXIT_1');
    expect(lines.join('\n')).toContain('`npx claude-mem install --provider codex` in an interactive terminal');
    expect(http).not.toHaveBeenCalled();
    expect(taskBoundaryCalls).toBe(0);
    expect(runtimeTaskCalls).toBe(0);
  });

  it('keeps saved codex without a sign-in', async () => {
    allowInstall = true;
    settingsWith({ CLAUDE_MEM_PROVIDER: 'codex' });
    await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true });
    expect(lines.join('\n')).toContain('claude-mem installed successfully!');
    expect(http).not.toHaveBeenCalled();
  });

  it('does not take a CMEM gateway key for a personal one', async () => {
    allowInstall = true;
    settingsWith({ CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_test', CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1' });
    await expect(runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true, provider: 'openrouter' }))
      .rejects.toThrow('EXIT_1');
    expect(lines.join('\n')).toContain('Save CLAUDE_MEM_OPENROUTER_API_KEY first');
    expect(http).not.toHaveBeenCalled();
  });
});

for (const provider of ['claude', 'openrouter']) {
  it(`updates ${provider} without an optional sign-in, setup prompts or runtime reset`, async () => {
    allowInstall = true;
    const document = JSON.parse(original.toString());
    document.env.CLAUDE_MEM_PROVIDER = provider;
    document.env.CLAUDE_MEM_RUNTIME = 'server';
    writeFileSync(settingsPath, JSON.stringify(document));
    await runInstallCommand({ update: true });
    expect(lines.join('\n')).toContain('claude-mem updated successfully!');
    expect(lines.join('\n')).not.toContain('Optional: sign in');
    expect(httpCalls).toBe(0);
    expect(bootstrapCalls).toBe(0);
    expect(keyPersistenceCalls).toBe(0);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).env).toEqual(document.env);
  });
}

describe('non-TTY update with an OpenCode host', () => {
  const oldBundle = '// previous OpenCode bundle\n';
  const newBundle = '// updated OpenCode bundle\n';
  const statePath = join(data, 'setup-state.json');
  const pluginDir = join(openCodeDir, 'plugins');
  const pluginPath = join(pluginDir, 'claude-mem.js');
  const defaults = { agents: ['claude-code'], skills: [], installClaudeCode: false, disableAutoMemory: false, telemetryEnabled: false };

  for (const { name, installed, agents, expectedAgents, expectedBundle } of [
    { name: 'refreshes the installed OpenCode bundle when setup is waiting for a selection',
      installed: true, agents: null, expectedAgents: 'claude-code, opencode', expectedBundle: newBundle },
    { name: 'keeps the Claude Code fallback when only the OpenCode host is present',
      installed: false, agents: null, expectedAgents: 'claude-code', expectedBundle: null },
    { name: 'honors the recorded Claude Code selection when an OpenCode bundle is present',
      installed: true, agents: ['claude-code'], expectedAgents: 'claude-code', expectedBundle: oldBundle },
  ]) {
    it(name, async () => {
      allowInstall = true;
      const marketplaceManifest = join(installPaths.marketplaceDirectory(), 'plugin', '.claude-plugin');
      mkdirSync(marketplaceManifest, { recursive: true });
      writeFileSync(join(marketplaceManifest, 'plugin.json'), JSON.stringify({ version: '0.0.0-old' }));
      const bundleDir = join(packageRoot, 'dist', 'opencode-plugin');
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, 'index.js'), newBundle);
      const state = JSON.stringify({ ...INITIAL_SETUP_STATE, install: {
        status: agents ? 'ready' : 'waiting',
        catalog: { agents: [], skills: [], defaults, reinstall: true },
        selection: agents ? { ...defaults, agents } : null,
        error: null,
      } });
      writeFileSync(statePath, state);
      mkdirSync(pluginDir, { recursive: true });
      if (installed) writeFileSync(pluginPath, oldBundle);

      try {
        await runInstallCommand({ update: true });
        expect(existsSync(pluginPath) ? readFileSync(pluginPath, 'utf8') : null).toBe(expectedBundle);
        const summary = stripVTControlCharacters(lines.join('\n'));
        expect(summary.split('\n').find(line => line.startsWith('  Agents:'))).toBe(`  Agents:      ${expectedAgents}`);
        expect(readFileSync(statePath, 'utf8')).toBe(state);
      } finally {
        rmSync(openCodeDir, { recursive: true, force: true });
        rmSync(statePath, { force: true });
      }
    });
  }
});

}
