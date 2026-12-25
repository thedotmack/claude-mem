import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { getProjectName, getProjectContext } from '../../src/utils/project-name.js';

// A PATH shim that counts every git invocation while still running the real
// git, so the assertion is about how often git is started, not what it answers.
function countedGitPath(countDir: string): string {
  return `#!/bin/sh\necho x >> ${JSON.stringify(join(countDir, 'git-calls'))}\nexec ${JSON.stringify(Bun.which('git')!)} "$@"\n`;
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
      execFileSync(Bun.which('git')!, ['init', '-q'], { cwd: repo });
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

it.skipIf(process.platform === 'win32')('re-asks a non-repository directory after the miss lifetime, so a later git init is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-root-miss-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), countedGitPath(dir), { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;

    const plain = join(dir, 'plain');
    mkdirSync(join(plain, 'sub'), { recursive: true });
    expect(getProjectName(plain)).toBe('plain');
    expect(getProjectName(plain)).toBe('plain');

    execFileSync(Bun.which('git')!, ['init', '-q'], { cwd: plain });
    // Inside the miss lifetime the cached answer holds (the same window the
    // timeout fallback already waits); a process the age of a hook call does
    // not see the difference.
    expect(getProjectName(plain)).toBe('plain');
    // The cache must not serve a stale miss to a DIFFERENT directory.
    expect(getProjectName(join(plain, 'sub'))).toBe('plain');
    // One probe for `plain`, one for `sub`: the repeated asks re-used the miss.
    expect(readFileSync(join(dir, 'git-calls'), 'utf8').split('x\n').length - 1).toBe(2);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
