import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

describe('claude-mem generate honors the folder exclusions (#7820)', () => {
  it('skips excluded and unsafe folders without filing their edits elsewhere', () => {
    const project = generateIn({ files: ['src/auth/a.ts', 'auth/b.ts', 'app/res/c.xml'],
      // Saved by the child process, whose cwd is the project's real path.
      seed: `
      const { writeFileSync } = await import('fs');
      const { join } = await import('path');
      writeFileSync(paths.settings(), JSON.stringify({ CLAUDE_MEM_FOLDER_MD_EXCLUDE: [join(process.cwd(), 'src', 'auth')] }));
      [['Excluded edit', '/old-clone/src/auth/a.ts'], ['Kept edit', 'auth/b.ts'], ['Resource edit', 'app/res/c.xml']]
        .forEach(([title, file], i) => {
          const memory = 'memory-' + i;
          const id = store.createSDKSession('content-' + i, project, 'prompt');
          store.ensureMemorySessionIdRegistered(id, memory);
          store.storeObservation(memory, project, {
            type: 'discovery', title, subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
            files_read: [file], files_modified: []
          }, 1, 0, 100 + i);
        });
      `,
    });
    expect(existsSync(join(project, 'src', 'auth', 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(project, 'app', 'res', 'CLAUDE.md'))).toBe(false);
    const auth = readFileSync(join(project, 'auth', 'CLAUDE.md'), 'utf8');
    expect(auth).toContain('Kept edit');
    expect(auth).not.toContain('Excluded edit');
  }, 30_000);
});
