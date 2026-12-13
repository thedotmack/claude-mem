import { expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, delimiter } from 'node:path';
import { getProjectName } from '../../src/utils/project-name.js';

it.skipIf(process.platform === 'win32')('bounds a stuck Git discovery and avoids repeating it for the same directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-stalled-git-'));
  const oldPath = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), '#!/bin/sh\necho called >> calls\ntrap "" TERM\nexec /bin/sleep 2\n', { mode: 0o700 });
    process.env.PATH = dir + delimiter + oldPath;
    const before = performance.now();
    expect(getProjectName(dir)).toBe(basename(dir));
    expect(getProjectName(dir)).toBe(basename(dir));
    expect(performance.now() - before).toBeLessThan(1500);
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toBe('called\n');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 7000);
