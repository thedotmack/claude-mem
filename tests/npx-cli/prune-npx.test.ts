import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';

const pruneModule = join(import.meta.dir, '../../src/npx-cli/commands/prune.ts');
const OLD_MS = Date.now() - 48 * 3_600_000;
let scratch = '';
afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); scratch = ''; });

function seed(npxRoot: string, key: string, version: string, extraDependencies: Record<string, string> = {}) {
  const entryDir = join(npxRoot, key);
  const dir = join(entryDir, 'node_modules', 'claude-mem');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'claude-mem', version }));
  writeFileSync(join(entryDir, 'package.json'), JSON.stringify({
    dependencies: { 'claude-mem': `^${version}`, ...extraDependencies },
  }));
  utimesSync(entryDir, new Date(OLD_MS), new Date(OLD_MS));
}
function run(args: string[], npmCache = join(scratch, 'npm')) {
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'npm_config_cache'));
  const child = spawnSync(process.execPath, ['--eval', `
    const { runPruneCommand } = await import(${JSON.stringify(pruneModule)});
    await runPruneCommand(${JSON.stringify(args)});`], {
    env: {
      ...baseEnv,
      HOME: scratch, USERPROFILE: scratch,
      NO_COLOR: '1', CLAUDE_MEM_DATA_DIR: join(scratch, 'data'),
      npm_config_cache: npmCache, NPM_CONFIG_CACHE: npmCache,
    },
    encoding: 'utf8', timeout: 10_000,
  });
  return { status: child.status, stdout: child.stdout.replace(/\u001b\[[0-9;]*m/g, ''), stderr: child.stderr };
}

describe('npx claude-mem prune --npx', () => {
  it('dry-run lists without deleting, real run removes superseded entries, default keep is 1', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-prune-npx-'));
    const npmCache = join(scratch, 'npm'); const npxRoot = join(npmCache, '_npx');
    mkdirSync(npxRoot, { recursive: true });
    seed(npxRoot, 'aaa', '17.11.0'); seed(npxRoot, 'bbb', '17.11.0'); seed(npxRoot, 'ccc', '17.5.0');
    seed(npxRoot, 'shared', '17.3.3', { 'is-odd': '^3.0.1' });
    const dry = run(['--npx', '--dry-run'], npmCache);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain(`Npx cache root: ${npxRoot}`);
    expect(dry.stdout).toContain('17.5.0 (ccc)');
    expect(dry.stdout).not.toContain('shared');
    expect(dry.stdout).toContain('Dry run — nothing was deleted.');
    expect(existsSync(join(npxRoot, 'ccc'))).toBe(true);
    const real = run(['--npx'], npmCache);
    expect(real.status).toBe(0);
    expect(real.stdout).toContain('Removed:');
    expect(existsSync(join(npxRoot, 'ccc'))).toBe(false);
    expect(existsSync(join(npxRoot, 'shared'))).toBe(true);
    expect(existsSync(join(npxRoot, 'aaa'))).toBe(true);
    expect(existsSync(join(npxRoot, 'bbb'))).toBe(true);
  });

  it('supports --keep in npx mode and rejects invalid values', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-prune-npx-keep-'));
    const npmCache = join(scratch, 'npm'); const npxRoot = join(npmCache, '_npx');
    mkdirSync(npxRoot, { recursive: true });
    seed(npxRoot, 'aaa', '17.11.0'); seed(npxRoot, 'ccc', '17.5.0'); seed(npxRoot, 'ddd', '17.3.3');
    const dry = run(['--npx', '--dry-run', '--keep', '2'], npmCache);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toMatch(/Would remove:.*17\.3\.3 \(ddd\)/);
    expect(dry.stdout).not.toMatch(/Would remove:.*17\.5\.0/);
    expect(run(['--npx', '--keep', '0'], npmCache).status).toBe(1);
    expect(run(['--npx', '--keep', '2junk'], npmCache).status).toBe(1);
    expect(run(['--npx', '--bogus'], npmCache).status).toBe(1);
  });

  it('refuses without deleting while an auto-update attempt is running', () => {
    scratch = mkdtempSync(join(tmpdir(), 'cmem-prune-npx-busy-'));
    const npmCache = join(scratch, 'npm'); const npxRoot = join(npmCache, '_npx');
    mkdirSync(npxRoot, { recursive: true }); seed(npxRoot, 'old', '17.3.3'); seed(npxRoot, 'new', '17.11.0');
    mkdirSync(join(scratch, 'data'), { recursive: true });
    writeFileSync(join(scratch, 'data', 'auto-update-state.json'), JSON.stringify({
      inFlightAttempt: { targetVersion: '17.12.0', previousVersion: '17.11.0', startedAt: Date.now(), supervisorPid: process.pid, supervisorDeadlineMs: 600_000 },
    }));
    const r = run(['--npx'], npmCache);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Nothing removed:');
    expect(existsSync(join(npxRoot, 'old'))).toBe(true);
  });
});
