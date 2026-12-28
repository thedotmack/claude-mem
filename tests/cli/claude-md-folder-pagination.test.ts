import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

describe('CLAUDE.md direct-child pagination', () => {
  it.each(['generate', 'regenerate'] as const)('%s respects a configured observation count of zero', (writer) => {
    const project = generateIn({ writer, files: ['src/direct.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '0' },
      seed: `
      const id = store.createSDKSession('content', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory');
      store.storeObservation('memory', project, {
        type: 'discovery', title: 'Excluded by zero count', subtitle: null,
        narrative: 'synthetic fixture', facts: [], concepts: [],
        files_read: ['src/direct.ts'], files_modified: []
      }, 1, 0, 100);
      `,
    });
    expect(existsSync(join(project, 'src', 'CLAUDE.md'))).toBe(false);
  }, 30_000);

  it.each(['generate', 'regenerate'] as const)('%s finds an older direct child behind newer nested candidates', (writer) => {
    const project = generateIn({ writer, files: ['src/direct.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      for (let i = 0; i < 6; i++) {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title: i === 0 ? 'Wanted direct child' : 'Nested candidate ' + i,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [i === 0 ? 'src/direct.ts' : 'src/nested/n' + i + '.ts'], files_modified: []
        }, 1, 0, 100 + i);
      }
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Wanted direct child');
    expect(context).not.toContain('Nested candidate');
    // Spawns Bun and runs every migration on a fresh database: well past the
    // 5s default on a slow runner.
  }, 30_000);
  it('pages every folder on its own from the one shared scan', () => {
    // src/a and lib/a share a bucket; src's only row is older than both pages.
    const project = generateIn({ files: ['src/a/x.ts', 'lib/a/y.ts', 'src/z.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      [['Old src edit', 'src/z.ts'], ['Old src/a edit', 'src/a/x.ts'], ['New lib/a edit', 'lib/a/y.ts'], ['New src/a edit', 'src/a/x.ts']]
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
    const srcA = readFileSync(join(project, 'src', 'a', 'CLAUDE.md'), 'utf8');
    expect(srcA).toContain('New src/a edit');
    expect(srcA).not.toContain('Old src/a edit');
    expect(srcA).not.toContain('lib/a');
    const libA = readFileSync(join(project, 'lib', 'a', 'CLAUDE.md'), 'utf8');
    expect(libA).toContain('New lib/a edit');
    expect(libA).not.toContain('src/a edit');
    expect(readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8')).toContain('Old src edit');
    expect(existsSync(join(project, 'lib', 'CLAUDE.md'))).toBe(false);
  }, 30_000);
  it('keeps relative evidence for a same-named top-level folder out of a nested folder', () => {
    // src/auth and auth share a bucket. The newest row names relative
    // auth/login.ts, which belongs to auth only; it must not take src/auth's
    // one slot from the older src/auth edit.
    const project = generateIn({ files: ['src/auth/x.ts', 'auth/login.ts'], settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      [['Older src/auth edit', 'src/auth/x.ts'], ['Newer top-level auth edit', 'auth/login.ts']]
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
    const srcAuth = readFileSync(join(project, 'src', 'auth', 'CLAUDE.md'), 'utf8');
    expect(srcAuth).toContain('Older src/auth edit');
    expect(srcAuth).not.toContain('Newer top-level auth edit');
    const auth = readFileSync(join(project, 'auth', 'CLAUDE.md'), 'utf8');
    expect(auth).toContain('Newer top-level auth edit');
    expect(auth).not.toContain('Older src/auth edit');
  }, 30_000);
  it('includes direct children recorded as absolute tool paths', () => {
    // Read/Edit/Write tool inputs store absolute file paths, while generate
    // looks folders up by their project-relative path.
    const project = generateIn({ files: ['src/auth/login.ts'],
      seed: ({ root, project }) => `
      const files = [
        ['Absolute-path edit', ${JSON.stringify(join(project, 'src', 'auth', 'login.ts'))}],
        ['Relative-path edit', 'src/auth/login.ts'],
        ['Backslash-path edit', 'src\\\\auth\\\\login.ts'],
        ['Other package with the same folder name', ${JSON.stringify(join(project, 'packages', 'widget', 'src', 'auth', 'button.ts'))}],
        ['Edit from another checkout of the project', ${JSON.stringify(join(root, 'old-clone', 'src', 'auth', 'login.ts'))}],
      ];
      files.forEach(([title, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, 100 + i);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'auth', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Absolute-path edit');
    expect(context).toContain('Relative-path edit');
    expect(context).toContain('Backslash-path edit');
    // An absolute path elsewhere in the checkout that merely ends in src/auth is not a child.
    expect(context).not.toContain('Other package with the same folder name');
    // A checkout elsewhere that shares the project key keeps its history.
    expect(context).toContain('Edit from another checkout of the project');
  }, 30_000);
  it('lists days newest-first, matching the newest-first rows', () => {
    // Noon UTC, one day apart: two distinct local days in any time zone.
    const olderEpoch = Date.UTC(2026, 9, 16, 12); const newerEpoch = Date.UTC(2026, 9, 17, 12);
    const project = generateIn({ files: ['src/day.ts'],
      seed: `
      [['Older day edit', ${olderEpoch}], ['Newer day edit', ${newerEpoch}]].forEach(([title, epoch], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: ['src/day.ts']
        }, 1, 0, epoch);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    const dayHeaders = [...context.matchAll(/^### (.+)$/gm)].map(match => match[1]);
    expect(dayHeaders).toHaveLength(2);
    expect(context.indexOf('Newer day edit')).toBeLessThan(context.indexOf('Older day edit'));
    expect(context.indexOf(`### ${dayHeaders[0]}`)).toBeLessThan(context.indexOf('Newer day edit'));
    expect(context.indexOf('Older day edit')).toBeGreaterThan(context.indexOf(`### ${dayHeaders[1]}`));
  }, 30_000);
  it('also lists days newest-first for `npm run claude-md:regenerate`', () => {
    // Noon UTC, one day apart: two distinct local days in any time zone.
    const olderEpoch = Date.UTC(2026, 9, 16, 12); const newerEpoch = Date.UTC(2026, 9, 17, 12);
    const project = generateIn({ files: ['src/day.ts'], writer: 'regenerate',
      seed: `
      [['Older day edit', ${olderEpoch}], ['Newer day edit', ${newerEpoch}]].forEach(([title, epoch], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: ['src/day.ts']
        }, 1, 0, epoch);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    const dayHeaders = [...context.matchAll(/^### (.+)$/gm)].map(match => match[1]);
    expect(dayHeaders).toHaveLength(2);
    expect(context.indexOf('Newer day edit')).toBeLessThan(context.indexOf('Older day edit'));
    expect(context.indexOf(`### ${dayHeaders[0]}`)).toBeLessThan(context.indexOf('Newer day edit'));
    expect(context.indexOf('Older day edit')).toBeGreaterThan(context.indexOf(`### ${dayHeaders[1]}`));
  }, 30_000);
  it('finds a nested folder for `npm run claude-md:regenerate`, whichever separator the paths use', () => {
    const project = generateIn({ files: ['src/services/a.ts'], writer: 'regenerate',
      seed: `
      [['Slash edit', 'src/services/a.ts'], ['Backslash edit', String.raw\`src\\services\\a.ts\`]].forEach(([title, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title, subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, 100 + i);
      });
      `,
    });
    const context = readFileSync(join(project, 'src', 'services', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Slash edit');
    expect(context).toContain('Backslash edit');
  }, 30_000);
  it('heads each row with a file that is in the folder, not a same-named folder in another package', () => {
    const project = generateIn({ files: ['src/b.ts'],
      seed: ({ project }) => `
      const id = store.createSDKSession('content-0', project, 'prompt');
      store.ensureMemorySessionIdRegistered(id, 'memory-0');
      // One edit touched a file in another package's src/ first, then this folder's file.
      store.storeObservation('memory-0', project, {
        type: 'discovery', title: 'Cross-package edit',
        subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
        files_read: [], files_modified: [${JSON.stringify(join(project, 'packages', 'w', 'src', 'a.ts'))}, ${JSON.stringify(join(project, 'src', 'b.ts'))}]
      }, 1, 0, 100);
      `,
    });
    const context = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(context).toContain('Cross-package edit');
    expect(context).toContain('**b.ts**');
    expect(context).not.toContain('**a.ts**');
  }, 30_000);
  it('includes mixed-separator Windows paths through findObservationsByFolders prefiltering', () => {
    const project = generateIn({ files: ['src/auth/login.ts', 'auth/login.ts'],
      seed: ({ project }) => `
      const files = [
        ['Windows mixed-separator absolute edit', ${JSON.stringify('C:\\repo\\src\\auth/login.ts')}],
        ['Mixed-separator relative edit', ${JSON.stringify('src/auth\\login.ts')}],
        ['Windows case and mixed-separator edit', ${JSON.stringify('c:/Repo/SRC\\Auth/session.ts')}],
        ['Top-level auth backslash edit', ${JSON.stringify('auth\\login.ts')}],
        ['Nested package mixed-separator edit', ${JSON.stringify(join(project, 'packages', 'widget', 'src', 'auth') + '\\button.ts')}],
        ['Deeper mixed-separator edit', ${JSON.stringify('C:\\repo\\src\\auth\\nested/deep.ts')}],
      ];
      files.forEach(([title, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, 100 + i);
      });
      `,
    });
    const srcAuth = readFileSync(join(project, 'src', 'auth', 'CLAUDE.md'), 'utf8');
    expect(srcAuth).toContain('Windows mixed-separator absolute edit');
    expect(srcAuth).toContain('Mixed-separator relative edit');
    expect(srcAuth).toContain('Windows case and mixed-separator edit');
    expect(srcAuth).toContain('**login.ts**');
    expect(srcAuth).toContain('**session.ts**');
    expect(srcAuth).not.toContain('Top-level auth backslash edit');
    expect(srcAuth).not.toContain('Nested package mixed-separator edit');
    expect(srcAuth).not.toContain('Deeper mixed-separator edit');
    const auth = readFileSync(join(project, 'auth', 'CLAUDE.md'), 'utf8');
    expect(auth).toContain('Top-level auth backslash edit');
    expect(auth).not.toContain('Windows mixed-separator absolute edit');
    expect(auth).not.toContain('Windows case and mixed-separator edit');
    expect(auth).not.toContain('Mixed-separator relative edit');
    expect(auth).not.toContain('Nested package mixed-separator edit');
    expect(auth).not.toContain('Deeper mixed-separator edit');
  }, 30_000);

  it('keeps a Windows edit in the most specific folder across non-ASCII case changes', () => {
    const project = generateIn({
      files: ['src/index.ts', 'MÜNCHEN/src/handler.ts'],
      settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: `
      const rows = [
        ['Top-level edit', 'src/index.ts'],
        ['Windows edit', ${JSON.stringify('C:\\repo\\münchen\\src\\handler.ts')}],
        ['Wrong-case relative edit', 'münchen/src/other.ts'],
      ];
      rows.forEach(([title, file], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title, subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, 100 + i);
      });
      `,
    });
    const top = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(top).toContain('Top-level edit');
    expect(top).not.toContain('Windows edit');
    const nested = readFileSync(join(project, 'MÜNCHEN', 'src', 'CLAUDE.md'), 'utf8');
    expect(nested).toContain('Windows edit');
    expect(nested).not.toContain('Wrong-case relative edit');
  }, 30_000);

  it('keeps an older file in its own folder when the more specific page is full', () => {
    // The fixture checkout is named project. Its name must not become part
    // of the relative folder when matching the local auth/top.ts path.
    const project = generateIn({
      files: ['auth/top.ts', 'project/auth/other.ts', 'src/auth/latest.ts'],
      settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '1' },
      seed: ({ project }) => `
      const rows = [
        ['Both folders', [${JSON.stringify('C:\\repo\\src\\auth/nested.ts')}, ${JSON.stringify(join(project, 'auth', 'top.ts'))}]],
        ['Older nested edit', [${JSON.stringify('C:\\repo\\src\\auth/older.ts')}]],
        ['Newest nested edit', ['/old-clone/src/auth/latest.ts']],
      ];
      rows.forEach(([title, files], i) => {
        const memory = 'memory-' + i;
        const id = store.createSDKSession('content-' + i, project, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, project, {
          type: 'discovery', title,
          subtitle: null, narrative: 'native fixture', facts: [], concepts: [],
          files_read: files, files_modified: []
        }, 1, 0, 100 + i);
      });
      `,
    });
    const srcAuth = readFileSync(join(project, 'src', 'auth', 'CLAUDE.md'), 'utf8');
    expect(srcAuth).toContain('Newest nested edit');
    expect(srcAuth).toContain('**latest.ts**');
    expect(srcAuth).not.toContain('Older nested edit');
    expect(srcAuth).not.toContain('Both folders');
    const auth = readFileSync(join(project, 'auth', 'CLAUDE.md'), 'utf8');
    expect(auth).toContain('Both folders');
    expect(auth).toContain('**top.ts**');
    expect(auth).not.toContain('**nested.ts**');
    expect(auth).not.toContain('Older nested edit');
    expect(auth).not.toContain('Newest nested edit');
    expect(existsSync(join(project, 'project', 'auth', 'CLAUDE.md'))).toBe(false);
  }, 30_000);
});
