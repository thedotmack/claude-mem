import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, delimiter } from 'node:path';
import { getProjectName } from '../../src/utils/project-name.js';

it.skipIf(process.platform === 'win32')('bounds a stuck Git discovery and avoids repeating it for the same directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-stalled-git-'));
  const oldPath = process.env.PATH;
  const realGit = Bun.which('git')!;
  try {
    // core.worktree is one of the layouts that still needs git, so this
    // exercises the bounded probe path instead of the nearest-.git fast path.
    const repository = join(dir, 'myrepo');
    mkdirSync(repository);
    execFileSync(realGit, ['init', '-q', repository]);
    appendFileSync(join(repository, '.git', 'config'), '\n[core]\n\tworktree = ../worktree\n');
    writeFileSync(join(dir, 'git'), '#!/bin/sh\necho called >> calls\ntrap "" TERM\nexec /bin/sleep 20\n', { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const before = performance.now();
    expect(getProjectName(repository)).toBe(basename(repository));
    expect(getProjectName(repository)).toBe(basename(repository));
    expect(performance.now() - before).toBeLessThan(9_000); // one 5 s limit, not two
    expect(readFileSync(join(repository, 'calls'), 'utf8')).toBe('called\n');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('resolves a subdirectory without starting a slow Git', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-slow-git-'));
  const oldPath = process.env.PATH;
  try {
    const repository = join(dir, 'myrepo');
    const subdirectory = join(repository, 'packages', 'api');
    mkdirSync(subdirectory, { recursive: true });
    execFileSync('git', ['init', '-q', repository]);
    writeFileSync(join(dir, 'git'), `#!/bin/sh\ntouch ${JSON.stringify(join(dir, 'called'))}\n/bin/sleep 0.7\nexec '${Bun.which('git')}' "$@"\n`, { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    expect(getProjectName(subdirectory)).toBe('myrepo');
    expect(existsSync(join(dir, 'called'))).toBe(false);
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
