import { afterEach, expect, it } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { cleanClaudeMd } from '../../src/cli/claude-md-commands.js';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

const previousCwd = process.cwd();
afterEach(() => {
  process.chdir(previousCwd);
  cleanupGeneratedProjects();
});

it('clean removes the block generate wrote to a tracked folder it otherwise skips', async () => {
  const project = generateIn({
    files: ['.vscode/settings.json'],
    seed: `
      const id = store.createSDKSession('content-clean', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory-clean');
      store.storeObservation('memory-clean', project, {
        type: 'feature', title: 'Editor settings', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: ['.vscode/settings.json']
      }, 1, 0, 100);
    `,
  });
  const generated = join(project, '.vscode', 'CLAUDE.md');
  expect(existsSync(generated)).toBe(true);
  // An untracked dependency folder is still not walked.
  const dependency = join(project, 'node_modules', 'pkg', 'CLAUDE.md');
  mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(dependency, '<claude-mem-context>\nbody\n</claude-mem-context>\n');

  process.chdir(project);
  expect(await cleanClaudeMd(false)).toBe(0);
  expect(existsSync(generated)).toBe(false);
  expect(existsSync(dependency)).toBe(true);
}, 30_000);
