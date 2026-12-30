import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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
const hostHome = join(fixture, 'host-home');
mkdirSync(hostHome, { recursive: true });
// An install rewrites the shell files in the home directory: scope its home root to this fixture.
// Snapshot exports before mocking so afterAll restores both module spellings.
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
const keys = [
  'CLAUDE_MEM_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_MEM_ENV_FILE',
  'PI_CODING_AGENT_DIR', 'DSH_HOME', 'PATH', 'CLAUDE_MEM_SERVER_DATABASE_URL',
  'CLAUDE_MEM_OPENROUTER_API_KEY', 'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_BASE_URL', 'CLAUDE_MEM_GEMINI_API_KEY', 'CLAUDE_MEM_GEMINI_API_KEYS',
  'DO_NOT_TRACK', 'OPENCODE_CONFIG_DIR', 'CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE', 'CLAUDE_MEM_WORKER_SCRIPT_PATH',
  'CLAUDE_MEM_SKIP_SHELL_RC',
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
process.env.CLAUDE_MEM_SKIP_SHELL_RC = '1';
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
let failBun = false;
let integrationCalls = 0;
let httpCalls = 0;
let allowInstall = false;
let denyLock = false;
let installDependencies: ((dir: string) => Promise<void>) | undefined;
let packageVersion = '0.0.0-test';
const lines: string[] = [];
// Keep source-vs-bundle version lookup from masking the provider getter path.
const installPaths = { ...await import('../../src/npx-cli/utils/paths.js') };
mock.module('../../src/npx-cli/utils/paths.js', () => ({
  ...installPaths,
  readPluginVersion: () => packageVersion,
  npmPackageRootDirectory: () => packageRoot,
  npmPackagePluginDirectory: () => join(packageRoot, 'plugin'),
}));
const prompts = { ...await import('@clack/prompts') };
const banner = { ...await import('../../src/npx-cli/banner.js') };
const usage = { ...await import('../../src/npx-cli/install/usage-summary.js') };
const spawnGate = { ...await import('../../src/shared/worker-spawn-gate.js') };
const runtime = { ...await import('../../src/npx-cli/install/setup-runtime.js') };
const npmInstall = { ...await import('../../src/npx-cli/install/npm-install-helper.js') };
let installMarketplaceDependencies: typeof npmInstall.runNpmStrict | undefined;
const launcher = { ...await import('../../src/launcher/install-launcher.js') };
const cache = { ...await import('../../src/npx-cli/utils/prune-cache.js') };
mock.module('../../src/npx-cli/install/npm-install-helper.js', () => ({
  ...npmInstall, runNpmStrict: async (dir: string, args: string[]) => installMarketplaceDependencies
    ? installMarketplaceDependencies(dir, args) : { code: 0, stdout: '', stderr: '', timedOut: false },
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
    if (denyLock) return null;
    if (allowInstall) return () => {};
    throw new Error('Unexpected installer task boundary');
  },
}));
mock.module('../../src/npx-cli/install/setup-runtime.js', () => ({
  ...runtime,
  getBunPath: () => null,
  ensureBun: async () => {
    runtimeTaskCalls++;
    if (failBun) {
      const { installerError, createInstallSummary } = await import('../../src/npx-cli/install/error-reporter.js');
      const { ErrorSeverity } = await import('../../src/npx-cli/install/error-taxonomy.js');
      installerError(ErrorSeverity.ABORT, {
        component: 'bun-install', phase: 'setup-runtime', cause: new Error('Bun executable not found after auto-install attempt'),
      }, createInstallSummary());
    }
    if (allowInstall) return { bunPath: process.execPath, version: '1.3.9' };
    throw new Error('Unexpected runtime setup');
  },
  ensureUv: async () => {
    throw new Error('Core runtime must not depend on uv');
  },
  isInstallCurrent: () => true,
  installPluginDependencies: async (dir: string, _bunPath: string, options: Parameters<typeof runtime.installPluginDependencies>[2]) => {
    if (!installDependencies) throw new Error('Unexpected dependency install');
    await installDependencies(dir);
    runtime.verifyCriticalModules(dir, options);
  },
  provisionTreeSitterCli: async () => {},
  writeInstallMarker: (...args: Parameters<typeof runtime.writeInstallMarker>) => {
    if (installDependencies) runtime.writeInstallMarker(...args);
  },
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
// Keep the real Codex/Antigravity detection logic under test while pointing it
// at fixture paths; only the installs themselves are stubbed.
const codexHome = join(fixture, 'codex');
const codexConfigPath = join(codexHome, 'config.toml');
const antigravityManifestPath = join(fixture, 'antigravity', 'config', 'plugins', 'claude-mem', 'plugin.json');
let codexInstallCalls = 0;
let antigravityInstallCalls = 0;
const codex = { ...await import('../../src/services/integrations/CodexCliInstaller.js') };
let codexCommandAvailable = true;
mock.module('../../src/services/integrations/CodexCliInstaller.js', () => ({
  ...codex,
  hasCodexClaudeMemSetup: (configPath?: string) => codex.hasCodexClaudeMemSetup(configPath ?? codexConfigPath),
  isCodexCommandAvailable: () => codexCommandAvailable,
  installCodexCli: async () => { codexInstallCalls++; return 0; },
}));
const antigravity = { ...await import('../../src/services/integrations/AntigravityCliHooksInstaller.js') };
mock.module('../../src/services/integrations/AntigravityCliHooksInstaller.js', () => ({
  ...antigravity,
  hasInstalledAntigravityPlugin: (manifestPath?: string) => antigravity.hasInstalledAntigravityPlugin(manifestPath ?? antigravityManifestPath),
  installAntigravityCliHooks: async () => { antigravityInstallCalls++; return 0; },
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
const { runInstallCommand, registerPlugin } = await import('../../src/npx-cli/commands/install.js');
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
  codexInstallCalls = 0; antigravityInstallCalls = 0; codexCommandAvailable = true;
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

describe('Bun setup aborts', () => {
  for (const existing of [false, true]) {
    it('reports the prior install state for a ' + (existing ? 'reinstall' : 'fresh install'), async () => {
      allowInstall = true;
      failBun = true;
      const dir = join(installPaths.marketplaceDirectory(), 'plugin', '.claude-plugin');
      const manifest = join(dir, 'plugin.json');
      const previousManifest = existsSync(manifest) ? readFileSync(manifest) : undefined;
      const telemetry = await import('../../src/services/telemetry/cli-telemetry.js');
      const capture = spyOn(telemetry, 'captureCliEvent').mockResolvedValue(undefined);
      try {
        mkdirSync(dir, { recursive: true });
        if (existing) writeFileSync(manifest, JSON.stringify({ version: '0.0.0-old' }));
        else rmSync(manifest, { force: true });
        await expect(runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true })).rejects.toThrow('EXIT_1');
        const terminal = capture.mock.calls.filter(([name]) => name === 'install_failed' || name === 'install_completed');
        expect(terminal).toEqual([['install_failed', expect.objectContaining({
          error_category: 'bun-missing-after-install', phase: 'setup-runtime', is_update: existing,
        }), { person: true }]]);
        expect(http).not.toHaveBeenCalled();
      } finally {
        capture.mockRestore();
        failBun = false;
        if (previousManifest) writeFileSync(manifest, previousManifest);
        else rmSync(manifest, { force: true });
      }
    });
  }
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

it('takes a legacy alias out of the fixture home\'s shell file, not the real one', async () => {
  allowInstall = true;
  const zshrc = join(hostHome, '.zshrc');
  writeFileSync(zshrc, 'export KEEP=1\nalias claude-mem=\'bun worker-service.cjs\'\n');
  // The fixture skips shell edits everywhere else.
  delete process.env.CLAUDE_MEM_SKIP_SHELL_RC;
  try {
    await runInstallCommand({ ide: 'pi', runtime: 'worker', noAutoStart: true });
  } finally {
    process.env.CLAUDE_MEM_SKIP_SHELL_RC = '1';
  }
  expect(readFileSync(zshrc, 'utf8')).toBe('export KEEP=1\n');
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

const failureStep = spyOn(await import('../../src/services/auto-update/installer-step.js'), 'noteInstallerFailure')
  .mockImplementation(() => {});
afterAll(() => { failureStep.mockRestore(); });
const { readInstallVersions } = await import('../../src/services/auto-update/auto-update-launch.js');
describe('automatic updates prepare the cache before changing the install', () => {
  const prior = '17.14.1';
  const target = '17.17.0';
  const oldRoot = installPaths.pluginCacheDirectory(prior);
  const newRoot = installPaths.pluginCacheDirectory(target);
  const cacheRoot = installPaths.pluginCacheRootDirectory();
  const marketplaceRoot = installPaths.marketplaceDirectory();
  const installedPluginsFile = installPaths.installedPluginsPath();
  let cacheStage = '';
  let marketStage = '';
  const plugin = join(packageRoot, 'plugin');
  const read = () => readInstallVersions({ searchRoots: { cacheRoot, marketplaceRoot, cwd: fixture }, installedPluginsFile });
  const write = (root: string, name: string, text: string) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const addDependency = (root: string) => {
    write(root, 'node_modules/shell-quote/package.json', '{"name":"shell-quote","version":"1.9.0"}');
    write(root, 'node_modules/shell-quote/index.js', 'module.exports = {};');
  };
  // Keep deliberately retained test folders outside the install until the
  // fixture is torn down. Other tests still require a completely clean tree.
  const retain = (scratch: string) => {
    expect([realpathSync(cacheRoot), realpathSync(dirname(marketplaceRoot))]).toContain(realpathSync(dirname(scratch)));
    expect(basename(scratch)).toStartWith('.cm-');
    renameSync(scratch, join(fixture, basename(scratch)));
  };
  beforeEach(() => {
    failureStep.mockClear();
    allowInstall = true;
    process.env.CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE = '1';
    packageVersion = target;
    rmSync(join(fixture, 'claude', 'plugins'), { recursive: true, force: true });
    for (const root of [plugin, oldRoot, join(marketplaceRoot, 'plugin')]) {
      const version = root === plugin ? target : prior;
      write(root, '.claude-plugin/plugin.json', JSON.stringify({ version }));
      write(root, 'package.json', JSON.stringify({ version, dependencies: { 'shell-quote': '1.9.0' } }));
      write(root, 'scripts/worker-service.cjs', 'require("shell-quote");');
    }
    write(packageRoot, 'package.json', JSON.stringify({ version: target, dependencies: { 'shell-quote': '1.9.0' } }));
    write(marketplaceRoot, 'package.json', JSON.stringify({ version: prior }));
    write(marketplaceRoot, 'node_modules/shell-quote/index.js', 'prior implementation');
    writeFileSync(installPaths.knownMarketplacesPath(), '{"thedotmack":{"autoUpdate":false},"other":{"keep":true}}\n');
    addDependency(oldRoot);
    registerPlugin(prior);
    write(newRoot, '.orphaned_at', 'previously orphaned');
    cacheStage = marketStage = '';
    installDependencies = async dir => { cacheStage = dir; addDependency(dir); };
    installMarketplaceDependencies = async dir => {
      marketStage = dir;
      addDependency(dir);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
  });
  afterEach(() => {
    delete process.env.CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE;
    packageVersion = '0.0.0-test';
    denyLock = false;
    installDependencies = undefined;
    installMarketplaceDependencies = undefined;
    write(packageRoot, 'package.json', JSON.stringify({ version: packageVersion }));
    write(plugin, '.claude-plugin/plugin.json', JSON.stringify({ version: packageVersion }));
    rmSync(join(plugin, 'scripts'), { recursive: true, force: true });
    rmSync(join(plugin, 'package.json'), { force: true });
    expect(readdirSync(cacheRoot).sort()).toEqual([prior, target]);
    expect(readdirSync(dirname(marketplaceRoot)).filter(name => name.startsWith('.cm-'))).toEqual([]);
    expect(existsSync(join(oldRoot, 'node_modules', 'shell-quote', 'index.js'))).toBe(true);
    expect(httpCalls).toBe(0);
  });
  for (const error of ['bun install failed', 'EACCES: permission denied', 'missing dependencies']) {
    it('leaves the worker, registration and marketplace untouched on ' + error, async () => {
      const before = read();
      const registration = readFileSync(installedPluginsFile);
      installDependencies = async dir => {
        expect(read()).toEqual(before);
        expect(taskBoundaryCalls).toBe(0);
        if (error === 'missing dependencies') return;
        addDependency(dir);
        throw new Error(error);
      };
      await expect(runInstallCommand({ update: true })).rejects.toThrow(error);
      expect(failureStep.mock.calls).toEqual([['plugin-dependencies']]);
      expect(taskBoundaryCalls).toBe(0);
      expect(read()).toEqual(before);
      expect(readFileSync(installedPluginsFile)).toEqual(registration);
      expect(readFileSync(join(newRoot, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
    });
  }
  const strict = ['install', '--omit=dev', '--ignore-scripts'];
  for (const failure of ['ENETUNREACH', 'timeout', 'ERESOLVE', 'incomplete']) {
    it('keeps the live worker and both trees intact when marketplace npm reports ' + failure, async () => {
      const before = read();
      const registration = readFileSync(installedPluginsFile);
      const known = readFileSync(installPaths.knownMarketplacesPath());
      const calls: string[][] = [];
      installMarketplaceDependencies = async (dir, args) => {
        calls.push(args);
        expect(existsSync(join(dir, 'package.json'))).toBe(true);
        expect(taskBoundaryCalls).toBe(0);
        write(dir, 'node_modules/partial/index.js', 'partial');
        return { code: failure === 'incomplete' ? 0 : 1, stdout: '', stderr: 'npm error code ' + failure, timedOut: failure === 'timeout' };
      };
      await expect(runInstallCommand({ update: true })).rejects.toThrow(failure === 'incomplete' ? 'missing dependencies' : 'EXIT_1');
      expect(failureStep.mock.calls).toEqual([['marketplace-dependencies']]);
      expect(calls).toEqual(failure === 'ERESOLVE' ? [strict, [...strict, '--legacy-peer-deps']] : [strict]);
      expect(taskBoundaryCalls).toBe(0);
      expect(read()).toEqual(before);
      expect(readFileSync(installedPluginsFile)).toEqual(registration);
      expect(readFileSync(installPaths.knownMarketplacesPath())).toEqual(known);
      expect(readFileSync(join(marketplaceRoot, 'node_modules/shell-quote/index.js'), 'utf8')).toBe('prior implementation');
      expect(existsSync(join(marketplaceRoot, 'node_modules/partial'))).toBe(false);
      expect(readFileSync(join(newRoot, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
    });
  }
  it('leaves a competing registration alone', async () => {
    installDependencies = async dir => { addDependency(dir); registerPlugin('17.18.0'); };
    await expect(runInstallCommand({ update: true })).rejects.toThrow('installation changed');
    expect(read().registered).toMatchObject({ versions: ['17.18.0'] });
    expect(read().marketplace.packageVersion).toBe(prior);
  });
  for (const [path, text] of [
    [installPaths.knownMarketplacesPath(), '{"other":'],
    [installPaths.knownMarketplacesPath(), '["other"]'],
    [installedPluginsFile, '{"plugins":["other"]}'],
  ]) it('refuses malformed ' + basename(path) + ' containing ' + text + ' before shutdown', async () => {
    writeFileSync(path, text);
    const live = readFileSync(join(marketplaceRoot, 'package.json'));
    await expect(runInstallCommand({ update: true })).rejects.toThrow('Invalid registration');
    expect(failureStep.mock.calls).toEqual([['prepare-cache']]);
    expect(taskBoundaryCalls).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(readFileSync(join(marketplaceRoot, 'package.json'))).toEqual(live);
    expect(readFileSync(join(newRoot, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
  });
  for (const during of ['bun', 'npm']) it('finishes when Claude Code refreshes other plugins during ' + during, async () => {
    // A Mac can sleep for hours in here, so Claude Code often rewrites both files.
    const known = installPaths.knownMarketplacesPath();
    const refresh = () => {
      const marketplaces = JSON.parse(readFileSync(known, 'utf8'));
      marketplaces.other = { keep: true, lastUpdated: '2026-12-29T18:00:00.000Z' };
      marketplaces.thedotmack.lastUpdated = '2026-12-29T18:00:00.000Z';
      writeFileSync(known, JSON.stringify(marketplaces, null, 2));
      const installed = JSON.parse(readFileSync(installedPluginsFile, 'utf8'));
      installed.plugins['other@other'] = [{ scope: 'user', version: '2.0.0' }];
      writeFileSync(installedPluginsFile, JSON.stringify(installed));
    };
    installDependencies = async dir => { addDependency(dir); if (during === 'bun') refresh(); };
    installMarketplaceDependencies = async dir => {
      addDependency(dir);
      if (during === 'npm') refresh();
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await runInstallCommand({ update: true, noAutoStart: true });
    expect(failureStep).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ resolved: target, registered: { versions: [target] } });
    expect(JSON.parse(readFileSync(known, 'utf8'))).toMatchObject({ thedotmack: { autoUpdate: false }, other: { keep: true, lastUpdated: '2026-12-29T18:00:00.000Z' } });
    expect(JSON.parse(readFileSync(installedPluginsFile, 'utf8')).plugins['other@other']).toEqual([{ scope: 'user', version: '2.0.0' }]);
  });
  it('restores what Claude Code wrote meanwhile when the plugin registration is denied', async () => {
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    const known = installPaths.knownMarketplacesPath();
    const refreshed = '{"thedotmack":{"autoUpdate":false},"other":{"keep":true,"lastUpdated":"later"}}\n';
    installDependencies = async dir => { addDependency(dir); writeFileSync(known, refreshed); };
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (basename(String(to)) === 'installed_plugins.json') throw new Error('EACCES: registration denied');
      return rename(from, to);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('registration denied');
      expect(readFileSync(known, 'utf8')).toBe(refreshed);
    } finally {
      blocked.mockRestore();
    }
  });
  it('leaves a marketplace entry that changed hands alone', async () => {
    const known = installPaths.knownMarketplacesPath();
    installDependencies = async dir => { addDependency(dir); writeFileSync(known, '{"thedotmack":{"autoUpdate":true},"other":{"keep":true}}'); };
    await expect(runInstallCommand({ update: true })).rejects.toThrow('installation changed');
    expect(taskBoundaryCalls).toBe(0);
  });
  if (process.platform !== 'win32') it('detects edits through a symlinked registration while dependencies install', async () => {
    const known = installPaths.knownMarketplacesPath();
    const external = join(fixture, 'shared-marketplaces.json');
    renameSync(known, external);
    symlinkSync(external, known);
    installDependencies = async dir => { addDependency(dir); writeFileSync(external, '{"concurrent":true}'); };
    await expect(runInstallCommand({ update: true })).rejects.toThrow('installation changed');
    expect(taskBoundaryCalls).toBe(0);
    expect(readFileSync(known, 'utf8')).toBe('{"concurrent":true}');
  });
  it('never overwrites without the spawn lock', async () => {
    denyLock = true;
    const before = read();
    await expect(runInstallCommand({ update: true })).rejects.toThrow('spawn lock');
    expect(read()).toEqual(before);
  });
  it('restores the original directory when Windows denies the prepared cache rename', async () => {
    const before = read();
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    let stage: string;
    installDependencies = async dir => { stage = dir; addDependency(dir); };
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === stage && basename(String(to)) === target) throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
      return rename(from, to);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('EPERM: locked');
      expect(failureStep.mock.calls).toEqual([['switch-cache']]);
      expect(read()).toEqual(before);
      expect(readFileSync(join(newRoot, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
    } finally {
      blocked.mockRestore();
    }
  });
  it('rejects a nested version path before writing a cache', async () => {
    packageVersion = target + '/nested';
    await expect(runInstallCommand({ update: true })).rejects.toThrow('Invalid plugin cache version');
    expect(taskBoundaryCalls).toBe(0);
  });
  it('retains the prior cache and names the backup when undo is also denied', async () => {
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    const destination = realpathSync(newRoot);
    let backup = '';
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === destination) backup = String(to);
      if (to === destination) throw new Error('EPERM: rename denied');
      return rename(from, to);
    });
    try {
      const error = await runInstallCommand({ update: true }).catch(error => error);
      expect(error).toBeInstanceOf(AggregateError);
      expect(error.errors).toHaveLength(2);
      expect(error.message).toContain(dirname(backup));
      expect(readFileSync(join(backup, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
    } finally {
      blocked.mockRestore();
      if (backup && existsSync(backup)) {
        rename(backup, destination);
        retain(dirname(backup));
      }
      retain(dirname(marketStage));
    }
  });
  for (const boundary of ['bun', 'npm', 'npm retry', 'npm plugin']) it('refuses a substituted junction during ' + boundary, async () => {
    const outside = join(fixture, 'other-folder-' + boundary);
    write(outside, 'unrelated', 'keep');
    // A verifier following this junction would fail to parse the manifest
    // before the installer ever checked that its original tree was gone.
    write(outside, 'package.json', 'do not read');
    const before = read();
    let installs = 0;
    let replaced = '';
    const swap = (dir: string) => {
      installs++;
      renameSync(dir, dir + '-moved');
      symlinkSync(outside, dir, 'junction');
      replaced = dir;
    };
    if (boundary === 'bun') installDependencies = async dir => swap(dir);
    else installMarketplaceDependencies = async dir => {
      if (boundary === 'npm plugin') addDependency(dir);
      swap(boundary === 'npm plugin' ? join(dir, 'plugin') : dir);
      return { code: boundary === 'npm retry' ? 1 : 0, stdout: '', stderr: 'npm error code ERESOLVE', timedOut: false };
    };
    await expect(runInstallCommand({ update: true })).rejects.toThrow('Expected an installation directory');
    expect(installs).toBe(1);
    expect(taskBoundaryCalls).toBe(0);
    expect(read()).toEqual(before);
    expect(readdirSync(outside).sort()).toEqual(['package.json', 'unrelated']);
    expect(readFileSync(join(outside, 'unrelated'), 'utf8')).toBe('keep');
    expect(readFileSync(join(outside, 'package.json'), 'utf8')).toBe('do not read');
    expect(realpathSync(replaced)).toBe(realpathSync(outside));
    retain(dirname(boundary === 'npm plugin' ? dirname(replaced) : replaced));
  });
  for (const boundary of ['bun', 'bun error', 'npm', 'npm plugin']) it('preserves a different directory at the same staging path during ' + boundary, async () => {
    const before = read();
    const foreign = join(fixture, 'foreign-directory');
    write(foreign, 'package.json', 'do not read');
    write(foreign, 'unrelated', 'keep');
    let replaced = '';
    const swap = (dir: string) => {
      renameSync(dir, dir + '-moved');
      renameSync(foreign, dir);
      replaced = dir;
    };
    if (boundary.startsWith('bun')) installDependencies = async dir => {
      swap(dir);
      if (boundary === 'bun error') throw new Error('install interrupted');
    };
    else installMarketplaceDependencies = async dir => {
      swap(boundary === 'npm plugin' ? join(dir, 'plugin') : dir);
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await expect(runInstallCommand({ update: true })).rejects.toThrow(boundary === 'bun error' ? 'install interrupted' : 'installation changed');
    expect(taskBoundaryCalls).toBe(0);
    expect(read()).toEqual(before);
    expect(readFileSync(join(replaced, 'unrelated'), 'utf8')).toBe('keep');
    expect(readFileSync(join(replaced, 'package.json'), 'utf8')).toBe('do not read');
    retain(dirname(boundary === 'npm plugin' ? dirname(replaced) : replaced));
  });
  for (const changed of ['cache', 'plugin', 'old cache', 'old plugin', 'unrelated backup entry', 'plugin during cleanup']) it('leaves a foreign ' + changed + ' in place after publishing', async () => {
    const fs = await import('node:fs');
    const remove = fs.rmSync;
    const marker = join(realpathSync(newRoot), '.orphaned_at');
    let foreign = '';
    const intercept = spyOn(fs, 'rmSync').mockImplementation((path, options) => {
      // Both registration writes succeeded. The original cache stage and
      // staged plugin are now live, and the old files are still in backup.
      if (changed === 'plugin during cleanup') {
        if (!foreign && marketStage && dirname(String(path)) === join(dirname(marketStage), 'old')) {
          foreign = join(marketStage, 'plugin');
          write(foreign, 'unrelated', 'keep');
        }
      } else if (path === marker) {
        const scratch = dirname(changed.endsWith('cache') ? cacheStage : marketStage);
        if (changed === 'cache') foreign = cacheStage;
        else if (changed === 'plugin') foreign = join(marketStage, 'plugin');
        else if (changed === 'unrelated backup entry') foreign = join(scratch, 'old', 'extra');
        else {
          foreign = changed === 'old cache' ? join(scratch, 'old') : join(scratch, 'old', 'plugin');
          renameSync(foreign, join(fixture, changed));
        }
        write(foreign, 'unrelated', 'keep');
      }
      return remove(path, options);
    });
    try {
      await runInstallCommand({ update: true, noAutoStart: true });
      expect(read().resolved).toBe(target);
      expect(readFileSync(join(foreign, 'unrelated'), 'utf8')).toBe('keep');
      retain(dirname(changed.endsWith('cache') ? cacheStage : marketStage));
    } finally { intercept.mockRestore(); }
  });
  it('stops cleanup when a backup parent becomes a junction to the same files', async () => {
    const fs = await import('node:fs');
    const remove = fs.rmSync;
    const outside = join(fixture, 'moved-backup');
    let remaining: string[] = [];
    const intercept = spyOn(fs, 'rmSync').mockImplementation((path, options) => {
      remove(path, options);
      const backup = join(dirname(marketStage), 'old');
      if (marketStage && !remaining.length && dirname(String(path)) === backup) {
        renameSync(backup, outside);
        symlinkSync(outside, backup, 'junction');
        remaining = readdirSync(outside).sort();
      }
    });
    try {
      await runInstallCommand({ update: true, noAutoStart: true });
      expect(read().resolved).toBe(target);
      expect(remaining.length).toBeGreaterThan(0);
      expect(readdirSync(outside).sort()).toEqual(remaining);
      retain(dirname(marketStage));
    } finally { intercept.mockRestore(); }
  });
  it('leaves other runs and unmarked recovery folders beside both destinations untouched', async () => {
    const others = [cacheRoot, dirname(marketplaceRoot)].flatMap(root => {
      const active = mkdtempSync(join(root, '.cm-'));
      const recovery = mkdtempSync(join(root, '.cm-'));
      write(active, 'new/node_modules/example', 'running');
      write(recovery, 'old/plugin/example', 'recovery');
      return [active, recovery];
    });
    await runInstallCommand({ update: true, noAutoStart: true });
    expect(read().resolved).toBe(target);
    for (const [index, dir] of others.entries()) {
      if (index % 2) expect(readFileSync(join(dir, 'old/plugin/example'), 'utf8')).toBe('recovery');
      else expect(readFileSync(join(dir, 'new/node_modules/example'), 'utf8')).toBe('running');
      retain(dir);
    }
  });
  it('restores both trees byte-for-byte when the second marketplace replacement is denied', async () => {
    const before = read();
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    const market = realpathSync(marketplaceRoot);
    write(market, 'LICENSE', 'prior license');
    write(market, 'NOTICE', 'prior notice');
    write(market, '.git/unrelated', 'keep');
    const files = ['LICENSE', 'NOTICE', '.git/unrelated', 'package.json', 'node_modules/shell-quote/index.js',
      'plugin/.claude-plugin/plugin.json', 'plugin/scripts/worker-service.cjs'];
    const contents = () => files.map(file => readFileSync(join(market, file)));
    const bytes = contents();
    let replacements = 0;
    let hidden = false;
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (dirname(String(to)) === market && basename(dirname(String(from))) === 'new' && ++replacements === 2) {
        hidden = read().resolved === prior;
        throw new Error('EPERM: marketplace file locked');
      }
      return rename(from, to);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('EPERM: marketplace file locked');
      expect(failureStep.mock.calls).toEqual([['switch-marketplace']]);
      expect(hidden).toBe(true);
      expect(read()).toEqual(before);
      expect(contents()).toEqual(bytes);
      expect(readFileSync(join(newRoot, '.orphaned_at'), 'utf8')).toBe('previously orphaned');
    } finally {
      blocked.mockRestore();
    }
  });
  it('publishes a verified tree once and registers it with the existing installer', async () => {
    rmSync(newRoot, { recursive: true });
    write(marketplaceRoot, 'node_modules/unrelated', 'keep');
    write(marketplaceRoot, 'node_modules/@scope/other/index.js', 'keep');
    write(marketplaceRoot, 'node_modules/.bin/other', 'keep');
    write(marketplaceRoot, 'local-data', 'keep');
    let installs = 0;
    installDependencies = async dir => { installs++; addDependency(dir); };
    const calls: string[][] = [];
    installMarketplaceDependencies = async (dir, args) => {
      calls.push(args);
      if (calls.length === 1) return { code: 1, stdout: '', stderr: 'npm error code ERESOLVE', timedOut: false };
      addDependency(dir);
      write(dir, 'node_modules/@scope/owned/index.js', 'new');
      write(dir, 'node_modules/.bin/owned', 'new');
      write(dir, 'package-lock.json', 'new lock');
      write(dir, 'local-data', 'npm scratch');
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    await runInstallCommand({ update: true, noAutoStart: true });
    expect(failureStep).not.toHaveBeenCalled();
    expect(installs).toBe(1);
    expect(calls).toEqual([strict, [...strict, '--legacy-peer-deps']]);
    expect(runtimeTaskCalls).toBe(1);
    expect(read()).toMatchObject({
      resolved: target, registered: { versions: [target] }, marketplace: { packageVersion: target, pluginManifestVersion: target },
    });
    expect(runtime.readInstallMarker(newRoot)).toMatchObject({ version: target, bun: '1.3.9' });
    expect(runtime.readInstallMarker(marketplaceRoot)).toMatchObject({ version: target, bun: '1.3.9' });
    expect(existsSync(join(newRoot, '.orphaned_at'))).toBe(false);
    expect(readFileSync(join(marketplaceRoot, 'node_modules', 'unrelated'), 'utf8')).toBe('keep');
    for (const file of ['@scope/other/index.js', '.bin/other']) {
      expect(readFileSync(join(marketplaceRoot, 'node_modules', file), 'utf8')).toBe('keep');
    }
    for (const file of ['@scope/owned/index.js', '.bin/owned']) {
      expect(readFileSync(join(marketplaceRoot, 'node_modules', file), 'utf8')).toBe('new');
    }
    expect(readFileSync(join(marketplaceRoot, 'package-lock.json'), 'utf8')).toBe('new lock');
    expect(readFileSync(join(marketplaceRoot, 'local-data'), 'utf8')).toBe('keep');
  });
  for (const exists of [true, false]) it('restores a ' + (exists ? 'present' : 'missing') + ' marketplace registration on plugin denial', async () => {
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    if (!exists) rmSync(installPaths.knownMarketplacesPath());
    const before = read();
    const registration = readFileSync(installedPluginsFile);
    const known = exists && readFileSync(installPaths.knownMarketplacesPath());
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (basename(String(to)) === 'installed_plugins.json') throw new Error('EACCES: registration denied');
      return rename(from, to);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('registration denied');
      expect(failureStep.mock.calls).toEqual([['plugin-registration']]);
      expect(read()).toEqual(before);
      expect(readFileSync(installedPluginsFile)).toEqual(registration);
      if (known) expect(readFileSync(installPaths.knownMarketplacesPath())).toEqual(known);
      else expect(existsSync(installPaths.knownMarketplacesPath())).toBe(false);
      expect(readFileSync(join(marketplaceRoot, 'node_modules/shell-quote/index.js'), 'utf8')).toBe('prior implementation');
    } finally {
      blocked.mockRestore();
    }
  });
  it('keeps the prepared cache hidden if registration and cache rollback are both denied', async () => {
    const fs = await import('node:fs');
    const rename = fs.renameSync;
    const destination = realpathSync(newRoot);
    rmSync(newRoot, { recursive: true });
    const before = read();
    const blocked = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (basename(String(to)) === 'installed_plugins.json' || from === destination) throw new Error('EPERM');
      return rename(from, to);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('Recovery files remain');
      expect(failureStep.mock.calls).toEqual([['undo']]);
      expect(read()).toEqual(before);
      expect(existsSync(join(newRoot, '.orphaned_at'))).toBe(true);
    } finally {
      blocked.mockRestore();
      retain(dirname(cacheStage));
      retain(dirname(marketStage));
    }
  });
  it('restores both registrations if the final cache marker cannot be cleared', async () => {
    const fs = await import('node:fs');
    const remove = fs.rmSync;
    const marker = join(realpathSync(newRoot), '.orphaned_at');
    const before = read();
    const registration = readFileSync(installedPluginsFile);
    const known = readFileSync(installPaths.knownMarketplacesPath());
    const blocked = spyOn(fs, 'rmSync').mockImplementation((path, options) => {
      if (path === marker) throw new Error('EPERM: marker');
      return remove(path, options);
    });
    try {
      await expect(runInstallCommand({ update: true })).rejects.toThrow('EPERM: marker');
      expect(read()).toEqual(before);
      expect(readFileSync(installedPluginsFile)).toEqual(registration);
      expect(readFileSync(installPaths.knownMarketplacesPath())).toEqual(known);
    } finally {
      blocked.mockRestore();
    }
  });
});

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

  for (const { name, codexSetup, codexEnabled, marketplaceRegistered, antigravityInstalled, agents, codexAvailable = true, expectedAgents, expectedCodexRefresh, expectedAntigravityRefresh } of [
    { name: 'refreshes existing Codex and Antigravity copies when setup is waiting for a selection',
      codexSetup: true, codexEnabled: true, antigravityInstalled: true, agents: null,
      expectedAgents: 'claude-code, codex-cli, antigravity', expectedCodexRefresh: 1, expectedAntigravityRefresh: 1 },
    { name: 'keeps the Claude Code fallback when neither host is set up',
      codexSetup: false, antigravityInstalled: false, agents: null,
      expectedAgents: 'claude-code', expectedCodexRefresh: 0, expectedAntigravityRefresh: 0 },
    { name: 'honors the recorded Claude Code selection when both copies are present',
      codexSetup: true, codexEnabled: true, antigravityInstalled: true, agents: ['claude-code'],
      expectedAgents: 'claude-code', expectedCodexRefresh: 0, expectedAntigravityRefresh: 0 },
    { name: 'skips a Codex integration the user disabled even with the marketplace still registered',
      codexSetup: true, codexEnabled: false, marketplaceRegistered: true, antigravityInstalled: false, agents: null,
      expectedAgents: 'claude-code', expectedCodexRefresh: 0, expectedAntigravityRefresh: 0 },
    { name: 'skips a Codex integration the user disabled with no marketplace registration',
      codexSetup: true, codexEnabled: false, antigravityInstalled: false, agents: null,
      expectedAgents: 'claude-code', expectedCodexRefresh: 0, expectedAntigravityRefresh: 0 },
    { name: 'still refreshes Antigravity when a configured Codex copy has no codex CLI on PATH',
      codexSetup: true, codexEnabled: true, antigravityInstalled: true, agents: null, codexAvailable: false,
      expectedAgents: 'claude-code, antigravity', expectedCodexRefresh: 0, expectedAntigravityRefresh: 1 },
  ]) {
    it(name, async () => {
      allowInstall = true;
      const marketplaceManifest = join(installPaths.marketplaceDirectory(), 'plugin', '.claude-plugin');
      mkdirSync(marketplaceManifest, { recursive: true });
      writeFileSync(join(marketplaceManifest, 'plugin.json'), JSON.stringify({ version: '0.0.0-old' }));
      const state = JSON.stringify({ ...INITIAL_SETUP_STATE, install: {
        status: agents ? 'ready' : 'waiting',
        catalog: { agents: [], skills: [], defaults, reinstall: true },
        selection: agents ? { ...defaults, agents } : null,
        error: null,
      } });
      writeFileSync(statePath, state);
      if (codexSetup) {
        mkdirSync(codexHome, { recursive: true });
        const configLines = [
          ...(marketplaceRegistered ? ['[marketplaces.claude-mem-local]', 'source_type = "local"', 'source = "/claude-mem/marketplace"', ''] : []),
          '[plugins."claude-mem@claude-mem-local"]',
          ...(codexEnabled !== undefined ? [`enabled = ${codexEnabled}`] : []),
        ];
        writeFileSync(codexConfigPath, `${configLines.join('\n')}\n`);
      }
      codexCommandAvailable = codexAvailable;
      if (antigravityInstalled) {
        mkdirSync(join(antigravityManifestPath, '..'), { recursive: true });
        writeFileSync(antigravityManifestPath, JSON.stringify({ name: 'claude-mem', description: 'Project memory, search and session capture for Antigravity.', version: '17.19.0' }));
      }

      try {
        await runInstallCommand({ update: true });
        const summary = stripVTControlCharacters(lines.join('\n'));
        expect(summary.split('\n').find(line => line.startsWith('  Agents:'))).toBe(`  Agents:      ${expectedAgents}`);
        expect(codexInstallCalls).toBe(expectedCodexRefresh);
        expect(antigravityInstallCalls).toBe(expectedAntigravityRefresh);
        expect(readFileSync(statePath, 'utf8')).toBe(state);
      } finally {
        rmSync(codexHome, { recursive: true, force: true });
        rmSync(join(antigravityManifestPath, '..', '..'), { recursive: true, force: true });
        rmSync(statePath, { force: true });
      }
    });
  }
});

}
