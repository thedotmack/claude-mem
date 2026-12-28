import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
  'DO_NOT_TRACK', 'OPENCODE_CONFIG_DIR', 'CODEX_HOME',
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
const codexHome = join(fixture, 'codex');
process.env.CODEX_HOME = codexHome;
const geminiHome = join(fixture, 'gemini');
const antigravityPluginDir = join(geminiHome, 'config', 'plugins', 'claude-mem');
const antigravityManifestPath = join(antigravityPluginDir, 'plugin.json');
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
let codexCommandAvailable = true;
let codexInstallCalls = 0;
let codexInstallOptions: unknown[] = [];
let antigravityInstallCalls = 0;
let codexAvailabilityChecks = 0;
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
const cache = { ...await import('../../src/npx-cli/utils/prune-cache.js') };
const codexInstaller = { ...await import('../../src/services/integrations/CodexCliInstaller.js') };
const antigravityInstaller = { ...await import('../../src/services/integrations/AntigravityCliHooksInstaller.js') };
mock.module('../../src/services/integrations/CodexCliInstaller.js', () => ({
  ...codexInstaller,
  hasInstalledCodexPlugin: (homePath = codexHome) => codexInstaller.hasInstalledCodexPlugin(homePath),
  isCodexCommandAvailable: () => {
    codexAvailabilityChecks++;
    return codexCommandAvailable;
  },
  installCodexCli: async (_marketplaceRoot?: string, options?: unknown) => {
    codexInstallCalls++;
    codexInstallOptions.push(options);
    return 0;
  },
}));
mock.module('../../src/services/integrations/AntigravityCliHooksInstaller.js', () => ({
  ...antigravityInstaller,
  hasInstalledAntigravityPlugin: (manifestPath = antigravityManifestPath) =>
    antigravityInstaller.hasInstalledAntigravityPlugin(manifestPath),
  installAntigravityCliHooks: async () => {
    antigravityInstallCalls++;
    return 0;
  },
}));
mock.module('../../src/npx-cli/install/npm-install-helper.js', () => ({
  ...npmInstall, runNpmStrict: async () => ({ code: 0, stdout: '', stderr: '' }),
}));
mock.module('../../src/launcher/install-launcher.js', () => ({
  ...launcher, ensureLauncherOnPath: () => ({ status: 'bun-not-found' }),
}));
mock.module('../../src/npx-cli/utils/prune-cache.js', () => ({
  ...cache,
  prunePluginCacheSafely: async () => ({ removed: [], failed: [], retainedForLiveWorker: false, keptByProcessNameOverride: [] }),
  describePrunedVersion: (version: string) => version,
  describeProcessNameOverride: () => '',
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
  codexCommandAvailable = true; codexInstallCalls = 0; codexInstallOptions = [];
  antigravityInstallCalls = 0; codexAvailabilityChecks = 0;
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
  mock.module('../../src/services/integrations/CodexCliInstaller.js', () => codexInstaller);
  mock.module('../../src/services/integrations/AntigravityCliHooksInstaller.js', () => antigravityInstaller);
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

describe('non-TTY update with Codex and Antigravity copies', () => {
  const statePath = join(data, 'setup-state.json');
  const defaults = { agents: ['claude-code'], skills: [], installClaudeCode: false, disableAutoMemory: false, telemetryEnabled: false };
  const ownedManifest = {
    name: 'claude-mem',
    description: 'Project memory, search and session capture for Antigravity.',
    version: '0.0.0-old',
  };

  function setupMarketplaceAndState(agents: string[] | null): string {
    const marketplaceManifest = join(installPaths.marketplaceDirectory(), 'plugin', '.claude-plugin');
    mkdirSync(marketplaceManifest, { recursive: true });
    writeFileSync(join(marketplaceManifest, 'plugin.json'), JSON.stringify({ version: '0.0.0-old' }));
    const state = JSON.stringify({
      ...INITIAL_SETUP_STATE,
      install: {
        status: agents ? 'ready' : 'waiting',
        catalog: { agents: [], skills: [], defaults, reinstall: true },
        selection: agents ? { ...defaults, agents } : null,
        error: null,
      },
    });
    writeFileSync(statePath, state);
    return state;
  }

  function writeCodexConfig(content: string): void {
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, 'config.toml'), content);
  }

  function writeAntigravityManifest(content: string, withManagedHooks = true): void {
    mkdirSync(antigravityPluginDir, { recursive: true });
    writeFileSync(antigravityManifestPath, content);
    if (withManagedHooks) {
      const hooks = antigravityInstaller.buildAntigravityHooksConfig('/usr/local/bin/bun', '/path/to/hook-service.cjs');
      writeFileSync(join(antigravityPluginDir, 'hooks.json'), JSON.stringify(hooks, null, 2));
    }
  }

  function readAgentsLine(): string | undefined {
    const summary = stripVTControlCharacters(lines.join('\n'));
    return summary.split('\n').find(line => line.startsWith('  Agents:'));
  }

  function cleanupCopies(linkSpace?: string): void {
    rmSync(codexHome, { recursive: true, force: true });
    rmSync(geminiHome, { recursive: true, force: true });
    if (linkSpace) rmSync(linkSpace, { recursive: true, force: true });
    rmSync(statePath, { force: true });
  }

  it('refreshes enabled Codex and owned Antigravity copies when no selection is recorded', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(null);
    writeCodexConfig('[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
    writeAntigravityManifest(JSON.stringify(ownedManifest));
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code, codex-cli, antigravity');
      expect(codexAvailabilityChecks).toBe(1);
      expect(codexInstallCalls).toBe(1);
      expect(codexInstallOptions).toEqual([{ preserveDisabledHooks: true }]);
      expect(antigravityInstallCalls).toBe(1);
      expect(lines.join('\n')).toContain('claude-mem updated successfully!');
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });

  it('refreshes a legacy enabled Codex plugin copy when no selection is recorded', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(null);
    writeCodexConfig('[plugins."claude-mem@thedotmack"]\nenabled = true\n');
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code, codex-cli');
      expect(codexAvailabilityChecks).toBe(1);
      expect(codexInstallCalls).toBe(1);
      expect(codexInstallOptions).toEqual([{ preserveDisabledHooks: true }]);
      expect(antigravityInstallCalls).toBe(0);
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });

  it('keeps Claude Code only and skips Codex CLI lookup when neither copy is configured', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(null);
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code');
      expect(codexAvailabilityChecks).toBe(0);
      expect(codexInstallCalls).toBe(0);
      expect(antigravityInstallCalls).toBe(0);
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });

  it('honors a recorded Claude Code selection even when Codex and Antigravity copies exist', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(['claude-code']);
    writeCodexConfig('[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
    writeAntigravityManifest(JSON.stringify(ownedManifest));
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code');
      expect(codexAvailabilityChecks).toBe(0);
      expect(codexInstallCalls).toBe(0);
      expect(antigravityInstallCalls).toBe(0);
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });

  for (const { label, config } of [
    {
      label: 'without marketplace entry',
      config: '[plugins."claude-mem@claude-mem-local"]\nenabled = false\n',
    },
    {
      label: 'with marketplace entry',
      config: [
        '[plugins."claude-mem@claude-mem-local"]',
        'enabled = false',
        '',
        '[marketplaces.claude-mem-local]',
        'source_type = "local"',
        'source = "/gone/marketplace"',
        '',
      ].join('\n'),
    },
  ]) {
    it(`skips disabled Codex (${label})`, async () => {
      allowInstall = true;
      const state = setupMarketplaceAndState(null);
      writeCodexConfig(config);
      try {
        await runInstallCommand({ update: true });
        expect(readAgentsLine()).toBe('  Agents:      claude-code');
        expect(codexAvailabilityChecks).toBe(0);
        expect(codexInstallCalls).toBe(0);
        expect(readFileSync(statePath, 'utf8')).toBe(state);
      } finally {
        cleanupCopies();
      }
    });
  }

  it('skips Codex when codex CLI is unavailable but still refreshes Antigravity', async () => {
    allowInstall = true;
    codexCommandAvailable = false;
    const state = setupMarketplaceAndState(null);
    writeCodexConfig('[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
    writeAntigravityManifest(JSON.stringify(ownedManifest));
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code, antigravity');
      expect(codexAvailabilityChecks).toBe(1);
      expect(codexInstallCalls).toBe(0);
      expect(antigravityInstallCalls).toBe(1);
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });

  it.skipIf(process.platform === 'win32')('skips a symlinked Antigravity plugin directory cleanly', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(null);
    const linkSpace = mkdtempSync(join(tmpdir(), 'cmem-agy-dir-link-'));
    const realDir = join(linkSpace, 'real-plugin');
    mkdirSync(realDir, { recursive: true });
    writeFileSync(join(realDir, 'plugin.json'), JSON.stringify(ownedManifest));
    const hooks = antigravityInstaller.buildAntigravityHooksConfig('/usr/local/bin/bun', '/path/to/hook-service.cjs');
    writeFileSync(join(realDir, 'hooks.json'), JSON.stringify(hooks, null, 2));
    mkdirSync(join(geminiHome, 'config', 'plugins'), { recursive: true });
    symlinkSync(realDir, antigravityPluginDir, 'dir');
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code');
      expect(antigravityInstallCalls).toBe(0);
      expect(lines.join('\n')).toContain('claude-mem updated successfully!');
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies(linkSpace);
    }
  });

  for (const component of ['plugin.json', 'hooks.json', 'rules/AGENTS.md']) {
    it.skipIf(process.platform === 'win32')(`skips Antigravity when ${component} is a symlink`, async () => {
      allowInstall = true;
      const state = setupMarketplaceAndState(null);
      const linkSpace = mkdtempSync(join(tmpdir(), 'cmem-agy-file-link-'));
      const target = join(linkSpace, 'target');
      writeFileSync(target, component === 'plugin.json' ? JSON.stringify(ownedManifest) : 'external');
      mkdirSync(join(antigravityPluginDir, 'rules'), { recursive: true });
      if (component !== 'plugin.json') {
        writeAntigravityManifest(JSON.stringify(ownedManifest), component !== 'hooks.json');
      }
      symlinkSync(target, join(antigravityPluginDir, component), 'file');
      try {
        await runInstallCommand({ update: true });
        expect(readAgentsLine()).toBe('  Agents:      claude-code');
        expect(antigravityInstallCalls).toBe(0);
        expect(lines.join('\n')).toContain('claude-mem updated successfully!');
        expect(readFileSync(statePath, 'utf8')).toBe(state);
      } finally {
        cleanupCopies(linkSpace);
      }
    });
  }

  for (const { label, content } of [
    { label: 'extra key', content: JSON.stringify({ ...ownedManifest, extra: true }) },
    { label: 'changed description', content: JSON.stringify({ ...ownedManifest, description: 'User custom plugin' }) },
    { label: 'corrupt JSON', content: '{not valid json' },
  ]) {
    it(`skips Antigravity with ${label} manifest without failing update`, async () => {
      allowInstall = true;
      const state = setupMarketplaceAndState(null);
      writeAntigravityManifest(content);
      try {
        await runInstallCommand({ update: true });
        expect(readAgentsLine()).toBe('  Agents:      claude-code');
        expect(antigravityInstallCalls).toBe(0);
        expect(lines.join('\n')).toContain('claude-mem updated successfully!');
        expect(readFileSync(statePath, 'utf8')).toBe(state);
      } finally {
        cleanupCopies();
      }
    });
  }
  it('skips an uninstalled Antigravity remnant without managed hooks or MCP', async () => {
    allowInstall = true;
    const state = setupMarketplaceAndState(null);
    writeAntigravityManifest(JSON.stringify(ownedManifest), false);
    mkdirSync(join(antigravityPluginDir, 'rules'), { recursive: true });
    writeFileSync(join(antigravityPluginDir, 'rules', 'custom.md'), '# custom rule\n');
    try {
      await runInstallCommand({ update: true });
      expect(readAgentsLine()).toBe('  Agents:      claude-code');
      expect(antigravityInstallCalls).toBe(0);
      expect(lines.join('\n')).toContain('claude-mem updated successfully!');
      expect(readFileSync(statePath, 'utf8')).toBe(state);
    } finally {
      cleanupCopies();
    }
  });
});

}
