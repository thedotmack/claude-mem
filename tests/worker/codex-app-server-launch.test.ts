import { describe, expect, it } from 'bun:test';
import { isMissingStoreCli, storeCliFromPackageRoots } from '../../src/services/worker/codex-windows-store.js';
import {
  buildCodexAppServerLaunch,
  resolveCodexAppServerCommand,
} from '../../src/services/worker/CodexAppServerClient.js';

describe('Codex app-server launch', () => {
  it('launches Windows command shims through cmd.exe without shell mode', () => {
    const launch = buildCodexAppServerLaunch('codex', 'win32', () => 'C:\\Program Files\\Codex\\codex.cmd');
    expect(launch.command).toBe(process.env.ComSpec ?? 'cmd.exe');
    expect(launch.args).toEqual([
      '/d', '/s', '/c',
      '""C:\\Program Files\\Codex\\codex.cmd" "app-server" "--listen" "stdio://""',
    ]);
    expect(launch.windowsVerbatimArguments).toBe(true);
    expect(buildCodexAppServerLaunch('codex', 'win32', () => null, undefined, () => null).args[3]).toContain('codex.cmd');
    expect(buildCodexAppServerLaunch('C:\\Codex\\codex.exe', 'win32').command).toBe('C:\\Codex\\codex.exe');
  });

  it('fingerprints a Windows .cmd shim itself, not the cmd.exe wrapper', () => {
    const configured = 'C:\\Tools\\Codex\\codex.cmd';
    expect(resolveCodexAppServerCommand(configured, 'win32', () => null)).toBe(configured);
    expect(buildCodexAppServerLaunch(configured, 'win32', () => null).command).toBe(process.env.ComSpec ?? 'cmd.exe');

    const found = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd';
    expect(resolveCodexAppServerCommand('codex', 'win32', () => found)).toBe(found);
  });

  it('resolves a bare codex on POSIX to what the resolver finds', () => {
    const launch = buildCodexAppServerLaunch('codex', 'darwin', () => null, () => '/Users/tester/.local/bin/codex');
    expect(launch.command).toBe('/Users/tester/.local/bin/codex');
    expect(launch.args).toEqual(['app-server', '--listen', 'stdio://']);
    expect(launch.windowsVerbatimArguments).toBeUndefined();
  });

  it('keeps the bare name on POSIX when the resolver finds nothing', () => {
    const launch = buildCodexAppServerLaunch('codex', 'linux', () => null, command => command);
    expect(launch.command).toBe('codex');
    expect(launch.args).toEqual(['app-server', '--listen', 'stdio://']);
  });

  it('keeps custom paths and prefers an existing Windows command to a Store lookup', () => {
    let lookups = 0;
    const count = () => { lookups++; return '/opt/homebrew/bin/codex'; };
    expect(buildCodexAppServerLaunch('/usr/local/bin/codex', 'linux', count, count).command).toBe('/usr/local/bin/codex');
    expect(resolveCodexAppServerCommand('C:\\Codex\\codex.exe', 'win32', count, count, count)).toBe('C:\\Codex\\codex.exe');
    expect(resolveCodexAppServerCommand('codex', 'win32', () => 'D:\\bin\\codex.cmd', count, count)).toBe('D:\\bin\\codex.cmd');
    expect(lookups).toBe(0);
  });

  const store = (version: string) =>
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_' + version + '_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
  const previous = store('0.0.0.1');
  const current = store('0.0.0.2');

  it('keeps existing and inaccessible Store pins, following only ENOENT', () => {
    const fail = (code: string) => () => { throw Object.assign(new Error(), { code }); };
    expect(isMissingStoreCli(previous, () => ({}))).toBe(false);
    expect(isMissingStoreCli(previous, fail('EACCES'))).toBe(false);
    expect(isMissingStoreCli(previous, fail('EPERM'))).toBe(false);
    expect(isMissingStoreCli(previous.replaceAll('\\', '/'), fail('ENOENT'))).toBe(true);
  });

  it('only probes the expected package family and skips missing executables', () => {
    const root = (path: string) => path.split('\\app\\resources\\')[0];
    const other = root(current).replace('2p2nqsd0c76g0', 'otherpublisher');
    const output = [other, '.\\relative', root(previous), root(current), ''].join('\r\n');
    const probes: string[] = [];
    expect(storeCliFromPackageRoots(output, path => {
      probes.push(path);
      return path === current;
    })).toBe(current);
    expect(probes).toEqual([previous, current]);
    expect(storeCliFromPackageRoots(output, () => false)).toBeNull();
  });

  it('launches the registered Store CLI directly when PATH has no codex', () => {
    const launch = buildCodexAppServerLaunch('codex', 'win32', () => null, undefined, () => current);
    expect(launch.command).toBe(current);
    expect(launch.args).toEqual(['app-server', '--listen', 'stdio://']);
    expect(launch.windowsVerbatimArguments).toBeUndefined();
  });

  it('re-resolves only a missing versioned Store path, without switching to a PATH shim', () => {
    const noPath = () => { throw new Error('unexpected PATH lookup'); };
    expect(resolveCodexAppServerCommand(previous, 'win32', noPath, noPath, () => current)).toBe(current);
    expect(resolveCodexAppServerCommand(previous, 'win32', noPath, noPath, () => null)).toBe(previous);
    for (const custom of [
      previous.replace('2p2nqsd0c76g0', 'otherpublisher'),
      previous.replace('WindowsApps', 'Developer'),
      previous.replace('codex.exe', 'codex.cmd'),
    ]) {
      expect(resolveCodexAppServerCommand(custom, 'win32', noPath, noPath, noPath)).toBe(custom);
    }
    expect(resolveCodexAppServerCommand(previous, 'linux', noPath, noPath, noPath)).toBe(previous);
  });
});
