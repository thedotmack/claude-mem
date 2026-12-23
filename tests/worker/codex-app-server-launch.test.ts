import { describe, expect, it } from 'bun:test';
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
    expect(buildCodexAppServerLaunch('codex', 'win32', () => null).args[3]).toContain('codex.cmd');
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

  it('never looks up an explicit path', () => {
    let lookups = 0;
    const count = () => { lookups++; return '/opt/homebrew/bin/codex'; };
    expect(buildCodexAppServerLaunch('/usr/local/bin/codex', 'linux', count, count).command).toBe('/usr/local/bin/codex');
    expect(resolveCodexAppServerCommand('C:\\Codex\\codex.exe', 'win32', count, count)).toBe('C:\\Codex\\codex.exe');
    expect(lookups).toBe(0);
  });
});
