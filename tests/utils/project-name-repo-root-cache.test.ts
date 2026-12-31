import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { getProjectName, getProjectContext } from '../../src/utils/project-name.js';

const realGit = Bun.which('git')!;

// A PATH shim that counts every git invocation while still running the real
// git, so the assertion is about how often git is started, not what it answers.
function countedGitPath(countDir: string): string {
  return `#!/bin/sh\necho x >> ${JSON.stringify(join(countDir, 'git-calls'))}\nexec ${JSON.stringify(realGit)} "$@"\n`;
}

const noGitCalls = (countDir: string): number => {
  const file = join(countDir, 'git-calls');
  return existsSync(file) ? readFileSync(file, 'utf8').split('x\n').length - 1 : 0;
};

it.skipIf(process.platform === 'win32')('resolves a directory\'s git root without starting git no matter how often it is asked (#8119, #8760)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-cache-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;

    const repos = ['alpha', 'beta', 'gamma'].map(name => {
      const repo = join(dir, name);
      mkdirSync(join(repo, 'src'), { recursive: true });
      execFileSync(realGit, ['init', '-q'], { cwd: repo });
      return repo;
    });

    // A work-view read resolves a project per stored session: the same
    // checkouts are asked once per session, so a read over many sessions used
    // to start one git process per question instead of per directory.
    for (let round = 0; round < 4; round++) {
      for (const [index, repo] of repos.entries()) {
        expect(getProjectName(join(repo, 'src'))).toBe(repo.slice(dir.length + 1));
        expect(getProjectContext(repo).primary).toBe(repo.slice(dir.length + 1));
      }
    }

    // The nearest `.git` names the root, so no git process is needed at all.
    expect(noGitCalls(dir)).toBe(0);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('starts no git for a non-repository directory, and sees a git init at once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-miss-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;

    const plain = join(dir, 'plain');
    const sub = join(plain, 'sub');
    mkdirSync(sub, { recursive: true });
    expect(getProjectName(sub)).toBe('sub');
    expect(getProjectName(sub)).toBe('sub');
    expect(noGitCalls(dir)).toBe(0);

    execFileSync(realGit, ['init', '-q'], { cwd: plain });
    expect(getProjectName(sub)).toBe('plain');
    expect(getProjectName(sub)).toBe('plain');
    expect(noGitCalls(dir)).toBe(0);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('starts no git for each new subfolder of a known repository (#8760)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-subfolders-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const repo = join(dir, 'myrepo');
    mkdirSync(repo);
    execFileSync(realGit, ['init', '-q'], { cwd: repo });

    for (let index = 0; index < 12; index++) {
      const subfolder = join(repo, `agents-${index}`, 'work');
      mkdirSync(subfolder, { recursive: true });
      expect(getProjectName(subfolder)).toBe('myrepo');
    }
    expect(noGitCalls(dir)).toBe(0);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('still asks git when GIT_DIR/GIT_WORK_TREE are set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-env-'));
  const oldPath = process.env.PATH;
  const oldGitDir = process.env.GIT_DIR;
  const oldWorkTree = process.env.GIT_WORK_TREE;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const checkout = join(dir, 'checkout');
    const target = join(dir, 'elsewhere');
    mkdirSync(checkout);
    mkdirSync(target);
    execFileSync(realGit, ['init', '-q'], { cwd: checkout });
    execFileSync(realGit, ['init', '-q'], { cwd: target });

    process.env.GIT_DIR = join(target, '.git');
    process.env.GIT_WORK_TREE = target;
    expect(getProjectName(join(checkout))).toBe('elsewhere');
    expect(noGitCalls(dir)).toBeGreaterThan(0);
  } finally {
    if (oldGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldGitDir;
    if (oldWorkTree === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = oldWorkTree;
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('still asks git for core.worktree and inside .git or a broken .git pointer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-edge-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;

    const worktree = join(dir, 'worktree');
    mkdirSync(worktree);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'sub'), { recursive: true });
    execFileSync(realGit, ['init', '-q'], { cwd: repo });
    execFileSync(realGit, ['-C', repo, 'config', 'core.worktree', worktree]);
    expect(getProjectName(join(repo, 'sub'))).toBe('worktree');

    // Spellings git accepts but never writes itself.
    for (const [name, config, expected] of [
      ['one-line', `[core] worktree = ${worktree}`, 'worktree'],
      ['quoted-bare', '[core]\n\tbare = "true"', 'sub'],
    ] as const) {
      const configured = join(dir, name);
      mkdirSync(join(configured, 'sub'), { recursive: true });
      execFileSync(realGit, ['init', '-q'], { cwd: configured });
      appendFileSync(join(configured, '.git', 'config'), `\n${config}\n`);
      expect(getProjectName(join(configured, 'sub'))).toBe(expected);
    }

    const plain = join(dir, 'plain');
    mkdirSync(plain);
    execFileSync(realGit, ['init', '-q'], { cwd: plain });
    expect(getProjectName(join(plain, '.git'))).toBe('.git');

    const broken = join(dir, 'broken');
    mkdirSync(broken);
    writeFileSync(join(broken, '.git'), 'gitdir: /nonexistent/gitdir\n');
    expect(getProjectName(broken)).toBe('broken');
    expect(noGitCalls(dir)).toBeGreaterThan(0);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('resolves a worktree checkout and its subfolders without starting git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-worktree-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const repo = join(dir, 'main-repo');
    mkdirSync(repo);
    execFileSync(realGit, ['init', '-q'], { cwd: repo });
    execFileSync(realGit, ['-C', repo, 'config', 'user.email', 'test@example.com']);
    execFileSync(realGit, ['-C', repo, 'config', 'user.name', 'Test']);
    writeFileSync(join(repo, 'README.md'), 'base\n');
    execFileSync(realGit, ['-C', repo, 'add', 'README.md']);
    execFileSync(realGit, ['-C', repo, 'commit', '-m', 'base']);
    const linked = join(dir, 'linked-wt');
    execFileSync(realGit, ['-C', repo, 'worktree', 'add', '-b', 'feature', linked]);
    mkdirSync(join(linked, 'src'), { recursive: true });

    expect(getProjectName(join(linked, 'src'))).toBe('linked-wt');
    expect(noGitCalls(dir)).toBe(0);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

// The worker lives for days, so a remembered root must not outlive the checkout layout it came from.
it('follows a repository created or removed inside an already resolved one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-nested-'));
  try {
    const outer = join(dir, 'outer');
    const inner = join(outer, 'inner');
    mkdirSync(inner, { recursive: true });
    execFileSync(realGit, ['init', '-q'], { cwd: outer });
    expect(getProjectName(inner)).toBe('outer');

    execFileSync(realGit, ['init', '-q'], { cwd: inner });
    expect(getProjectName(inner)).toBe('inner');

    rmSync(join(inner, '.git'), { recursive: true, force: true });
    expect(getProjectName(inner)).toBe('outer');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('follows a symlink that is pointed at another repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-link-'));
  try {
    for (const name of ['one', 'two']) {
      mkdirSync(join(dir, name, 'src'), { recursive: true });
      execFileSync(realGit, ['init', '-q'], { cwd: join(dir, name) });
    }
    const link = join(dir, 'current');
    symlinkSync(join(dir, 'one', 'src'), link);
    expect(getProjectName(link)).toBe('one');
    rmSync(link);
    symlinkSync(join(dir, 'two', 'src'), link);
    expect(getProjectName(link)).toBe('two');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
