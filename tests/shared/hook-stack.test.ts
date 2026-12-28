import { describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  describeHookStack,
  hookStackMatches,
  hookStackProblems,
  type HookStack,
} from '../../src/shared/hook-stack.js';
import { parseLauncherProtocolFromBundle, readInstalledLauncherProtocol } from '../../src/shared/installed-launcher.js';

function stack(overrides: Partial<HookStack> = {}): HookStack {
  return {
    pluginRoot: '/plugin',
    pluginVersion: '17.20.4',
    expectedProtocol: 9,
    launcherPath: '/bin/claude-mem',
    launcherProtocol: 9,
    launcherMode: 'compiled',
    workerVersion: '17.20.4',
    ...overrides,
  };
}

describe('hook stack', () => {
  it('reads the protocol file the plugin build writes', () => {
    const root = mkdtempSync(join(tmpdir(), 'hook-stack-'));
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts', 'launcher-protocol'), '9\n');
    try {
      expect(readInstalledLauncherProtocol(root)).toBe(9);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('falls back to the protocol baked into an older ensure-launcher bundle', () => {
    expect(parseLauncherProtocolFromBundle('if(H.protocol!==9){throw new Error(`expected ${9}`)}')).toBe(9);
  });

  it('matches when plugin, worker and launcher protocol agree', () => {
    expect(hookStackMatches(stack())).toBe(true);
    expect(describeHookStack(stack())).toContain('launcher protocol 9');
  });

  it('names a stale launcher protocol', () => {
    const problems = hookStackProblems(stack({ launcherProtocol: 8 }));
    expect(problems).toEqual([
      'the hook launcher speaks protocol 8, and the installed plugin expects 9',
    ]);
  });

  it('names a worker that is older than the installed plugin', () => {
    const problems = hookStackProblems(stack({ workerVersion: '17.20.1' }));
    expect(problems).toEqual([
      'the worker is 17.20.1, and the installed plugin is 17.20.4',
    ]);
  });

  it('does not invent a mismatch when the worker or launcher did not answer', () => {
    expect(hookStackMatches(stack({ workerVersion: null, launcherProtocol: null }))).toBe(true);
  });

  it('skips the compiled launcher check in Node launcher mode', () => {
    expect(hookStackMatches(stack({ launcherMode: 'node', launcherProtocol: 8 }))).toBe(true);
  });
});
