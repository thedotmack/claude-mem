import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncCodexReviewShortcut } from '../../src/services/integrations/codex-review-shortcut.js';

let home: string, codex: string, skill: string, alias: string;
let saved: Record<string, string | undefined>;
const setup = (remove = false) => syncCodexReviewShortcut(codex, remove, home);

beforeEach(() => {
  saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_MEM_SKILLS_DISABLED: process.env.CLAUDE_MEM_SKILLS_DISABLED };
  home = mkdtempSync(join(tmpdir(), 'codex review '));
  process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
  process.env.CLAUDE_MEM_SKILLS_DISABLED = '';
  const plugin = join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin');
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"claude-mem"}');
  skill = join(plugin, 'skills', '2026');
  cpSync(join(import.meta.dir, '../../plugin/skills/2026'), skill, { recursive: true });
  codex = join(home, 'custom codex');
  alias = join(codex, 'skills', '2026');
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

test('Codex discovers a local skill with the same renderer and the qualified fallback intact', () => {
  const source = join(skill, 'SKILL.md');
  const file = join(alias, 'SKILL.md');
  const original = readFileSync(source, 'utf8');
  expect(setup()).toBe(true);
  expect(lstatSync(file).isFile()).toBe(true);
  expect(readFileSync(file, 'utf8')).toStartWith(original);
  expect(original).toContain('$claude-mem:2026');
  expect(realpathSync(join(alias, 'scripts/open.cjs'))).toBe(realpathSync(join(skill, 'scripts/open.cjs')));
  expect(readFileSync(source, 'utf8')).toBe(original);
  expect(setup()).toBe(true);
  appendFileSync(source, '\nUpdated instructions.');
  expect(setup()).toBe(true);
  expect(readFileSync(file, 'utf8')).toContain('Updated instructions.');
  process.env.CLAUDE_MEM_SKILLS_DISABLED = '2026';
  expect(setup()).toBe(false);
  expect(existsSync(alias)).toBe(false);
  process.env.CLAUDE_MEM_SKILLS_DISABLED = '';
  expect(setup()).toBe(true);
  setup(true);
  expect(existsSync(alias)).toBe(false);
  expect(existsSync(source)).toBe(true);
});

test('preserves a user-defined shortcut through installation and removal', () => {
  mkdirSync(alias, { recursive: true });
  const file = join(alias, 'SKILL.md');
  writeFileSync(file, 'mine');
  expect(setup()).toBe(false);
  setup(true);
  expect(readFileSync(file, 'utf8')).toBe('mine');
});

test('preserves edits to the managed description', () => {
  expect(setup()).toBe(true);
  const file = join(alias, 'SKILL.md');
  appendFileSync(file, 'edited');
  expect(setup()).toBe(false);
  setup(true);
  expect(readFileSync(file, 'utf8')).toEndWith('edited');
});

test('defers to an existing shared skill and leaves the plugin skill available', () => {
  mkdirSync(join(home, '.agents', 'skills', '2026'), { recursive: true });
  expect(setup()).toBe(false);
  expect(existsSync(alias)).toBe(false);
  expect(existsSync(join(skill, 'SKILL.md'))).toBe(true);
});

test('does not follow a redirected skills directory', () => {
  mkdirSync(codex);
  symlinkSync(home, join(codex, 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(setup()).toBe(false);
  expect(existsSync(join(home, '2026'))).toBe(false);
});
