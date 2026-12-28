import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { sessionLauncherHealSkipped } from '../../src/cli/heal-session-launcher.js';

const HEAL_MODULE = join(import.meta.dir, '../../src/cli/heal-session-launcher.ts');

describe('session launcher heal skip', () => {
  it('skips when the skip env is set', () => {
    expect(sessionLauncherHealSkipped({ CLAUDE_MEM_HOOK_LAUNCHER_HEAL: '0' }, '/Users/me')).toBe(true);
  });

  it('skips under bun test so a suite cannot recompile the machine launcher', () => {
    expect(sessionLauncherHealSkipped({ NODE_ENV: 'test' }, '/Users/me')).toBe(true);
  });

  it('skips when HOME is a temp directory', () => {
    expect(sessionLauncherHealSkipped({}, join(tmpdir(), 'home'))).toBe(true);
  });

  it('runs for a real session', () => {
    expect(sessionLauncherHealSkipped({}, '/Users/me')).toBe(false);
  });
});

describe('starting the launcher heal', () => {
  it('does not end the hook when node is missing', () => {
    // A child process, because an unhandled spawn error ends the process it happens in.
    const hook = spawnSync(process.execPath, ['-e', `
      const { startLauncherHeal } = await import(${JSON.stringify(HEAL_MODULE)});
      startLauncherHeal('claude-mem-no-such-node', 'ensure-launcher.cjs', '/plugin');
      await new Promise(resolve => setTimeout(resolve, 200));
      console.log('hook continued');
    `], { encoding: 'utf-8', env: { ...process.env, CLAUDE_MEM_DATA_DIR: join(tmpdir(), 'claude-mem-heal-test') } });
    expect(hook.stdout).toContain('hook continued');
    expect(hook.status).toBe(0);
  });
});
