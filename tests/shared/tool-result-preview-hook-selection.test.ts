import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { applyConfiguredToolResultPreviewHookSelection } from '../../src/shared/tool-result-preview-hook-selection.js';
import { rewriteHooksForLauncher } from '../../src/shared/hooks-launcher-selection.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { restoreEnv } from '../helpers/restore-env.js';

const shippedHooksPath = join(import.meta.dir, '../../plugin/hooks/hooks.json');
const shippedHooks = readFileSync(shippedHooksPath, 'utf-8');

let scratch: string;
let root: string;
let original: NodeJS.ProcessEnv;
const installedHooksPath = () => join(root, 'hooks', 'hooks.json');
const bashGroups = () => JSON.parse(readFileSync(installedHooksPath(), 'utf-8')).hooks.PostToolUse.filter((group: { matcher: string }) => group.matcher === '^Bash$');
const save = (value: unknown) => writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'settings.json'), JSON.stringify({ CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED: value }));

beforeEach(() => {
  original = { ...process.env };
  scratch = mkdtempSync(join(tmpdir(), 'tool-result-preview-selection-'));
  process.env.CLAUDE_CONFIG_DIR = join(scratch, 'claude');
  process.env.CLAUDE_MEM_DATA_DIR = join(scratch, 'data');
  delete process.env.CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED;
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

describe('Bash result preview hook selection', () => {
  it('ships no hook that makes a tool call wait on it, and adds none by default', () => {
    expect(SettingsDefaultsManager.get('CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED')).toBe('false');
    expect(shippedHooks).not.toContain('tool-result-preview');
    for (const value of [undefined, 'false', '', 'TRUE', 'yes']) {
      if (value !== undefined) save(value);
      expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(false);
      expect(readFileSync(installedHooksPath(), 'utf-8')).toBe(shippedHooks);
    }
  });

  it('adds one Bash hook when on, and puts the shipped file back when off', () => {
    save('true');
    expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(true);
    expect(bashGroups()).toEqual([{ matcher: '^Bash$', hooks: [{ type: 'command', command: 'claude-mem', args: ['hook', 'claude-code', 'tool-result-preview'], timeout: 10 }] }]);
    expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(false);

    save('false');
    expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(true);
    expect(JSON.parse(readFileSync(installedHooksPath(), 'utf-8'))).toEqual(JSON.parse(shippedHooks));
  });

  it('still finds its hook after the Node launcher rewrote it', () => {
    save('true');
    applyConfiguredToolResultPreviewHookSelection(root);
    const rewritten = rewriteHooksForLauncher(JSON.parse(readFileSync(installedHooksPath(), 'utf-8')), 'node').document;
    writeFileSync(installedHooksPath(), JSON.stringify(rewritten));
    expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(false);
    expect(bashGroups()[0].hooks[0].command).toBe('node');
    save('false');
    expect(applyConfiguredToolResultPreviewHookSelection(root)).toBe(true);
    expect(bashGroups()).toEqual([]);
  });

  it('never edits a copy that is not an installed plugin', () => {
    save('true');
    const checkout = join(scratch, 'checkout');
    mkdirSync(join(checkout, 'hooks'), { recursive: true });
    writeFileSync(join(checkout, 'hooks', 'hooks.json'), shippedHooks);
    expect(() => applyConfiguredToolResultPreviewHookSelection(checkout)).toThrow('only modifies an installed claude-mem');
    expect(readFileSync(join(checkout, 'hooks', 'hooks.json'), 'utf-8')).toBe(shippedHooks);
    expect(existsSync(shippedHooksPath)).toBe(true);
  });
});
