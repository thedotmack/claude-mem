import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

test('regenerate uses the named environment when the folder name also has history', () => {
  const root = generateIn({
    writer: 'regenerate',
    files: ['src/a.ts'],
    settings: {
      CLAUDE_MEM_PROJECT_ENVIRONMENTS: JSON.stringify([{ name: 'inventory', patterns: ['project'], inherit: [] }]),
    },
    seed: `
      for (const key of ['inventory', 'project']) {
        const session = store.createSDKSession('session-' + key, key, 'prompt');
        store.ensureMemorySessionIdRegistered(session, 'memory-' + key);
        store.storeObservation('memory-' + key, key, {
          type: 'discovery', title: 'Edit for ' + key, subtitle: null, narrative: null, facts: [], concepts: [],
          files_read: [], files_modified: ['src/a.ts'],
        }, 1);
      }
    `,
  });
  const context = readFileSync(join(root, 'src', 'CLAUDE.md'), 'utf8');
  expect(context).toContain('Edit for inventory');
  expect(context).not.toContain('Edit for project');
}, 30_000);

test('regenerate includes merged worktrees without exposing unselected rows from partial merges', () => {
  const root = generateIn({
    writer: 'regenerate',
    files: ['src/a.ts', 'lib/b.ts'],
    settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '2' },
    seed: `
      [
        [project, null, 'Parent edit', 'src/a.ts'],
        ['partial', project, 'Adopted edit', 'src/a.ts'],
        ['partial', null, 'Unselected edit', 'src/a.ts'],
        ['other', null, 'Unrelated edit', 'src/a.ts'],
        ['worktree', project, 'Worktree edit', 'lib/b.ts'],
        ['nested', 'worktree', 'Chained edit', 'lib/b.ts'],
      ].forEach(([key, target, title, file], i) => {
        const memory = 'memory-' + i;
        const session = store.createSDKSession('session-' + i, key, 'prompt');
        store.ensureMemorySessionIdRegistered(session, memory);
        const row = store.storeObservation(memory, key, {
          type: 'discovery', title, subtitle: null, narrative: title, facts: [], concepts: [],
          files_read: [], files_modified: [file],
        }, 1, 0, 1700000000000 + i);
        if (target) store.db.run('UPDATE observations SET merged_into_project = ? WHERE id = ?', [target, row.id]);
      });
    `,
  });
  const src = readFileSync(join(root, 'src', 'CLAUDE.md'), 'utf8');
  expect(src).toContain('Parent edit');
  expect(src).toContain('Adopted edit');
  expect(src).not.toContain('Unselected edit');
  expect(src).not.toContain('Unrelated edit');
  const lib = readFileSync(join(root, 'lib', 'CLAUDE.md'), 'utf8');
  expect(lib).toContain('Worktree edit');
  expect(lib).toContain('Chained edit');
}, 30_000);
