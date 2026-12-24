import { afterEach, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

it('lists observations merged from a worktree once, in time order with the project\'s own (#7822)', () => {
  const project = generateIn({
    files: ['src/a.ts'],
    seed: `
      [['Older own edit', project], ['Merged edit', project + '/feature-x'], ['Newer own edit', project]].forEach(([title, storedProject], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, storedProject, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, storedProject, {
          type: 'feature', title, subtitle: null, narrative: null, facts: [], concepts: [],
          files_read: [], files_modified: ['src/a.ts']
        }, 1, 0, Date.UTC(2026, 9, 16, 12, i));
      });
      // The own rows carry the stamp too: they must still be listed once.
      store.db.prepare('UPDATE observations SET merged_into_project = ?').run(project);
    `,
  });
  const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
  expect(context.match(/Older own edit|Merged edit|Newer own edit/g))
    .toEqual(['Newer own edit', 'Merged edit', 'Older own edit']);
}, 30_000);
