// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');

// Runs the worker's own search by meaning, which downloads its runtime and
// model (about 210 MB) into scripts/eval/.cache. Only the integration CI step
// that already loads an embedding model asks for that, so a local run skips it.
describe.skipIf(process.env.CLAUDE_MEM_TEST_PGVECTOR !== '1')('npm run eval:retrieval', () => {
  it('scores search by meaning, and is as good as the baseline once there is one', async () => {
    const work = mkdtempSync(join(tmpdir(), 'retrieval-eval-meaning-'));
    try {
      const committed = JSON.parse(readFileSync(join(ROOT, 'scripts', 'eval', 'retrieval-baseline.json'), 'utf8'));
      const first = join(work, 'baseline.json');
      const child = Bun.spawn(
        [process.execPath, 'scripts/eval/retrieval-eval.ts', '--json', join(work, 'result.json'),
          ...(committed.default ? [] : ['--update-baseline', '--baseline', first])],
        { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
      );
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      console.log(stdout);
      // The numbers to commit as the first baseline of this mode.
      if (exitCode === 0 && !committed.default) console.log(readFileSync(first, 'utf8'));
      if (exitCode !== 0) console.error(stderr);
      expect(exitCode).toBe(0);
      const result = JSON.parse(readFileSync(join(work, 'result.json'), 'utf8'));
      expect(result.mode).toBe('default');
      expect(result.results.flatMap((row: { otherProject: string[] }) => row.otherProject)).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 15 * 60_000);
});
