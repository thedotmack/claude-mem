import { afterEach, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

it('lists observations merged from a worktree once, in time order with the project\'s own (#7822)', () => {
  const project = generateIn({
    files: ['src/a.ts', 'lib/b.ts'],
    seed: `
      const worktree = project + '/feature-x';
      [
        ['Older own edit', project, 'src/a.ts'],
        ['Merged edit', worktree, 'src/a.ts'],
        ['Newer own edit', project, 'src/a.ts'],
        ['Merged-only folder edit', worktree, 'lib/b.ts'],
      ].forEach(([title, storedProject, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, storedProject, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, storedProject, {
          type: 'feature', title, subtitle: null, narrative: null, facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, Date.UTC(2026, 9, 16, 12, i));
      });
      // The own rows carry the stamp too: they must still be listed once.
      store.db.prepare('UPDATE observations SET merged_into_project = ?').run(project);
    `,
  });
  const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
  expect(context.match(/Older own edit|Merged edit|Newer own edit/g))
    .toEqual(['Newer own edit', 'Merged edit', 'Older own edit']);
  expect(readFileSync(join(project, 'lib', 'CLAUDE.md'), 'utf8')).toContain('Merged-only folder edit');
}, 30_000);
