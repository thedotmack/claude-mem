import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ensureMemorySubstringIndex, indexedMemorySubstringClause } from '../../../src/services/sqlite/memory-substring-index.js';

const OBSERVATION_SUBSTRING_INDEX = 'observation_substring_fts';

it('preserves observation fallback matches and paging when using indexed candidates', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('keyword-fallback', 'demo', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'keyword-memory');
    const add = (title: string, narrative: string, time: number) => store.storeObservation('keyword-memory', 'demo', {
      type: 'discovery', title, subtitle: null, narrative,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, time).id;

    const inText = add('PRECHECKPOINTING', '確認 preverifiable', 1);
    const rawFact = add('Legacy fact', '確認 preverifiable', 2);
    const rawConcept = add('Legacy concept', '確認 preverifiable', 3);
    const rawObject = add('Legacy object', '確認 preverifiable', 4);
    add('checkpointing in the wrong entry', 'no second term', 5);
    add('確認', 'anchor behind a NUL\0checkpointing', 6);
    const update = store.db.query('UPDATE observations SET facts = ?, concepts = ? WHERE id = ?');
    update.run('[{"legacycheckpointingkey":"ignored"}]', '[]', rawFact);
    update.run('[]', '[{"key":"legacycheckpointingvalue"}]', rawConcept);
    update.run('{"legacycheckpointingobject":"ignored"}', '[]', rawObject);

    const search = new SessionSearch(store.db);
    const page = (query: string, offset: number) => search.searchObservations(query, {
      project: 'demo', orderBy: 'date_asc', limit: 1, offset,
    }).map(row => row.id);
    const pages = (query: string) => [0, 1, 2, 3, 4].map(offset => page(query, offset));
    const expected = [[inText], [rawFact], [rawConcept], [rawObject], []];
    const queries = ['checkpointing 確認', 'checkpointing verifiable'];
    for (const query of queries) expect(pages(query)).toEqual(expected);
    await search.initializeMemorySubstringIndexes();
    for (const query of queries) expect(pages(query)).toEqual(expected);
  } finally {
    store.close();
  }
});

it('finds fallback candidates without reading the observations table once the index is ready', async () => {
  const store = new SessionStore(':memory:');
  try {
    const search = new SessionSearch(store.db);
    const plan = () => {
      const { clause, params } = indexedMemorySubstringClause(store.db, 'observations', 'o', 'checkpointing verifiable');
      return (store.db.query(`EXPLAIN QUERY PLAN SELECT o.id FROM observations o WHERE ${clause}`).all(...params) as { detail: string }[])
        .map(row => row.detail);
    };
    expect(plan()).toEqual(['SCAN o']);
    await search.initializeMemorySubstringIndexes();
    const ready = plan();
    expect(ready.some(detail => detail.includes('observation_substring_fts'))).toBe(true);
    expect(ready.filter(detail => /^SCAN (o|observations)\b/.test(detail))).toEqual([]);
  } finally {
    store.close();
  }
});

for (const indexed of [false, true]) {
  it(`keeps #id references across NULs before paging with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('reference', 'demo', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'ref');
      const ids = ['before\0see #6809', 'see #6809\0after', '#68090\0other', 'plain 6809'].map((narrative, i) =>
        store.storeObservation('ref', 'demo', {
          type: 'discovery', title: `Note ${i}`, subtitle: null, narrative,
          facts: [], concepts: [], files_read: [], files_modified: [],
        }, i + 1).id);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();
      const page = (offset: number) => search.searchObservations('#6809', {
        viewerSearch: true, orderBy: 'date_asc', offset, limit: 1,
      }).map(row => row.id);
      expect([page(0), page(1), page(2)]).toEqual([[ids[0]], [ids[1]], []]);
    } finally {
      store.close();
    }
  });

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
      updateFiles.run('old\0path\0a\\u0000b', '["otherpath"]', id);
      expect(lookup('otherpath')).toEqual([id]);
      expect(lookup(String.raw`a\u0000b`)).toEqual([id]);
      updateFiles.run('null\0legacytail', null, id);
      expect(lookup('legacytail')).toEqual([id]);
    } finally {
      store.close();
    }
  });

  it(`matches Windows file paths with forward slashes while keeping prose backslashes literal with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('win-files-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'win-files-memory');
      const { id } = store.storeObservation('win-files-memory', 'test-project', {
        type: 'discovery', title: 'Windows files', subtitle: null, narrative: 'left\\right',
        facts: ['fact\\entry'], concepts: ['concept\\tag'],
        files_read: [String.raw`C:\repo\src\api\report.ts`],
        files_modified: [String.raw`C:\repo\docs\guide.md`, String.raw`C:\repo\docs\notes.md`],
      }, 1);
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true, limit: 1 }).map(row => row.id);
      for (const query of [
        'src/api/report.ts',
        'C:/repo/src/api/report.ts',
        'docs/guide.md',
        'docs/notes.md',
        String.raw`C:\repo\src\api\report.ts`,
        'C:/repo report.ts',
      ]) {
        expect(lookup(query)).toEqual([id]);
      }
      for (const proseQuery of ['ft/ri', 'ct/en', 'pt/ta']) {
        expect(lookup(proseQuery)).toEqual([]);
      }
      for (const proseQuery of ['left/right', 'fact/entry', 'concept/tag']) {
        const { clause, params } = indexedMemorySubstringClause(store.db, 'observations', 'o', proseQuery, true);
        expect(store.db.query(`SELECT o.id FROM observations o WHERE ${clause}`).all(...params)).toEqual([]);
      }
      expect(lookup(String.raw`ft\ri`)).toEqual([id]);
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

  it(`ranks and pages FTS fallback matches across observation columns with the substring index ${indexed ? 'ready' : 'absent'}`, async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('fallback-page-content', 'test-project', 'prompt');
      store.ensureMemorySessionIdRegistered(session, 'fallback-page-memory');
      const add = (title: string) => store.storeObservation('fallback-page-memory', 'test-project', {
        type: 'discovery', title, subtitle: null, narrative: null,
        facts: ['WidgetRegistry owns registrations'], concepts: [], files_read: [], files_modified: [],
      }, 1).id;
      const ranked = add('WidgetRegistry');
      const factOnly = add('Saved details');
      const search = new SessionSearch(store.db);
      if (indexed) await search.initializeMemorySubstringIndexes();

      const page = (offset: number, orderBy?: 'date_asc' | 'date_desc') => search.searchObservations(
        'find the WidgetRegistry', { viewerSearch: true, limit: 1, offset, orderBy },
      ).map(row => row.id);
      expect(page(0)).toEqual([ranked]);
      expect(page(1)).toEqual([factOnly]);
      expect(page(2)).toEqual([]);
      expect(page(0, 'date_desc')).toEqual([factOnly]);
      expect(page(1, 'date_desc')).toEqual([ranked]);
    } finally {
      store.close();
    }
  });
}

it('keeps an in-scope FTS fallback match when over 1024 observations in another project share its fact', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = store.createSDKSession('scoped-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'scoped-memory');
    const other = store.createSDKSession('other-content', 'other-project', 'prompt');
    store.ensureMemorySessionIdRegistered(other, 'other-memory');
    const facts = ['WidgetRegistry owns registrations'];
    const { id } = store.storeObservation('scoped-memory', 'test-project', {
      type: 'discovery', title: 'Saved details', facts, subtitle: null, narrative: null,
      concepts: [], files_read: [], files_modified: [],
    }, 1);
    // Keep WidgetRegistry below the shared FTS term-frequency threshold.
    store.db.run(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 4100)
      INSERT INTO observations (memory_session_id, project, type, title, facts, created_at, created_at_epoch)
      SELECT 'other-memory', 'other-project', 'discovery', 'Other details ' || n,
        CASE WHEN n <= 1025 THEN ? ELSE '[]' END, '2024-01-01', 1704067200000 FROM numbers`, [JSON.stringify(facts)]);
    const search = new SessionSearch(store.db);
    for (const indexed of [false, true]) {
      if (indexed) await search.initializeMemorySubstringIndexes();
      const rows = search.searchObservations('find the WidgetRegistry', { viewerSearch: true, project: 'test-project' });
      expect(rows.map(row => row.id)).toEqual([id]);
    }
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
