import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPluginDependencies } from '../../src/npx-cli/install/setup-runtime.js';

const originalPlatform = process.platform;
const originalComSpec = process.env.ComSpec;
const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';
const shim = 'C:\\Users\\Jo Doe\\npm\\bun.cmd';
const flags = ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', 'claude-mem-plugin'];
let root: string;
let exec: ReturnType<typeof spyOn>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'install bun shim '));
  writeFileSync(join(root, 'package.json'), '{}');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.env.ComSpec = COMSPEC;
  exec = spyOn(childProcess, 'execFile').mockImplementation(((command, args, options, callback) => {
    callback(null, '', '');
    return {};
  }) as typeof childProcess.execFile);
});

afterEach(() => {
  exec.mockRestore();
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  if (originalComSpec === undefined) delete process.env.ComSpec;
  else process.env.ComSpec = originalComSpec;
  rmSync(root, { recursive: true, force: true });
});

describe('installer Bun invocation', () => {
  it('routes an npm shim with spaces through cmd.exe and preserves install flags', async () => {
    await installPluginDependencies(root, shim);
    const [command, args, options] = exec.mock.calls[0];
    expect(command).toBe(COMSPEC);
    expect(args).toEqual(['/d', '/s', '/c', '"'+ [shim, ...flags].map(v => '"'+v+'"').join(' ') + '"']);
    expect(options).toMatchObject({ cwd: root, windowsVerbatimArguments: true, maxBuffer: 16 * 1024 * 1024 });
  });

  it('preserves the optional workspace invocation', async () => {
    await installPluginDependencies(root, shim, { optional: true });
    expect(exec.mock.calls[0][1]).toEqual(['/d', '/s', '/c', '"'+ [shim, ...flags.slice(0, 3)].map(v => '"'+v+'"').join(' ') + '"']);
  });

  it('does not wrap native Windows executables', async () => {
    const native = 'C:\\bun\\bun.exe';
    await installPluginDependencies(root, native);
    expect(exec.mock.calls[0][0]).toBe(native);
    expect(exec.mock.calls[0][1]).toEqual(flags);
    expect(exec.mock.calls[0][2].windowsVerbatimArguments ?? false).toBe(false);
  });

  it('does not wrap POSIX Bun', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    await installPluginDependencies(root, '/opt/bun');
    expect(exec.mock.calls[0][0]).toBe('/opt/bun');
    expect(exec.mock.calls[0][1]).toEqual(flags);
  });

  it('still reports subprocess failures with diagnostics', async () => {
    exec.mockImplementationOnce(((command, args, options, callback) => {
      callback(new Error('dependency install failed'), 'output', 'diagnostic');
      return {};
    }) as typeof childProcess.execFile);
    await expect(installPluginDependencies(root, shim)).rejects.toThrow('stderr: diagnostic');
  });
});
