import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');
const longAgo = new Date('2020-01-01T00:00:00Z');

it.each([
  ['a file with a non-ASCII name', (repo: string) => writeFileSync(join(repo, 'café.txt'), 'edited')],
  ['a file inside an untracked folder', (repo: string) => {
    mkdirSync(join(repo, 'notes'));
    writeFileSync(join(repo, 'notes', 'todo.txt'), 'edited');
    utimesSync(join(repo, 'notes'), longAgo, longAgo);
  }],
  ['a renamed file', (repo: string, git: (...args: string[]) => void) => {
    renameSync(join(repo, 'old name.txt'), join(repo, 'new name.txt'));
    git('add', '-A');
    utimesSync(join(repo, 'new name.txt'), new Date(), new Date());
  }],
])('standup worktrees --since counts an uncommitted edit to %s', (_what, edit) => {
  const repo = mkdtempSync(join(tmpdir(), 'standup-activity-'));
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: longAgo.toISOString() },
    });
    expect(result.status, result.stderr).toBe(0);
  };
  try {
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'old name.txt'), 'content');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    edit(repo, git);
    const result = spawnSync('node', [STANDUP, 'worktrees', '--since', '1h', '--json'], { cwd: repo, encoding: 'utf8' });
    expect(JSON.parse(result.stdout).map((worktree: { branch: string }) => worktree.branch)).toEqual(['main']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
