import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

// #7079: a file list stored as a plain string (#3423) selects the row for its
// folder, so the folder heading must read the same value instead of "General".
describe('claude-mem generate with a plain-string stored file list', () => {
  it('files the observation under its file name', () => {
    const project = generateIn({ files: ['src/plain.ts'], seed: `
      const id = store.createSDKSession('content-plain', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory-plain');
      store.storeObservation('memory-plain', project, {
        type: 'feature', title: 'Plain string file row', subtitle: null, narrative: 'native fixture',
        facts: [], concepts: [], files_read: [], files_modified: ['src/plain.ts']
      }, 1, 0, 100);
      store.db.run("UPDATE observations SET files_modified = 'src/plain.ts', files_read = NULL");
    ` });
    const claudeMd = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(claudeMd).toContain('Plain string file row');
    expect(claudeMd).toContain('**plain.ts**');
    expect(claudeMd).not.toContain('**General**');
    // Spawns Bun and runs every migration on a fresh database.
  }, 30_000);
});
