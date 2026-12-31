import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { applyConfiguredPreToolGuardHookSelection } from '../../src/shared/pre-tool-guard-hook-selection.js';
import { rewriteHooksForLauncher } from '../../src/shared/hooks-launcher-selection.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { restoreEnv } from '../helpers/restore-env.js';

const shippedHooksPath = join(import.meta.dir, '../../plugin/hooks/hooks.json');
const shippedHooks = readFileSync(shippedHooksPath, 'utf-8');

let scratch: string;
let root: string;
let original: NodeJS.ProcessEnv;
const installedHooksPath = () => join(root, 'hooks', 'hooks.json');
const installed = () => JSON.parse(readFileSync(installedHooksPath(), 'utf-8'));
const save = (value: unknown) => writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'settings.json'), JSON.stringify({ CLAUDE_MEM_PRE_TOOL_GUARD: value }));

beforeEach(() => {
  original = { ...process.env };
  scratch = mkdtempSync(join(tmpdir(), 'pre-tool-guard-selection-'));
  process.env.CLAUDE_CONFIG_DIR = join(scratch, 'claude');
  process.env.CLAUDE_MEM_DATA_DIR = join(scratch, 'data');
  delete process.env.CLAUDE_MEM_PRE_TOOL_GUARD;
  mkdirSync(process.env.CLAUDE_MEM_DATA_DIR);
  root = join(process.env.CLAUDE_CONFIG_DIR, 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.3.0');
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, 'hooks'));
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'claude-mem' }));
  writeFileSync(installedHooksPath(), shippedHooks);
});
afterEach(() => {
  restoreEnv(original);
  rmSync(scratch, { recursive: true, force: true });
});

describe('Edit memory guard hook selection', () => {
  it('ships no hook that makes a tool call wait on it, and adds none by default', () => {
    expect(SettingsDefaultsManager.get('CLAUDE_MEM_PRE_TOOL_GUARD')).toBe('false');
    expect(shippedHooks).not.toContain('pre-tool-guard');
    for (const value of [undefined, false, 'false', '', 'TRUE', 'yes', 1, '1']) {
      if (value !== undefined) save(value);
      expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(false);
      expect(readFileSync(installedHooksPath(), 'utf-8')).toBe(shippedHooks);
    }
  });

  it('adds one edit hook when on, and puts the shipped file back when off', () => {
    save('true');
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    expect(installed().hooks.PreToolUse).toEqual([
      ...JSON.parse(shippedHooks).hooks.PreToolUse,
      {
        matcher: '^(Edit|Write|MultiEdit)$',
        hooks: [{ type: 'command', command: 'claude-mem', args: ['hook', 'claude-code', 'pre-tool-guard'], timeout: 5 }],
      },
    ]);
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(false);

    save('false');
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    expect(installed()).toEqual(JSON.parse(shippedHooks));
  });

  it('still finds its hook after the Node launcher rewrote it', () => {
    save('true');
    applyConfiguredPreToolGuardHookSelection(root);
    const rewritten = rewriteHooksForLauncher(installed(), 'node').document;
    writeFileSync(installedHooksPath(), JSON.stringify(rewritten));
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(false);
    expect(installed().hooks.PreToolUse.at(-1).hooks[0].command).toBe('node');
    save('false');
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    expect(installed()).toEqual(rewriteHooksForLauncher(JSON.parse(shippedHooks), 'node').document);
  });

  it('honors wrapped boolean settings and explicit environment overrides', () => {
    writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_PRE_TOOL_GUARD: false, env: { CLAUDE_MEM_PRE_TOOL_GUARD: true },
    }));
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    process.env.CLAUDE_MEM_PRE_TOOL_GUARD = '';
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    expect(installed()).toEqual(JSON.parse(shippedHooks));
  });

  it('preserves unrelated commands even with the same matcher and event argument', () => {
    const custom = installed();
    custom.hooks.PreToolUse.push({
      matcher: '^(Edit|Write|MultiEdit)$',
      hooks: [{ type: 'command', command: 'other', args: ['hook', 'claude-code', 'pre-tool-guard'] }],
    });
    writeFileSync(installedHooksPath(), JSON.stringify(custom));
    save(true);
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    save(false);
    expect(applyConfiguredPreToolGuardHookSelection(root)).toBe(true);
    expect(installed()).toEqual(custom);
  });

  it('leaves an invalid event list untouched', () => {
    const invalid = JSON.stringify({ hooks: { PreToolUse: {} } });
    writeFileSync(installedHooksPath(), invalid);
    save(true);
    expect(() => applyConfiguredPreToolGuardHookSelection(root)).toThrow('PreToolUse entry that is not a list');
    expect(readFileSync(installedHooksPath(), 'utf8')).toBe(invalid);
  });

  it('never edits a copy that is not an installed plugin', () => {
    save('true');
    const checkout = join(scratch, 'checkout');
    mkdirSync(join(checkout, 'hooks'), { recursive: true });
    writeFileSync(join(checkout, 'hooks', 'hooks.json'), shippedHooks);
    expect(() => applyConfiguredPreToolGuardHookSelection(checkout)).toThrow('only modifies an installed claude-mem');
    expect(readFileSync(join(checkout, 'hooks', 'hooks.json'), 'utf-8')).toBe(shippedHooks);
  });
});
