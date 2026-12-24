import { afterEach, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanClaudeMd } from '../../src/cli/claude-md-commands.js';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

const previousCwd = process.cwd();
afterEach(() => {
  process.chdir(previousCwd);
  cleanupGeneratedProjects();
});

it('generate writes CLAUDE.local.md when the setting selects it, and clean removes its block (#7821)', async () => {
  const project = generateIn({
    files: ['src/a.ts'],
    settings: { CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'true' },
    seed: `
      const id = store.createSDKSession('content-local', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory-local');
      store.storeObservation('memory-local', project, {
        type: 'feature', title: 'Local edit', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: ['src/a.ts']
      }, 1, 0, 100);
    `,
  });
  const localFile = join(project, 'src', 'CLAUDE.local.md');
  expect(readFileSync(localFile, 'utf8')).toContain('Local edit');
  expect(existsSync(join(project, 'src', 'CLAUDE.md'))).toBe(false);

  process.chdir(project);
  expect(await cleanClaudeMd(false)).toBe(0);
  expect(existsSync(localFile)).toBe(false);
}, 30_000);
