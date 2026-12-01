import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const INSTALLER = path.resolve(import.meta.dir, '../../src/services/integrations/WindsurfHooksInstaller.ts');

const OWN = {
  command: '"/usr/local/bin/bun" "/plugin/scripts/worker-service.cjs" hook windsurf session-init',
  show_output: false,
};
const USER_HOOK = { command: 'python3 /opt/windsurf/audit.py', show_output: true };

// Uninstalling claude-mem edits a file the person and other tools own. The
// entries it removes are its own; everything else in that file — including
// top-level keys this installer never writes — has to survive the rewrite,
// because a key dropped here is a setting the user cannot get back.
describe('Windsurf uninstall keeps the keys it does not own', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'windsurf-uninstall-keys-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** `file` is written as JSON, or verbatim when it is already a string. */
  function uninstall(file: Record<string, unknown> | string): { code: number; file: string | null } {
    const home = path.join(root, 'home');
    const workspace = path.join(root, 'workspace');
    const hooksPath = path.join(home, '.codeium', 'windsurf', 'hooks.json');
    const pluginRoot = path.join(root, 'plugin');
    const bunRoot = path.join(root, 'runtime');
    for (const dir of [workspace, path.dirname(hooksPath), path.join(pluginRoot, 'scripts'), path.join(bunRoot, 'bin')]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(hooksPath, typeof file === 'string' ? file : JSON.stringify(file, null, 2));
    const bunPath = path.join(bunRoot, 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun');
    writeFileSync(bunPath, 'fixture runtime');
    chmodSync(bunPath, 0o755);
    writeFileSync(path.join(pluginRoot, 'scripts', 'worker-service.cjs'), 'fixture worker');
    const scriptPath = path.join(root, 'run-installer.mjs');
    writeFileSync(scriptPath, `
      console.log = () => {};
      console.error = () => {};
      globalThis.fetch = async () => new Response('owned context');
      const { readFileSync, existsSync } = await import('node:fs');
      const installer = await import(${JSON.stringify(INSTALLER)});
      const configPath = ${JSON.stringify(hooksPath)};
      const code = installer.uninstallWindsurfHooks();
      process.stdout.write(JSON.stringify({
        code,
        file: existsSync(configPath) ? readFileSync(configPath, 'utf8') : null,
      }));
    `);
    const stdout = execFileSync(process.execPath, [scriptPath], {
      cwd: workspace,
      env: { ...process.env, HOME: home, USERPROFILE: home,
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CLAUDE_MEM_DATA_DIR: path.join(home, '.claude-mem'),
        CLAUDE_PLUGIN_ROOT: pluginRoot, BUN_INSTALL: bunRoot,
        DO_NOT_TRACK: '1', CLAUDE_MEM_TELEMETRY: '0',
      },
      encoding: 'utf8', timeout: 20_000,
    });
    return JSON.parse(stdout);
  }

  it('keeps a top-level key when the removed hook was the only one left', () => {
    const result = uninstall({ version: 2, hooks: { pre_user_prompt: [OWN] } });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.file!)).toEqual({ version: 2 });
  });

  it('keeps a top-level key when the user\'s own hooks remain', () => {
    const result = uninstall({ version: 2, hooks: { pre_user_prompt: [OWN, USER_HOOK] } });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.file!)).toEqual({ version: 2, hooks: { pre_user_prompt: [USER_HOOK] } });
  });

  it('leaves a hooks.json whose content is null exactly as it was', () => {
    const result = uninstall('null');
    expect(result.code).toBe(0);
    expect(result.file).toBe('null');
  });

  it('leaves a hooks.json whose "hooks" is not an object exactly as it was', () => {
    const raw = JSON.stringify({ version: 2, hooks: 'x' }, null, 2);
    const result = uninstall(raw);
    expect(result.code).toBe(0);
    expect(result.file).toBe(raw);
  });

  it('still removes a file that held nothing but claude-mem hooks', () => {
    const result = uninstall({ hooks: { pre_user_prompt: [OWN] } });
    expect(result.code).toBe(0);
    expect(result.file).toBeNull();
  });
});
