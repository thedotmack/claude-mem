import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEARCH_CONSTANTS } from '../../src/services/worker/search/types.js';
import { DEFAULT_EMBEDDING_MODEL } from '../../src/services/vector/models.js';

// One exact keyword match ranks last by meaning. At the semantic cutoff
// it gets two votes. One row later it ties the best semantic row on one
// vote each and loses the tie because it is older.
for (const mode of ['quality', 'pooled']) {
  for (const extra of [0, 1]) {
    test(`${mode} respects the semantic voting cutoff with ${extra} extra rows`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'prompt-eval-'));
      try {
        const count = SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES + extra;
        const turns = Array.from({ length: count }, (_, i) => ({
          dia_id: 'D' + i, speaker: 'A', text: i === 0 ? 'zebra rabbit' : 'decoy ' + i,
        }));
        writeFileSync(join(dir, 'locomo10.json'), JSON.stringify([{
          conversation: { session_1: turns, session_1_date_time: '1:00 pm on 1 May, 2026' },
          qa: [{ category: 1, question: 'zebra rabbit', evidence: ['D0'] }],
        }]));
        const dims = DEFAULT_EMBEDDING_MODEL.dims;
        const docs = new Float32Array(count * dims);
        for (let i = 0; i < count; i++) docs[i * dims + (i === 0 ? 1 : 0)] = 1;
        const query = new Float32Array(dims);
        query[0] = 1;
        writeFileSync(join(dir, 'locomo-parts.f32'), docs);
        writeFileSync(join(dir, mode === 'pooled' ? 'prompt-queries-pooled.f32' : 'prompt-queries.f32'), query);
        const run = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../scripts/eval/prompt-search-eval.ts'), mode, dir], {
          env: { ...process.env, CLAUDE_MEM_DATA_DIR: dir }, stdout: 'pipe', stderr: 'pipe',
        });
        expect(run.exitCode).toBe(0);
        const output = run.stdout.toString();
        for (const policy of ['date', 'bm25']) {
          expect(output).toContain(`| keyword, ${policy} | 1.000 |`);
          expect(output).toContain(`| fused, ${policy} | ${extra ? '0.000' : '1.000'} |`);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}
