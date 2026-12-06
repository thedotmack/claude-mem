import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ensureMemorySubstringIndex } from '../../../src/services/sqlite/memory-substring-index.js';

const OBSERVATION_SUBSTRING_INDEX = 'observation_substring_fts';

for (const indexed of [false, true]) {
  it(`matches only the visible strings in stored file lists with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('file-list-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'file-list-memory');
      const { id } = store.storeObservation('file-list-memory', 'test-project', {
        type: 'discovery', title: 'Saved paths', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      // The whole path uses the JS recheck because it contains an i.
      // Its suffix exercises the SQL-only LIMIT path.
      const filePath = String.raw`C:\Users\alice\src\app.ts`;
      const updateFiles = store.db.query('UPDATE observations SET files_read = ?, files_modified = ? WHERE id = ?');
      updateFiles.run(JSON.stringify(filePath), '["keptentry","\\u00a0",123456,false,null,{"hidden":"nestedvalue"}]', id);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true, limit: 1 }).map(row => row.id);
      expect(lookup(filePath)).toEqual([id]);
      expect(lookup(String.raw`src\app.ts`)).toEqual([id]);
      expect(lookup('keptentry')).toEqual([id]);
      for (const term of ['123456', 'false', 'null', 'nestedvalue']) {
        expect(lookup(term)).toEqual([]);
      }

      updateFiles.run('null', '123456', id);
      expect(lookup('null')).toEqual([]);
      expect(lookup('123456')).toEqual([]);
      updateFiles.run('{"hidden":"objectvalue"}', 'true', id);
      expect(lookup('objectvalue')).toEqual([]);
      expect(lookup('true')).toEqual([]);
      updateFiles.run('null\0legacytail', null, id);
      expect(lookup('legacytail')).toEqual([id]);
    } finally {
      store.close();
    }
  });

  it(`matches decoded facts and concepts with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('literal-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'literal-memory');
      const path = String.raw`C:\Users\alice\config.json`;
      const quote = 'prefixAB"CDsuffix';
      const { id } = store.storeObservation('literal-memory', 'test-project', {
        type: 'discovery', title: 'Saved details', subtitle: null, narrative: null,
        facts: [path], concepts: [quote], files_read: [], files_modified: [],
      }, 1);
      const { id: legacyId } = store.storeObservation('literal-memory', 'test-project', {
        type: 'discovery', title: 'Legacy details', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      store.db.run('UPDATE observations SET facts = ?, concepts = ? WHERE id = ?', [
        String.raw`[legacy\path`, String.raw`{"label":"legacy\"tag"`, legacyId,
      ]);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true, limit: 1 }).map(row => row.id);
      expect(lookup(path)).toEqual([id]);
      expect(lookup('ab"cd')).toEqual([id]);
      expect(lookup(String.raw`legacy\path`)).toEqual([legacyId]);
      expect(lookup(String.raw`legacy\"tag`)).toEqual([legacyId]);
    } finally {
      store.close();
    }
  });

  it(`widens viewer queries to decoded facts and concepts with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('fallback-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'fallback-memory');
      const observation = {
        type: 'discovery', title: 'Saved details', subtitle: null, narrative: null,
        facts: ['WidgetRegistry owns registrations'], concepts: ['regulatory'],
        files_read: [], files_modified: [],
      };
      const { id } = store.storeObservation('fallback-memory', 'test-project', observation, 1);
      store.storeObservation('fallback-memory', 'test-project', {
        ...observation, title: 'Archived manifest', facts: ['Cargo manifest'], concepts: [],
      }, 1);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true }).map(row => row.id);
      expect(lookup('WidgetRegistry')).toEqual([id]);
      expect(search.searchObservations('find the WidgetRegistry').map(row => row.id)).toEqual([id]);
      expect(lookup('find the WidgetRegistry')).toEqual([id]);
      expect(lookup('locate module regulatory')).toEqual([id]);
      expect(lookup('go review WidgetRegistry')).toEqual([id]);
    } finally {
      store.close();
    }
  });

  it(`ranks and pages the union of fallback matches with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('fallback-page-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'fallback-page-memory');
      const add = (title: string) => store.storeObservation('fallback-page-memory', 'test-project', {
        type: 'discovery', title, subtitle: null, narrative: null,
        facts: ['WidgetRegistry owns registrations'], concepts: [], files_read: [], files_modified: [],
      }, 1).id;
      const ranked = add('WidgetRegistry');
      const decoded = add('Saved details');
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const page = (offset: number, orderBy?: 'date_asc' | 'date_desc') => search.searchObservations(
        'find the WidgetRegistry', { viewerSearch: true, limit: 1, offset, orderBy },
      ).map(row => row.id);
      expect(page(0)).toEqual([ranked]);
      expect(page(1)).toEqual([decoded]);
      expect(page(2)).toEqual([]);
      expect(page(0, 'date_desc')).toEqual([decoded]);
      expect(page(1, 'date_desc')).toEqual([ranked]);
    } finally {
      store.close();
    }
  });

  it.each([
    { facts: 'null', concepts: '[]', query: 'null' },
    { facts: JSON.stringify(['Line\nneedle']), concepts: '[]', query: 'nneedle' },
    { facts: '[]', concepts: 'null', query: 'explain null markers' },
    { facts: JSON.stringify(['Line\nneedle']), concepts: '[]', query: 'explain nneedle markers' },
  ])(`ignores serialized list tokens in viewer queries ($query) with the substring index ${indexed ? 'ready' : 'absent'}`, async ({ facts, concepts, query }) => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('serialized-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'serialized-memory');
      const { id } = store.storeObservation('serialized-memory', 'test-project', {
        type: 'discovery', title: 'Saved details', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      store.db.run('UPDATE observations SET facts = ?, concepts = ? WHERE id = ?', [facts, concepts, id]);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      expect(search.searchObservations(query).map(row => row.id)).toEqual([id]);
      expect(search.searchObservations(query, { viewerSearch: true })).toEqual([]);
    } finally {
      store.close();
    }
  });
}

it('keeps selective decoded substring matches when another fallback term has too many trigram candidates', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('broad-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'broad-memory');
    const add = (title: string, facts: string[]) => store.storeObservation('broad-memory', 'test-project', {
      type: 'discovery', title, facts, subtitle: null, narrative: null,
      concepts: [], files_read: [], files_modified: [],
    }, 1).id;
    const registry = add('Saved details', ['WidgetRegistry owns registrations']);
    const exactWord = add('Saved command', ['Find saved views']);
    add('Archived details', ['Pathfinder handles routes']);
    store.db.run(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 1025)
      INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      SELECT 'broad-memory', 'test-project', 'discovery', 'Final window ' || n, '2024-01-01', 1704067200000 FROM numbers`);
    const search = new SessionSearch(store.db);
    await search.initializeMemorySubstringIndexes();

    const rows = search.searchObservations('find the registry', { viewerSearch: true });
    expect(rows.map(row => row.id)).toEqual([exactWord, registry]);
  } finally {
    store.close();
  }
});

it('stops each batch at the byte budget and indexes an oversized row on its own', async () => {
  const store = new SessionStore(':memory:');
  const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
  const controller = new AbortController();
  let built: Promise<void> | undefined;
  try {
    const session = store.createSDKSession('byte-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'byte-memory');
    const insert = store.db.query(`INSERT INTO observations(id, memory_session_id, project, type, title, narrative, created_at, created_at_epoch)
      VALUES (?, 'byte-memory', 'test-project', 'discovery', 'bytebudget', ?, '2024-01-01', 1704067200000)`);
    insert.run(1, '漢'.repeat(400_000));
    insert.run(2, '漢'.repeat(200_000));
    insert.run(3, '漢'.repeat(200_000));
    insert.run(4, 'small');
    const indexed = () => store.db.query(`SELECT rowid FROM ${OBSERVATION_SUBSTRING_INDEX}
      WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH 'byt' ORDER BY rowid`).all();
    built = ensureMemorySubstringIndex(store.db, 'observations', controller.signal);
    await nextTurn();
    expect(indexed()).toEqual([{ rowid: 1 }]);
    await nextTurn();
    expect(indexed()).toEqual([{ rowid: 1 }, { rowid: 2 }]);
    await built;
    expect(indexed()).toEqual([{ rowid: 1 }, { rowid: 2 }, { rowid: 3 }, { rowid: 4 }]);
  } finally {
    controller.abort();
    await built;
    store.close();
  }
});

it('stops an in-progress backfill when the cursor body version changes', async () => {
  const store = new SessionStore(':memory:');
  const controller = new AbortController();
  let built: Promise<void> | undefined;
  try {
    const session = store.createSDKSession('stale-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'stale-memory');
    store.db.exec(`WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id + 1 FROM ids WHERE id < 130)
      INSERT INTO observations(id, memory_session_id, project, type, title, created_at, created_at_epoch)
      SELECT id, 'stale-memory', 'test-project', 'discovery', 'stalebody', '2024-01-01', 1704067200000 FROM ids`);
    built = ensureMemorySubstringIndex(store.db, 'observations', controller.signal);
    await new Promise<void>(resolve => setImmediate(resolve));
    const cursor = store.db.query<{ next_id: number | null }, []>('SELECT next_id FROM observation_substring_cursor');
    const indexed = store.db.query<{ rowid: number }, []>(`SELECT rowid FROM ${OBSERVATION_SUBSTRING_INDEX}
      WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH 'sta' ORDER BY rowid`);
    const firstBatch = indexed.all();
    const next = cursor.get();
    expect(firstBatch).toHaveLength(64);
    expect(next).toEqual({ next_id: 65 });

    store.db.run("UPDATE observation_substring_cursor SET body_version = 'replacement'");
    await built;
    expect(cursor.get()).toEqual(next);
    expect(indexed.all()).toEqual(firstBatch);
  } finally {
    controller.abort();
    await built;
    store.close();
  }
});

for (const cursorVersion of ['missing', 'stale']) {
  it(`rebuilds a completed index with a ${cursorVersion} body version`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('old-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'old-memory');
      store.storeObservation('old-memory', 'test-project', {
        type: 'discovery', title: 'preversionedpost', subtitle: null, narrative: '',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      const search = new SessionSearch(store.db);
      await ensureMemorySubstringIndex(store.db, 'observations');
      store.db.run(`INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(${OBSERVATION_SUBSTRING_INDEX}) VALUES('delete-all')`);
      if (cursorVersion === 'missing') {
        store.db.exec(`DROP TABLE observation_substring_cursor;
          CREATE TABLE observation_substring_cursor(next_id INTEGER);
          INSERT INTO observation_substring_cursor VALUES(NULL);`);
      } else {
        store.db.run("UPDATE observation_substring_cursor SET body_version = 'previous'");
      }
      expect(search.searchObservations('versioned', { viewerSearch: true }).map(row => row.title)).toEqual(['preversionedpost']);
      await ensureMemorySubstringIndex(store.db, 'observations');
      expect(store.db.query(`SELECT count(*) AS count FROM ${OBSERVATION_SUBSTRING_INDEX}
        WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH 'ver'`).get()).toEqual({ count: 1 });
    } finally {
      store.close();
    }
  });
}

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
