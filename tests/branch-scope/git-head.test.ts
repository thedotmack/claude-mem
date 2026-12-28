// Branch-scoped memory (#1246, #2038): hooks read the checkout's branch and
// HEAD commit straight from .git files (no subprocess) so every observation
// and summary can be stamped with the commit it was made on.
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { readGitHead, readBranchHead, gitHeadFields, sanitizeGitHeadFields } from '../../src/utils/git-head.js';

let root: string;
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();
}
function commit(cwd: string, message: string): string {
  writeFileSync(path.join(cwd, `${message}.txt`), message);
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cm-git-head-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readGitHead', () => {
  it('reads the branch and commit of a normal checkout, also from a subdirectory', () => {
    const repo = path.join(root, 'normal');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const sha = commit(repo, 'one');
    git(repo, 'checkout', '-q', '-b', 'feature/x');
    mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });

    expect(readGitHead(repo)).toEqual({ repoRoot: repo, branch: 'feature/x', commitSha: sha });
    expect(readGitHead(path.join(repo, 'src', 'deep'))).toEqual({ repoRoot: repo, branch: 'feature/x', commitSha: sha });
  });

  it('distinguishes Unicode whitespace in loose and packed branch names', () => {
    const repo = path.join(root, 'unicode');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'one');
    const branch = 'main\u00a0';
    git(repo, 'checkout', '-q', '-b', branch);
    const commitSha = commit(repo, 'two');
    expect(gitHeadFields(repo)).toEqual({ branch, commitSha });
    git(repo, 'pack-refs', '--all', '--prune');
    expect(gitHeadFields(repo)).toEqual({ branch, commitSha });

    const topic = 'feature/one\u3000two';
    git(repo, 'checkout', '-q', '-b', topic);
    expect(gitHeadFields(repo)).toEqual({ branch: topic, commitSha });
  });

  it('resolves a branch that lives only in packed-refs', () => {
    const repo = path.join(root, 'packed');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const sha = commit(repo, 'one');
    git(repo, 'pack-refs', '--all', '--prune');
    expect(readGitHead(repo)).toEqual({ repoRoot: repo, branch: 'main', commitSha: sha });
  });

  it('reports a detached HEAD with no branch', () => {
    const repo = path.join(root, 'detached');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const first = commit(repo, 'one');
    commit(repo, 'two');
    git(repo, 'checkout', '-q', '--detach', first);
    expect(readGitHead(repo)).toEqual({ repoRoot: repo, branch: null, commitSha: first });
  });

  it('reads a linked worktree through its gitdir and commondir', () => {
    const repo = path.join(root, 'with-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    commit(repo, 'one');
    const wt = path.join(root, 'wt-feature');
    git(repo, 'worktree', 'add', '-q', '-b', 'wt-branch', wt);
    const sha = commit(wt, 'two');
    expect(readGitHead(wt)).toEqual({ repoRoot: wt, branch: 'wt-branch', commitSha: sha });
  });

  it('returns no HEAD for a removed worktree inside another checkout', () => {
    const repo = path.join(root, 'nested-worktree');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const mainSha = commit(repo, 'one');
    const wt = path.join(repo, '.claude', 'worktrees', 'topic');
    git(repo, 'worktree', 'add', '-q', '-b', 'topic', wt);
    const topicSha = commit(wt, 'two');
    expect(readGitHead(wt)).toEqual({ repoRoot: wt, branch: 'topic', commitSha: topicSha });

    git(repo, 'worktree', 'remove', wt);
    expect(readGitHead(wt)).toBeNull();
    expect(readBranchHead(wt)).toBeNull();
    expect(gitHeadFields(wt)).toEqual({});
    expect(readGitHead(repo)).toEqual({ repoRoot: repo, branch: 'main', commitSha: mainSha });
  });

  it('returns null for an unborn branch, a non-git folder, and empty input', () => {
    const repo = path.join(root, 'unborn');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    expect(readGitHead(repo)).toBeNull();

    const plain = mkdtempSync(path.join(tmpdir(), 'cm-not-git-'));
    try {
      // tmpdir() is not inside a repository on CI or dev machines.
      expect(readGitHead(plain)).toBeNull();
      expect(gitHeadFields(plain)).toEqual({});
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
    expect(readGitHead(undefined)).toBeNull();
    expect(readGitHead('')).toBeNull();
  });

  it('returns null for an unreadable HEAD instead of guessing', () => {
    const repo = path.join(root, 'garbage');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'HEAD'), 'not a ref\n');
    expect(readGitHead(repo)).toBeNull();
  });
});

describe('sanitizeGitHeadFields', () => {
  const sha = 'a'.repeat(40);
  it('keeps a full lowercase SHA and a clean branch', () => {
    expect(sanitizeGitHeadFields('main', sha)).toEqual({ branch: 'main', commitSha: sha });
    expect(sanitizeGitHeadFields(null, 'b'.repeat(64))).toEqual({ branch: null, commitSha: 'b'.repeat(64) });
  });
  it('drops both fields when the commit is missing or malformed', () => {
    expect(sanitizeGitHeadFields('main', undefined)).toBeNull();
    expect(sanitizeGitHeadFields('main', 'abc123')).toBeNull();
    expect(sanitizeGitHeadFields('main', 'A'.repeat(40))).toBeNull();
    expect(sanitizeGitHeadFields('main', 42)).toBeNull();
  });
  it('nulls a malformed branch next to a good commit', () => {
    expect(sanitizeGitHeadFields('bad\nname', sha)).toEqual({ branch: null, commitSha: sha });
    expect(sanitizeGitHeadFields('x'.repeat(300), sha)).toEqual({ branch: null, commitSha: sha });
    expect(sanitizeGitHeadFields({}, sha)).toEqual({ branch: null, commitSha: sha });
  });
});
