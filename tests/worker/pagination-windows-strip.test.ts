import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { hydrateViewerSearchRows, PaginationHelper } from '../../src/services/worker/PaginationHelper.js';

// Both feed and search should keep the spelling of a project's relative paths.
describe('PaginationHelper Windows path strip', () => {
  let store: SessionStore;
  let helper: PaginationHelper;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    helper = new PaginationHelper({ getSessionStore: () => store } as any);
    const sessionDbId = store.createSDKSession('content-1', 'myproj', 'hello');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'mem-1');
    const insert = (filesRead: string) =>
      store.db
        .prepare(
          `INSERT INTO observations (memory_session_id, project, merged_into_project, type, title, created_at, created_at_epoch, files_read)
           VALUES ('mem-1', 'myproj', NULL, 'discovery', 't', '2026-07-20T00:00:00.000Z', 1752969600000, ?)`
        )
        .run(filesRead);
    insert(JSON.stringify(['C:\\Users\\me\\myproj\\src\\file.ts']));
    insert(JSON.stringify(['/home/me/myproj/src/file.ts']));
  });

  afterEach(() => {
    store.close();
  });

  it('strips the project prefix from a Windows backslash path like the POSIX one', () => {
    const items = helper.getObservations(0, 20, 'myproj').items;
    const files = items.map((o) => JSON.parse(o.files_read as string)[0]).sort();
    expect(files).toEqual(['src/file.ts', 'src\\file.ts']);
  });

  it('leaves a path without the project marker untouched', () => {
    const items = helper.getObservations(0, 20, 'myproj').items;
    expect(items).toHaveLength(2);
  });

  it('strips project paths from plain-string, JSON-string, and mixed file lists in both feed and search hydration', () => {
    const insertObs = (title: string, filesRead: string | null, filesModified: string | null = null): number =>
      Number(
        store.db
          .prepare(
            `INSERT INTO observations (memory_session_id, project, merged_into_project, type, title, created_at, created_at_epoch, files_read, files_modified)
             VALUES ('mem-1', 'myproj', NULL, 'discovery', ?, '2026-07-20T00:00:00.000Z', 1752969600001, ?, ?)`
          )
          .run(title, filesRead, filesModified).lastInsertRowid
      );

    const unchanged = JSON.stringify(['C:\\work\\other/index.ts', 'packages/myproj/index.ts', '/work/other\\myproj/index.ts']);
    const cases: Array<{ title: string; input: string | null; expected: string | null }> = [
      { title: 'json-string-posix', input: JSON.stringify('/home/me/myproj/app.ts'), expected: JSON.stringify(['app.ts']) },
      { title: 'json-string-win', input: JSON.stringify('C:\\Users\\me\\myproj\\app.ts'), expected: JSON.stringify(['app.ts']) },
      { title: 'plain-posix', input: '/home/me/myproj/app.ts', expected: JSON.stringify(['app.ts']) },
      { title: 'plain-win', input: 'C:\\Users\\me\\myproj\\app.ts', expected: JSON.stringify(['app.ts']) },
      {
        title: 'mixed Windows separators',
        input: JSON.stringify([
          'C:\\work\\myproj/index.ts',
          'C:/work/myproj\\src\\main.ts',
          'C:\\work\\myproj\\packages/myproj/index.ts',
          '//server/share\\myproj/docs/file.md',
        ]),
        expected: JSON.stringify(['index.ts', 'src\\main.ts', 'packages/myproj/index.ts', 'docs/file.md']),
      },
      { title: 'outside the project or already relative', input: unchanged, expected: unchanged },
      { title: 'mixed-array', input: '["/home/me/myproj/app.ts", "", null]', expected: JSON.stringify(['app.ts']) },
      { title: 'json-null', input: 'null', expected: '[]' },
      { title: 'whitespace', input: '   ', expected: '[]' },
      { title: 'sql-null', input: null, expected: null },
      { title: 'empty-string', input: '', expected: '' },
    ];

    const ids = cases.map(({ title, input }) => ({
      title,
      id: insertObs(title, input, input),
    }));

    const feedItems = helper.getObservations(0, 20, 'myproj').items;
    const feedByTitle = new Map(feedItems.map((o) => [o.title, o]));
    const hydrated = hydrateViewerSearchRows(store.db, {
      observations: ids.map(({ id }) => ({ id })),
      sessions: [],
      prompts: [],
    }).observations;
    const hydratedByTitle = new Map(hydrated.map((o) => [o.title, o]));

    for (const { title, expected } of cases) {
      expect(feedByTitle.get(title)?.files_read).toBe(expected);
      expect(feedByTitle.get(title)?.files_modified).toBe(expected);
      expect(hydratedByTitle.get(title)?.files_read).toBe(expected);
      expect(hydratedByTitle.get(title)?.files_modified).toBe(expected);
    }
  });
});
