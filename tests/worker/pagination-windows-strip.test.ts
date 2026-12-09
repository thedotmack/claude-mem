import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { PaginationHelper } from '../../src/services/worker/PaginationHelper.js';

/**
 * stripProjectPath builds its marker with forward slashes only (`/leaf/`),
 * so a Windows backslash path is never stripped and the feed shows the full
 * absolute path (C:\Users\...) while the POSIX twin is correctly relativised.
 */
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
});
