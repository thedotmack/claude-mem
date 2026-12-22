import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fill } from './fixture.mjs';

test.skipIf(process.platform === 'win32')(
  'absolute Bun overrides work without PATH and never invoke project commands',
  () => {
    const base = mkdtempSync(join(tmpdir(), 'review runtime '));
    try {
      const data = join(base, 'data'),
        project = join(base, 'project'),
        bin = join(project, 'bin');
      mkdirSync(bin, { recursive: true });
      fill(data, 10);
      const run = join(process.cwd(), 'plugin/skills/2026/scripts/open.cjs');
      const node = Bun.which('node');
      const trusted = join(base, 'runtime'),
        invoked = join(base, 'invoked'),
        unexpected = join(base, 'unexpected');
      function script(path, contents) {
        writeFileSync(path, '#!/bin/sh\n' + contents + '\n');
        chmodSync(path, 0o700);
      }
      for (const folder of [project, bin]) script(join(folder, 'bun'), ': > "$UNEXPECTED"; exit 7');
      const launch = (env) =>
        spawnSync(node, [run], {
          cwd: project,
          env: {
            HOME: base,
            CLAUDE_MEM_DATA_DIR: data,
            CMEM_REVIEW_NO_OPEN: '1',
            PATH: '.:' + project + ':' + bin,
            INVOKED: invoked,
            UNEXPECTED: unexpected,
            EXE: process.execPath,
            ...env,
          },
          encoding: 'utf8',
        });
      for (const [relative, envName] of [
        ['custom', 'BUN'],
        ['another', 'BUN_PATH'],
        ['bun', 'BUN_INSTALL'],
        ['bin/bun', 'BUN_INSTALL'],
      ]) {
        const exe = join(trusted, relative);
        mkdirSync(join(trusted, 'bin'), { recursive: true });
        script(exe, ': > "$INVOKED"\nexec "$EXE" "$@"');
        const outcome = launch({ [envName]: envName === 'BUN_INSTALL' ? trusted : exe });
        expect(outcome.status).toBe(0);
        expect(existsSync(invoked)).toBe(true);
        rmSync(invoked);
        rmSync(exe);
      }
      const alias = join(base, 'alias');
      symlinkSync(join(project, 'bun'), alias);
      const outcome = launch({ BUN: alias, BUN_PATH: './bun', BUN_INSTALL: project });
      expect(existsSync(unexpected)).toBe(false);
      // A known system installation may still exist on a developer's machine.
      if (outcome.status !== 0) expect(outcome.stderr).toContain('needs Bun');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
);
