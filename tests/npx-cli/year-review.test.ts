import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasEnabledCodexPlugin, reconcileReviewShortcuts } from '../../src/npx-cli/install/year-review.js';
import { schema, writer } from '../year-review-2026/fixture.mjs';

describe('2026 client shortcuts', () => {
  let home: string, skill: string, shortcut: string, parent: string;
  let messages: string[], saved: Record<string, string | undefined>;
  const keys = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_MEM_SKILLS_DISABLED', 'XDG_CONFIG_HOME',
    'APPDATA', 'LOCALAPPDATA', 'COPILOT_HOME', 'OPENCODE_CONFIG_DIR', 'HERMES_HOME', 'PI_CONFIG_DIR',
    'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE'];
  const link = (from: string, to: string) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
  const setup = (agents = ['codex-cli'], uninstall = false) =>
    reconcileReviewShortcuts(agents, text => messages.push(text), { home, uninstall }).length > 0;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'review cli '));
    messages = [];
    saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    for (const key of keys) delete process.env[key];
    process.env.CLAUDE_MEM_SKILLS_DISABLED = '';
    process.env.CLAUDE_CONFIG_DIR = join(home, '.claude');
    process.env.CODEX_HOME = join(home, '.codex');
    const plugin = join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin');
    mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
    writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"claude-mem"}');
    skill = join(plugin, 'skills', '2026');
    mkdirSync(join(skill, 'scripts'), { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), 'old');
    writeFileSync(join(skill, 'scripts', 'open.cjs'), '');
    parent = join(home, '.codex', 'skills');
    shortcut = join(parent, '2026');
  });

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(home, { recursive: true, force: true });
  });

  test('only selected local integrations get a link and it follows a marketplace replacement', () => {
    expect(setup([])).toBe(false);
    expect(setup(['claude-code'])).toBe(false);
    expect(existsSync(parent)).toBe(false);
    expect(setup()).toBe(true);
    expect(lstatSync(join(shortcut, 'SKILL.md')).isFile()).toBe(true);
    expect(realpathSync(join(shortcut, 'scripts'))).toBe(realpathSync(join(skill, 'scripts')));
    expect(existsSync(join(home, '.agents'))).toBe(false);
    renameSync(skill, skill + '.old');
    mkdirSync(join(skill, 'scripts'), { recursive: true });
    writeFileSync(join(skill, 'scripts', 'open.cjs'), '');
    writeFileSync(join(skill, 'SKILL.md'), 'new');
    for (const id of ['codex-cli', 'devin', 'opencode', 'kiro', 'kimi', 'copilot-cli', 'pi', 'omp', 'hermes',
      'antigravity', 'windsurf']) expect(setup([id])).toBe(true);
    expect(readFileSync(join(shortcut, 'SKILL.md'), 'utf8')).toStartWith('new\n');
    expect(messages).toEqual([]);
  });

  test('the installed shortcuts resolve the full renderer and assets outside the project', () => {
    cpSync(join(import.meta.dir, '../../plugin/skills/2026'), skill, { recursive: true });
    const cwd = join(home, 'project');
    const data = join(home, '.claude-mem');
    const report = join(data, 'year-in-review', 'Claude-Mem-2026.html');
    mkdirSync(cwd);
    const db = schema(data);
    try {
      const add = writer(db);
      const time = +new Date(2026, 0, 1, 1);
      for (const platform of ['codex', 'grok-build']) add({ platform, time, title: 'PRIVATE-TITLE' });
    } finally { db.close(); }
    process.env.OPENCODE_CONFIG_DIR = join(home, 'opencode');
    expect(setup(['codex-cli', 'opencode', 'devin'])).toBe(true);
    for (const path of [shortcut, join(home, 'opencode', 'skills', '2026')]) {
      const run = spawnSync('node', [join(path, 'scripts', 'open.cjs')], {
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, BUN: process.execPath,
          CLAUDE_MEM_DATA_DIR: data, CMEM_REVIEW_NO_OPEN: '1' },
        encoding: 'utf8', cwd,
      });
      expect(run.status).toBe(0);
      expect(run.stdout).toContain(pathToFileURL(report).href);
      expect(run.stdout).not.toMatch(/Codex|Grok Build|PRIVATE-TITLE|DO-NOT-EXPORT/);
      const payload = readFileSync(report, 'utf8').match(/octet-stream">([^<]+)</)![1];
      const json = Buffer.from(payload, 'base64').toString();
      expect(json).not.toMatch(/PRIVATE-TITLE|DO-NOT-EXPORT/);
      expect(JSON.parse(json).views.standard.tools).toEqual([
        { name: 'Codex', sessions: 1, memories: 1 },
        { name: 'Grok Build', sessions: 1, memories: 1 },
      ]);
      rmSync(report);
    }
  });

  test('custom client homes and named OMP profiles use the selected profile only', () => {
    process.env.OMP_PROFILE = 'lab';
    process.env.CODEX_HOME = join(home, 'second');
    expect(setup(['omp', 'codex-cli'])).toBe(true);
    expect(existsSync(join(home, '.omp', 'profiles', 'lab', 'agent', 'skills', '2026', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(home, 'second', 'skills', '2026', 'SKILL.md'))).toBe(true);
    expect(existsSync(shortcut)).toBe(false);
  });

  test('Devin and Codex keep one unqualified skill in either installation order', () => {
    const devin = process.platform === 'win32'
      ? join(home, 'AppData', 'Roaming', 'devin', 'skills', '2026')
      : join(home, '.config', 'devin', 'skills', '2026');
    expect(setup(['devin'])).toBe(true);
    expect(existsSync(devin)).toBe(true);
    expect(setup(['codex-cli'])).toBe(true);
    expect(existsSync(devin)).toBe(false);
    expect(existsSync(shortcut)).toBe(true);
    expect(setup(['devin'])).toBe(true);
    expect(existsSync(devin)).toBe(false);
    expect(messages).toEqual([]);
  });

  test('an opt-out and uninstall remove only the owned shortcut, even with a missing target', () => {
    expect(setup()).toBe(true);
    process.env.CLAUDE_MEM_SKILLS_DISABLED = '2026';
    expect(setup()).toBe(false);
    expect(lstatSync(shortcut, { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(skill)).toBe(true);
    process.env.CLAUDE_MEM_SKILLS_DISABLED = '';
    expect(setup()).toBe(true);
    renameSync(skill, skill + '.removed');
    setup([], true);
    setup([], true);
    expect(lstatSync(shortcut, { throwIfNoEntry: false })).toBeUndefined();
    expect(messages).toEqual([]);
  });

  test('a personal skill or unrelated link survives install, update and uninstall', () => {
    mkdirSync(shortcut, { recursive: true });
    writeFileSync(join(shortcut, 'SKILL.md'), 'mine');
    expect(setup()).toBe(false);
    setup([], true);
    renameSync(shortcut, shortcut + '.mine');
    link(shortcut + '.mine', shortcut);
    expect(setup()).toBe(false);
    setup([], true);
    expect(readFileSync(join(shortcut, 'SKILL.md'), 'utf8')).toBe('mine');
    expect(messages).toHaveLength(2);
  });

  test('user edits, custom commands and unrelated files survive', () => {
    mkdirSync(join(home, '.agents', 'skills', '2026'), { recursive: true });
    expect(setup()).toBe(false);
    expect(existsSync(shortcut)).toBe(false);
    renameSync(join(home, '.agents'), join(home, '.other'));
    expect(setup()).toBe(true);
    const file = join(shortcut, 'SKILL.md');
    const changed = readFileSync(file, 'utf8').replace('old', 'edited');
    writeFileSync(file, changed);
    expect(setup()).toBe(false);
    setup([], true);
    expect(readFileSync(file, 'utf8')).toBe(changed);
  });

  test('an incomplete or redirected source and redirected parent are left alone', () => {
    renameSync(join(skill, 'scripts'), join(skill, 'elsewhere'));
    expect(setup()).toBe(false);
    link(join(skill, 'elsewhere'), join(skill, 'scripts'));
    expect(setup()).toBe(false);
    expect(existsSync(parent)).toBe(false);
    rmSync(join(skill, 'scripts'));
    renameSync(join(skill, 'elsewhere'), join(skill, 'scripts'));
    mkdirSync(join(home, 'other'));
    link(join(home, 'other'), join(home, '.codex'));
    expect(setup()).toBe(false);
    expect(existsSync(join(home, 'other', 'skills'))).toBe(false);
    expect(messages).toHaveLength(3);
  });

  test('legacy upgrades require an explicit enabled Claude-Mem registration in the active Codex profile', () => {
    const config = join(home, '.codex', 'config.toml');
    mkdirSync(join(home, '.codex'));
    expect(hasEnabledCodexPlugin()).toBe(false);
    writeFileSync(config, '[plugins."other"]\nenabled = true');
    expect(hasEnabledCodexPlugin()).toBe(false);
    writeFileSync(config, '[plugins."claude-mem@claude-mem-local"]\nenabled = false');
    expect(hasEnabledCodexPlugin()).toBe(false);
    writeFileSync(config, '[plugins."claude-mem@claude-mem-local"]\nenabled = true');
    expect(hasEnabledCodexPlugin()).toBe(true);
  });
});

test('dedicated plugin adapters use the same private, local-only terminal fallback', () => {
  const file = (path: string) => readFileSync(join(import.meta.dir, '../..', path), 'utf8');
  const adapter = file('claude-mem-cursor/skills/2026/SKILL.md');
  expect(adapter).toContain('npx claude-mem@latest 2026');
  expect(adapter).toContain('shared chat');
  for (const plugin of ['cowork', 'openclaw', 'claude-mem-grok-bot']) {
    expect(file(plugin + '/skills/2026/SKILL.md')).toBe(adapter);
  }
  for (const plugin of ['claude-mem-grok-bot', 'claude-mem-cursor']) {
    expect(JSON.parse(file(plugin + '/.cursor-plugin/plugin.json')).skills).toBe('./skills/');
  }
  expect(JSON.parse(file('openclaw/openclaw.plugin.json')).skills).toContain('skills/2026');
});
