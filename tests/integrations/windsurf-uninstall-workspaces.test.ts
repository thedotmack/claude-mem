import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const INSTALLER = path.resolve(import.meta.dir, '../../src/services/integrations/WindsurfHooksInstaller.ts');

describe('Windsurf uninstall across workspaces', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'windsurf-uninstall-workspaces-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('removes the context file of every registered workspace, and keeps the user\'s rules', () => {
    const dataDir = path.join(root, 'data');
    const registry = path.join(dataDir, 'windsurf-projects.json');
    const rules = ['one', 'two'].map((name) => path.join(root, name, '.windsurf', 'rules'));
    for (const dir of [dataDir, ...rules]) mkdirSync(dir, { recursive: true });
    for (const dir of rules) {
      for (const rule of ['claude-mem-context.md', 'team.md']) writeFileSync(path.join(dir, rule), 'rule');
    }
    writeFileSync(registry, JSON.stringify(Object.fromEntries(
      ['deleted', 'one', 'two'].map((name) => [path.join(root, name), { installedAt: '2026-01-01T00:00:00.000Z' }]),
    )));
    const script = path.join(root, 'uninstall.mjs');
    writeFileSync(script, `
      const { uninstallWindsurfHooks } = await import(${JSON.stringify(INSTALLER)});
      process.exitCode = uninstallWindsurfHooks();
    `);

    execFileSync(process.execPath, [script], {
      cwd: root,
      env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CLAUDE_MEM_DATA_DIR: dataDir },
      stdio: 'pipe',
      timeout: 15_000,
    });

    for (const dir of rules) expect(readdirSync(dir)).toEqual(['team.md']);
    expect(JSON.parse(readFileSync(registry, 'utf-8'))).toEqual({});
  });
});
