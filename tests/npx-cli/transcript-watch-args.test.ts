import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as spawnModule from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';
import { runTranscriptWatchCommand } from '../../src/npx-cli/commands/runtime.js';

const repoRoot = join(import.meta.dir, '..', '..');
const npxCliEntry = join(repoRoot, 'src', 'npx-cli', 'index.ts');
const transcriptCliUrl = pathToFileURL(join(repoRoot, 'src', 'services', 'transcripts', 'cli.ts')).href;

describe('runTranscriptWatchCommand argument forwarding', () => {
  const spies: Array<{ mockRestore(): void }> = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function captureLaunch(withStandaloneWatcher: boolean) {
    const pluginRoot = mkdtempSync(join(tmpdir(), 'claude-mem-transcript-watch-'));
    tempDirs.push(pluginRoot);
    const scriptsDir = join(pluginRoot, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    const workerScript = join(scriptsDir, 'worker-service.cjs');
    const watcherScript = join(scriptsDir, 'transcript-watcher.cjs');
    writeFileSync(workerScript, '');
    if (withStandaloneWatcher) writeFileSync(watcherScript, '');
    const spawn = spyOn(spawnModule, 'spawnHidden').mockReturnValue(new EventEmitter() as never);
    spies.push(
      spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue({
        root: pluginRoot,
        version: 'test',
        missingDependencies: [],
      } as unknown as ReturnType<typeof workerUtils.resolvePluginRoot>),
      spyOn(setupRuntime, 'getBunPath').mockReturnValue('/usr/local/bin/bun'),
      spawn,
    );
    return { spawn, workerScript, watcherScript, pluginRoot };
  }

  it('forwards --config <path> and --config=<path> to standalone transcript-watcher.cjs', () => {
    const { spawn, watcherScript, pluginRoot } = captureLaunch(true);
    const customConfig = '/tmp/custom-watch.json';

    runTranscriptWatchCommand(['--config', customConfig]);
    runTranscriptWatchCommand([`--config=${customConfig}`]);
    runTranscriptWatchCommand();

    expect(spawn.mock.calls.map(([, args, options]) => ({ args, cwd: options?.cwd }))).toEqual([
      { args: ['--no-install', watcherScript, 'watch', '--config', customConfig], cwd: pluginRoot },
      { args: ['--no-install', watcherScript, 'watch', `--config=${customConfig}`], cwd: pluginRoot },
      { args: ['--no-install', watcherScript, 'watch'], cwd: pluginRoot },
    ]);
  });

  it('resolves relative --config paths against caller cwd while preserving tilde and invalid flags', () => {
    const { spawn, watcherScript } = captureLaunch(true);
    const expectedRelative = resolve(process.cwd(), './custom-watch.json');

    runTranscriptWatchCommand(['--config', './custom-watch.json']);
    runTranscriptWatchCommand(['--config=./custom-watch.json']);
    runTranscriptWatchCommand(['--config', '~/custom-watch.json']);
    runTranscriptWatchCommand(['--config']);

    expect(spawn.mock.calls.map(([, args]) => args)).toEqual([
      ['--no-install', watcherScript, 'watch', '--config', expectedRelative],
      ['--no-install', watcherScript, 'watch', `--config=${expectedRelative}`],
      ['--no-install', watcherScript, 'watch', '--config', '~/custom-watch.json'],
      ['--no-install', watcherScript, 'watch', '--config'],
    ]);
  });

  const backslashPath = '~\\custom-watch.json';
  for (const [input, expected] of [
    ['~team.json', resolve(process.cwd(), '~team.json')],
    ['~', '~'],
    ['~/custom-watch.json', '~/custom-watch.json'],
    [backslashPath, process.platform === 'win32' ? backslashPath : resolve(process.cwd(), backslashPath)],
    ['/tmp/./custom-watch.json', '/tmp/./custom-watch.json'],
  ] as const) {
    it(`forwards ${input} in both --config forms to the worker fallback`, () => {
      const { spawn, workerScript } = captureLaunch(false);

      runTranscriptWatchCommand(['--config', input]);
      runTranscriptWatchCommand([`--config=${input}`]);

      expect(spawn.mock.calls.map(([, args]) => args)).toEqual([
        ['--no-install', workerScript, 'transcript', 'watch', '--config', expected],
        ['--no-install', workerScript, 'transcript', 'watch', `--config=${expected}`],
      ]);
    });
  }

  it('forwards arguments to worker-service.cjs transcript watch fallback when transcript-watcher.cjs is absent', () => {
    const { spawn, workerScript, pluginRoot } = captureLaunch(false);
    const customConfig = '/tmp/custom-watch.json';

    runTranscriptWatchCommand(['--config', customConfig]);
    runTranscriptWatchCommand([`--config=${customConfig}`]);
    runTranscriptWatchCommand();

    expect(spawn.mock.calls.map(([, args, options]) => ({ args, cwd: options?.cwd }))).toEqual([
      { args: ['--no-install', workerScript, 'transcript', 'watch', '--config', customConfig], cwd: pluginRoot },
      { args: ['--no-install', workerScript, 'transcript', 'watch', `--config=${customConfig}`], cwd: pluginRoot },
      { args: ['--no-install', workerScript, 'transcript', 'watch'], cwd: pluginRoot },
    ]);
  });
});

describe('npx claude-mem transcript watch CLI dispatch', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeFixture(options: { withStandaloneWatcher: boolean; echoWorkerArgs?: boolean }) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-npx-transcript-')));
    tempDirs.push(root);
    const home = join(root, 'home');
    const dataDir = join(root, 'data');
    const callerDir = join(root, 'caller');
    const pluginRoot = join(root, 'plugin');
    const scriptsDir = join(pluginRoot, 'scripts');
    mkdirSync(home, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(callerDir, { recursive: true });
    mkdirSync(scriptsDir, { recursive: true });

    const defaultConfig = join(dataDir, 'transcript-watch.json');
    const sentinel = JSON.stringify({ sentinel: 'preserve-default-config' });
    writeFileSync(defaultConfig, sentinel);

    const workerScript = join(scriptsDir, 'worker-service.cjs');
    const watcherScript = join(scriptsDir, 'transcript-watcher.cjs');
    if (options.echoWorkerArgs) {
      writeFileSync(workerScript, 'console.log(JSON.stringify(process.argv.slice(2)));\n');
    } else {
      writeFileSync(workerScript, 'process.exit(0);\n');
    }

    if (options.withStandaloneWatcher) {
      writeFileSync(
        watcherScript,
        `import(${JSON.stringify(transcriptCliUrl)})\n`
        + '  .then(({ runTranscriptCommand }) => runTranscriptCommand(process.argv[2], process.argv.slice(3)))\n'
        + '  .then((code) => process.exit(code))\n'
        + '  .catch((error) => { console.error(error); process.exit(1); });\n',
      );
    }

    const pathKey = process.env.PATH !== undefined ? 'PATH' : 'Path';
    const existingPath = process.env[pathKey] ?? '';
    const bunDir = dirname(process.execPath);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_WORKER_SCRIPT_PATH: workerScript,
      CLAUDE_MEM_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      [pathKey]: existingPath ? `${bunDir}${delimiter}${existingPath}` : bunDir,
    };

    const run = (cliArgs: string[]) => Bun.spawnSync([process.execPath, npxCliEntry, ...cliArgs], {
      cwd: callerDir,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });

    return { root, callerDir, pluginRoot, defaultConfig, sentinel, run };
  }

  it('forwards --config <path>, --config=<path>, and relative paths end-to-end through npx-cli', () => {
    const { callerDir, pluginRoot, defaultConfig, sentinel, run } = makeFixture({ withStandaloneWatcher: true });
    const absConfig = join(callerDir, 'custom-watch.json');
    const relConfig = join(callerDir, 'relative-watch.json');
    const literalConfig = join(callerDir, '~team.json');
    writeFileSync(absConfig, JSON.stringify({ version: 1, watches: [] }));
    writeFileSync(relConfig, JSON.stringify({ version: 1, watches: [] }));
    writeFileSync(literalConfig, JSON.stringify({ version: 1, watches: [] }));

    for (const [args, expectedPath] of [
      [['transcript', 'watch', '--config', absConfig], absConfig],
      [['transcript', 'watch', `--config=${absConfig}`], absConfig],
      [['transcript', 'watch', '--config', './relative-watch.json'], relConfig],
      [['transcript', 'watch', '--config=./relative-watch.json'], relConfig],
      [['transcript', 'watch', '--config', '~team.json'], literalConfig],
      [['transcript', 'watch', '--config=~team.json'], literalConfig],
    ] as const) {
      const result = run([...args]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toContain(`No active transcript watches in ${expectedPath}`);
      expect(readFileSync(defaultConfig, 'utf-8')).toBe(sentinel);
    }
    expect(existsSync(join(pluginRoot, 'relative-watch.json'))).toBe(false);
    expect(existsSync(join(pluginRoot, '~team.json'))).toBe(false);
  });

  it('propagates missing --config value and unknown flag failures without touching the default config', () => {
    const { defaultConfig, sentinel, run } = makeFixture({ withStandaloneWatcher: true });

    const missing = run(['transcript', 'watch', '--config']);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.toString()).toContain('--config requires a value');
    expect(missing.stderr.toString()).toContain('Usage: claude-mem transcript <init|watch|validate> [--config <path>]');
    expect(readFileSync(defaultConfig, 'utf-8')).toBe(sentinel);

    const unknown = run(['transcript', 'watch', '--unknown']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr.toString()).toContain('Unknown argument: --unknown');
    expect(readFileSync(defaultConfig, 'utf-8')).toBe(sentinel);
  });

  it('forwards transcript watch arguments to worker-service.cjs when transcript-watcher.cjs is absent', () => {
    const { callerDir, run } = makeFixture({ withStandaloneWatcher: false, echoWorkerArgs: true });
    const customConfig = join(callerDir, 'fallback-watch.json');

    const spaceResult = run(['transcript', 'watch', '--config', customConfig]);
    expect(spaceResult.exitCode).toBe(0);
    expect(JSON.parse(spaceResult.stdout.toString().trim())).toEqual([
      'transcript',
      'watch',
      '--config',
      customConfig,
    ]);

    const eqResult = run(['transcript', 'watch', `--config=${customConfig}`]);
    expect(eqResult.exitCode).toBe(0);
    expect(JSON.parse(eqResult.stdout.toString().trim())).toEqual([
      'transcript',
      'watch',
      `--config=${customConfig}`,
    ]);
  });

  it('still rejects unknown transcript subcommands', () => {
    const { run } = makeFixture({ withStandaloneWatcher: false });
    const result = run(['transcript', 'bogus']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('Unknown transcript subcommand: bogus');
  });
});
