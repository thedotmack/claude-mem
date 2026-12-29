import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import * as fileSystem from 'fs';
import { tmpdir } from 'os';
import { join, win32 as windowsPath } from 'path';

import {
  autoUpdateCheck,
  bunRuntimeCheck,
  databaseFileCheck,
  DATABASE_WAL_STEADY_STATE_BYTES,
  hookLauncherCheck,
  legacyAliasCheck,
  observerProviderCheck,
  observerSavedLast,
  packagesCheck,
  probeWorkerDependencies,
  resolveDoctorOpenAICompatKeys,
  resolveDoctorOpenRouterCheckState,
  treeSitterCliCheck,
  workerDependencyChecks,
  workerDoctorHealthChecks,
  type AutoUpdateDoctorSources,
} from '../../src/npx-cli/commands/doctor.js';
import * as launcher from '../../src/launcher/install-launcher.js';
import { LAUNCHER_PROTOCOL } from '../../src/launcher/launcher-protocol.js';
import { DEPENDENCY_STATUS_LABELS } from '../../src/shared/dependency-health.js';
import {
  AUTO_UPDATE_SUPERVISOR_NEVER_STARTED_STAGE,
  describeAutoUpdateDecision,
  readAutoUpdateSwitches,
  type AutoUpdateDecision,
  type AutoUpdateSettings,
  type AutoUpdateSwitchReaders,
  type ClaudeCodePluginState,
  type ClaudeMemMarketplaceDeclaration,
} from '../../src/services/auto-update/auto-update-check.js';
import type { ClaudeMemInstallShape } from '../../src/services/auto-update/auto-update-install-shape.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import * as hostDiagnosis from '../../src/shared/openai-compat-host-diagnosis.js';
import {
  HOST_MODEL_STATUS_WORDS,
  type HostModelDiagnostic,
  type HostModelStatus,
} from '../../src/shared/openai-compat-host-diagnosis.js';
import {
  AUTO_UPDATE_FORWARD_FIX_COMMAND,
  defaultAutoUpdateState,
  type AutoUpdateAttemptOutcome,
  type AutoUpdateDecisionRecord,
  type AutoUpdateState,
} from '../../src/services/auto-update/auto-update-state.js';

// block (#3362). These rows are optional: a missing, malformed or unreachable
// payload must never produce a row or change the worker's own status.

const WORKER_URL = 'http://127.0.0.1:37777';

let fetchSpy: ReturnType<typeof spyOn> | null = null;
let requestedUrls: string[] = [];

function workerReportingDependencies(dependencies: unknown, status = 200): void {
  fetchSpy?.mockImplementation(async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    return new Response(JSON.stringify({ health: { dependencies } }), { status });
  });
}

describe.skipIf(process.platform === 'win32')('npx doctor tree-sitter CLI row', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'doctor-tree-sitter-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('checks the executable at the plugin root the worker runs from', async () => {
    const cliDir = join(root, 'node_modules', 'tree-sitter-cli');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(join(cliDir, 'tree-sitter'), "#!/usr/bin/env node\nprocess.stdout.write('tree-sitter 0.26.8\\n');\n");
    chmodSync(join(cliDir, 'tree-sitter'), 0o755);

    expect(await treeSitterCliCheck(root)).toMatchObject({ name: 'tree-sitter CLI', status: 'ok', required: false });
  });

  function writeCli(dir: string, script: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tree-sitter'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, 'tree-sitter'), 0o755);
  }

  it('warns with the repair hint when the executable is missing', async () => {
    const row = await treeSitterCliCheck(root, join(root, 'empty-path'));
    expect(row).toMatchObject({ status: 'warn', required: false });
    expect(row.detail).toContain('missing at');
    expect(row.detail).toContain('npx claude-mem repair');
    expect(row.detail).toContain('on PATH');
  });

  // #4858: musl has no tree-sitter release build, so the package-local one is
  // missing, but the parser falls back to a working tree-sitter on PATH.
  it('is ok when the package-local executable is missing but a working one is on PATH', async () => {
    const pathDir = join(root, 'path-bin');
    writeCli(pathDir, 'echo "tree-sitter 0.26.9"');

    const row = await treeSitterCliCheck(root, pathDir);
    expect(row).toMatchObject({ status: 'ok', detail: 'tree-sitter on PATH' });
  });

  it('is ok when the package-local executable cannot run but a working one is on PATH', async () => {
    writeCli(join(root, 'node_modules', 'tree-sitter-cli'), "echo 'Error loading shared library' >&2\nexit 127");
    const pathDir = join(root, 'path-bin');
    writeCli(pathDir, 'echo "tree-sitter 0.26.9"');

    const row = await treeSitterCliCheck(root, pathDir);
    expect(row).toMatchObject({ status: 'ok', detail: join(pathDir, 'tree-sitter') });
  });

  it('reports why the package-local executable cannot run when nothing on PATH works', async () => {
    writeCli(join(root, 'node_modules', 'tree-sitter-cli'), "echo 'Error loading shared library' >&2\nexit 127");

    const row = await treeSitterCliCheck(root, join(root, 'empty-path'));
    expect(row.status).toBe('warn');
    expect(row.detail).toContain('Error loading shared library');
  });
});

describe('npx doctor Bun runtime', () => {
  it('warns about rebuilding with an older Bun on macOS', () => {
    const result = bunRuntimeCheck('1.4.0', 'darwin');
    expect(result).toMatchObject({ status: 'warn', required: true });
    expect(result.detail).toContain('1.4.1');
    expect(result.detail).toContain('bun upgrade');
  });

  it('accepts a supported Bun on macOS and leaves the Linux minimum alone', () => {
    expect(bunRuntimeCheck('v1.4.1', 'darwin')).toMatchObject({ status: 'ok', detail: 'v1.4.1' });
    expect(bunRuntimeCheck('1.4.0', 'linux').status).toBe('ok');
    expect(bunRuntimeCheck(null, 'darwin').status).toBe('fail');
  });

  it('warns on Windows when the Bun is older than the one measured steady (#7121)', () => {
    const result = bunRuntimeCheck('1.3.14', 'win32');
    expect(result).toMatchObject({ status: 'warn', required: true });
    expect(result.detail).toContain('can keep growing on Bun older than 1.4.5');
    expect(result.detail).toContain('bun upgrade');
    expect(result.detail).toContain('npx claude-mem restart');
  });

  it('accepts Bun 1.4.5 on Windows and keeps the memory warning off other platforms', () => {
    expect(bunRuntimeCheck('v1.4.5', 'win32')).toMatchObject({ status: 'ok', detail: 'v1.4.5' });
    expect(bunRuntimeCheck('1.3.14', 'linux').status).toBe('ok');
    expect(bunRuntimeCheck(null, 'win32').status).toBe('fail');
  });
});

describe('npx doctor legacy shell alias', () => {
  it('is ok when no shell rc carries the alias', () => {
    expect(legacyAliasCheck([])).toMatchObject({ name: 'Legacy shell alias', status: 'ok', required: false });
  });

  it('warns, names the files, and points at the command that strips the alias', () => {
    const result = legacyAliasCheck([
      { filePath: '/home/u/.bashrc', spansMultipleLines: false },
      { filePath: '/home/u/.zshrc', spansMultipleLines: false },
    ]);
    expect(result.status).toBe('warn');
    expect(result.required).toBe(false);
    expect(result.detail).toContain('/home/u/.bashrc');
    expect(result.detail).toContain('/home/u/.zshrc');
    expect(result.detail).toContain('npx claude-mem install');
  });

  // install leaves a multiline definition alone (deleting its first line would
  // break the shell rc), so pointing at install would never fix it.
  it('tells the user to remove a multiline alias by hand, not to run install', () => {
    const result = legacyAliasCheck([{ filePath: '/home/u/.bashrc', spansMultipleLines: true }]);
    expect(result.status).toBe('warn');
    expect(result.detail).toContain('/home/u/.bashrc');
    expect(result.detail).toContain('by hand');
    expect(result.detail).not.toContain('npx claude-mem install');
  });

  it('gives each file its own fix when only one alias spans multiple lines', () => {
    const result = legacyAliasCheck([
      { filePath: '/home/u/.bashrc', spansMultipleLines: true },
      { filePath: '/home/u/.zshrc', spansMultipleLines: false },
    ]);
    expect(result.detail).toContain('run `npx claude-mem install` to remove it from /home/u/.zshrc');
    expect(result.detail).toContain('remove it by hand from /home/u/.bashrc');
  });
});

// `npx claude-mem doctor` runs with npx's own `node_modules/.bin` first on PATH, so the first `claude-mem` there is
// this CLI, not the hook launcher. Hooks run outside npx and find the launcher, so doctor must look past itself.
describe.skipIf(process.platform === 'win32')('npx doctor hook launcher', () => {
  let root: string;
  let npxBin: string;
  let runningCli: string;
  let launcherDir: string;

  function executable(path: string, output: string): void {
    writeFileSync(path, `#!/bin/sh\necho ${output}\n`);
    chmodSync(path, 0o755);
  }

  function host(pathValue: string, platform: NodeJS.Platform = 'linux') {
    return { homeDirectory: root, platform, environmentVariables: { PATH: pathValue } };
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'doctor-launcher-'));
    // npx runs packages from npm's cache, `<cache>/_npx/<hash>/node_modules`.
    const cliDir = join(root, '_npx', 'abc123', 'node_modules', 'claude-mem', 'dist', 'npx-cli');
    npxBin = join(root, '_npx', 'abc123', 'node_modules', '.bin');
    launcherDir = join(root, 'local-bin');
    mkdirSync(cliDir, { recursive: true });
    mkdirSync(npxBin, { recursive: true });
    mkdirSync(launcherDir, { recursive: true });
    runningCli = join(cliDir, 'index.js');
    executable(runningCli, '13.41.0');
    symlinkSync('../claude-mem/dist/npx-cli/index.js', join(npxBin, 'claude-mem'));
    executable(join(launcherDir, 'claude-mem'), String(LAUNCHER_PROTOCOL));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('checks the launcher behind its own npx bin, not itself', () => {
    const result = hookLauncherCheck(host(`${npxBin}:${launcherDir}:/usr/bin:/bin`), runningCli);
    expect(result.status).toBe('ok');
    expect(result.detail).toContain(join(launcherDir, 'claude-mem'));
  });

  // A launcher that answers runs on this macOS; only macOS 27 kills it, so doctor warns instead of failing (#5247).
  it('warns on macOS when a launcher answers --version but fails signature verification', () => {
    const launcher = join(launcherDir, 'claude-mem');
    const verify = (binaryPath: string) => {
      expect(binaryPath).toBe(launcher);
      return { status: 1, stderr: 'invalid signature\n' };
    };

    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, verify, '1.4.1');

    expect(result).toMatchObject({ status: 'warn', required: true });
    expect(result.detail).toContain('codesign --verify --strict');
    expect(result.detail).toContain('invalid signature');
    expect(result.detail).toContain('macOS 27 will kill it');
    // The installer keeps a launcher that answers the current protocol, so it has to be moved first.
    expect(result.detail).toContain('move it aside, then run `npx claude-mem install`');
    expect(result.detail).not.toContain('bun upgrade');
  });

  // Bun below 1.4.1 builds the same rejected signature, so moving the launcher aside first would only rebuild it broken.
  it('names bun upgrade before the rebuild when an old Bun built a launcher that fails verification', () => {
    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, () => ({ status: 1, stderr: 'invalid signature' }), 'v1.4.0');

    expect(result.status).toBe('warn');
    expect(result.detail).toContain('run `bun upgrade` first (Bun 1.4.0 builds a launcher macOS 27 rejects; 1.4.1 or newer does not), then move it aside');
  });

  it('rebuilds an older-protocol launcher that fails verification without moving it aside', () => {
    executable(join(launcherDir, 'claude-mem'), String(LAUNCHER_PROTOCOL - 1));
    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, () => ({ status: 1, stderr: 'invalid signature' }), '1.4.1');

    expect(result.status).toBe('warn');
    expect(result.detail).toContain('run `npx claude-mem install`');
    expect(result.detail).not.toContain('move it aside');
  });

  // `npx claude-mem install` rebuilds a killed launcher in place (#5253), so the hint never asks to move it.
  it('fails a macOS launcher killed before --version can answer and says the install rebuilds it', () => {
    const launcher = join(launcherDir, 'claude-mem');
    writeFileSync(launcher, '#!/bin/sh\nkill -KILL $$\n# usage: claude-mem hook <platform> <event>\n# continuing without memory\n');
    const verify = () => ({ status: 1, stderr: 'code object is not signed at all' });

    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, verify, '1.4.1');
    expect(result).toMatchObject({ status: 'fail', required: true });
    expect(result.detail).toContain('killed by SIGKILL');
    expect(result.detail).toContain('code object is not signed at all');
    expect(result.detail).toContain('run `npx claude-mem install`, which rebuilds it');
    expect(result.detail).not.toContain('move it aside');
    expect(result.detail).not.toContain('bun upgrade');

    const withOldBun = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, verify, '1.3.12');
    expect(withOldBun.status).toBe('fail');
    expect(withOldBun.detail).toContain('run `bun upgrade` first (Bun 1.3.12');
    expect(withOldBun.detail).toContain('then run `npx claude-mem install`, which rebuilds it');
  });

  // codesign missing or timed out proves nothing about the launcher, so it cannot fail a required check.
  it('warns, not fails, when codesign could not run on a working launcher', () => {
    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, () => ({ status: null, stderr: 'spawnSync codesign ENOENT' }), '1.4.1');

    expect(result).toMatchObject({ status: 'warn', required: true });
    expect(result.detail).toContain(`protocol ${LAUNCHER_PROTOCOL}`);
    expect(result.detail).toContain('could not check its code signature (spawnSync codesign ENOENT)');
  });

  it('keeps the protocol result for a signed launcher', () => {
    const result = hookLauncherCheck(host(launcherDir, 'darwin'), runningCli, () => ({
      status: 0,
      stderr: '',
    }));

    expect(result.status).toBe('ok');
    expect(result.detail).toContain(`protocol ${LAUNCHER_PROTOCOL}`);
  });

  it('compares the launcher with the installed plugin protocol, not a newer CLI', () => {
    executable(join(launcherDir, 'claude-mem'), '8');
    const result = hookLauncherCheck(
      host(launcherDir),
      runningCli,
      undefined,
      null,
      () => 'compiled',
      8,
    );
    expect(result.status).toBe('ok');
    expect(result.detail).toContain('protocol 8');
  });

  it('warns when the launcher is older than the installed plugin protocol', () => {
    executable(join(launcherDir, 'claude-mem'), '8');
    const result = hookLauncherCheck(
      host(launcherDir),
      runningCli,
      undefined,
      null,
      () => 'compiled',
      9,
    );
    expect(result.status).toBe('warn');
    expect(result.detail).toContain('speaks protocol 8, expected 9');
  });

  it('still fails when another claude-mem that is not the launcher comes first', () => {
    const otherDir = join(root, 'other');
    mkdirSync(otherDir);
    executable(join(otherDir, 'claude-mem'), '13.15.0');
    const result = hookLauncherCheck(host(`${otherDir}:${launcherDir}:/usr/bin:/bin`), runningCli);
    expect(result.status).toBe('fail');
    expect(result.detail).toContain(join(otherDir, 'claude-mem'));
  });

  it('still fails when a persistent install of this CLI comes before the launcher', () => {
    // A global `npm i -g claude-mem` is the CLI, not the launcher, and hooks reach it first. Only npx's copy is skipped.
    const globalRoot = join(root, 'npm-global');
    const globalCli = join(globalRoot, 'lib', 'node_modules', 'claude-mem', 'dist', 'npx-cli', 'index.js');
    const globalBin = join(globalRoot, 'bin');
    mkdirSync(join(globalCli, '..'), { recursive: true });
    mkdirSync(globalBin, { recursive: true });
    executable(globalCli, '13.41.0');
    symlinkSync(globalCli, join(globalBin, 'claude-mem'));
    const result = hookLauncherCheck(host(`${globalBin}:${launcherDir}:/usr/bin:/bin`), globalCli);
    expect(result.status).toBe('fail');
    expect(result.detail).toContain(join(globalBin, 'claude-mem'));
  });

    it('reports a missing launcher when the only claude-mem on PATH is itself', () => {
    const result = hookLauncherCheck(host(`${npxBin}:/usr/bin:/bin`), runningCli);
    expect(result.status).toBe('fail');
    expect(result.detail).toContain('not on PATH');
  });
});

describe('npx doctor Windows hook launcher', () => {
  const homeDirectory = String.raw`C:\Users\Fixture User`;
  const npmModules = windowsPath.join(homeDirectory, '.npm', '_npx', 'abc123', 'node_modules');
  const npxBin = windowsPath.join(npmModules, '.bin');
  const npxShim = windowsPath.join(npxBin, 'claude-mem.cmd');
  const runningCli = windowsPath.join(npmModules, 'claude-mem', 'dist', 'npx-cli', 'index.js');
  const launcherDir = windowsPath.join(homeDirectory, '.local', 'bin');
  const launcherPath = windowsPath.join(launcherDir, 'claude-mem.exe');

  afterEach(() => mock.restore());

  it.each([npxBin, `"${npxBin}"`])('finds the installed launcher after the npx entry %s', (pathEntry) => {
    spyOn(fileSystem, 'realpathSync').mockImplementation((path) => {
      if (path === runningCli) return runningCli;
      throw new Error('fixture file not found');
    });
    spyOn(fileSystem, 'readFileSync').mockImplementation((path) => {
      if (path === npxShim) return String.raw`"%_prog%" "%dp0%\..\claude-mem\dist\npx-cli\index.js" %*`;
      throw new Error('fixture file not found');
    });
    spyOn(fileSystem, 'existsSync').mockImplementation((path) => path === npxShim || path === launcherPath);
    const probe = spyOn(launcher, 'probeLauncherVersion').mockImplementation((path) => ({
      protocol: path === launcherPath ? LAUNCHER_PROTOCOL : null,
      failure: path === launcherPath ? null : 'not a hook launcher',
      failedToStart: false,
      signal: null,
    }));

    const result = hookLauncherCheck({
      homeDirectory,
      platform: 'win32',
      environmentVariables: { PATH: `${pathEntry};${launcherDir}` },
    }, runningCli);

    expect(result.status).toBe('ok');
    expect(result.detail).toContain(launcherPath);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(launcherPath);
  });

  it('passes when the hooks use the Node launcher instead of a blocked exe', () => {
    const probe = spyOn(launcher, 'probeLauncherVersion');
    const result = hookLauncherCheck(
      { homeDirectory, platform: 'win32', environmentVariables: { PATH: 'C:\\Windows' } },
      runningCli,
      undefined,
      null,
      () => 'node',
    );
    expect(result.status).toBe('ok');
    expect(result.detail).toContain('Node launcher');
    expect(probe).not.toHaveBeenCalled();
  });
});

// The Auto-update row, from fixtures: the state file as the worker and the
// supervisor write it, the install's shape as the notice's checks read it, and
// gates 1 and 2 run through the check's own readAutoUpdateSwitches with
// scripted readers, so the off reasons are the worker's. Nothing here reads
// the real ~/.claude or ~/.claude-mem.
describe('npx doctor Auto-update row', () => {
  const NOW = Date.UTC(2026, 10, 8, 12, 0, 0);
  const MINUTE_MS = 60_000;
  const INSTALLED = '15.12.0';
  const TARGET = '15.13.0';
  const CLAUDE_CONFIG = join('/fixture', '.claude');
  const CACHE_ROOT = join(CLAUDE_CONFIG, 'plugins', 'cache', 'thedotmack', 'claude-mem');
  const MARKETPLACE = join(CLAUDE_CONFIG, 'plugins', 'marketplaces', 'thedotmack');
  const KNOWN_MARKETPLACES = join(CLAUDE_CONFIG, 'plugins', 'known_marketplaces.json');
  const USER_SETTINGS = join(CLAUDE_CONFIG, 'settings.json');
  const STATE_PATH = '/fixture/.claude-mem/auto-update-state.json';
  const LIVE_SUPERVISOR_PID = 4242;
  const DEAD_SUPERVISOR_PID = 4343;
  const RECORDED_DEADLINE_MS = 90 * MINUTE_MS;
  /** A fixed rendering of an instant, minutes from NOW, so every expected line is exact. */
  const at = (epochMs: number): string => `[${(epochMs - NOW) / MINUTE_MS} min]`;
  const HALF_WRITTEN: ClaudeMemInstallShape = { kind: 'looks-half-written', what: `the folder Claude Code loads claude-mem from (${join(CACHE_ROOT, TARGET)}) has no node_modules` };

  const SHIPPED_SETTINGS: AutoUpdateSettings = {
    CLAUDE_MEM_AUTO_UPDATE: 'true',
    CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL: '',
    CLAUDE_MEM_WORKER_AUTOSTART: 'true',
    CLAUDE_MEM_WORKER_URL: '',
    CLAUDE_MEM_RUNTIME: 'worker',
  };

  /** known_marketplaces.json with claude-mem's entry as the installer writes it, with Claude Code's update off, as the worker leaves it once it has turned it off. */
  const INSTALLERS_ENTRY: ClaudeCodePluginState['knownMarketplaces'] = {
    kind: 'read',
    path: KNOWN_MARKETPLACES,
    document: { thedotmack: { source: { source: 'github', repo: 'thedotmack/claude-mem' }, installLocation: MARKETPLACE, lastUpdated: '2026-11-01T09:30:00.000Z', autoUpdate: false } },
  };

  interface ReaderOptions {
    settings?: Partial<AutoUpdateSettings>;
    env?: NodeJS.ProcessEnv;
    install?: { root: string; version: string | null; missingDependencies: string[] } | null;
    knownMarketplaces?: ClaudeCodePluginState['knownMarketplaces'];
    declarations?: ClaudeMemMarketplaceDeclaration[];
  }

  /** Gates 1 and 2's readers on a standard install at INSTALLED, with these settings, environment and files. */
  function switchReaders(options: ReaderOptions = {}): AutoUpdateSwitchReaders {
    return {
      env: options.env ?? {},
      readSettings: () => ({ ...SHIPPED_SETTINGS, ...options.settings }),
      readClaudeCodeSettingsEnv: () => ({ envBlocks: [], skipped: [], claudeMemMarketplaceDeclarations: options.declarations ?? [] }),
      readClaudeCodePluginState: () => ({
        userSettings: { kind: 'not-disabled' },
        registration: { kind: 'registered', versions: [INSTALLED] },
        knownMarketplaces: options.knownMarketplaces ?? INSTALLERS_ENTRY,
      }),
      resolvePluginRoot: () => (options.install !== undefined ? options.install : { root: join(CACHE_ROOT, INSTALLED), version: INSTALLED, missingDependencies: [] }),
      pluginCacheRootDirectory: () => CACHE_ROOT,
      marketplaceDirectory: () => MARKETPLACE,
    };
  }

  let shapeReads = 0;

  function sources(options: {
    /** The state file's fields; with `noStateFile`, there is none. */
    state?: Partial<AutoUpdateState>;
    noStateFile?: boolean;
    readers?: ReaderOptions;
    installShape?: ClaudeMemInstallShape;
    readStateFile?: AutoUpdateDoctorSources['readStateFile'];
    readSwitches?: AutoUpdateDoctorSources['readSwitches'];
    /** The version the install resolves to; INSTALLED unless an update moved it. */
    installedVersion?: string;
  } = {}): AutoUpdateDoctorSources {
    const readers = switchReaders(options.readers);
    shapeReads = 0;
    return {
      now: NOW,
      readSwitches: options.readSwitches ?? (() => readAutoUpdateSwitches(readers)),
      readClaudeCodeSettingsEnv: readers.readClaudeCodeSettingsEnv,
      readClaudeCodePluginState: readers.readClaudeCodePluginState,
      installedVersion: options.installedVersion ?? INSTALLED,
      statePath: STATE_PATH,
      readStateFile: options.readStateFile ?? (() => ({
        state: { ...defaultAutoUpdateState(), ...structuredClone(options.state ?? {}) },
        exists: options.noStateFile !== true,
        problem: null,
      })),
      readInstallShape: () => { shapeReads++; return options.installShape ?? { kind: 'looks-whole' }; },
      isProcessAlive: (pid) => pid === LIVE_SUPERVISOR_PID,
      formatTime: at,
    };
  }

  /** The decision the worker recorded at a tick 10 minutes ago, worded by the check's own describeAutoUpdateDecision. */
  const recorded = (decision: AutoUpdateDecision): AutoUpdateDecisionRecord => ({
    decision: decision.decision,
    reason: describeAutoUpdateDecision(decision),
    decidedAt: NOW - 10 * MINUTE_MS,
  });
  const UP_TO_DATE = recorded({ decision: 'up-to-date', installedVersion: INSTALLED, promotedVersion: INSTALLED });

  const checked = { lastNetworkCheckAt: NOW - 30 * MINUTE_MS, lastSeenPromotedVersion: INSTALLED, lastDecision: UP_TO_DATE };
  const outcome = (result: AutoUpdateAttemptOutcome['result'], extra: Partial<AutoUpdateAttemptOutcome> = {}): AutoUpdateAttemptOutcome => ({
    result,
    targetVersion: TARGET,
    previousVersion: INSTALLED,
    finishedAt: NOW - 20 * MINUTE_MS,
    ...(result === 'applied' ? {} : { failureStage: 'prove-install' }),
    message: 'what happened',
    ...extra,
  });
  const lines = (detail: string): string[] => detail.split('\n');
  const CLAUDE_CODE_OFF_UNCHANGED = `Claude Code's background update: off (set in ${KNOWN_MARKETPLACES}); claude-mem has not changed it`;
  const WORKED_OUT_HERE = '(worked out by doctor, because the worker has not recorded a decision yet; its environment can differ from this terminal\'s)';

  describe('the status is the worker\'s own last decision', () => {
    it('off by the worker\'s decision, while doctor\'s own environment would say on: the worker\'s, with when it decided', () => {
      const row = autoUpdateCheck(sources({ state: { ...checked, lastDecision: recorded({ decision: 'disabled', reason: 'DISABLE_AUTOUPDATER is set (Claude Code\'s switch for no background updates)' }) } }));
      expect(row).toMatchObject({ name: 'Auto-update', status: 'ok', required: false });
      expect(lines(row.detail)[0]).toBe('Off: DISABLE_AUTOUPDATER is set (Claude Code\'s switch for no background updates) (the worker\'s decision at [-10 min])');
    });

    it('on by the worker\'s decision, while doctor\'s own environment has Claude Code\'s switch set: still the worker\'s', () => {
      const row = autoUpdateCheck(sources({ state: checked, readers: { env: { DISABLE_AUTOUPDATER: '1' } } }));
      expect(lines(row.detail)[0]).toBe(`On: up to date: ${INSTALLED} is installed, and the promoted release is ${INSTALLED} (the worker's decision at [-10 min])`);
    });

    it('up to date: on, with the versions, the last check, the last update and Claude Code\'s update as Claude Code reads it, with what claude-mem did', () => {
      const row = autoUpdateCheck(sources({
        state: { ...checked, lastAttemptOutcome: outcome('applied', { targetVersion: INSTALLED, previousVersion: '15.11.0' }), claudeCodeBackgroundUpdateTurnedOffAt: NOW - 24 * 60 * MINUTE_MS },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `On: up to date: ${INSTALLED} is installed, and the promoted release is ${INSTALLED} (the worker's decision at [-10 min])`,
        `Installed: ${INSTALLED}`,
        `Promoted: ${INSTALLED}`,
        'Last check: [-30 min]',
        `Last update: 15.11.0 → ${INSTALLED}, applied, [-20 min]`,
        `Claude Code's background update: off (set in ${KNOWN_MARKETPLACES}); claude-mem turned it off at [-1440 min]`,
      ]);
    });

    it('a promoted version that waits, and Claude Code\'s update left on with the reason', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastSeenPromotedVersion: TARGET,
          lastDecision: recorded({ decision: 'deferred-busy', promotedVersion: TARGET, busySince: NOW - 60 * MINUTE_MS, observedBusyMs: 60 * MINUTE_MS }),
          claudeCodeBackgroundUpdateLeftOnReason: 'npx is not on the worker\'s PATH',
        },
        readers: { knownMarketplaces: { ...INSTALLERS_ENTRY, document: { thedotmack: { autoUpdate: true } } } as ClaudeCodePluginState['knownMarketplaces'] },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)[0]).toBe(`On: ${TARGET} waits until claude-mem has had nothing to do for 18 minutes, or has been busy for a full day (the worker's decision at [-10 min])`);
      expect(lines(row.detail)).toContain(`Claude Code's background update: on (set in ${KNOWN_MARKETPLACES}); claude-mem left it on: npx is not on the worker's PATH`);
    });
  });

  describe('after the worker\'s apply, once its attempt has ended: how it ended, never "installing"', () => {
    // The worker records apply before it launches the attempt (gate 9) and no other decision until its next
    // tick; the supervisor replaces the attempt in flight with its outcome, here at [-2 min].
    const afterApply: Partial<AutoUpdateState> = {
      lastNetworkCheckAt: NOW - 10 * MINUTE_MS,
      lastSeenPromotedVersion: TARGET,
      lastDecision: recorded({ decision: 'apply', targetVersion: TARGET, previousVersion: INSTALLED, applyReason: 'quiet' }),
      inFlightAttempt: null,
    };
    const ended = (result: AutoUpdateAttemptOutcome['result'], extra: Partial<AutoUpdateAttemptOutcome> = {}): AutoUpdateAttemptOutcome =>
      outcome(result, { finishedAt: NOW - 2 * MINUTE_MS, ...extra });

    it('applied: updated to the target, and when', () => {
      const row = autoUpdateCheck(sources({ state: { ...afterApply, lastAttemptOutcome: ended('applied') }, installedVersion: TARGET }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `On: updated to ${TARGET} at [-2 min]`,
        `Installed: ${TARGET}`,
        `Promoted: ${TARGET}`,
        'Last check: [-10 min]',
        `Last update: ${INSTALLED} → ${TARGET}, applied, [-2 min]`,
        CLAUDE_CODE_OFF_UNCHANGED,
      ]);
    });

    it('failed: the last update to the target did not complete, with its stage, and no warning (the installed version still works)', () => {
      const row = autoUpdateCheck(sources({ state: { ...afterApply, lastAttemptOutcome: ended('failed', { failureStage: 'installer-exit' }) } }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `On: the last update to ${TARGET} did not complete (failed at installer-exit, [-2 min])`,
        `Installed: ${INSTALLED}`,
        `Promoted: ${TARGET}`,
        'Last check: [-10 min]',
        `Last update: ${INSTALLED} → ${TARGET}, failed at installer-exit, [-2 min]`,
        CLAUDE_CODE_OFF_UNCHANGED,
      ]);
    });

    it('renders the Node.js runtime refusal like any other stage', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...afterApply,
          lastAttemptOutcome: ended('failed', { failureStage: 'installer-node-unsupported' }),
        },
      }));
      expect(lines(row.detail)).toContain(`Last update: ${INSTALLED} → ${TARGET}, failed at installer-node-unsupported, [-2 min]`);
    });

    it('restored: did not complete, with its stage, and no warning (the previous version was put back)', () => {
      const row = autoUpdateCheck(sources({ state: { ...afterApply, lastAttemptOutcome: ended('restored', { failureStage: 'prove-install' }) } }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `On: the last update to ${TARGET} did not complete (restored at prove-install, [-2 min])`,
        `Installed: ${INSTALLED}`,
        `Promoted: ${TARGET}`,
        'Last check: [-10 min]',
        `Last update: ${INSTALLED} → ${TARGET}, restored at prove-install, [-2 min]`,
        CLAUDE_CODE_OFF_UNCHANGED,
      ]);
    });

    it('restore_failed: did not complete, with its stage, under the warning, ending with the fix the outcome recorded', () => {
      const row = autoUpdateCheck(sources({
        state: { ...afterApply, lastAttemptOutcome: ended('restore_failed', { failureStage: 'installer-exit', fixCommand: `npx claude-mem@${INSTALLED} update`, fixCommandWhen: 'now' }) },
      }));
      expect(row.status).toBe('warn');
      expect(lines(row.detail)).toEqual([
        `claude-mem may not work: the automatic update to ${TARGET} failed`,
        `On: the last update to ${TARGET} did not complete (restore_failed at installer-exit, [-2 min])`,
        `Installed: ${INSTALLED}`,
        `Promoted: ${TARGET}`,
        'Last check: [-10 min]',
        `Last update: ${INSTALLED} → ${TARGET}, restore_failed at installer-exit, [-2 min]`,
        CLAUDE_CODE_OFF_UNCHANGED,
        `Fix: run \`npx claude-mem@${INSTALLED} update\`, then restart Claude Code.`,
      ]);
    });
  });

  describe('a launch the worker could not confirm, whose attempt it left in flight', () => {
    // The worker writes nothing after that launch error (auto-update-check.ts gate 9): the file keeps the apply
    // it saved before the launch, and the attempt as the launcher recorded it, no supervisor pid yet.
    it('the apply the worker recorded before the launch, and the attempt in progress, with no warning', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastSeenPromotedVersion: TARGET,
          lastDecision: recorded({ decision: 'apply', targetVersion: TARGET, previousVersion: INSTALLED, applyReason: 'quiet' }),
          inFlightAttempt: { targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - 10 * MINUTE_MS, supervisorPid: null, supervisorDeadlineMs: RECORDED_DEADLINE_MS },
        },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)[0]).toBe(`On: installing ${TARGET} (from ${INSTALLED}) (the worker's decision at [-10 min])`);
      expect(lines(row.detail)).toContain(`In progress: ${INSTALLED} → ${TARGET}, started [-10 min]`);
    });
  });

  describe('worked out by doctor while the worker has recorded no decision, saying so', () => {
    it('no state file: no check has run here yet, and an older install needs one update by hand', () => {
      const row = autoUpdateCheck(sources({ noStateFile: true }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `On ${WORKED_OUT_HERE}`,
        `Installed: ${INSTALLED}`,
        'No auto-update check has run on this machine yet. An install from before the first release with auto-update needs one `npx claude-mem update` by hand.',
        CLAUDE_CODE_OFF_UNCHANGED,
      ]);
    });

    it('off by a setting: the reason the worker\'s own gate gives', () => {
      const row = autoUpdateCheck(sources({ readers: { settings: { CLAUDE_MEM_AUTO_UPDATE: 'false' } } }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([
        `Off: CLAUDE_MEM_AUTO_UPDATE=false ${WORKED_OUT_HERE}`,
        `Installed: ${INSTALLED}`,
        'Promoted: not seen yet',
        'Last check: never',
        'Last update: none yet',
        CLAUDE_CODE_OFF_UNCHANGED,
      ]);
    });

    it('off by Claude Code\'s switch in the environment doctor runs in', () => {
      expect(lines(autoUpdateCheck(sources({ readers: { env: { DISABLE_AUTOUPDATER: '1' } } })).detail)[0])
        .toBe(`Off: DISABLE_AUTOUPDATER is set (Claude Code's switch for no background updates) ${WORKED_OUT_HERE}`);
    });

    it('off because no install was found', () => {
      expect(lines(autoUpdateCheck(sources({ readers: { install: null } })).detail)[0]).toBe(`Off: no claude-mem install was found ${WORKED_OUT_HERE}`);
    });

    it('off because the install is not a standard one (a source checkout or an override)', () => {
      const checkout = join('/fixture', 'claude-mem-checkout', 'plugin');
      expect(lines(autoUpdateCheck(sources({ readers: { install: { root: checkout, version: TARGET, missingDependencies: [] } } })).detail)[0])
        .toBe(`Off: ${checkout} is not in Claude Code's plugin cache or marketplace folder (a source checkout or an override), so it is left alone ${WORKED_OUT_HERE}`);
    });

    it('off because the installed version cannot be compared', () => {
      const root = join(MARKETPLACE, 'plugin');
      expect(lines(autoUpdateCheck(sources({ readers: { install: { root, version: 'dev', missingDependencies: [] } } })).detail)[0])
        .toBe(`Off: the version installed at ${root} (dev) is not one claude-mem can compare ${WORKED_OUT_HERE}`);
      expect(lines(autoUpdateCheck(sources({ readers: { install: { root, version: null, missingDependencies: [] } } })).detail)[0])
        .toBe(`Off: the version installed at ${root} (none recorded) is not one claude-mem can compare ${WORKED_OUT_HERE}`);
    });

    it('a settings file the check cannot read: off until it is fixed, as the worker\'s tick stops there too, and no warning', () => {
      const row = autoUpdateCheck(sources({
        readSwitches: () => { throw new Error('/fixture/.claude-mem/settings.json exists but cannot be read as settings: JSON Parse error'); },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)[0]).toBe('Off until this is fixed: /fixture/.claude-mem/settings.json exists but cannot be read as settings: JSON Parse error');
    });
  });

  describe('warnings only when the person needs to act', () => {

    it('offers an optional manual retry for a promoted update whose supervisor never started', () => {
      const command = `npx claude-mem@${TARGET} update`;
      const state: Partial<AutoUpdateState> = {
        ...checked,
        lastSeenPromotedVersion: TARGET,
        lastDecision: recorded({ decision: 'apply', targetVersion: TARGET, previousVersion: INSTALLED, applyReason: 'quiet' }),
        lastAttemptOutcome: outcome('failed', { failureStage: AUTO_UPDATE_SUPERVISOR_NEVER_STARTED_STAGE, fixCommand: command, fixCommandWhen: 'now' }),
      };
      const row = autoUpdateCheck(sources({ state }));
      expect(row).toMatchObject({ status: 'ok', required: false });
      expect(lines(row.detail)).toContain(`To retry the update manually, run \`${command}\`.`);

      const olderOutcome = outcome('failed', { failureStage: AUTO_UPDATE_SUPERVISOR_NEVER_STARTED_STAGE });
      const olderRow = autoUpdateCheck(sources({ state: { ...state, lastAttemptOutcome: olderOutcome } }));
      expect(lines(olderRow.detail)).toContain(`To retry the update manually, run \`${command}\`.`);

      // The failed attempt stays in the history, but its command is no longer current.
      const laterAttempt = { targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - MINUTE_MS, supervisorPid: null };
      for (const options of [
        { state, installedVersion: TARGET },
        { state: { ...state, lastSeenPromotedVersion: '15.14.0' } },
        { state: { ...state, inFlightAttempt: laterAttempt } },
      ]) {
        expect(autoUpdateCheck(sources(options)).detail).not.toContain(command);
      }
    });

    it('restore_failed not resolved: a warning, and the fix the outcome recorded, never one rebuilt from the previous version', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastSeenPromotedVersion: TARGET,
          // A recorded fix that differs from what `npx claude-mem@<previousVersion> update` would build, so building it again is caught.
          lastAttemptOutcome: outcome('restore_failed', { failureStage: 'installer-exit', message: 'Run: npx claude-mem@9.9.9 update', fixCommand: `npx claude-mem@${TARGET} update`, fixCommandWhen: 'now' }),
        },
      }));
      expect(row.status).toBe('warn');
      expect(lines(row.detail)).toEqual([
        `claude-mem may not work: the automatic update to ${TARGET} failed`,
        `On: up to date: ${INSTALLED} is installed, and the promoted release is ${INSTALLED} (the worker's decision at [-10 min])`,
        `Installed: ${INSTALLED}`,
        `Promoted: ${TARGET}`,
        'Last check: [-30 min]',
        `Last update: ${INSTALLED} → ${TARGET}, restore_failed at installer-exit, [-20 min]`,
        CLAUDE_CODE_OFF_UNCHANGED,
        `Fix: run \`npx claude-mem@${TARGET} update\`, then restart Claude Code.`,
      ]);
    });

    it('restore_failed resolved by a ready worker: no warning and no fix line, with the worker\'s version and when', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastAttemptOutcome: outcome('restore_failed', { fixCommand: `npx claude-mem@${TARGET} update`, resolvedAt: NOW - 5 * MINUTE_MS, resolvedWithWorkerVersion: INSTALLED }),
        },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toContain(`Last update: ${INSTALLED} → ${TARGET}, restore_failed at prove-install, [-20 min]; fixed: a worker on ${INSTALLED} finished starting at [-5 min]`);
      expect(row.detail).not.toContain('Fix:');
      expect(row.detail).not.toContain('may not work');
    });


    it('the last check failed while the updater is on: a warning with its message', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastDecision: recorded({ decision: 'check-failed', stage: 'fetch-promoted-release', message: 'HTTP 503' }),
          lastCheckError: { at: NOW - 30 * MINUTE_MS, message: 'https://raw.githubusercontent.com/thedotmack/claude-mem/main/releases/promoted-release.json: HTTP 503' },
        },
      }));
      expect(row.status).toBe('warn');
      expect(lines(row.detail).slice(0, 2)).toEqual([
        'The last update check failed: https://raw.githubusercontent.com/thedotmack/claude-mem/main/releases/promoted-release.json: HTTP 503',
        'On: the last check could not read the promoted release file (the worker\'s decision at [-10 min])',
      ]);
    });

    it('an old check error while the updater is off: no warning', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastDecision: recorded({ decision: 'disabled', reason: 'CLAUDE_MEM_AUTO_UPDATE=false' }),
          lastCheckError: { at: NOW - 3 * 24 * 60 * MINUTE_MS, message: 'HTTP 503' },
        },
      }));
      expect(row.status).toBe('ok');
      expect(row.detail).not.toContain('The last update check failed');
    });

    it('an update cut off whose supervisor is gone, on an install that looks half-written: the warning, what looks half-written, and the target\'s own installer', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          inFlightAttempt: { targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - 3 * MINUTE_MS, supervisorPid: DEAD_SUPERVISOR_PID, supervisorDeadlineMs: RECORDED_DEADLINE_MS },
        },
        installShape: HALF_WRITTEN,
      }));
      expect(row.status).toBe('warn');
      expect(lines(row.detail)[0]).toBe(`claude-mem may not work: the automatic update to ${TARGET} did not finish (${HALF_WRITTEN.what})`);
      expect(lines(row.detail)).toContain(`Interrupted: ${INSTALLED} → ${TARGET}, started [-3 min]; the worker records how it ended at its next check`);
      expect(lines(row.detail).at(-1)).toBe(`Fix: run \`npx claude-mem@${TARGET} update\`, then restart Claude Code.`);
    });

    it('the same, on an install that looks whole: no warning, only the attempt as information', () => {
      const row = autoUpdateCheck(sources({
        state: { ...checked, inFlightAttempt: { targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - 3 * MINUTE_MS, supervisorPid: DEAD_SUPERVISOR_PID, supervisorDeadlineMs: RECORDED_DEADLINE_MS } },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toContain(`Interrupted: ${INSTALLED} → ${TARGET}, started [-3 min]; the worker records how it ended at its next check`);
      expect(row.detail).not.toContain('Fix:');
    });

    it('interrupted, then fixed: the attempt with the worker that has since finished starting, and no warning', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          inFlightAttempt: {
            targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - 120 * MINUTE_MS, supervisorPid: DEAD_SUPERVISOR_PID, supervisorDeadlineMs: RECORDED_DEADLINE_MS,
            resolvedAt: NOW - 2 * MINUTE_MS, resolvedWithWorkerVersion: TARGET,
          },
        },
        installShape: HALF_WRITTEN,
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toContain(`Interrupted: ${INSTALLED} → ${TARGET}, started [-120 min]; fixed: a worker on ${TARGET} finished starting at [-2 min]`);
      expect(shapeReads).toBe(0);
    });

    it('never started: the attempt, for the worker to record, and no warning on an install that looks whole', () => {
      const row = autoUpdateCheck(sources({
        state: { ...checked, inFlightAttempt: { targetVersion: TARGET, previousVersion: INSTALLED, startedAt: NOW - 120 * MINUTE_MS, supervisorPid: null, supervisorDeadlineMs: RECORDED_DEADLINE_MS } },
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toContain(`Never started: ${INSTALLED} → ${TARGET}, started [-120 min]; the worker records it at its next check`);
    });

    it('an update running now: in progress, and no warning or fix while its supervisor works, the install not even read', () => {
      const row = autoUpdateCheck(sources({
        state: {
          ...checked,
          lastDecision: recorded({ decision: 'apply', targetVersion: '15.14.0', previousVersion: INSTALLED, applyReason: 'quiet' }),
          lastAttemptOutcome: outcome('restore_failed', { fixCommand: `npx claude-mem@${INSTALLED} update` }),
          inFlightAttempt: { targetVersion: '15.14.0', previousVersion: INSTALLED, startedAt: NOW - 3 * MINUTE_MS, supervisorPid: LIVE_SUPERVISOR_PID, supervisorDeadlineMs: RECORDED_DEADLINE_MS },
        },
        installShape: HALF_WRITTEN,
      }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)[0]).toBe(`On: installing 15.14.0 (from ${INSTALLED}) (the worker's decision at [-10 min])`);
      expect(lines(row.detail)).toContain(`In progress: ${INSTALLED} → 15.14.0, started [-3 min]`);
      expect(row.detail).not.toContain('Fix:');
      expect(shapeReads).toBe(0);
    });

    it('no promoted version seen yet', () => {
      const row = autoUpdateCheck(sources({ state: { lastDecision: recorded({ decision: 'check-failed', stage: 'fetch-promoted-release', message: 'offline' }) } }));
      expect(lines(row.detail)).toContain('Promoted: not seen yet');
      expect(lines(row.detail)).toContain('Last check: never');
    });

    it('a state file with a problem: said as information, the rest read as the defaults', () => {
      const row = autoUpdateCheck(sources({ readStateFile: () => ({ state: defaultAutoUpdateState(), exists: true, problem: { kind: 'invalid-fields', invalidFields: ['lastAttemptOutcome'] } }) }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)[1]).toBe(`${STATE_PATH} has invalid fields (lastAttemptOutcome), so they read as the defaults until the next save replaces them`);
    });

    it('a state file that cannot be read: said as information, and the facts it holds left out', () => {
      const row = autoUpdateCheck(sources({ readStateFile: () => { throw new Error('EACCES: permission denied'); } }));
      expect(row.status).toBe('ok');
      expect(lines(row.detail)).toEqual([`On ${WORKED_OUT_HERE}`, `Cannot read ${STATE_PATH}: EACCES: permission denied`, `Installed: ${INSTALLED}`, `Claude Code's background update: off (set in ${KNOWN_MARKETPLACES})`]);
    });
  });

  describe('Claude Code\'s background update, as Claude Code reads it now', () => {
    const claudeCodeLine = (readers: ReaderOptions, state: Partial<AutoUpdateState> = checked) =>
      lines(autoUpdateCheck(sources({ state, readers })).detail).find((line) => line.startsWith('Claude Code\'s background update'));

    it('an extraKnownMarketplaces declaration outranks known_marketplaces.json, here an entry with it off', () => {
      expect(claudeCodeLine({ declarations: [{ path: USER_SETTINGS, autoUpdate: true }] }))
        .toBe(`Claude Code's background update: on (set in extraKnownMarketplaces in ${USER_SETTINGS}); claude-mem has not changed it`);
    });

    it('an entry with no autoUpdate: off by Claude Code\'s default', () => {
      expect(claudeCodeLine({ knownMarketplaces: { kind: 'read', path: KNOWN_MARKETPLACES, document: { thedotmack: { installLocation: MARKETPLACE } } } }))
        .toBe('Claude Code\'s background update: off (nothing sets it, and Claude Code\'s default for a marketplace it does not ship is off); claude-mem has not changed it');
    });

    it('no entry: the marketplace is not registered there', () => {
      expect(claudeCodeLine({ knownMarketplaces: { kind: 'read', path: KNOWN_MARKETPLACES, document: null } }))
        .toBe(`Claude Code's background update: off (the thedotmack marketplace is not registered in ${KNOWN_MARKETPLACES}); claude-mem has not changed it`);
    });

    it('a known_marketplaces.json that cannot be read: said so', () => {
      expect(claudeCodeLine({ knownMarketplaces: { kind: 'unreadable', path: KNOWN_MARKETPLACES, problem: `${KNOWN_MARKETPLACES} is not valid JSON` } }))
        .toBe(`Claude Code's background update: cannot be read (${KNOWN_MARKETPLACES} is not valid JSON); claude-mem has not changed it`);
    });
  });
});

describe('npx doctor observerSavedLast', () => {
  it('trusts the login only while the newest observer result is a saved note', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'doctor-observer-saved-'));
    try {
      expect(observerSavedLast(dataDir)).toBe(false);
      const record = (state: object) => writeFileSync(join(dataDir, 'observer-health.json'), JSON.stringify(state));
      record({ lastSuccessAt: 200, lastErrorAt: 100 });
      expect(observerSavedLast(dataDir)).toBe(true);
      record({ lastSuccessAt: 200, lastErrorAt: 300 });
      expect(observerSavedLast(dataDir)).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('npx doctor observerProviderCheck (#5359)', () => {
  type Input = Parameters<typeof observerProviderCheck>[0];
  const cases: Array<{
    name: string; input: Partial<Input> & Pick<Input, 'provider'>; status: 'ok' | 'warn';
    fragments?: string[]; detail?: string;
  }> = [
    {
      name: 'passes when configured for claude and Claude CLI is detected',
      input: { provider: 'claude', claudeDetected: true, detectedClaudeVersion: '2.1.316' }, status: 'ok',
      fragments: ['claude (Claude Code v2.1.316)'],
    },
    {
      name: 'warns when Claude CLI is detected but the observer has no login',
      input: { provider: 'claude', claudeDetected: true, claudeSignedOut: { kind: 'signed-out', loginCommand: 'claude auth login', usesGateway: false }, detectedClaudeVersion: '2.1.316' }, status: 'warn',
      fragments: ["can't sign in to Claude, so no notes are saved", 'claude auth login', 'ANTHROPIC_API_KEY=<your key>', 'npx claude-mem restart'],
    },
    {
      name: 'warns when configured for claude and Claude CLI is missing but Codex CLI is detected on PATH',
      input: { provider: 'claude', codexDetected: true, codexOnPath: true }, status: 'warn',
      fragments: ['Claude CLI not found on PATH or at CLAUDE_CODE_PATH',
        'Codex CLI is available — set CLAUDE_MEM_PROVIDER to codex in ~/.claude-mem/settings.json'],
    },
    {
      name: 'warns with CLAUDE_MEM_CODEX_PATH when Codex is detected at an off-PATH bundle location',
      input: { provider: 'claude', codexDetected: true, codexOnPath: false, codexPath: '/Applications/Codex.app/Contents/Resources/codex' }, status: 'warn',
      fragments: ['set CLAUDE_MEM_PROVIDER to codex and CLAUDE_MEM_CODEX_PATH to "/Applications/Codex.app/Contents/Resources/codex"'],
    },
    {
      name: 'warns when configured for claude and neither Claude nor Codex is detected',
      input: { provider: 'claude' }, status: 'warn',
      fragments: ['Claude CLI not found on PATH or at CLAUDE_CODE_PATH'],
    },
    {
      name: 'passes when configured for codex and Codex CLI is on PATH',
      input: { provider: 'codex', codexDetected: true, codexOnPath: true }, status: 'ok',
      fragments: ['codex (Codex CLI available)'],
    },
    {
      name: 'warns when configured for codex without path override and codex is only in app bundle',
      input: { provider: 'codex', codexDetected: true, codexOnPath: false, codexPath: '/Applications/Codex.app/Contents/Resources/codex' }, status: 'warn',
      fragments: ['codex is not on PATH. Found at /Applications/Codex.app/Contents/Resources/codex',
        'set CLAUDE_MEM_CODEX_PATH to "/Applications/Codex.app/Contents/Resources/codex"'],
    },
    {
      name: 'handles explicit CLAUDE_MEM_CODEX_PATH configured: ok',
      input: { provider: 'codex', codexDetected: true, codexPath: '/opt/custom/codex', configuredCodexPath: '/opt/custom/codex' }, status: 'ok',
      detail: 'codex (/opt/custom/codex)',
    },
    {
      name: 'handles explicit CLAUDE_MEM_CODEX_PATH configured: missing',
      input: { provider: 'codex', configuredCodexPath: '/nonexistent/codex' }, status: 'warn',
      fragments: ['CLAUDE_MEM_CODEX_PATH "/nonexistent/codex" is missing or not executable'],
    },
    {
      name: 'handles explicit CLAUDE_MEM_CODEX_PATH configured: tilde',
      input: { provider: 'codex', configuredCodexPath: '~/bin/codex' }, status: 'warn',
      fragments: ['starts with ~, which the worker does not expand'],
    },
    {
      name: 'warns when configured for codex and Codex CLI is missing completely',
      input: { provider: 'codex' }, status: 'warn',
      fragments: ['codex configured, but Codex CLI not found on PATH or at CLAUDE_MEM_CODEX_PATH'],
    },
    {
      name: 'validates openrouter provider with and without API key: withKey',
      input: { provider: 'openrouter', hasOpenRouterKey: true }, status: 'ok',
      fragments: ['API key configured', 'endpoint: openrouter.ai'],
    },
    {
      name: 'validates openrouter provider with cmem endpoint class',
      input: { provider: 'openrouter', hasOpenRouterKey: true, openrouterEndpointClass: 'cmem' }, status: 'ok',
      fragments: ['API key configured', 'endpoint: cmem.ai'],
    },
    {
      name: 'validates openrouter provider with custom endpoint class',
      input: { provider: 'openrouter', hasOpenRouterKey: true, openrouterEndpointClass: 'custom' }, status: 'ok',
      fragments: ['API key configured', 'endpoint: custom'],
    },
    {
      name: 'warns when openrouter key is withheld by cmem.ai key lock',
      input: { provider: 'openrouter', hasOpenRouterKey: false, openrouterKeyWithheld: true, openrouterEndpointClass: 'custom' }, status: 'warn',
      fragments: ['endpoint: custom', 'cmem.ai key lock', 'withheld'],
    },
    {
      name: 'validates openrouter provider with and without API key: withoutKey',
      input: { provider: 'openrouter', hasOpenRouterKey: false }, status: 'warn',
      fragments: ['no API key configured', 'endpoint: openrouter.ai'],
    },
    {
      name: 'validates gemini provider with and without API key: withKey',
      input: { provider: 'gemini', hasGeminiKey: true }, status: 'ok',
      fragments: ['API key configured'],
    },
    {
      name: 'validates gemini provider with and without API key: withoutKey',
      input: { provider: 'gemini', hasGeminiKey: false }, status: 'warn',
      fragments: ['no API key configured'],
    },
    {
      name: 'validates openai-compatible provider configurations (#5359): noEndpoint',
      input: { provider: 'openai-compatible', openaiCompat: { hasEndpoint: false, hasModel: false, hasKey: false, requiresKey: false } }, status: 'warn',
      fragments: ['no endpoint URL or preset is set'],
    },
    {
      name: 'validates openai-compatible provider configurations (#5359): noModel',
      input: { provider: 'openai-compatible',
        openaiCompat: { hasEndpoint: true, hasModel: false, hasKey: false, requiresKey: false, endpointUrl: 'https://integrate.api.nvidia.com/v1' } }, status: 'warn',
      fragments: ['no model is configured'],
    },
    {
      name: 'validates openai-compatible provider configurations: a disabled default stays selected',
      input: { provider: 'openai-compatible',
        openaiCompat: { hasEndpoint: true, hasModel: false, hasKey: true, requiresKey: true, defaultDisabled: true, endpointUrl: 'https://custom.example.com/v1' } }, status: 'warn',
      fragments: ['CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL=none', 'provider stays selected'],
    },
    {
      name: 'none-with-usable-host-model-reports-the-served-id',
      input: { provider: 'openai-compatible',
        openaiCompat: { hasEndpoint: true, hasModel: false, hasKey: true, requiresKey: true, defaultDisabled: true, hostServedModel: 'endpoint-main', endpointUrl: 'https://custom.example.com/v1' } }, status: 'ok',
      fragments: ['endpoint-main', 'host model'],
    },
    {
      name: 'none-with-missing-key-names-the-key-remedy',
      input: { provider: 'openai-compatible',
        openaiCompat: { hasEndpoint: true, hasModel: false, hasKey: false, requiresKey: true, defaultDisabled: true, hostServedModel: 'endpoint-main', endpointUrl: 'https://custom.example.com/v1' } }, status: 'warn',
      fragments: ['CLAUDE_MEM_OPENAI_COMPAT_API_KEY', 'OPENAI_COMPAT_API_KEY'],
    },
    {
      name: 'validates openai-compatible provider configurations (#5359): missingKey',
      input: { provider: 'openai-compatible',
        openaiCompat:
         { hasEndpoint: true,
           hasModel: true,
           hasKey: false,
           requiresKey: true,
           endpointUrl: 'https://integrate.api.nvidia.com/v1',
           model: 'nvidia/nemotron-3.5' } }, status: 'warn',
      fragments: ['required API key is missing'],
    },
    {
      name: 'warns when openai-compatible cm_pro_ key is withheld by key lock',
      input: { provider: 'openai-compatible',
        openaiCompat:
         { hasEndpoint: true,
           hasModel: true,
           hasKey: false,
           keyWithheld: true,
           requiresKey: true,
           endpointUrl: 'https://api.openai.com/v1',
           model: 'gpt-4o-mini' } }, status: 'warn',
      fragments: ['cm_pro_', 'cannot be sent to a third-party openai-compatible endpoint'],
    },
    {
      name: 'validates openai-compatible provider configurations (#5359): validRemote',
      input: { provider: 'openai-compatible',
        openaiCompat:
         { hasEndpoint: true,
           hasModel: true,
           hasKey: true,
           requiresKey: true,
           endpointUrl: 'https://integrate.api.nvidia.com/v1',
           model: 'nvidia/nemotron-3.5' } }, status: 'ok',
      detail: 'openai-compatible (nvidia/nemotron-3.5 via https://integrate.api.nvidia.com/v1)',
    },
    {
      name: 'validates openai-compatible provider configurations (#5359): validLocalNoKey',
      input: { provider: 'openai-compatible',
        openaiCompat: { hasEndpoint: true, hasModel: true, hasKey: false, requiresKey: false, endpointUrl: 'http://localhost:11434/v1', model: 'llama3' } }, status: 'ok',
      detail: 'openai-compatible (llama3 via http://localhost:11434/v1)',
    },
    {
      name: 'warns when provider value is unrecognized: unknown',
      input: { provider: 'unsupported-llm' }, status: 'warn',
      fragments: ['Unknown provider "unsupported-llm"'],
    },
  ];

  it.each(cases)('$name', ({ input, status, fragments, detail }) => {
    const result = observerProviderCheck({ claudeDetected: false, codexDetected: false, ...input });
    expect(result).toMatchObject({ name: 'Observer provider', status, required: false });
    if (detail !== undefined) expect(result.detail).toBe(detail);
    for (const fragment of fragments ?? []) expect(result.detail).toContain(fragment);
  });

  it('reports a disabled implicit default without duplicating the resolver', () => {
    const source = readFileSync('src/npx-cli/commands/doctor.ts', 'utf-8');
    expect(source).toContain('resolvePresetDefaultModel(');
    expect(source).toContain('CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL');
    expect(source).not.toContain('compatConfiguredModel || compatPreset.defaultModel');
    expect(source).toContain('fallbackModel: compatModel');
    expect(source).not.toContain('fallbackModel: compatPreset.defaultModel');
    expect(source.indexOf('const compatModel =')).toBeLessThan(source.indexOf('diagnoseHostModel('));
    // The disabled-default wording is derived from the shared resolver, not a
    // second copy of the `none` rule, and reaches the provider row.
    expect(source).toMatch(/defaultDisabled[,:]/);
    expect(source.indexOf('const defaultDisabled =')).toBeLessThan(source.lastIndexOf('observerProviderCheck('));
  });
});

describe('npx doctor probeWorkerDependencies (#5359)', () => {
  beforeEach(() => {
    requestedUrls = [];
    fetchSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  it('surfaces worker claude_cli setup_required with Codex alternative when codex is installed on PATH', async () => {
    workerReportingDependencies({
      degraded: true,
      statuses: [
        {
          dependency: 'claude_cli',
          kind: 'setup_required',
          message: 'Claude executable not found',
          remediation: 'Install Claude Code CLI',
        },
      ],
    });

    const rows = await probeWorkerDependencies(WORKER_URL, true, true);

    expect(requestedUrls).toEqual([`${WORKER_URL}/api/admin/doctor`]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Claude CLI setup',
      status: 'warn',
      required: false,
    });
    expect(rows[0].detail).toContain('Claude executable not found');
    expect(rows[0].detail).toContain('Codex CLI is installed; you can switch by setting CLAUDE_MEM_PROVIDER to codex');
    expect(rows[0].detail).toContain('Install Claude Code CLI');
  });

  it('surfaces worker claude_cli setup_required with explicit CLAUDE_MEM_CODEX_PATH when codex is off PATH', async () => {
    workerReportingDependencies({
      degraded: true,
      statuses: [
        {
          dependency: 'claude_cli',
          kind: 'setup_required',
          message: 'Claude executable not found',
          remediation: 'Install Claude Code CLI',
        },
      ],
    });

    const rows = await probeWorkerDependencies(WORKER_URL, true, false, '/Applications/Codex.app/Contents/Resources/codex');
    expect(rows[0].detail).toContain('Codex CLI is installed at /Applications/Codex.app/Contents/Resources/codex');
    expect(rows[0].detail).toContain('CLAUDE_MEM_CODEX_PATH to "/Applications/Codex.app/Contents/Resources/codex"');
  });

  it('surfaces worker claude_cli setup_required without Codex alternative when codex is not installed', async () => {
    workerReportingDependencies({
      degraded: true,
      statuses: [
        {
          dependency: 'claude_cli',
          kind: 'setup_required',
          message: 'Claude executable not found',
          remediation: 'Install Claude Code CLI',
        },
      ],
    });

    const rows = await probeWorkerDependencies(WORKER_URL, false);
    expect(rows[0].detail).toContain('Claude executable not found');
    expect(rows[0].detail).not.toContain('Codex CLI is installed');
  });

  it('surfaces Codex and observer directory setup requirements', () => {
    const statuses = [
      { dependency: 'codex_cli', kind: 'setup_required', message: 'Codex CLI missing', remediation: 'codex login' },
      { dependency: 'observer_dir', kind: 'setup_required', message: 'directory not writable', remediation: 'chmod' },
    ];

    const rows = workerDependencyChecks(statuses);
    expect(rows).toHaveLength(2);
    expect(rows.map(r => r.name)).toEqual([
      'Codex CLI setup',
      'Observer data directory',
    ]);
    expect(rows.every(r => r.status === 'warn' && !r.required)).toBe(true);
  });

  it('names every dependency the worker can report from the shared label table', () => {
    for (const [dependency, labels] of Object.entries(DEPENDENCY_STATUS_LABELS)) {
      const rows = workerDependencyChecks([{ dependency, kind: labels.kind, message: 'broken', remediation: 'fix it' }]);

      expect(rows).toEqual([{ name: labels.doctorCheckName, status: 'warn', detail: 'broken — fix it', required: false }]);
    }
  });

  it('shows a status from a newer worker instead of dropping it', () => {
    const rows = workerDependencyChecks([
      { dependency: 'future_dependency', kind: 'future_kind', message: 'something new is missing', remediation: 'install it' },
    ]);

    expect(rows).toEqual([
      { name: 'future_dependency (future_kind)', status: 'warn', detail: 'something new is missing — install it', required: false },
    ]);
  });

  it('returns no checks when worker dependencies are healthy', async () => {
    workerReportingDependencies({ degraded: false, statuses: [] });
    expect(await probeWorkerDependencies(WORKER_URL, true)).toEqual([]);
  });

  it('returns no checks when worker endpoint errors or fails', async () => {
    workerReportingDependencies({}, 500);
    expect(await probeWorkerDependencies(WORKER_URL, true)).toEqual([]);

    fetchSpy?.mockImplementation(async () => { throw new Error('network down'); });
    expect(await probeWorkerDependencies(WORKER_URL, true)).toEqual([]);
  });
});

describe('npx doctor single /api/admin/doctor read', () => {
  beforeEach(() => {
    requestedUrls = [];
    fetchSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  it('reads both health blocks from one request', async () => {
    fetchSpy?.mockImplementation(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({
        health: {
          meaningSearch: { state: 'unavailable', indexed: 1, total: 2, reason: 'runtime unavailable' },
          dependencies: { degraded: true, statuses: [{ dependency: 'claude_cli', kind: 'missing', message: 'not found' }] },
        },
      }), { status: 200 });
    });

    const checks = await workerDoctorHealthChecks(WORKER_URL, true, true);

    expect(requestedUrls).toEqual([`${WORKER_URL}/api/admin/doctor`]);
    expect(checks.search).toEqual([{ name: 'Search by meaning', status: 'warn', required: false,
      detail: 'Search by meaning is unavailable (1 of 2 records indexed). runtime unavailable' }]);
    expect(checks.dependencies.length).toBeGreaterThan(0);
  });

  it('passes on whether the observer was last answered, and an older worker says no', async () => {
    const health: Record<string, unknown> = { observerLastAnswered: true };
    fetchSpy?.mockImplementation(async () => new Response(JSON.stringify({ health }), { status: 200 }));
    expect((await workerDoctorHealthChecks(WORKER_URL)).observerLastAnswered).toBe(true);
    delete health.observerLastAnswered;
    expect((await workerDoctorHealthChecks(WORKER_URL)).observerLastAnswered).toBe(false);
  });

  it('keeps the search status when the dependencies block is malformed', async () => {
    fetchSpy?.mockImplementation(async () => new Response(JSON.stringify({
      health: {
        meaningSearch: { state: 'unavailable', indexed: 1, total: 2, reason: 'runtime unavailable' },
        dependencies: { degraded: true, statuses: [null] },
      },
    }), { status: 200 }));

    const checks = await workerDoctorHealthChecks(WORKER_URL, true, true);
    expect(checks.search).toEqual([{ name: 'Search by meaning', status: 'warn', required: false,
      detail: 'Search by meaning is unavailable (1 of 2 records indexed). runtime unavailable' }]);
    expect(checks.dependencies).toEqual([]);

    expect(await probeWorkerDependencies(WORKER_URL)).toEqual([]);
  });
});

describe('databaseFileCheck', () => {
  it('derives its steady-state WAL size from the worker journal_size_limit', async () => {
    const { SQLITE_JOURNAL_SIZE_LIMIT_BYTES } = await import('../../src/services/sqlite/connection.js');
    expect(DATABASE_WAL_STEADY_STATE_BYTES).toBe(SQLITE_JOURNAL_SIZE_LIMIT_BYTES);
  });

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cm-doctor-db-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('reports a database the worker has not created yet as informational', () => {
    const row = databaseFileCheck(join(root, 'missing.db'));
    expect(row.status).toBe('ok');
    expect(row.detail).toContain('not created yet');
  });

  it('reports the database, its WAL and its SHM file', () => {
    const db = join(root, 'claude-mem.db');
    writeFileSync(db, Buffer.alloc(2048));
    writeFileSync(`${db}-wal`, Buffer.alloc(1024));
    writeFileSync(`${db}-shm`, Buffer.alloc(32));

    const row = databaseFileCheck(db, 10 * 1024 * 1024);
    expect(row.status).toBe('ok');
    expect(row.detail).toContain('2.0 KiB database');
    expect(row.detail).toContain('1.0 KiB WAL');
    expect(row.detail).toContain('SHM present');
  });

  it('reads a size that rounds up to a mebibyte as one, never as 1024.0 KiB', () => {
    const db = join(root, 'claude-mem.db');
    // The last half KiB under a mebibyte: the rounded figure reaches the next unit, so the smaller one
    // cannot be the unit either — before this it printed "1024.0 KiB database" and then "1.0 MiB" one
    // byte later. A database file this size is ordinary; the row is what the user reads.
    writeFileSync(db, Buffer.alloc(1024 * 1024 - 1));

    const row = databaseFileCheck(db, 10 * 1024 * 1024);
    expect(row.detail).toContain('1.0 MiB database');
    expect(row.detail).not.toContain('1024.0 KiB');
  });

  it('warns when the WAL is past the threshold', () => {
    const db = join(root, 'claude-mem.db');
    writeFileSync(db, Buffer.alloc(64));
    writeFileSync(`${db}-wal`, Buffer.alloc(64));

    const row = databaseFileCheck(db, 63);
    expect(row.status).toBe('warn');
    expect(row.detail).toContain('has not checkpointed');
  });

  it('names a lone SHM sidecar without a WAL', () => {
    const db = join(root, 'claude-mem.db');
    writeFileSync(db, Buffer.alloc(64));
    writeFileSync(`${db}-shm`, Buffer.alloc(32));

    const row = databaseFileCheck(db);
    expect(row.detail).toContain('SHM without WAL');
  });
});

/**
 * The Host model row is printed by runDoctorCommand itself, from the shared
 * diagnosis. Settings, the host config lookup and every network probe are
 * isolated, so only the row wiring is under test. The statuses come from the
 * one exported Record, never from a list copied into this file.
 */
describe('npx doctor Host model row', () => {
  const scratchRoot = join(import.meta.dir, '..', '..', '.scratch', 'test-runs');
  const ANSI_STYLE = /\x1b\[[0-9;]*m/g;
  const ENV_KEYS = ['CLAUDE_CONFIG_DIR', 'PATH', 'CLAUDE_PLUGIN_ROOT', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'npm_config_cache', 'NPM_CONFIG_CACHE'] as const;

  let claudeConfigDirectory: string;
  let savedEnv: Record<string, string | undefined>;
  let savedExitCode: number | undefined;
  let hostModelSettings: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>;

  beforeEach(() => {
    mkdirSync(scratchRoot, { recursive: true });
    claudeConfigDirectory = mkdtempSync(join(scratchRoot, 'doctor-host-model-'));
    savedEnv = {};
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.CLAUDE_CONFIG_DIR = claudeConfigDirectory;
    process.env.PATH = '/usr/bin:/bin';
    delete process.env.CLAUDE_PLUGIN_ROOT;
    process.env.OPENCODE_CONFIG = join(claudeConfigDirectory, 'no-host-config.json');
    process.env.OPENCODE_CONFIG_DIR = join(claudeConfigDirectory, 'opencode');
    process.env.XDG_CONFIG_HOME = claudeConfigDirectory;
    process.env.npm_config_cache = join(claudeConfigDirectory, 'empty-npm-cache');
    delete process.env.NPM_CONFIG_CACHE;

    spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 503 }));
    spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue(null);
    // A hosted preset gives the diagnosis a real fallback model, as in a live
    // install; the 'custom' default would leave that field blank.
    hostModelSettings = {
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'nvidia-nim',
    };
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => hostModelSettings);
  });

  afterEach(() => {
    mock.restore();
    for (const key of ENV_KEYS) {
      const previous = savedEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    process.exitCode = savedExitCode ?? 0;
    rmSync(claudeConfigDirectory, { recursive: true, force: true });
  });

  async function doctorOutputLines(): Promise<string[]> {
    const { runDoctorCommand } = await import('../../src/npx-cli/commands/doctor.js');
    const pathsModule = await import('../../src/npx-cli/utils/paths.js');
    spyOn(pathsModule, 'readPluginVersion').mockReturnValue('0.0.0-test');
    spyOn(process, 'exit').mockImplementation((() => { throw new Error('doctor exited'); }) as never);
    const log = spyOn(console, 'log').mockImplementation(() => {});
    savedExitCode = process.exitCode;
    try {
      await runDoctorCommand().catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== 'doctor exited') throw error;
      });
    } finally {
      process.exitCode = savedExitCode ?? 0;
    }
    return log.mock.calls.map(call => call.map(String).join(' ')).join('\n').replace(ANSI_STYLE, '').split('\n');
  }

  it('explains disabled observer capture before suggesting any login repair', async () => {
    hostModelSettings.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
    const health = await import('../../src/shared/observer-health.js');
    const read = spyOn(health, 'readObserverHealth').mockReturnValue(null);
    const output = (await doctorOutputLines()).join('\n');
    expect(output).toContain('CLAUDE_MEM_OBSERVER_ENABLED=false');
    expect(read).not.toHaveBeenCalled();
  });

  it('does not prescribe a repeated restart for Keychain access failures', async () => {
    const health = await import('../../src/shared/observer-health.js');
    spyOn(health, 'readObserverHealth').mockReturnValue({
      consecutiveFailures: 3, lastErrorAt: 300, failingSinceAt: 100, lastErrorProvider: 'claude',
      lastErrorKind: 'auth_invalid', lastErrorCode: health.CLAUDE_KEYCHAIN_LOOKUP_FAILED_CODE,
    } as ReturnType<typeof health.readObserverHealth>);
    const row = (await doctorOutputLines()).find(line => line.includes('macOS Keychain'));
    expect(row).toContain('claude auth status');
    expect(row).not.toContain('restart');
  });

  it('clears the local access warning after a newer successful save', async () => {
    const health = await import('../../src/shared/observer-health.js');
    spyOn(health, 'readObserverHealth').mockReturnValue({
      consecutiveFailures: 1, lastErrorAt: 100, lastSuccessAt: 101, lastErrorKind: 'auth_invalid',
    } as ReturnType<typeof health.readObserverHealth>);
    expect((await doctorOutputLines()).join('\n')).not.toContain('Local memory capture');
  });

  it('reports a refused local observer login even with a responding worker, without printing provider text', async () => {
    const health = await import('../../src/shared/observer-health.js');
    spyOn(health, 'readObserverHealth').mockReturnValue({
      consecutiveFailures: 1, lastErrorAt: 100, lastErrorKind: 'auth_invalid', lastErrorProvider: 'claude',
      lastErrorMessage: 'private error text', lastErrorAction: 'private action',
    } as ReturnType<typeof health.readObserverHealth>);
    spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    const output = (await doctorOutputLines()).join('\n');
    expect(output).toContain('Local memory capture');
    expect(output).toContain('claude auth status');
    expect(output).not.toContain('private error text');
    expect(output).not.toContain('private action');
  });

  for (const status of Object.keys(HOST_MODEL_STATUS_WORDS) as HostModelStatus[]) {
    it(`host-model-doctor-lines: prints ${status} with the Record's check and the exact diagnosis`, async () => {
      const diagnostic: HostModelDiagnostic = {
        status,
        line: `host model: ${status} diagnostic line`,
      };
      spyOn(hostDiagnosis, 'diagnoseHostModel').mockReturnValue(diagnostic);

      const output = await doctorOutputLines();
      const icon = HOST_MODEL_STATUS_WORDS[status].check === 'ok' ? '✓' : '!';
      const expected = `  ${icon} ${'Host model'.padEnd(22)} ${diagnostic.line}`;
      const row = output.find(line => line.includes(' Host model '));
      expect(row).toBe(expected);
    });
  }

  it('passes the doctor settings and a fallback model to the shared diagnosis', async () => {
    const diagnose = spyOn(hostDiagnosis, 'diagnoseHostModel').mockReturnValue({
      status: 'off',
      line: 'host model: off',
    });

    await doctorOutputLines();

    expect(diagnose).toHaveBeenCalledTimes(1);
    const input = diagnose.mock.calls[0][0] as { settings: { CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: string }; fallbackModel: string };
    expect(input.settings.CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST).toBe('false');
    expect(input.fallbackModel.length).toBeGreaterThan(0);
  });

  it('none-is-not-a-refusal-in-doctor: a disabled default is not blamed on the endpoint', async () => {
    hostModelSettings = {
      ...hostModelSettings,
      CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: 'true',
      CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: 'none',
    };

    const output = await doctorOutputLines();
    const row = output.find(line => line.includes(' Host model '));
    expect(row).toBeDefined();
    expect(row).toContain('no model');
    expect(row).not.toContain('refused');
  });

  /** Greptile P2: doctor must name the model the worker actually sends. */
  const writeUsableHost = (): void => {
    writeFileSync(process.env.OPENCODE_CONFIG!, JSON.stringify({
      model: 'host/main',
      provider: { host: { models: { main: { modelID: 'endpoint-main' } } } },
    }));
  };
  const noneSettings = (apiKey: string) => ({
    ...hostModelSettings,
    CLAUDE_MEM_PROVIDER: 'openai-compatible',
    CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'custom',
    CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://custom.example.com/v1',
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: apiKey,
    CLAUDE_MEM_OPENAI_COMPAT_MODEL: '',
    CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: 'true',
    CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: 'none',
  });
  const providerRow = async (): Promise<string> => {
    const output = await doctorOutputLines();
    const row = output.find(line => line.includes(' Observer provider '));
    expect(row).toBeDefined();
    return row!;
  };

  it('none-with-usable-host-model-does-not-claim-capture-stopped', async () => {
    writeUsableHost();
    hostModelSettings = noneSettings('fixture-key');

    const row = await providerRow();
    expect(row).toContain('endpoint-main');
    expect(row).toContain('host model');
    expect(row).not.toContain('stops without sending');
    expect(row).not.toContain('no model is configured');
  });

  it('none-with-missing-key-names-the-key-remedy', async () => {
    writeUsableHost();
    hostModelSettings = noneSettings('');

    const row = await providerRow();
    expect(row).toContain('CLAUDE_MEM_OPENAI_COMPAT_API_KEY');
    expect(row).toContain('OPENAI_COMPAT_API_KEY');
    expect(row).not.toContain('stops without sending');
    expect(row).not.toContain('no model is configured');
  });

  it('none-without-any-model-still-reports-the-stop', async () => {
    // No host config file was written: the disable sentinel is the only state.
    hostModelSettings = { ...noneSettings('fixture-key'), CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: 'false' };

    const row = await providerRow();
    expect(row).toContain('stops without sending');
    expect(row).toContain('CLAUDE_MEM_OPENAI_COMPAT_MODEL');
  });
});

describe('resolveDoctorOpenRouterCheckState and resolveDoctorOpenAICompatKeys', () => {
  const noCred = () => undefined;

  it('withholds cm_pro_ key on custom endpoint', () => {
    const state = resolveDoctorOpenRouterCheckState(
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_xxx',
      },
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_xxx',
      },
      {},
      noCred,
    );
    expect(state).toEqual({ endpointClass: 'custom', hasKey: false, keyWithheld: true });
  });

  it('withholds personal sk-or- key on cmem.ai endpoint', () => {
    const state = resolveDoctorOpenRouterCheckState(
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-personal',
      },
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-personal',
      },
      {},
      noCred,
    );
    expect(state).toEqual({ endpointClass: 'cmem', hasKey: false, keyWithheld: true });
  });

  it('ignores personal .env key when persisted cmem.ai tuple has blank key', () => {
    const state = resolveDoctorOpenRouterCheckState(
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: '',
      },
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: '',
      },
      {},
      (name) => (name === 'OPENROUTER_API_KEY' ? 'sk-or-personal' : undefined),
    );
    expect(state).toEqual({ endpointClass: 'cmem', hasKey: false, keyWithheld: false });
  });

  it('resolves custom endpoint from OPENROUTER_BASE_URL env when disk base URL is blank', () => {
    const state = resolveDoctorOpenRouterCheckState(
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: '',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-personal',
      },
      {
        CLAUDE_MEM_OPENROUTER_BASE_URL: '',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-personal',
      },
      { OPENROUTER_BASE_URL: 'http://127.0.0.1:20128/v1' },
      noCred,
    );
    expect(state).toEqual({ endpointClass: 'custom', hasKey: true, keyWithheld: false });
  });

  it('handles non-string CLAUDE_MEM_OPENROUTER_BASE_URL without throwing', () => {
    const state = resolveDoctorOpenRouterCheckState(
      { CLAUDE_MEM_OPENROUTER_BASE_URL: 42 as unknown as string },
      { CLAUDE_MEM_OPENROUTER_BASE_URL: 42 as unknown as string },
      {},
      noCred,
    );
    expect(state).toEqual({ endpointClass: 'openrouter', hasKey: false, keyWithheld: false });
  });

  it('detects withheld cm_pro_ keys on third-party openai-compatible endpoints', () => {
    expect(resolveDoctorOpenAICompatKeys('https://api.openai.com/v1', ['cm_pro_123'])).toEqual({
      keys: [],
      hasKey: false,
      keyWithheld: true,
    });
    expect(resolveDoctorOpenAICompatKeys('https://api.openai.com/v1', ['sk-proj-123'])).toEqual({
      keys: ['sk-proj-123'],
      hasKey: true,
      keyWithheld: false,
    });
  });
});

describe('npx doctor Packages row', () => {
  it('renders claude-mem npx entries and plugin cache counts/versions/sizes read-only, and never throws', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-doctor-packages-')));
    try {
      const npmCache = join(scratch, 'npm'); const npxRoot = join(npmCache, '_npx');
      for (const [key, version] of [['aaa', '17.11.0'], ['bbb', '17.11.0'], ['ccc', '17.5.0']]) {
        const dir = join(npxRoot, key, 'node_modules', 'claude-mem');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'claude-mem', version }));
        writeFileSync(join(npxRoot, key, 'package.json'), JSON.stringify({ dependencies: { 'claude-mem': `^${version}` } }));
      }
      const sharedDir = join(npxRoot, 'shared', 'node_modules', 'claude-mem');
      mkdirSync(sharedDir, { recursive: true });
      writeFileSync(join(sharedDir, 'package.json'), JSON.stringify({ name: 'claude-mem', version: '17.3.3' }));
      writeFileSync(join(npxRoot, 'shared', 'package.json'), JSON.stringify({
        dependencies: { 'claude-mem': '^17.3.3', 'is-odd': '^3.0.1' },
      }));
      const pluginRoot = join(scratch, 'plugin');
      mkdirSync(join(pluginRoot, '17.11.0'), { recursive: true });
      const measured: string[] = [];
      const row = packagesCheck({
        npmCacheRoot: npmCache, pluginCacheRoot: pluginRoot,
        measure: (root) => { measured.push(root); return 1024 * 1024; },
      });
      expect(row.name).toBe('Packages');
      expect(row.status).toBe('ok');
      expect(row.required).toBe(false);
      expect(row.detail).toContain('3 claude-mem entries');
      expect(row.detail).toContain('17.11.0 ×2');
      expect(row.detail).toContain('17.5.0');
      expect(row.detail).toContain('3.0 MiB');
      expect(row.detail).toContain('1.0 MiB');
      expect(row.detail).toContain('prune --npx --dry-run');
      expect(measured).toHaveLength(4);
      expect([...measured].sort()).toEqual([join(npxRoot, 'aaa'), join(npxRoot, 'bbb'), join(npxRoot, 'ccc'), pluginRoot].sort());
      const noSize = packagesCheck({ npmCacheRoot: npmCache, pluginCacheRoot: pluginRoot, measure: () => null });
      expect(noSize.status).toBe('ok');
      expect(noSize.required).toBe(false);
      expect(noSize.detail).toContain('size unavailable');
      const empty = packagesCheck({ npmCacheRoot: join(scratch, 'missing'), pluginCacheRoot: join(scratch, 'missing'), measure: () => 0 });
      expect(empty.status).toBe('ok');
      expect(empty.detail).toContain('no claude-mem entries');
      writeFileSync(join(npxRoot, 'ccc', 'node_modules', 'claude-mem', 'package.json'), '{');
      const throwingMeasure = packagesCheck({ npmCacheRoot: npmCache, pluginCacheRoot: pluginRoot, measure: () => { throw new Error('boom'); } });
      expect(throwingMeasure.status).toBe('ok');
      expect(throwingMeasure.detail).toContain('size unavailable');
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
});
