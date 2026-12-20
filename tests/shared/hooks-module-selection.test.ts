import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  applyConfiguredHooksModuleSelection,
  applyHooksModuleSelection,
  parseHooksModuleDisabled,
} from '../../src/shared/hooks-module-selection.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { restoreEnv } from '../helpers/restore-env.js';

let scratch: string;
let root: string;
let original: NodeJS.ProcessEnv;
const shippedHooks = {
  description: 'Claude-mem memory system hooks',
  modules: ['./hooks-module.js'],
  hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'claude-mem' }] }] },
};
const hooksJson = () => join(root, 'hooks', 'hooks.json');
const readHooks = () => JSON.parse(readFileSync(hooksJson(), 'utf-8'));
function makePlugin(path: string, hooks: unknown = shippedHooks): void {
  mkdirSync(join(path, '.claude-plugin'), { recursive: true });
  mkdirSync(join(path, 'hooks'), { recursive: true });
  writeFileSync(join(path, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'claude-mem' }));
  writeFileSync(join(path, 'hooks', 'hooks.json'), JSON.stringify(hooks, null, 2) + '\n');
  writeFileSync(join(path, 'hooks', 'hooks-module.js'), 'export default {}\n');
}
function saveSettings(value: unknown): void {
  writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'settings.json'), JSON.stringify(value));
}
beforeEach(() => {
  original = { ...process.env };
  scratch = mkdtempSync(join(tmpdir(), 'hooks-module-selection-'));
  process.env.CLAUDE_CONFIG_DIR = join(scratch, 'claude');
  process.env.CLAUDE_MEM_DATA_DIR = join(scratch, 'data');
  delete process.env.CLAUDE_MEM_HOOKS_MODULE_DISABLED;
  mkdirSync(process.env.CLAUDE_MEM_DATA_DIR);
  root = join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.3.0');
  makePlugin(root);
});
afterEach(() => {
  restoreEnv(original);
  rmSync(scratch, { recursive: true, force: true });
});

describe('hooks module opt-out setting', () => {
  it('defaults to the hooks module staying on without rewriting hooks.json', () => {
    expect(SettingsDefaultsManager.get('CLAUDE_MEM_HOOKS_MODULE_DISABLED')).toBe('false');
    const before = readFileSync(hooksJson(), 'utf-8');
    expect(applyConfiguredHooksModuleSelection(root)).toBe('unchanged');
    expect(readFileSync(hooksJson(), 'utf-8')).toBe(before);
  });
  for (const [value, expected] of [[undefined, false], ['', false], ['false', false], [' true ', true], ['TRUE', true], [true, true], [false, false]] as const) {
    it(`reads ${JSON.stringify(value)} as ${expected}`, () => {
      expect(parseHooksModuleDisabled(value)).toBe(expected);
    });
  }
  for (const invalid of ['yes', '1', 'on', 1, null, ['true'], {}]) {
    it(`rejects ${JSON.stringify(invalid)}`, () => {
      expect(() => parseHooksModuleDisabled(invalid)).toThrow('CLAUDE_MEM_HOOKS_MODULE_DISABLED must be true or false');
    });
  }
});

describe('applying the opt-out to an installed plugin', () => {
  it('drops the hooks module from hooks.json and keeps every hook', () => {
    saveSettings({ CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'true' });
    expect(applyConfiguredHooksModuleSelection(root)).toBe('removed');
    const hooks = readHooks();
    expect('modules' in hooks).toBe(false);
    expect(hooks.hooks).toEqual(shippedHooks.hooks);
    expect(hooks.description).toBe(shippedHooks.description);
    expect(existsSync(join(root, 'hooks', 'hooks-module.js'))).toBe(true);
    expect(applyConfiguredHooksModuleSelection(root)).toBe('unchanged');
  });
  it('restores the shipped module entry in its place when the setting is turned off again', () => {
    saveSettings({ CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'true' });
    applyConfiguredHooksModuleSelection(root);
    saveSettings({ CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'false' });
    expect(applyConfiguredHooksModuleSelection(root)).toBe('restored');
    expect(readFileSync(hooksJson(), 'utf-8')).toBe(JSON.stringify(shippedHooks, null, 2) + '\n');
    expect(applyConfiguredHooksModuleSelection(root)).toBe('unchanged');
  });
  it('keeps other module entries when dropping its own', () => {
    makePlugin(root, { ...shippedHooks, modules: ['./hooks-module.js', './other.js'] });
    expect(applyHooksModuleSelection(root, true)).toBe('removed');
    expect(readHooks().modules).toEqual(['./other.js']);
    expect(applyHooksModuleSelection(root, false)).toBe('restored');
    expect(readHooks().modules).toEqual(['./hooks-module.js', './other.js']);
  });
  it('lets the environment variable override settings.json, including an empty value', () => {
    saveSettings({ CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'true' });
    process.env.CLAUDE_MEM_HOOKS_MODULE_DISABLED = '';
    expect(applyConfiguredHooksModuleSelection(root)).toBe('unchanged');
    expect(readHooks().modules).toEqual(['./hooks-module.js']);
    process.env.CLAUDE_MEM_HOOKS_MODULE_DISABLED = 'true';
    expect(applyConfiguredHooksModuleSelection(root)).toBe('removed');
  });
  it('leaves hooks.json untouched when the setting is invalid', () => {
    saveSettings({ CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'yes' });
    const before = readFileSync(hooksJson(), 'utf-8');
    expect(() => applyConfiguredHooksModuleSelection(root)).toThrow('must be true or false');
    expect(readFileSync(hooksJson(), 'utf-8')).toBe(before);
  });
  it('does not add a module entry when the install ships no hooks module file', () => {
    makePlugin(root, { description: shippedHooks.description, hooks: shippedHooks.hooks });
    rmSync(join(root, 'hooks', 'hooks-module.js'));
    expect(applyHooksModuleSelection(root, false)).toBe('unchanged');
    expect('modules' in readHooks()).toBe(false);
  });
  it('does nothing when the install has no hooks.json', () => {
    rmSync(join(root, 'hooks'), { recursive: true });
    expect(applyHooksModuleSelection(root, true)).toBe('unchanged');
    expect(existsSync(hooksJson())).toBe(false);
  });
  it('refuses a hooks directory redirected outside the installed copy', () => {
    const outside = join(scratch, 'checkout', 'plugin');
    makePlugin(outside);
    rmSync(join(root, 'hooks'), { recursive: true });
    symlinkSync(join(outside, 'hooks'), join(root, 'hooks'), 'junction');
    expect(() => applyHooksModuleSelection(root, true)).toThrow('symbolic link');
    expect(JSON.parse(readFileSync(join(outside, 'hooks', 'hooks.json'), 'utf-8')).modules).toEqual(['./hooks-module.js']);
  });
  it('stays quiet for a linked hooks directory when nothing has to change', () => {
    const outside = join(scratch, 'checkout', 'plugin');
    makePlugin(outside);
    rmSync(join(root, 'hooks'), { recursive: true });
    symlinkSync(join(outside, 'hooks'), join(root, 'hooks'), 'junction');
    expect(applyHooksModuleSelection(root, false)).toBe('unchanged');
  });
  // A file symbolic link needs a privilege Windows test runners usually lack.
  it.skipIf(process.platform === 'win32')('refuses a hooks.json that is a symbolic link out of the installed copy', () => {
    const outside = join(scratch, 'checkout', 'plugin');
    makePlugin(outside);
    rmSync(hooksJson());
    symlinkSync(join(outside, 'hooks', 'hooks.json'), hooksJson(), 'file');
    expect(() => applyHooksModuleSelection(root, true)).toThrow('symbolic link');
    expect(JSON.parse(readFileSync(join(outside, 'hooks', 'hooks.json'), 'utf-8')).modules).toEqual(['./hooks-module.js']);
  });
  it('refuses to change a plugin outside the installed cache or marketplace copy', () => {
    const checkout = join(scratch, 'checkout', 'plugin');
    makePlugin(checkout);
    expect(() => applyHooksModuleSelection(checkout, true)).toThrow('only modifies an installed');
    expect(JSON.parse(readFileSync(join(checkout, 'hooks', 'hooks.json'), 'utf-8')).modules).toEqual(['./hooks-module.js']);
  });
});
