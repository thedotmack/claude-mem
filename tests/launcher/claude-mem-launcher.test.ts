import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'fs';
import { spawn, spawnSync } from 'child_process';
import { once } from 'node:events';
import path from 'path';
import { fileURLToPath } from 'url';
import { removeTempDir } from '../helpers/temp-dir.js';
import { LAUNCHER_PROTOCOL } from '../../src/launcher/launcher-protocol.js';

// Runs the BUILT bundle (plugin/scripts/claude-mem-launcher.cjs) under Bun, the
// same file the installer compiles onto PATH. Case shapes mirror the Rule A
// shell resolution matrix in tests/infrastructure/plugin-distribution.test.ts.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
const launcherBundlePath = path.join(projectRoot, 'plugin', 'scripts', 'claude-mem-launcher.cjs');
// Temp HOMEs live inside the worktree, never the system temp dir or the real HOME.
const scratchParentDirectory = path.join(projectRoot, '.scratch', 'launcher-tests');

// The stub worker echoes where it ran from, its argv and the exact stdin it
// received, then exits with STUB_WORKER_EXIT_CODE once stdout has flushed.
const STUB_WORKER_SOURCE = `
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({
    pluginRoot: require('path').dirname(__dirname),
    argv: process.argv.slice(2),
    cwd: process.cwd(),
    originalCwd: process.env.CLAUDE_MEM_HOOK_ORIGINAL_CWD,
    stdin: Buffer.concat(chunks).toString('utf-8'),
  }), () => process.exit(Number(process.env.STUB_WORKER_EXIT_CODE || 0)));
});
`;

interface LauncherRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeTemporaryHome(): string {
  return mkdtempSync(path.join(scratchParentDirectory, 'home-'));
}

function makeStubPluginRoot(pluginRoot: string): string {
  mkdirSync(path.join(pluginRoot, 'scripts'), { recursive: true });
  writeFileSync(path.join(pluginRoot, 'scripts', 'worker-service.cjs'), STUB_WORKER_SOURCE);
  return pluginRoot;
}

function cacheVersionRoot(temporaryHome: string, version: string): string {
  return path.join(temporaryHome, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem', version);
}

function runLauncher(
  launcherArguments: string[],
  { temporaryHome, stdinPayload = '{"hook_event_name":"PostToolUse"}', extraEnvironment = {}, workingDirectory }: {
    temporaryHome: string;
    stdinPayload?: string;
    extraEnvironment?: Record<string, string>;
    workingDirectory?: string;
  },
): LauncherRunResult {
  // Built from scratch so a CLAUDE_PLUGIN_ROOT / CLAUDE_CONFIG_DIR inherited
  // from the session running the tests can never leak into resolution.
  const launcherEnvironment: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    BUN_PATH: process.execPath,
    // where.exe needs PATHEXT to match bun.exe, and the launcher runs it from SystemRoot.
    ...(process.platform === 'win32'
      ? { PATHEXT: process.env.PATHEXT ?? '', SystemRoot: process.env.SystemRoot ?? '' }
      : {}),
    HOME: temporaryHome,
    USERPROFILE: temporaryHome,
    CLAUDE_MEM_DATA_DIR: path.join(temporaryHome, '.claude-mem'),
    ...extraEnvironment,
  };
  const result = spawnSync(process.execPath, [launcherBundlePath, ...launcherArguments], {
    cwd: workingDirectory,
    input: stdinPayload,
    env: launcherEnvironment,
    encoding: 'utf-8',
    timeout: 20_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runObservationHook(options: Parameters<typeof runLauncher>[1]): LauncherRunResult {
  return runLauncher(['hook', 'claude-code', 'observation'], options);
}

function parseStubWorkerOutput(stdout: string): { pluginRoot: string; argv: string[]; cwd: string; originalCwd?: string; stdin: string } {
  return JSON.parse(stdout);
}

describe('claude-mem launcher', () => {
  beforeAll(() => {
    if (!existsSync(launcherBundlePath)) {
      throw new Error(`${launcherBundlePath} is missing; run npm run build first`);
    }
    mkdirSync(scratchParentDirectory, { recursive: true });
  });

  afterAll(() => removeTempDir(scratchParentDirectory));

  // #4719: the bash hooks exited before node/bun on these switches; the exec-form launcher must too.
  for (const [hookEvent, optOutVariable] of [
    ['observation', 'CLAUDE_MEM_DISABLE_OBSERVATION'],
    ['observation', 'CLAUDE_MEM_DISABLE_TOOL_HOOKS'],
    ['file-context', 'CLAUDE_MEM_DISABLE_FILE_CONTEXT'],
    ['file-context', 'CLAUDE_MEM_DISABLE_TOOL_HOOKS'],
  ]) {
    it(`exits 0 without starting the worker for ${hookEvent} when ${optOutVariable}=1`, () => {
      const temporaryHome = makeTemporaryHome();
      const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
      const result = runLauncher(['hook', 'claude-code', hookEvent], {
        temporaryHome,
        extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, [optOutVariable]: '1' },
      });
      expect(result).toEqual({ status: 0, stdout: '', stderr: '' });
    });
  }

  for (const [launcherArguments, environmentOverride] of [
    [['hook', 'claude-code', 'observation'], { CLAUDE_MEM_DISABLE_FILE_CONTEXT: '1' }],
    [['hook', 'claude-code', 'observation'], { CLAUDE_MEM_DISABLE_OBSERVATION: 'true' }],
    [['hook', 'claude-code', 'observation'], { CLAUDE_MEM_DISABLE_TOOL_HOOKS: '0' }],
    [['hook', 'claude-code', 'context'], { CLAUDE_MEM_DISABLE_TOOL_HOOKS: '1' }],
    [['start'], { CLAUDE_MEM_DISABLE_TOOL_HOOKS: '1' }],
  ] as Array<[string[], Record<string, string>]>) {
    it(`still runs the worker for ${launcherArguments.join(' ')} with ${JSON.stringify(environmentOverride)}`, () => {
      const temporaryHome = makeTemporaryHome();
      const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
      const result = runLauncher(launcherArguments, {
        temporaryHome,
        extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, ...environmentOverride },
      });
      expect(result.status).toBe(0);
      expect(parseStubWorkerOutput(result.stdout).argv).toEqual(launcherArguments);
    });
  }

  it('starts Bun in a neutral directory and hands it the launch directory (#4628)', () => {
    const temporaryHome = makeTemporaryHome();
    const projectDirectory = path.join(temporaryHome, 'project');
    mkdirSync(projectDirectory);
    makeStubPluginRoot(path.join(projectDirectory, 'relative-root'));

    // A relative plugin root still resolves against the launch directory.
    const result = runObservationHook({
      temporaryHome,
      workingDirectory: projectDirectory,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: 'relative-root' },
    });

    expect(result.status).toBe(0);
    const stubWorkerOutput = parseStubWorkerOutput(result.stdout);
    expect(stubWorkerOutput.originalCwd).toBe(projectDirectory);
    expect(stubWorkerOutput.cwd).not.toBe(projectDirectory);
    expect(stubWorkerOutput.pluginRoot).toBe(path.join(projectDirectory, 'relative-root'));
    // The neutral directory is the owner-only run dir, not the shared tmpdir
    // (Bun auto-loads bunfig.toml, and its `preload`, from its cwd).
    expect(realpathSync(stubWorkerOutput.cwd)).toBe(realpathSync(path.join(temporaryHome, '.claude-mem', 'run')));
  });

  it('expands a ~-prefixed CLAUDE_MEM_DATA_DIR under home, not inside the project', () => {
    const temporaryHome = realpathSync(makeTemporaryHome());
    const projectDirectory = path.join(temporaryHome, 'project');
    mkdirSync(projectDirectory);
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));

    const result = runObservationHook({
      temporaryHome,
      workingDirectory: projectDirectory,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, CLAUDE_MEM_DATA_DIR: '~/mem-data' },
    });

    expect(result.status).toBe(0);
    expect(realpathSync(parseStubWorkerOutput(result.stdout).cwd)).toBe(path.join(temporaryHome, 'mem-data', 'run'));
    expect(existsSync(path.join(projectDirectory, '~'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('tightens a pre-existing 0755 run dir to 0700', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
    const runDirectory = path.join(temporaryHome, '.claude-mem', 'run');
    mkdirSync(runDirectory, { recursive: true, mode: 0o755 });
    chmodSync(runDirectory, 0o755);

    const result = runObservationHook({ temporaryHome, extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot } });

    expect(result.status).toBe(0);
    expect(statSync(runDirectory).mode & 0o777).toBe(0o700);
  });

  it('prints the integer LAUNCHER_PROTOCOL for --version', () => {
    const result = runLauncher(['--version'], { temporaryHome: makeTemporaryHome() });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(String(LAUNCHER_PROTOCOL));
  });

  it('prints usage on stderr and exits 0 with no arguments', () => {
    const result = runLauncher([], { temporaryHome: makeTemporaryHome() });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('usage: claude-mem hook <platform> <event>');
  });

  // A hook must not parse the whole worker bundle: it runs the hook-only
  // hook-service.cjs when the plugin ships it, and worker-service.cjs otherwise.
  describe('hook routing', () => {
    const hookServiceStub = `process.stdout.write(JSON.stringify({ script: 'hook-service', argv: process.argv.slice(2) }));`;

    it('runs hook-service.cjs for hook commands when it exists', () => {
      const temporaryHome = makeTemporaryHome();
      const pluginRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
      writeFileSync(path.join(pluginRoot, 'scripts', 'hook-service.cjs'), hookServiceStub);

      const result = runObservationHook({ temporaryHome, extraEnvironment: { CLAUDE_PLUGIN_ROOT: pluginRoot } });

      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ script: 'hook-service', argv: ['hook', 'claude-code', 'observation'] });
    });

    it('keeps non-hook commands on worker-service.cjs even when hook-service.cjs exists', () => {
      const temporaryHome = makeTemporaryHome();
      const pluginRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
      writeFileSync(path.join(pluginRoot, 'scripts', 'hook-service.cjs'), hookServiceStub);

      const result = runLauncher(['start'], { temporaryHome, extraEnvironment: { CLAUDE_PLUGIN_ROOT: pluginRoot } });

      expect(result.status).toBe(0);
      const stubWorkerOutput = parseStubWorkerOutput(result.stdout);
      expect(stubWorkerOutput.argv).toEqual(['start']);
      expect(stubWorkerOutput.stdin).toBe('');
    });
  });

  it('resolves the plugin root from CLAUDE_PLUGIN_ROOT and passes hook argv through', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
    // A valid cache version must lose to the host-injected root.
    makeStubPluginRoot(cacheVersionRoot(temporaryHome, '99.0.0'));

    const result = runObservationHook({
      temporaryHome,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: `${environmentRoot}${path.sep}` },
    });

    expect(result.status).toBe(0);
    const stubWorkerOutput = parseStubWorkerOutput(result.stdout);
    expect(stubWorkerOutput.pluginRoot).toBe(environmentRoot);
    expect(stubWorkerOutput.argv).toEqual(['hook', 'claude-code', 'observation']);
  });

  it('steps into plugin/ when CLAUDE_PLUGIN_ROOT points at a repo-shaped checkout', () => {
    const temporaryHome = makeTemporaryHome();
    const checkoutRoot = path.join(temporaryHome, 'checkout');
    const nestedPluginRoot = makeStubPluginRoot(path.join(checkoutRoot, 'plugin'));

    const result = runObservationHook({ temporaryHome, extraEnvironment: { CLAUDE_PLUGIN_ROOT: checkoutRoot } });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(nestedPluginRoot);
  });

  it('falls back to PLUGIN_ROOT, then the cache, when CLAUDE_PLUGIN_ROOT is invalid', () => {
    const temporaryHome = makeTemporaryHome();
    const pluginRootFromSecondaryEnvironment = makeStubPluginRoot(path.join(temporaryHome, 'secondary-root'));

    const result = runObservationHook({
      temporaryHome,
      extraEnvironment: {
        CLAUDE_PLUGIN_ROOT: path.join(temporaryHome, 'not-a-plugin-root'),
        PLUGIN_ROOT: pluginRootFromSecondaryEnvironment,
      },
    });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(pluginRootFromSecondaryEnvironment);
  });

  for (const hint of ['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT']) {
    it(`uses ${hint} for Codex only while the hinted cache version is live`, () => {
      const temporaryHome = makeTemporaryHome();
      const older = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '17.14.1'));
      const current = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '17.17.0'));
      for (const root of [older, current]) {
        writeFileSync(path.join(root, 'scripts', 'hook-service.cjs'), STUB_WORKER_SOURCE);
      }
      const marker = path.join(older, '.orphaned_at');
      const run = (event: string, host: Record<string, string>, expectedRoot: string) => {
        const args = ['hook', 'codex', event];
        const result = runLauncher(args, {
          temporaryHome,
          extraEnvironment: { ...host, [hint]: older + path.sep },
          stdinPayload: event === 'context' ? '{"hook_event_name":"SessionStart","source":"startup"}' : '{"hook_event_name":"PostCompact"}',
        });
        expect(result.status).toBe(0);
        expect(parseStubWorkerOutput(result.stdout)).toMatchObject({ pluginRoot: expectedRoot, argv: args });
      };
      const desktop = { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' };
      const terminal = { TERM_PROGRAM: 'Apple_Terminal' };
      run('context', desktop, older);
      writeFileSync(marker, '');
      run('context', desktop, current);
      run('post-compact', terminal, current);
      unlinkSync(marker);
      run('post-compact', terminal, older);
    });
  }

  it('skips a retired cache alias in a custom Claude profile and preserves a separate checkout', () => {
    const temporaryHome = makeTemporaryHome();
    const config = path.join(temporaryHome, 'custom config');
    const retired = makeStubPluginRoot(path.join(config, 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.0.0'));
    const alias = path.join(temporaryHome, 'alias');
    symlinkSync(retired, alias, 'junction');
    const checkout = makeStubPluginRoot(path.join(config, 'plugins', 'cache', 'thedotmack', 'claude-mem-dev', '17.0.0'));
    for (const root of [retired, checkout]) writeFileSync(path.join(root, '.orphaned_at'), '');
    const result = runObservationHook({
      temporaryHome,
      extraEnvironment: { CLAUDE_CONFIG_DIR: config, CLAUDE_PLUGIN_ROOT: alias, PLUGIN_ROOT: checkout },
    });
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(checkout);
  });

  it('checks where numeric cache directories and their plugin children actually point', () => {
    const temporaryHome = makeTemporaryHome();
    const cached = (name: string) => cacheVersionRoot(temporaryHome, name);
    const current = makeStubPluginRoot(cached('17.17.0'));
    const retired = makeStubPluginRoot(cached('17.14.1/plugin'));
    writeFileSync(cached('17.14.1/.orphaned_at'), '');
    const staged = makeStubPluginRoot(cached('.cm-example/new'));
    symlinkSync(staged, cached('20.0.0'), 'junction');
    symlinkSync(retired, cached('19.0.0'), 'junction');
    mkdirSync(cached('18.0.0'));
    symlinkSync(retired, cached('18.0.0/plugin'), 'junction');

    for (const hint of ['', '20.0.0', '19.0.0', '18.0.0', '18.0.0/plugin']) {
      const result = runObservationHook({
        temporaryHome,
        extraEnvironment: hint ? { PLUGIN_ROOT: cached(hint) } : {},
      });
      expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(current);
    }
  });

  it('ignores staged and backup cache copies, then a marked destination until publication', () => {
    const temporaryHome = makeTemporaryHome();
    const staged = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '.cm-test/new'));
    const backup = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '.CM-test/old'));
    const target = cacheVersionRoot(temporaryHome, '18.0.0');
    makeStubPluginRoot(path.join(target, 'plugin'));
    writeFileSync(path.join(target, '.orphaned_at'), '');
    const marketplace = makeStubPluginRoot(path.join(temporaryHome, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin'));
    const marketBackup = makeStubPluginRoot(path.join(temporaryHome, '.claude', 'plugins', 'marketplaces', '.cm-test', 'old', 'plugin'));
    for (const root of [staged, backup, marketBackup, target, path.join(target, 'plugin'), path.join(temporaryHome, 'missing')]) {
      const result = runObservationHook({ temporaryHome, extraEnvironment: { CLAUDE_PLUGIN_ROOT: root } });
      expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(marketplace);
    }
  });

  it('fails open when the only plugin is a retired cache hint', () => {
    const temporaryHome = makeTemporaryHome();
    const retired = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '17.0.0'));
    writeFileSync(path.join(retired, '.orphaned_at'), String(Date.now()));
    const result = runObservationHook({ temporaryHome, extraEnvironment: { PLUGIN_ROOT: retired } });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('claude-mem: plugin scripts not found, continuing without memory\n');
  });

  it('prefers the highest cache version over the newest mtime and skips .orphaned_at dirs (2026-07-22 restart storm)', () => {
    const temporaryHome = makeTemporaryHome();
    // 13.13.0 is the highest version but orphaned; 13.2.0 wins a lexical sort
    // but loses a numeric one; 13.11.0 is orphaned with the newest mtime.
    const orphanedHighestRoot = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.13.0'));
    writeFileSync(path.join(orphanedHighestRoot, '.orphaned_at'), String(Date.now()));
    const orphanedNewestMtimeRoot = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.11.0'));
    writeFileSync(path.join(orphanedNewestMtimeRoot, '.orphaned_at'), String(Date.now()));
    makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.2.0'));
    makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.12.0-beta.1'));
    const expectedRoot = makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.12.0'));
    const tenMinutesAgo = new Date(Date.now() - 600_000);
    utimesSync(expectedRoot, tenMinutesAgo, tenMinutesAgo);
    // A marketplace install must lose to any valid cache version.
    makeStubPluginRoot(path.join(temporaryHome, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin'));

    const result = runObservationHook({ temporaryHome });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(expectedRoot);
  });

  it('honors CLAUDE_CONFIG_DIR for the cache lookup', () => {
    const temporaryHome = makeTemporaryHome();
    const customConfigDirectory = path.join(temporaryHome, 'custom-config');
    const expectedRoot = makeStubPluginRoot(
      path.join(customConfigDirectory, 'plugins', 'cache', 'thedotmack', 'claude-mem', '13.12.0'),
    );

    const result = runObservationHook({ temporaryHome, extraEnvironment: { CLAUDE_CONFIG_DIR: customConfigDirectory } });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(expectedRoot);
  });

  it('falls back to the marketplace install when no cache version is usable', () => {
    const temporaryHome = makeTemporaryHome();
    // A cache version missing worker-service.cjs is not a valid root.
    const incompleteCacheRoot = cacheVersionRoot(temporaryHome, '99.0.0');
    mkdirSync(path.join(incompleteCacheRoot, 'scripts'), { recursive: true });
    writeFileSync(path.join(incompleteCacheRoot, 'scripts', 'bun-runner.js'), '');
    const marketplaceRoot = makeStubPluginRoot(
      path.join(temporaryHome, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin'),
    );

    const result = runObservationHook({ temporaryHome });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).pluginRoot).toBe(marketplaceRoot);
  });

  it('fails open with one stderr line when no plugin root exists', () => {
    const result = runObservationHook({ temporaryHome: makeTemporaryHome() });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('claude-mem: plugin scripts not found, continuing without memory\n');
  });

  // #4933: a launcher compiled with Bun < 1.2.16 ignores BUN_BE_BUN, so the
  // self-exec fallback ran the launcher again, which re-exec'd itself forever.
  it('refuses to run when started with BUN_BE_BUN=1 already set, and never spawns (#4933)', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));

    const result = runObservationHook({
      temporaryHome,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, BUN_BE_BUN: '1' },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).toContain('BUN_BE_BUN');
  });

  it('exits 0 silently without running the worker when the plugin is disabled', () => {
    const temporaryHome = makeTemporaryHome();
    makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.12.0'));
    writeFileSync(
      path.join(temporaryHome, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'claude-mem@thedotmack': false } }),
    );

    const result = runObservationHook({ temporaryHome });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('honors the disabled plugin when settings.json starts with a UTF-8 BOM', () => {
    const temporaryHome = makeTemporaryHome();
    makeStubPluginRoot(cacheVersionRoot(temporaryHome, '13.12.0'));
    writeFileSync(
      path.join(temporaryHome, '.claude', 'settings.json'),
      '\uFEFF' + JSON.stringify({ enabledPlugins: { 'claude-mem@thedotmack': false } }),
    );

    const result = runObservationHook({ temporaryHome });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('delivers stdin to worker-service.cjs byte for byte', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
    const stdinPayload = JSON.stringify({
      hook_event_name: 'PostToolUse',
      unicode: 'ü 🧠 "quoted" \\ backslash',
      large: 'a'.repeat(1_000_000),
    }) + '\n';

    const result = runObservationHook({
      temporaryHome,
      stdinPayload,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot },
    });

    expect(result.status).toBe(0);
    expect(parseStubWorkerOutput(result.stdout).stdin).toBe(stdinPayload);
  });

  it('runs SessionStart context before the host closes its input pipe', async () => {
    const temporaryHome = makeTemporaryHome();
    const pluginRoot = makeStubPluginRoot(path.join(temporaryHome, 'plugin'));
    const child = spawn(process.execPath, [launcherBundlePath, 'hook', 'claude-code', 'context'], {
      env: {
        ...process.env,
        BUN: process.execPath,
        CLAUDE_CONFIG_DIR: temporaryHome,
        CLAUDE_MEM_DATA_DIR: temporaryHome,
        CLAUDE_PLUGIN_ROOT: pluginRoot,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const finished = once(child, 'close');
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.resume();
    const deadline = setTimeout(() => child.kill(), 3500);
    try {
      const payload = Buffer.from('{"hook_event_name":"SessionStart","message":"🧠"}');
      const split = payload.indexOf(Buffer.from('🧠')) + 2;
      child.stdin.write(payload.subarray(0, split));
      child.stdin.write(payload.subarray(split));

      expect(await finished).toEqual([0, null]);
      expect(parseStubWorkerOutput(Buffer.concat(output).toString('utf8')).stdin).toBe(payload.toString('utf8'));
    } finally {
      clearTimeout(deadline);
      child.stdin.destroy();
    }
  });

  it('propagates a failed message acknowledgment, including when the plugin is missing', () => {
    const temporaryHome = makeTemporaryHome();
    const args = ['messages', 'acknowledge', 'unknown-message'];
    expect(runLauncher(args, { temporaryHome }).status).toBe(1);
    const pluginRoot = makeStubPluginRoot(path.join(temporaryHome, 'plugin'));
    const result = runLauncher(args, {
      temporaryHome,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: pluginRoot, STUB_WORKER_EXIT_CODE: '7' },
    });
    expect(result.status).toBe(7);
    expect(parseStubWorkerOutput(result.stdout).argv).toEqual(args);
  });

  it('fails open when the worker exits non-zero, including 2 (never blocks)', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));

    for (const workerExitCode of ['7', '2']) {
      const result = runObservationHook({
        temporaryHome,
        extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, STUB_WORKER_EXIT_CODE: workerExitCode },
      });

      expect(result.status).toBe(0);
      expect(result.stderr).toBe(`claude-mem: worker exited ${workerExitCode}, continuing without memory\n`);
    }
  });

  it('reports an empty stdin payload, logs it to runner-errors.log and skips the worker (#2188)', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));

    const result = runObservationHook({
      temporaryHome,
      stdinPayload: '',
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('empty stdin payload received — issue #2188');
    expect(readFileSync(path.join(temporaryHome, '.claude-mem', 'logs', 'runner-errors.log'), 'utf-8')).toContain('issue #2188');
    expect(existsSync(path.join(temporaryHome, '.claude-mem', 'CAPTURE_BROKEN'))).toBe(false);
  });

  it('records an empty stdin payload under a ~-relative CLAUDE_MEM_DATA_DIR in home, not the project', () => {
    const temporaryHome = makeTemporaryHome();
    const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
    const project = path.join(temporaryHome, 'project');
    mkdirSync(project, { recursive: true });

    const result = runLauncher(['hook', 'claude-code', 'observation'], {
      temporaryHome,
      stdinPayload: '',
      workingDirectory: project,
      extraEnvironment: { CLAUDE_PLUGIN_ROOT: environmentRoot, CLAUDE_MEM_DATA_DIR: '~/tilde-data' },
    });

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(temporaryHome, 'tilde-data', 'logs', 'runner-errors.log'), 'utf-8')).toContain('issue #2188');
    expect(existsSync(path.join(project, '~'))).toBe(false);
  });

  // findBun() checks PATH, $BUN/$BUN_PATH/$BUN_INSTALL, ~/.bun/bin/bun, then
  // these absolute system paths. The env/HOME candidates are controlled below;
  // the absolute ones cannot be, so the fallback is only provable without them.
  const systemBunPathsFindBunChecks = ['/usr/local/bin/bun', '/opt/homebrew/bin/bun', '/home/linuxbrew/.linuxbrew/bin/bun'];
  const systemBunPresent = process.platform === 'win32' || systemBunPathsFindBunChecks.some((candidate) => existsSync(candidate));
  it.skipIf(systemBunPresent)(
    'compiled binary falls back to BUN_BE_BUN when no bun is discoverable (skipped when a system bun exists at a findBun absolute path, or on Windows)',
    () => {
      const temporaryHome = makeTemporaryHome();
      const environmentRoot = makeStubPluginRoot(path.join(temporaryHome, 'env-root'));
      const compiledLauncherPath = path.join(temporaryHome, 'claude-mem');
      const compileResult = spawnSync(
        process.execPath,
        ['build', '--compile', '--no-compile-autoload-dotenv', launcherBundlePath, '--outfile', compiledLauncherPath],
        { encoding: 'utf-8', timeout: 120_000 },
      );
      expect(compileResult.status).toBe(0);

      const noBunPath = '/usr/bin:/bin';
      expect(spawnSync('which', ['bun'], { env: { PATH: noBunPath }, encoding: 'utf-8' }).status).not.toBe(0);

      const result = spawnSync(compiledLauncherPath, ['hook', 'claude-code', 'observation'], {
        input: '{"hook_event_name":"PostToolUse"}',
        // No BUN / BUN_PATH / BUN_INSTALL, and a HOME with no ~/.bun.
        env: {
          PATH: noBunPath,
          HOME: temporaryHome,
          CLAUDE_MEM_DATA_DIR: path.join(temporaryHome, '.claude-mem'),
          CLAUDE_PLUGIN_ROOT: environmentRoot,
        },
        encoding: 'utf-8',
        timeout: 20_000,
      });

      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      const stubWorkerOutput = parseStubWorkerOutput(result.stdout);
      expect(stubWorkerOutput.pluginRoot).toBe(environmentRoot);
      expect(stubWorkerOutput.argv).toEqual(['hook', 'claude-code', 'observation']);
    },
    150_000,
  );
});
