import { afterEach, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

it('generate leaves a CLAUDE.md.tmp that is already in the folder alone', () => {
  const project = generateIn({
    files: ['src/a.ts', 'src/CLAUDE.md.tmp'],
    seed: `
      const id = store.createSDKSession('content-temp', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory-temp');
      store.storeObservation('memory-temp', project, {
        type: 'feature', title: 'Temp edit', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: ['src/a.ts']
      }, 1, 0, 100);
    `,
  });
  const folder = join(project, 'src');
  expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toContain('Temp edit');
  expect(readdirSync(folder).sort()).toEqual(['CLAUDE.md', 'CLAUDE.md.tmp', 'a.ts']);
  expect(readFileSync(join(folder, 'CLAUDE.md.tmp'), 'utf8')).toBe('export {};');
}, 30_000);
