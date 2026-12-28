import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  NODE_LAUNCHER_SCRIPT_ARG,
  applyConfiguredHooksLauncherSelection,
  clearRecordedLauncherFallback,
  hasRecordedLauncherFallback,
  launcherFallbackMarkerPath,
  parseLauncherMode,
  readLauncherMode,
  recordLauncherFallback,
  rewriteHooksForLauncher,
} from '../../src/shared/hooks-launcher-selection.js';
import { restoreEnv } from '../helpers/restore-env.js';

let scratch: string;
let root: string;
let original: NodeJS.ProcessEnv;
const shippedHooks = {
  description: 'Claude-mem memory system hooks',
  modules: ['./hooks-module.js'],
  hooks: {
    SessionStart: [
      { matcher: 'startup', hooks: [{ type: 'command', command: 'claude-mem', args: ['start'], timeout: 60, async: true }] },
      { matcher: 'startup', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/scripts/ensure-launcher.cjs'], timeout: 300 }] },
    ],
    UserPromptSubmit: [
      { hooks: [{ type: 'command', command: 'claude-mem', args: ['hook', 'claude-code', 'session-init'], timeout: 15 }] },
    ],
  },
};
const hooksJson = () => join(root, 'hooks', 'hooks.json');
const readHooks = () => JSON.parse(readFileSync(hooksJson(), 'utf-8'));
function makePlugin(path: string): void {
  mkdirSync(join(path, '.claude-plugin'), { recursive: true });
  mkdirSync(join(path, 'hooks'), { recursive: true });
  writeFileSync(join(path, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'claude-mem' }));
  writeFileSync(join(path, 'hooks', 'hooks.json'), JSON.stringify(shippedHooks, null, 2) + '\n');
  writeFileSync(join(path, 'hooks', 'hooks-module.js'), 'export default {}\n');
}
function saveSettings(value: unknown): void {
  writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'settings.json'), JSON.stringify(value));
}
beforeEach(() => {
  original = { ...process.env };
  scratch = mkdtempSync(join(tmpdir(), 'hooks-launcher-selection-'));
  process.env.CLAUDE_CONFIG_DIR = join(scratch, 'claude');
  process.env.CLAUDE_MEM_DATA_DIR = join(scratch, 'data');
  delete process.env.CLAUDE_MEM_LAUNCHER;
  mkdirSync(process.env.CLAUDE_MEM_DATA_DIR);
  root = join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.3.0');
  makePlugin(root);
});
afterEach(() => {
  restoreEnv(original);
  rmSync(scratch, { recursive: true, force: true });
});

describe('CLAUDE_MEM_LAUNCHER setting', () => {
  for (const [value, expected] of [[undefined, 'auto'], ['', 'auto'], ['auto', 'auto'], [' compiled ', 'compiled'], ['NODE', 'node']] as const) {
    it(`reads ${JSON.stringify(value)} as ${expected}`, () => {
      expect(parseLauncherMode(value)).toBe(expected);
    });
  }
  for (const invalid of ['yes', '1', 1, null, ['node'], {}]) {
    it(`rejects ${JSON.stringify(invalid)}`, () => {
      expect(() => parseLauncherMode(invalid)).toThrow('CLAUDE_MEM_LAUNCHER must be auto, compiled or node');
    });
  }
});

describe('rewriting the runtime hooks', () => {
  it('runs every claude-mem entry through Node and leaves the ensure-launcher entry alone', () => {
    const { document, changed } = rewriteHooksForLauncher(shippedHooks, 'node');
    expect(changed).toBe(true);
    const hooks = (document as typeof shippedHooks).hooks;
    expect(hooks.SessionStart[0].hooks[0]).toEqual({
      type: 'command', command: 'node', args: [NODE_LAUNCHER_SCRIPT_ARG, 'start'], timeout: 60, async: true,
    });
    expect(hooks.SessionStart[1].hooks[0]).toEqual(shippedHooks.hooks.SessionStart[1].hooks[0]);
    expect(hooks.UserPromptSubmit[0].hooks[0]).toEqual({
      type: 'command', command: 'node',
      args: [NODE_LAUNCHER_SCRIPT_ARG, 'hook', 'claude-code', 'session-init'], timeout: 15,
    });
  });

  it('restores the compiled launcher and keeps unrelated commands and fields', () => {
    const converted = rewriteHooksForLauncher(shippedHooks, 'node').document;
    const { document, changed } = rewriteHooksForLauncher(converted, 'compiled');
    expect(changed).toBe(true);
    expect((document as typeof shippedHooks).hooks).toEqual(shippedHooks.hooks);
    expect((document as typeof shippedHooks).description).toBe(shippedHooks.description);
  });

  it('does not report a change when the entries already use that mode', () => {
    expect(rewriteHooksForLauncher(shippedHooks, 'compiled').changed).toBe(false);
    const converted = rewriteHooksForLauncher(shippedHooks, 'node').document;
    expect(rewriteHooksForLauncher(converted, 'node').changed).toBe(false);
  });
});

describe('applying the selection to an installed plugin', () => {
  it('converts hooks.json for an explicit node choice and is idempotent', () => {
    saveSettings({ CLAUDE_MEM_LAUNCHER: 'node' });
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'node', changed: true });
    const first = readFileSync(hooksJson(), 'utf-8');
    expect(first).toContain(NODE_LAUNCHER_SCRIPT_ARG);
    expect(first).toContain('"command": "node"');
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'node', changed: false });
    expect(readFileSync(hooksJson(), 'utf-8')).toBe(first);
  });

  it('restores the compiled launcher when the setting returns to compiled', () => {
    saveSettings({ CLAUDE_MEM_LAUNCHER: 'node' });
    applyConfiguredHooksLauncherSelection(root);
    saveSettings({ CLAUDE_MEM_LAUNCHER: 'compiled' });
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'compiled', changed: true });
    expect(readHooks()).toEqual(shippedHooks);
  });

  it('uses the recorded fallback in auto mode and clears it for an explicit compiled choice', () => {
    recordLauncherFallback('Smart App Control blocked the probe');
    expect(existsSync(launcherFallbackMarkerPath())).toBe(true);
    expect(readLauncherMode()).toBe('node');
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'node', changed: true });

    saveSettings({ CLAUDE_MEM_LAUNCHER: 'compiled' });
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'compiled', changed: true });
    expect(hasRecordedLauncherFallback()).toBe(false);
    expect(readHooks()).toEqual(shippedHooks);
  });

  it('lets the environment override settings.json', () => {
    saveSettings({ CLAUDE_MEM_LAUNCHER: 'node' });
    process.env.CLAUDE_MEM_LAUNCHER = 'compiled';
    expect(applyConfiguredHooksLauncherSelection(root)).toEqual({ mode: 'compiled', changed: false });
    expect(readHooks()).toEqual(shippedHooks);
  });

  it('leaves hooks.json untouched when the setting is invalid', () => {
    saveSettings({ CLAUDE_MEM_LAUNCHER: 'yes' });
    const before = readFileSync(hooksJson(), 'utf-8');
    expect(() => applyConfiguredHooksLauncherSelection(root)).toThrow('CLAUDE_MEM_LAUNCHER must be auto, compiled or node');
    expect(readFileSync(hooksJson(), 'utf-8')).toBe(before);
  });

  it('can clear a recorded fallback without touching the hooks', () => {
    recordLauncherFallback('blocked');
    clearRecordedLauncherFallback();
    expect(hasRecordedLauncherFallback()).toBe(false);
    expect(readLauncherMode()).toBe('compiled');
  });
});
