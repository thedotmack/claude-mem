import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';

const installer = fileURLToPath(new URL('../../src/services/integrations/CursorHooksInstaller.ts', import.meta.url));

describe('Cursor project recall command', () => {
  let root: string;
  let checkout: string;
  let rule: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cursor-context-command-'));
    checkout = join(root, 'checkout');
    rule = join(checkout, '.cursor', 'rules', 'claude-mem-context.mdc');
    mkdirSync(checkout);
  });

  afterEach(() => rmSync(root, { force: true, recursive: true }));

  function run(action: string) {
    const result = Bun.spawnSync([
      process.execPath, '-e',
      `const { handleCursorContextCommand } = await import(${JSON.stringify(installer)}); process.exitCode = await handleCursorContextCommand(process.env.CMEM_CURSOR_ACTION);`,
    ], {
      cwd: checkout,
      env: {
        ...process.env,
        HOME: root,
        CLAUDE_MEM_DATA_DIR: join(root, 'worker'),
        CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: '1',
        CLAUDE_MEM_INTERNAL: '0',
        CMEM_CURSOR_ACTION: action,
      },
    });
    return { code: result.exitCode, output: result.stdout.toString(), error: result.stderr.toString() };
  }

  it('registers recall and removes its rule without touching project hooks', () => {
    expect(run('status').output).toContain('not registered');
    expect(run('install').code).toBe(0);
    expect(readFileSync(rule, 'utf8')).toContain('alwaysApply: true');
    expect(run('status').output).toContain('waiting for its first context refresh');
    expect(existsSync(join(checkout, '.cursor', 'hooks.json'))).toBe(false);
    writeFileSync(rule, 'Previously fetched timeline');
    expect(run('install').code).toBe(0);
    expect(readFileSync(rule, 'utf8')).toBe('Previously fetched timeline');
    expect(run('status').output).toContain('last written');
    expect(run('uninstall').code).toBe(0);
    expect(existsSync(rule)).toBe(false);
  });

  it('re-registers the generated recall rule when the checkout moves', () => {
    expect(run('install').code).toBe(0);
    const moved = join(root, 'moved', 'checkout');
    mkdirSync(dirname(moved));
    renameSync(checkout, moved);
    checkout = moved;
    rule = join(checkout, '.cursor', 'rules', 'claude-mem-context.mdc');
    expect(run('install').code).toBe(0);
    expect(run('uninstall').code).toBe(0);
    expect(existsSync(rule)).toBe(false);
  });

  it('does not bring a moved checkout back when its project gets a new summary', async () => {
    const project = basename(checkout);
    expect(run('install').code).toBe(0);
    const old = checkout;
    checkout = join(root, 'moved', project);
    mkdirSync(dirname(checkout));
    renameSync(old, checkout);

    const worker = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('timeline') });
    try {
      const refresh = Bun.spawn([
        process.execPath, '-e',
        `const { updateCursorContextForProject } = await import(${JSON.stringify(installer)}); await updateCursorContextForProject(${JSON.stringify(project)});`,
      ], {
        cwd: checkout,
        env: { ...process.env, HOME: root, CLAUDE_MEM_DATA_DIR: join(root, 'worker'), CLAUDE_MEM_WORKER_URL: worker.url.origin },
      });
      expect(await refresh.exited).toBe(0);
    } finally {
      await worker.stop(true);
    }

    expect(existsSync(old)).toBe(false);
    expect(run('install').code).toBe(0);
  });

  it('reports mixed-scope capture without modifying either hook file', () => {
    const hookConfig = JSON.stringify({ version: 1, hooks: { postToolUse: [
      { command: 'bun worker-service.cjs hook cursor observation' },
    ] } });
    const hookFiles = [join(root, '.cursor', 'hooks.json'), join(checkout, '.cursor', 'hooks.json')];
    for (const file of hookFiles) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, hookConfig);
    }
    expect(run('status').error).toContain('both user and project scope');
    for (const file of hookFiles) expect(readFileSync(file, 'utf8')).toBe(hookConfig);
  });

  it('preserves an existing rule without a local registration', () => {
    mkdirSync(dirname(rule), { recursive: true });
    writeFileSync(rule, 'User-owned rule');
    expect(run('install').code).toBe(1);
    expect(run('uninstall').code).toBe(0);
    expect(readFileSync(rule, 'utf8')).toBe('User-owned rule');
  });
});
