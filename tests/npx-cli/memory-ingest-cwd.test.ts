// R5-5: the npx CLI runs the worker script from the plugin root, so
// `npx claude-mem memory ingest` must pass the directory the user ran it in,
// as `adopt` does. Before, the default source was the plugin root's memory dir
// and every run failed with "source not found".
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as spawnModule from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';
import { runMemoryIngestCommand, runStartCommand } from '../../src/npx-cli/commands/runtime.js';

describe('npx claude-mem memory ingest', () => {
  const spies: Array<{ mockRestore(): void }> = [];
  let pluginRoot: string | undefined;
  const originalName = process.env.CLAUDE_CODE_PROJECT_DIR_NAME;

  afterEach(() => {
    if (originalName === undefined) delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
    else process.env.CLAUDE_CODE_PROJECT_DIR_NAME = originalName;
    for (const spy of spies.splice(0)) spy.mockRestore();
    if (pluginRoot) rmSync(pluginRoot, { recursive: true, force: true });
    pluginRoot = undefined;
  });

  function captureLaunch() {
    pluginRoot = mkdtempSync(join(tmpdir(), 'claude-mem-plugin-root-'));
    const workerScript = join(pluginRoot, 'scripts', 'worker-service.cjs');
    mkdirSync(join(pluginRoot, 'scripts'));
    writeFileSync(workerScript, '');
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
    return { spawn, workerScript, root: pluginRoot };
  }

  it('passes the directory the user ran it in as --cwd (R5-5)', () => {
    const { spawn, workerScript } = captureLaunch();
    delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
    runMemoryIngestCommand(['--dry-run']);

    expect(spawn.mock.calls[0][2]?.env).not.toHaveProperty('CLAUDE_CODE_PROJECT_DIR_NAME');
    expect(spawn.mock.calls.map(([, args, options]) => ({ args, cwd: options?.cwd }))).toEqual([{
      // Bun auto-install off: it resolved sharp to a wasm build that froze (#5601).
      args: ['--no-install', workerScript, 'memory', 'ingest', '--cwd', process.cwd(), '--dry-run'],
      cwd: pluginRoot,
    }]);
  });

  it('dry-runs notes in the named Claude Code project directory', () => {
    const { spawn, root } = captureLaunch();
    process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'shared';
    runMemoryIngestCommand(['--dry-run']);
    const [, args, options] = spawn.mock.calls[0];
    const notes = join(root, 'projects', 'shared', 'memory');
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, 'tooling.md'), 'Use Bun for tests.');

    // The reader fixes its config root at import, so it needs a fresh process.
    const cli = join(import.meta.dir, '../../src/services/memory/cli.ts');
    const child = Bun.spawnSync({
      cmd: [process.execPath, '-e', `import { runMemoryCommand } from ${JSON.stringify(cli)};
        process.exitCode = await runMemoryCommand('ingest', ${JSON.stringify(args!.slice(4))});`],
      cwd: root,
      env: { ...options!.env, CLAUDE_CONFIG_DIR: root, DO_NOT_TRACK: '1' },
    });
    expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ exitCode: 0 });
    expect(child.stdout.toString()).toContain('TOTAL: 1 memory dirs → 1 files');
  });

  it('passes the project directory to a live ingest and keeps it out of worker startup', () => {
    const { spawn } = captureLaunch();
    process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'shared';
    runMemoryIngestCommand();
    runStartCommand();
    expect(spawn.mock.calls.map(([, , options]) => options?.env?.CLAUDE_CODE_PROJECT_DIR_NAME))
      .toEqual(['shared', undefined]);
  });
});
