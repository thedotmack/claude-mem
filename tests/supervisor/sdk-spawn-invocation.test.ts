import { describe, it, expect } from 'bun:test';
import { buildSdkSpawnInvocation } from '../../src/supervisor/process-registry.js';

describe('SDK spawn invocation on Windows', () => {
  it('routes a .cmd command through cmd.exe with per-argument quoting', () => {
    const invocation = buildSdkSpawnInvocation('C:\\tools\\claude.cmd', ['--flag', 'a&b|(c)'], 'win32');

    expect(invocation.command.toLowerCase()).toContain('cmd');
    expect(invocation.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(invocation.windowsVerbatimArguments).toBe(true);

    const payload = invocation.args[3];
    expect(payload).toContain('"C:\\tools\\claude.cmd"');
    expect(payload).toContain('"a&b|(c)"');
  });

  it('spawns a native executable directly, with no shell wrapper', () => {
    const invocation = buildSdkSpawnInvocation('C:\\tools\\claude.exe', ['--flag'], 'win32');

    expect(invocation.command).toBe('C:\\tools\\claude.exe');
    expect(invocation.args).toEqual(['--flag']);
    expect(invocation.windowsVerbatimArguments).toBe(false);
  });
});