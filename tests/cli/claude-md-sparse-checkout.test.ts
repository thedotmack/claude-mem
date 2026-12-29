import { afterEach, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

it.each(['generate', 'regenerate'] as const)('%s writes only to checked-out folders in a sparse checkout', writer => {
  const project = generateIn({
    writer,
    files: ['src/a.ts', 'src/kept.ts', 'src/z.ts', 'other/data.ts'],
    seed: `
      const sparse = Bun.spawnSync(['git', 'sparse-checkout', 'set', '--no-cone', '/src/kept.ts']);
      if (sparse.exitCode !== 0) throw new Error(sparse.stderr.toString());
      const id = store.createSDKSession('content', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory');
      store.storeObservation('memory', project, {
        type: 'discovery', title: 'Shared change', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: ['src/kept.ts', 'other/data.ts'], files_modified: []
      }, 1);
    `,
  });

  expect(readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8')).toContain('Shared change');
  expect(existsSync(join(project, 'other'))).toBe(false);
}, 30_000);
