import { describe, expect, it } from 'bun:test';
import { tmpdir } from 'os';
import { join } from 'path';
import { sessionLauncherHealSkipped } from '../../src/cli/heal-session-launcher.js';

describe('session launcher heal skip', () => {
  it('skips when the skip env is set', () => {
    expect(sessionLauncherHealSkipped({ CLAUDE_MEM_HOOK_LAUNCHER_HEAL: '0' }, ['hook-service.cjs'], '/Users/me')).toBe(true);
  });

  it('skips under bun test so a suite cannot recompile the machine launcher', () => {
    expect(sessionLauncherHealSkipped({}, ['bun', 'test', 'tests/hook-command.test.ts'], '/Users/me')).toBe(true);
  });

  it('skips when HOME is a temp directory', () => {
    expect(sessionLauncherHealSkipped({}, ['hook-service.cjs', 'hook', 'codex', 'context'], join(tmpdir(), 'home'))).toBe(true);
  });

  it('runs for a real Codex context hook', () => {
    expect(sessionLauncherHealSkipped({}, ['/plugin/scripts/hook-service.cjs', 'hook', 'codex', 'context'], '/Users/me')).toBe(false);
  });
});
