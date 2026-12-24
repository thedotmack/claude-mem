import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it('standup worktrees marks the current worktree from one of its subfolders', () => {
  const repo = mkdtempSync(join(tmpdir(), 'standup-current-'));
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  };
  try {
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'first');
    git('worktree', 'add', '-q', '-b', 'other', join(repo, 'other'));
    mkdirSync(join(repo, 'src'));
    const result = spawnSync('node', [STANDUP, 'worktrees', '--json'], { cwd: join(repo, 'src'), encoding: 'utf8' });
    const current = JSON.parse(result.stdout).filter((worktree: { current: boolean }) => worktree.current);
    expect(current.map((worktree: { branch: string }) => worktree.branch)).toEqual(['main']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
