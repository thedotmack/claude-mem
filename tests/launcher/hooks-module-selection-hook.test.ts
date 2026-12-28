import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';

const script = join(import.meta.dir, '..', '..', 'plugin', 'scripts', 'ensure-launcher.cjs');
let home: string;
let root: string;
let settings: string;
const hooksJson = () => join(root, 'hooks', 'hooks.json');
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hooks-module-hook-'));
  root = join(home, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem', '17.3.0');
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, 'hooks'), { recursive: true });
  mkdirSync(join(home, '.claude-mem'));
  settings = join(home, '.claude-mem', 'settings.json');
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), '{"name":"claude-mem"}');
  writeFileSync(join(root, 'hooks', 'hooks-module.js'), 'export default {}\n');
  writeFileSync(hooksJson(), JSON.stringify({ modules: ['./hooks-module.js'], hooks: {} }, null, 2) + '\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function run(): string {
  // No launcher bundle in the fixture: the pre-existing launcher check reports
  // that failure without compiling a binary, editing shell profiles or networking.
  const child = spawnSync(Bun.which('node')!, [script], {
    cwd: home, encoding: 'utf-8', timeout: 10_000,
    env: { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', CLAUDE_PLUGIN_ROOT: root,
      CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem') },
  });
  expect(child.status).toBe(0);
  const lines = child.stdout.trim().split('\n');
  expect(lines.length).toBe(1);
  return JSON.parse(lines[0]).systemMessage;
}
const modules = () => JSON.parse(readFileSync(hooksJson(), 'utf-8')).modules;

it('the built SessionStart hook drops and restores the hooks module and asks for a restart only when changed', () => {
  writeFileSync(settings, '{"CLAUDE_MEM_HOOKS_MODULE_DISABLED":"true"}');
  expect(run()).toContain('hooks module selection updated. Restart Claude Code to apply it.');
  expect(modules()).toBeUndefined();
  expect(run()).not.toContain('hooks module selection updated');
  writeFileSync(settings, '{"CLAUDE_MEM_HOOKS_MODULE_DISABLED":"false"}');
  expect(run()).toContain('hooks module selection updated. Restart Claude Code to apply it.');
  expect(modules()).toEqual(['./hooks-module.js']);
});

it('the built hook reports an invalid setting without changing hooks.json or blocking startup', () => {
  writeFileSync(settings, '{"CLAUDE_MEM_HOOKS_MODULE_DISABLED":"yes"}');
  expect(run()).toContain('could not apply the hooks module selection: CLAUDE_MEM_HOOKS_MODULE_DISABLED must be true or false');
  expect(modules()).toEqual(['./hooks-module.js']);
});
