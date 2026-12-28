import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

test('regenerate in local mode leaves shared instructions untouched', () => {
  const root = generateIn({
    writer: 'regenerate',
    files: ['src/a.ts', 'src/CLAUDE.md'],
    settings: { CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'true' },
    seed: `
      const session = store.createSDKSession('session', project, 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'memory');
      store.storeObservation('memory', project, {
        type: 'discovery', title: 'Local edit', subtitle: null, narrative: 'fixture', facts: [],
        concepts: [], files_read: [], files_modified: ['src/a.ts'],
      }, 1, 0, 1700000000000);
    `,
  });
  expect(readFileSync(join(root, 'src', 'CLAUDE.md'), 'utf8')).toBe('export {};');
  expect(readFileSync(join(root, 'src', 'CLAUDE.local.md'), 'utf8')).toContain('Local edit');
}, 30_000);

test('regenerate --clean handles both filenames after switching back to shared mode', () => {
  const root = generateIn({ files: ['src/a.ts'], settings: { CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'false' }, seed: '' });
  const local = join(root, 'src', 'CLAUDE.local.md');
  const shared = join(root, 'src', 'CLAUDE.md');
  const block = '<claude-mem-context>\nGenerated\n</claude-mem-context>';
  writeFileSync(local, 'Local instructions\n' + block);
  writeFileSync(shared, block);
  const script = join(import.meta.dir, '../../scripts/regenerate-claude-md.ts');
  const clean = (dryRun: boolean) => Bun.spawnSync([process.execPath, script, '--clean', ...(dryRun ? ['--dry-run'] : [])],
    { cwd: root, env: { ...process.env, CLAUDE_MEM_DATA_DIR: join(root, '../data') } });
  expect(clean(true).exitCode).toBe(0);
  expect(readFileSync(local, 'utf8')).toContain(block);
  expect(clean(false).exitCode).toBe(0);
  expect(existsSync(shared)).toBe(false);
  expect(readFileSync(local, 'utf8').trim()).toBe('Local instructions');
}, 30_000);
