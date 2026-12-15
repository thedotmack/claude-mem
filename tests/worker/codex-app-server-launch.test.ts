import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';
import { buildCodexAppServerLaunch } from '../../src/services/worker/CodexAppServerClient.js';

/**
 * Points $PATH at an empty scratch directory so no real codex is found
 * there, and returns a restore function. Used by the POSIX tests that need
 * to control whether PATH resolves the bare name.
 */
function isolatePath(): () => void {
  const empty = mkdtempSync(join(tmpdir(), 'codex-launch-empty-path-'));
  const previous = process.env.PATH;
  process.env.PATH = empty;
  return () => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    rmSync(empty, { recursive: true, force: true });
  };
}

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

  it('resolves a bare codex on POSIX through common install locations when PATH has none', () => {
    const restore = isolatePath();
    try {
      const resolved = buildCodexAppServerLaunch('codex', 'darwin', () => null, () => '/opt/homebrew/bin/codex');
      expect(resolved.command).toBe('/opt/homebrew/bin/codex');
      expect(resolved.args).toEqual(['app-server', '--listen', 'stdio://']);
      expect(resolved.windowsVerbatimArguments).toBeUndefined();
    } finally {
      restore();
    }
  });

  it('keeps the bare name on POSIX when neither PATH nor a common location matches', () => {
    const restore = isolatePath();
    try {
      const launch = buildCodexAppServerLaunch('codex', 'linux', () => null, () => null);
      expect(launch.command).toBe('codex');
      expect(launch.args).toEqual(['app-server', '--listen', 'stdio://']);
    } finally {
      restore();
    }
  });

  it('keeps the bare name on POSIX when PATH already resolves codex, even though a common location matches', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'codex-launch-path-'));
    const shim = join(scratch, 'codex');
    writeFileSync(shim, '#!/bin/sh\nexit 0\n');
    chmodSync(shim, 0o755);
    const restore = isolatePath();
    process.env.PATH = `${scratch}${delimiter}${process.env.PATH ?? ''}`;
    try {
      let commonPathsProbed = false;
      const launch = buildCodexAppServerLaunch('codex', 'linux', () => null, () => {
        commonPathsProbed = true;
        return '/opt/homebrew/bin/codex';
      });
      expect(commonPathsProbed).toBe(false);
      expect(launch.command).toBe('codex');
      expect(launch.args).toEqual(['app-server', '--listen', 'stdio://']);
    } finally {
      restore();
    }
  });

  it('does not probe common locations for an explicit path on POSIX', () => {
    let probed = false;
    const launch = buildCodexAppServerLaunch('/usr/local/bin/codex', 'linux', () => null, () => {
      probed = true;
      return '/opt/homebrew/bin/codex';
    });
    expect(probed).toBe(false);
    expect(launch.command).toBe('/usr/local/bin/codex');
  });
});
