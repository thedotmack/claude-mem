import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, delimiter } from 'node:path';
import { getProjectName } from '../../src/utils/project-name.js';

it.skipIf(process.platform === 'win32')('bounds a stuck Git discovery and avoids repeating it for the same directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-stalled-git-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), '#!/bin/sh\necho called >> calls\ntrap "" TERM\nexec /bin/sleep 20\n', { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const before = performance.now();
    expect(getProjectName(dir)).toBe(basename(dir));
    expect(getProjectName(dir)).toBe(basename(dir));
    expect(performance.now() - before).toBeLessThan(9_000); // one 5 s limit, not two
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toBe('called\n');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

it.skipIf(process.platform === 'win32')('waits for a slow Git, so a subdirectory keeps its repository name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-slow-git-'));
  const oldPath = process.env.PATH;
  try {
    const repository = join(dir, 'myrepo');
    const subdirectory = join(repository, 'packages', 'api');
    mkdirSync(subdirectory, { recursive: true });
    execFileSync('git', ['init', '-q', repository]);
    writeFileSync(join(dir, 'git'), `#!/bin/sh\n/bin/sleep 0.7\nexec '${Bun.which('git')}' "$@"\n`, { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    expect(getProjectName(subdirectory)).toBe('myrepo');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
