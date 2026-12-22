import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

describe('CLAUDE.md observation order across legacy seconds and milliseconds epochs', () => {
  it('keeps a newer legacy seconds row ahead of an older millisecond row under the per-folder limit', () => {
    const olderMs = Date.UTC(2026, 9, 16, 12);
    const newerMs = Date.UTC(2026, 9, 17, 12);
    const project = generateIn({ files: ['src/day.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      [['Older millisecond edit', ${olderMs}], ['Newer legacy seconds edit', ${newerMs} / 1000]].forEach(([title, epoch], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        // A legacy row has a valid created_at text but seconds in the epoch column.
        const saved = store.storeObservation(memory, project, {
          type: 'discovery', title, subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: ['src/day.ts'], files_modified: []
        }, 1, 0, ${olderMs});
        store.db.prepare('UPDATE observations SET created_at_epoch = ?, created_at = ? WHERE id = ?')
          .run(epoch, new Date(epoch < 1_000_000_000_000 ? epoch * 1000 : epoch).toISOString(), saved.id);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Newer legacy seconds edit');
    expect(context).not.toContain('Older millisecond edit');
  }, 30_000);
});
