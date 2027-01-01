import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import * as workerUtils from '../../src/shared/worker-utils.js';
import { cwdToDashed } from '../../src/services/context/ObservationCompiler.js';
import { memorySourceForCwd, runMemoryCommand } from '../../src/services/memory/cli.js';
import { claudeProjectsDir, memoryDirForCwd, type MemoryIngestReport } from '../../src/services/memory/ingest.js';

describe('memory ingest CLI', () => {
  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  function captureErrors(): string[] {
    const errors: string[] = [];
    spies.push(spyOn(console, 'error').mockImplementation((line: unknown) => {
      errors.push(String(line));
    }));
    return errors;
  }

  // R5-5: the npx CLI runs this from the plugin root, so the caller's checkout
  // arrives as --cwd. A checkout with no memory dir names the dir it looked in.
  const callerCheckout = join(tmpdir(), 'claude-mem-r55-checkout-without-memory');

  it("defaults to the memory dir of the caller's --cwd, not the process cwd (R5-5)", async () => {
    const errors = captureErrors();

    expect(await runMemoryCommand('ingest', ['--dry-run', '--cwd', callerCheckout])).toBe(1);

    expect(errors).toEqual([`memory ingest source not found: ${memoryDirForCwd(callerCheckout)}`]);
  });

  it('uses the main checkout from a repository subdirectory or linked worktree', () => {
    const repo = mkdtempSync(join(tmpdir(), 'claude-mem-git-'));
    const worktree = join(repo, 'wt');
    const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    try {
      expect(git(repo, ['init', '-q']).status).toBe(0);
      git(repo, ['config', 'user.email', 'test@example.com']);
      git(repo, ['config', 'user.name', 'Test']);
      writeFileSync(join(repo, 'f.txt'), 'x');
      expect(git(repo, ['add', 'f.txt']).status).toBe(0);
      expect(git(repo, ['commit', '-qm', 'init']).status).toBe(0);
      mkdirSync(join(repo, 'src'));
      expect(git(repo, ['worktree', 'add', '-q', worktree]).status).toBe(0);

      const expected = memoryDirForCwd(realpathSync(repo));
      expect(memorySourceForCwd(join(repo, 'src'))).toBe(expected);
      expect(memorySourceForCwd(worktree)).toBe(expected);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('honors CLAUDE_CODE_PROJECT_DIR_NAME before any repository lookup', () => {
    const saved = process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
    const anyDir = mkdtempSync(join(tmpdir(), 'claude-mem-anydir-'));
    process.env.CLAUDE_CODE_PROJECT_DIR_NAME = 'foo';
    try {
      expect(memorySourceForCwd(anyDir)).toBe(join(claudeProjectsDir(), 'foo', 'memory'));
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
      else process.env.CLAUDE_CODE_PROJECT_DIR_NAME = saved;
      rmSync(anyDir, { recursive: true, force: true });
    }
  });

  it("resolves a relative --source against the caller's --cwd (R5-5)", async () => {
    const errors = captureErrors();

    expect(await runMemoryCommand('ingest', ['--dry-run', '--cwd', callerCheckout, '--source', 'notes'])).toBe(1);

    expect(errors).toEqual([`memory ingest source not found: ${join(callerCheckout, 'notes')}`]);
  });

  it('reads --cwd=<dir> and --source=<dir> like their two-argument forms', async () => {
    const errors = captureErrors();

    expect(await runMemoryCommand('ingest', ['--dry-run', `--cwd=${callerCheckout}`, '--source=notes'])).toBe(1);

    expect(errors).toEqual([`memory ingest source not found: ${join(callerCheckout, 'notes')}`]);
  });

  for (const flag of ['--source', '--cwd']) {
    for (const args of [[flag], [`${flag}=`], [flag, '--dry-run'], ['--all', `${flag}=`]]) {
      it(`rejects a missing path in ${args.join(' ')} before starting the worker`, async () => {
        const errors = captureErrors();
        const start = spyOn(workerUtils, 'ensureWorkerRunning').mockResolvedValue(false);
        const request = spyOn(workerUtils, 'workerHttpRequest');
        spies.push(start, request);

        expect(await runMemoryCommand('ingest', args)).toBe(1);
        expect(errors).toEqual([`${flag} requires a value`]);
        expect(start).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
      });
    }
  }

  it('resolves a relative --cwd before deriving its memory dir', async () => {
    const errors = captureErrors();

    expect(await runMemoryCommand('ingest', ['--dry-run', '--cwd', 'claude-mem-r55-relative-checkout'])).toBe(1);

    expect(errors).toEqual([
      `memory ingest source not found: ${memoryDirForCwd(resolve('claude-mem-r55-relative-checkout'))}`,
    ]);
  });

  // The projects directory is fixed when the module loads.
  function dryRun(configDir: string, args: string[]): string {
    const cliModule = join(import.meta.dir, '../../src/services/memory/cli.ts');
    const script =
      `import(${JSON.stringify(cliModule)}).then(async ({ runMemoryCommand }) => {` +
      ` process.exitCode = await runMemoryCommand('ingest', ${JSON.stringify(['--dry-run', ...args])}); });`;
    const child = Bun.spawnSync({
      cmd: [process.execPath, '-e', script],
      cwd: configDir,
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, DO_NOT_TRACK: '1', CLAUDE_MEM_TELEMETRY: '0' },
    });
    expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ exitCode: 0 });
    return child.stdout.toString();
  }

  it("dry-runs the notes in the caller's checkout (R5-5)", () => {
    const configDir = mkdtempSync(join(tmpdir(), 'claude-mem-r55-config-'));
    try {
      const checkout = join(configDir, 'code', 'app');
      const memoryDir = join(configDir, 'projects', cwdToDashed(checkout), 'memory');
      mkdirSync(memoryDir, { recursive: true });
      writeFileSync(join(memoryDir, 'decisions.md'), '# Decisions\n\nTests run under bun.\n');
      expect(dryRun(configDir, ['--cwd', checkout])).toContain('TOTAL: 1 memory dirs → 1 files');
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("files notes under the caller's checkout when Claude Code has deleted its transcripts", () => {
    const configDir = mkdtempSync(join(tmpdir(), 'claude-mem-pruned-'));
    try {
      const checkout = join(configDir, 'code', 'my-app');
      const memoryDir = join(configDir, 'projects', cwdToDashed(checkout), 'memory');
      mkdirSync(memoryDir, { recursive: true });
      writeFileSync(join(memoryDir, 'decisions.md'), 'Tests run under bun.');
      const preview = dryRun(configDir, ['--cwd', checkout]);
      expect(preview).toContain('my-app: 1 files');
      expect(preview).not.toContain('best-effort guess');
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('only counts orphaned notes toward the preview when --require-cwd is off', () => {
    const configDir = mkdtempSync(join(tmpdir(), 'claude-mem-preview-'));
    try {
      const known = join(configDir, 'projects', '-known');
      const orphan = join(configDir, 'projects', '-orphan');
      for (const dir of [known, orphan]) mkdirSync(join(dir, 'memory'), { recursive: true });
      writeFileSync(join(known, 'session.jsonl'), JSON.stringify({ cwd: known }) + '\n');
      writeFileSync(join(known, 'memory', 'cache.md'), '缓存');
      writeFileSync(join(orphan, 'memory', 'pending.md'), 'Pending');

      const preview = dryRun(configDir, ['--all', '--require-cwd']);
      expect(preview).toContain('orphan (cwd UNRESOLVED): 1 files → 0 obs, 0 B');
      expect(preview).toContain('2 files = ~1 observations (6 B prose)');
      expect(preview).toContain('skipped by --require-cwd');
      expect(preview).not.toContain('best-effort guess');
      expect(dryRun(configDir, ['--all'])).toContain('2 files = ~2 observations (13 B prose)');
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it('names every skipped note and its reason', async () => {
    const report: MemoryIngestReport = {
      source: '/projects/-home-u-repo/memory',
      all: false,
      dirs: 1,
      found: 3,
      stored: 1,
      deduped: 1,
      skipped: 1,
      failed: 0,
      cwdUnresolvedDirs: 0,
      files: [
        { project: 'repo', file: 'kept.md', status: 'stored', observationId: 7 },
        { project: 'repo', file: 'seen.md', status: 'deduped' },
        { project: 'repo', file: 'notes.md', status: 'skipped', reason: 'symlink (not followed)' },
      ],
    };
    const lines: string[] = [];
    spies.push(
      spyOn(workerUtils, 'ensureWorkerRunning').mockResolvedValue(true),
      spyOn(workerUtils, 'workerHttpRequest').mockResolvedValue(new Response(JSON.stringify(report))),
      spyOn(console, 'log').mockImplementation((line: unknown) => {
        lines.push(String(line));
      }),
    );

    expect(await runMemoryCommand('ingest', ['--source', report.source])).toBe(0);

    expect(lines).toContain('repo/notes.md: skipped (symlink (not followed))');
    expect(lines).toContain('repo/kept.md: stored -> obs #7');
    expect(lines.some(line => line.includes('seen.md'))).toBe(false);
  });
});
