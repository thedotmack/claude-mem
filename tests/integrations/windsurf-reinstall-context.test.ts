import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const INSTALLER = path.resolve(import.meta.dir, '../../src/services/integrations/WindsurfHooksInstaller.ts');

describe('Windsurf reinstall while the worker is down', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'windsurf-reinstall-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps the memory already in the rules file', () => {
    const plugin = path.join(root, 'plugin', 'scripts', 'worker-service.cjs');
    const bun = path.join(root, 'bun', 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun');
    const rules = path.join(root, 'project', '.windsurf', 'rules', 'claude-mem-context.md');
    for (const file of [plugin, bun, rules]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'real memory');
    }
    chmodSync(bun, 0o755);
    const script = path.join(root, 'install.mjs');
    writeFileSync(script, `
      globalThis.fetch = async () => { throw new Error('worker down'); };
      const { installWindsurfHooks } = await import(${JSON.stringify(INSTALLER)});
      process.exitCode = await installWindsurfHooks();
    `);

    execFileSync(process.execPath, [script], {
      cwd: path.join(root, 'project'),
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
        CLAUDE_MEM_DATA_DIR: path.join(root, '.claude-mem'),
        CLAUDE_PLUGIN_ROOT: path.join(root, 'plugin'),
        BUN_INSTALL: path.join(root, 'bun'),
      },
      stdio: 'pipe',
      timeout: 15_000,
    });

    expect(readFileSync(rules, 'utf-8')).toBe('real memory');
  });
});
