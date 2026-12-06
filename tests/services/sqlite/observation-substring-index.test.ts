import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const OBSERVATION_SUBSTRING_INDEX = 'observation_substring_fts';

it('yields during backfill, keeps writes in sync across the cursor and resumes after abort', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'observation-index-'));
  const file = join(directory, 'test.db');
  const store = new SessionStore(file);
  const writer = new Database(file);
  const reader = new Database(file, { readonly: true });
  try {
    const insert = writer.query(`INSERT INTO observations(id, memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES (?, 'test-memory', 'test-project', 'discovery', ?, '2024-01-01', 1704067200000)`);
    const session = store.createSDKSession('test-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'test-memory');
    writer.transaction(() => {
      for (let id = 1; id <= 130; id++) insert.run(id, 'Original body');
      insert.run(200, 'prefarendpost');
    })();

    const search = new SessionSearch(store.db);
    const readSearch = new SessionSearch(reader, { readOnly: true });
    const lookup = (query: string) => readSearch.searchObservations(query, { viewerSearch: true }).map(row => row.id);
    const rowIds = (trigram: string) => reader.query<{ rowid: number }, [string]>(`
      SELECT rowid FROM ${OBSERVATION_SUBSTRING_INDEX} WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH ? ORDER BY rowid
    `).all(trigram).map(row => row.rowid);

    const controller = new AbortController();
    const pending = search.initializeMemorySubstringIndexes(controller.signal);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(rowIds('ori').length).toBeGreaterThan(0);
    expect(rowIds('ori').length).toBeLessThan(130);
    expect(lookup('farend')).toEqual([200]);

    writer.exec(`UPDATE observations SET title = 'preupdatedpost' WHERE id IN (1, 130);
      DELETE FROM observations WHERE id IN (2, 129)`);
    insert.run(0, 'preinsertedpost');
    insert.run(201, 'preinsertedpost');
    expect(rowIds('upd')).toEqual([1]);
    expect(rowIds('ins')).toEqual([0]);
    expect(rowIds('ori')).not.toContain(2);
    controller.abort();
    await pending;

    const resumed = search.initializeMemorySubstringIndexes();
    expect(rowIds('upd')).toEqual([1]);
    await resumed;
    expect(rowIds('ori')).toEqual(Array.from({ length: 126 }, (_, i) => i + 3));
    expect(rowIds('upd')).toEqual([1, 130]);
    expect(rowIds('ins')).toEqual([0, 201]);
    expect(lookup('farend')).toEqual([200]);

    writer.exec(`UPDATE observations SET title = 'prechangedpost' WHERE id = 130;
      DELETE FROM observations WHERE id = 201`);
    expect(rowIds('upd')).toEqual([1]);
    expect(rowIds('cha')).toEqual([130]);
    expect(rowIds('ins')).toEqual([0]);
  } finally {
    reader.close();
    writer.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('still finds substring matches if the optional index cannot be written', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('full-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'full-memory');
    const search = new SessionSearch(store.db);
    store.storeObservation('full-memory', 'test-project', {
      type: 'discovery', title: 'prematchingpost', subtitle: null,
      narrative: Array.from({ length: 28_000 }, (_, i) => i.toString(36).padStart(5, '0')).join(' '),
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1);
    const { page_count } = store.db.query<{ page_count: number }, []>('PRAGMA page_count').get()!;
    store.db.run(`PRAGMA max_page_count = ${page_count}`);
    await expect(search.initializeMemorySubstringIndexes()).rejects.toMatchObject({ code: 'SQLITE_FULL' });
    expect(search.searchObservations('matching', { viewerSearch: true }).map(row => row.title)).toEqual(['prematchingpost']);
  } finally {
    store.close();
  }
});

for (const lockedAt of ['setup', 'backfill'] as const) {
  it(`continues the same index build after a busy ${lockedAt} transaction`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'observation-index-busy-'));
    const file = join(directory, 'test.db');
    const store = new SessionStore(file);
    const writer = new Database(file);
    const controller = new AbortController();
    const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
    let built: Promise<unknown> | undefined;
    try {
      const search = new SessionSearch(store.db);
      const session = store.createSDKSession('busy-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'busy-memory');
      store.db.exec(`WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id + 1 FROM ids WHERE id < 130)
        INSERT INTO observations(id, memory_session_id, project, type, title, created_at, created_at_epoch)
        SELECT id, 'busy-memory', 'test-project', 'discovery', 'prebusysearchpost', '2024-01-01', 1704067200000 FROM ids`);

      if (lockedAt === 'setup') writer.exec('BEGIN IMMEDIATE');
      built = search.initializeMemorySubstringIndexes(controller.signal).catch(error => error);
      if (lockedAt === 'backfill') {
        await nextTurn();
        writer.exec('BEGIN IMMEDIATE');
      }
      await nextTurn();
      writer.exec('COMMIT');

      expect(await built).toBeUndefined();
      expect(store.db.query(`SELECT count(*) AS count FROM ${OBSERVATION_SUBSTRING_INDEX}
        WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH 'bus'`).get()).toEqual({ count: 130 });
    } finally {
      controller.abort();
      await built;
      writer.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
