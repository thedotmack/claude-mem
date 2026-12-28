import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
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
let spawn: ReturnType<typeof spyOn>;

function fakeChild(code = 0, diagnostic = '') {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 12345,
    exitCode: null as number | null,
    signalCode: null,
    kill: () => true,
  });
  queueMicrotask(() => {
    if (diagnostic) child.stderr.write(diagnostic);
    child.exitCode = code;
    child.emit('close', code, null);
  });
  return child as unknown as childProcess.ChildProcess;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'install bun shim '));
  writeFileSync(join(root, 'package.json'), '{}');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  process.env.ComSpec = COMSPEC;
  spawn = spyOn(childProcess, 'spawn').mockImplementation((() => fakeChild()) as typeof childProcess.spawn);
  exec = spyOn(childProcess, 'execFile').mockImplementation(((command, args, options, callback) => {
    callback(null, '', '');
    return {};
  }) as typeof childProcess.execFile);
});

afterEach(() => {
  exec.mockRestore();
  spawn.mockRestore();
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  if (originalComSpec === undefined) delete process.env.ComSpec;
  else process.env.ComSpec = originalComSpec;
  rmSync(root, { recursive: true, force: true });
});

describe('installer Bun invocation', () => {
  it('routes an npm shim with spaces through cmd.exe and preserves install flags', async () => {
    await installPluginDependencies(root, shim);
    const [command, args, options] = spawn.mock.calls[0];
    expect(command).toBe(COMSPEC);
    expect(args).toEqual(['/d', '/s', '/c', '"'+ [shim, ...flags].map(v => '"'+v+'"').join(' ') + '"']);
    expect(options).toMatchObject({ cwd: root, windowsVerbatimArguments: true, windowsHide: true });
  });

  it('preserves the optional workspace invocation', async () => {
    await installPluginDependencies(root, shim, { optional: true });
    expect(spawn.mock.calls[0][1]).toEqual(['/d', '/s', '/c', '"'+ [shim, ...flags.slice(0, 3)].map(v => '"'+v+'"').join(' ') + '"']);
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

  it('bounds captured output and waits for tree cleanup before rejecting', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: 12345,
      exitCode: null as number | null,
      signalCode: null,
      kill: () => { throw new Error('wrapper must not be killed before taskkill'); },
    });
    spawn.mockImplementationOnce((() => child) as typeof childProcess.spawn);
    let completeKill: (() => void) | undefined;
    exec.mockImplementationOnce(((command, args, options, callback) => {
      expect(command).toMatch(/taskkill\.exe$/i);
      expect(args).toEqual(['/PID', '12345', '/T', '/F']);
      completeKill = () => callback(null, '', '');
      return {};
    }) as typeof childProcess.execFile);
    let rejected = false;
    const result = installPluginDependencies(root, shim).catch(error => {
      rejected = true;
      return error;
    });
    child.stdout.write(Buffer.alloc(16 * 1024 * 1024 + 1));
    expect(completeKill).toBeDefined();
    child.exitCode = 1;
    child.emit('close', 1, null);
    await Promise.resolve();
    expect(rejected).toBe(false);
    completeKill!();
    expect((await result).message).toContain('stdout exceeded Bun install maxBuffer');
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  });

  it('still reports subprocess failures with diagnostics', async () => {
    spawn.mockImplementationOnce((() => fakeChild(1, 'diagnostic')) as typeof childProcess.spawn);
    await expect(installPluginDependencies(root, shim)).rejects.toThrow('stderr: diagnostic');
  });
});
