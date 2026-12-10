import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { NODE_LAUNCHER_SCRIPT_ARG } from '../../src/shared/hooks-launcher-selection.js';

const script = join(import.meta.dir, '..', '..', 'plugin', 'scripts', 'ensure-launcher.cjs');
let home: string;
let root: string;
let settings: string;
const hooksJson = () => join(root, 'hooks', 'hooks.json');
const run = () => spawnSync(Bun.which('node')!, [script], {
  cwd: home, encoding: 'utf-8', timeout: 10_000,
  env: { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', CLAUDE_PLUGIN_ROOT: root,
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem') },
});
const systemMessageOf = (stdout: string) => stdout.trim() === '' ? '' : JSON.parse(stdout.trim()).systemMessage;
const hooks = () => JSON.parse(readFileSync(hooksJson(), 'utf-8')).hooks;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'launcher-selection-hook-'));
  root = join(home, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.3.0');
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, 'hooks'), { recursive: true });
  mkdirSync(join(home, '.claude-mem'));
  settings = join(home, '.claude-mem', 'settings.json');
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), '{"name":"claude-mem"}');
  writeFileSync(join(root, 'hooks', 'hooks-module.js'), 'export default {}\n');
  writeFileSync(hooksJson(), JSON.stringify({
    modules: ['./hooks-module.js'],
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'claude-mem', args: ['hook', 'claude-code', 'session-init'], timeout: 15 }] }] },
  }, null, 2) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('the built SessionStart hook switches runtime hooks to Node and asks for a restart', () => {
  writeFileSync(settings, '{"CLAUDE_MEM_LAUNCHER":"node"}');
  const child = run();
  expect(child.status).toBe(0);
  expect(systemMessageOf(child.stdout)).toContain('hooks are configured to run through the Node launcher');
  expect(hooks().UserPromptSubmit[0].hooks[0]).toEqual({
    type: 'command', command: 'node',
    args: [NODE_LAUNCHER_SCRIPT_ARG, 'hook', 'claude-code', 'session-init'], timeout: 15,
  });

  const again = run();
  expect(again.status).toBe(0);
  expect(again.stdout).toBe('');
});

it('a recorded App Control fallback switches the built hook to Node in auto mode', () => {
  writeFileSync(join(home, '.claude-mem', 'launcher-node-fallback.json'), '{"reason":"blocked"}');
  const child = run();
  expect(child.status).toBe(0);
  expect(systemMessageOf(child.stdout)).toContain('hooks are configured to run through the Node launcher');
  expect(hooks().UserPromptSubmit[0].hooks[0].command).toBe('node');
});

// A marketplace update writes the new version folder without node_modules in
// either launcher mode, so Node mode must still run the dependency check and
// self-heal instead of returning before it.
it('Node mode still checks the plugin dependencies a marketplace update left uninstalled', () => {
  writeFileSync(join(home, '.claude-mem', 'launcher-node-fallback.json'), '{"reason":"blocked"}');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'claude-mem-plugin', dependencies: { zod: '^3' } }));
  const child = run();
  expect(child.status).toBe(0);
  expect(systemMessageOf(child.stdout)).toContain('plugin dependencies are missing (zod)');
  expect(hooks().UserPromptSubmit[0].hooks[0].command).toBe('node');
});
