import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

describe('CLAUDE.md observation order across legacy seconds and milliseconds epochs', () => {
  it.each(['generate', 'regenerate'] as const)('%s keeps and displays the newest instant under the per-folder limit', writer => {
    const olderMs = Date.UTC(2026, 9, 16, 12);
    const newerMs = Date.UTC(2026, 9, 17, 12);
    const project = generateIn({ writer, files: ['src/day.ts', 'lib/day.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      [
        ['Older millisecond edit', ${olderMs}, 'src/day.ts'],
        ['Newer legacy seconds edit', ${newerMs} / 1000, 'src/day.ts'],
        ['Same instant in milliseconds', ${newerMs}, 'lib/day.ts'],
      ].forEach(([title, epoch, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        // A legacy row has a valid created_at text but seconds in the epoch column.
        const saved = store.storeObservation(memory, project, {
          type: 'discovery', title, subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [file], files_modified: []
        }, 1, 0, ${olderMs});
        store.db.prepare('UPDATE observations SET created_at_epoch = ?, created_at = ? WHERE id = ?')
          .run(epoch, new Date(epoch < 1_000_000_000_000 ? epoch * 1000 : epoch).toISOString(), saved.id);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Newer legacy seconds edit');
    expect(context).not.toContain('Older millisecond edit');
    // Compare clocks from the same child process, independent of its time zone.
    const reference = readFileSync(join(project, 'lib', 'CLAUDE.md'), 'utf8');
    const clock = (text: string) => /^\| #\d+ \| ([^|]+) \|/m.exec(text)?.[1];
    expect(clock(reference)).toBeDefined();
    expect(clock(context)).toBe(clock(reference));
  }, 30_000);
});
