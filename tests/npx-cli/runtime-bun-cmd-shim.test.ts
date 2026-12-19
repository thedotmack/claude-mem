// npm's Windows Bun is a bun.cmd shim, and Node refuses to start a .cmd file
// directly: `npx claude-mem start` and `hook` died with `spawn EINVAL` (#3604).
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as spawnModule from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';
import { runHookCommand, runStartCommand } from '../../src/npx-cli/commands/runtime.js';

const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';

describe('runtime commands with a Windows Bun', () => {
  const spies: Array<{ mockRestore(): void }> = [];
  const originalPlatform = process.platform;
  const originalComSpec = process.env.ComSpec;
  let pluginRoot: string;
  let workerScript: string;

  beforeEach(() => {
    pluginRoot = mkdtempSync(join(tmpdir(), 'runtime bun shim '));
    workerScript = join(pluginRoot, 'scripts', 'worker-service.cjs');
    mkdirSync(join(pluginRoot, 'scripts'));
    writeFileSync(workerScript, '');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    process.env.ComSpec = COMSPEC;
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalComSpec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = originalComSpec;
    for (const spy of spies.splice(0)) spy.mockRestore();
    rmSync(pluginRoot, { recursive: true, force: true });
  });

  function launchWith(bunPath: string, run: () => void) {
    const spawn = spyOn(spawnModule, 'spawnHidden').mockReturnValue(new EventEmitter() as never);
    spies.push(
      spawn,
      spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue({ root: pluginRoot, version: 'test', missingDependencies: [] }),
      spyOn(setupRuntime, 'getBunPath').mockReturnValue(bunPath),
    );
    run();
    const [command, args, options] = spawn.mock.calls[0];
    return { command, args, verbatim: options?.windowsVerbatimArguments ?? false };
  }

  const shim = 'C:\\Users\\Jo Doe\\npm\\bun.cmd';

  it('starts the worker through cmd.exe when Bun is a .cmd shim', () => {
    expect(launchWith(shim, () => runStartCommand())).toEqual({
      command: COMSPEC,
      args: ['/d', '/s', '/c', `""${shim}" "--no-install" "${workerScript}" "start""`],
      verbatim: true,
    });
  });

  it('forwards a hook through cmd.exe when Bun is a .cmd shim', () => {
    expect(launchWith(shim, () => runHookCommand(['claude-code', 'context', '--cwd', 'C:\\my project']))).toEqual({
      command: COMSPEC,
      args: ['/d', '/s', '/c', `""${shim}" "${workerScript}" "hook" "claude-code" "context" "--cwd" "C:\\my project""`],
      verbatim: true,
    });
  });

  it('still starts bun.exe directly', () => {
    expect(launchWith('C:\\bun\\bun.exe', () => runStartCommand())).toEqual({
      command: 'C:\\bun\\bun.exe',
      args: ['--no-install', workerScript, 'start'],
      verbatim: false,
    });
  });
});
