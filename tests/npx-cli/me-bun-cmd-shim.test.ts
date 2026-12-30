// npm's Windows Bun is a bun.cmd shim, and Node refuses to start a .cmd file
// directly: `npx claude-mem me hide` and `me film` died with `spawn EINVAL`.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as toolPath from '../../src/npx-cli/install/tool-path.js';
import * as packagePaths from '../../src/npx-cli/utils/paths.js';
import { runMeFilm } from '../../src/npx-cli/commands/me-film.js';
import { runMeCommand } from '../../src/npx-cli/commands/me.js';

const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';
const SHIM = 'C:\\Users\\Jo Doe\\npm\\bun.cmd';

describe('me commands with a Windows bun.cmd', () => {
  const spies: Array<{ mockRestore(): void }> = [];
  const originalPlatform = process.platform;
  const originalComSpec = process.env.ComSpec;
  let base: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'me bun shim '));
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    process.env.ComSpec = COMSPEC;
    spies.push(
      spyOn(toolPath, 'findBunExecutablePath').mockReturnValue(SHIM),
      spyOn(packagePaths, 'npmPackagePluginDirectory').mockReturnValue(join(base, 'plugin')),
    );
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalComSpec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = originalComSpec;
    for (const spy of spies.splice(0)) spy.mockRestore();
    rmSync(base, { recursive: true, force: true });
  });

  const throughCmd = (...args: string[]) => [
    COMSPEC,
    ['/d', '/s', '/c', `"${[SHIM, ...args].map(arg => `"${arg}"`).join(' ')}"`],
    expect.objectContaining({ windowsVerbatimArguments: true }),
  ];

  it('hides the invitation through cmd.exe', async () => {
    const spawnSync = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: 0 } as never);
    spies.push(spawnSync);

    expect(await runMeCommand(['hide'], { log: () => {}, error: () => {} })).toBe(0);

    expect(spawnSync.mock.calls).toEqual([
      throughCmd('--no-env-file', join(base, 'plugin', 'skills', '2026', 'scripts', 'hide-personal-ai.mjs')),
    ] as never);
  });

  it('fetches the film tools and draws through cmd.exe', async () => {
    const folder = join(base, 'my ai'), kit = join(base, 'kit'), tools = join(base, 'tools');
    const film = join(folder, 'films', 'one-show');
    mkdirSync(film, { recursive: true });
    mkdirSync(join(kit, 'tools'), { recursive: true });
    writeFileSync(join(folder, 'stories.json'), '[{"id":"one-show","cards":[]}]');
    writeFileSync(join(film, 'film.mjs'), '');
    for (const name of ['package.json', 'bun.lock']) writeFileSync(join(kit, 'tools', name), '{}');
    const spawn = spyOn(childProcess, 'spawn').mockImplementation((() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('exit', 0));
      return child;
    }) as never);
    spies.push(spawn);

    const errors: string[] = [];
    const code = await runMeFilm(['look', 'one-show'], {
      folder, kit, tools, log: () => {}, error: line => errors.push(line), page: async () => '',
    });

    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(spawn.mock.calls).toEqual([
      throughCmd('--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts'),
      throughCmd('--no-env-file', join(kit, 'run.mjs'), 'look', join(film, '.look.json')),
    ] as never);
  });
});
