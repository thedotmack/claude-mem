import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { getProjectName, getProjectContext } from '../../src/utils/project-name.js';

const realGit = Bun.which('git')!;

// A PATH shim that counts every git invocation while still running the real
// git, so the assertion is about how often git is started, not what it answers.
function countedGitPath(countDir: string): string {
  return `#!/bin/sh\necho x >> ${JSON.stringify(join(countDir, 'git-calls'))}\nexec ${JSON.stringify(realGit)} "$@"\n`;
}

it.skipIf(process.platform === 'win32')('resolves a directory\'s git root with one git call no matter how often it is asked (#8119)', () => {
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

    // One probe per distinct directory: 3 repos, asked at `src` and at the
    // root. A fourth round adds none.
    expect(readFileSync(join(dir, 'git-calls'), 'utf8').split('x\n').length - 1).toBe(6);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('asks git once for a non-repository directory, and again as soon as a git init changes the answer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-miss-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const gitCalls = () => readFileSync(join(dir, 'git-calls'), 'utf8').split('x\n').length - 1;

    const plain = join(dir, 'plain');
    const sub = join(plain, 'sub');
    mkdirSync(sub, { recursive: true });
    expect(getProjectName(sub)).toBe('sub');
    expect(getProjectName(sub)).toBe('sub');
    expect(gitCalls()).toBe(1);

    execFileSync(realGit, ['init', '-q'], { cwd: plain });
    expect(getProjectName(sub)).toBe('plain');
    expect(getProjectName(sub)).toBe('plain');
    expect(gitCalls()).toBe(2);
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
