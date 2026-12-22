import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSupercode } from '../../src/npx-cli/commands/repository-pilot';

const posix = test.skipIf(process.platform === 'win32');

function withRunner(value: string | undefined, run: () => void) {
  const previous = process.env.CLAUDE_MEM_REPO_LAB;
  if (value === undefined) delete process.env.CLAUDE_MEM_REPO_LAB;
  else process.env.CLAUDE_MEM_REPO_LAB = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_MEM_REPO_LAB;
    else process.env.CLAUDE_MEM_REPO_LAB = previous;
  }
}

test('installing Claude-Mem never starts repository discovery', () => {
  const installer = readFileSync(new URL('../../src/npx-cli/commands/install.ts', import.meta.url), 'utf8');
  expect(installer).not.toMatch(/repository-pilot|supercode|deepwiki|CLAUDE_MEM_REPO_LAB/i);
});

posix('a relative runner path is refused', () => {
  withRunner('./run', () => expect(runSupercode(['setup'])).toBe(1));
});

posix('supercode passes only the requested command to the chosen runner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'repository pilot '));
  const lab = join(dir, 'stub');
  try {
    writeFileSync(lab, '#!/bin/sh\necho "$*" >> "$0.calls"\ntest "$2" != refresh || exit 7\n', { mode: 0o700 });
    withRunner(lab, () => {
      expect(runSupercode(['setup'])).toBe(0);
      expect(runSupercode([])).toBe(0);
      expect(runSupercode(['refresh'])).toBe(7);
    });
    expect(readFileSync(lab + '.calls', 'utf8').trim().split('\n')).toEqual([
      'supercode setup', 'supercode status', 'supercode refresh',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
