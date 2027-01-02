import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

const databases: Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

const PROJECT = 'compound-diacritics';
const TEXT = 'Kiểm tra tiếng Việt';
const INDEXES = ['observations_fts', 'session_summaries_fts'] as const;

function addObservation(store: SessionStore, title: string): void {
  store.storeObservation('memory', PROJECT, {
    type: 'discovery', title, subtitle: null, narrative: null,
    facts: [], concepts: [], files_read: [], files_modified: [],
  }, 1);
}

function seed(): { db: Database; store: SessionStore } {
  const db = new Database(':memory:');
  databases.push(db);
  const store = new SessionStore(db);
  new SessionSearch(db);
  store.ensureMemorySessionIdRegistered(store.createSDKSession('content', PROJECT, 'prompt'), 'memory');
  addObservation(store, TEXT);
  store.storeSummary('memory', PROJECT, {
    request: TEXT, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0);
  return { db, store };
}

const hits = (search: SessionSearch, query: string) => [
  search.searchObservations(query, { project: PROJECT }).length,
  search.searchSessions(query, { project: PROJECT }).length,
];
const indexDdl = (db: Database, index: string) =>
  (db.query('SELECT sql FROM sqlite_master WHERE name = ?').get(index) as { sql: string }).sql;
const rootPages = (db: Database) =>
  db.query("SELECT name, rootpage FROM sqlite_master WHERE name LIKE '%\\_fts\\_data' ESCAPE '\\' ORDER BY name").all();

/** Recreate both indexes the way releases before this one did, with unicode61's default folding. */
function useOldTokenizer(db: Database): void {
  for (const index of INDEXES) {
    const ddl = indexDdl(db, index);
    db.run(`DROP TABLE ${index}`);
    db.run(ddl.replace(/tokenize='[^']*'/, "tokenize='unicode61'"));
    db.run(`INSERT INTO ${index}(${index}) VALUES('rebuild')`);
  }
}

describe('memory search folds letters that carry two marks', () => {
  for (const [label, query] of [
    ['as written', 'tiếng việt'],
    ['without marks', 'tieng viet'],
    ['in decomposed Unicode', 'tiếng việt'.normalize('NFD')],
  ] as const) {
    it(`finds Vietnamese text typed ${label}`, () => {
      const { db } = seed();
      expect(hits(new SessionSearch(db), query)).toEqual([1, 1]);
    });
  }
});

describe('an index built with the previous tokenizer', () => {
  it('is rebuilt from the saved memories and stays in step with them', () => {
    const { db, store } = seed();
    useOldTokenizer(db);

    const search = new SessionSearch(db);
    expect(hits(search, 'viet')).toEqual([1, 1]);

    addObservation(store, 'Đổi tên biến');
    db.run("UPDATE session_summaries SET request = 'Sửa lỗi hiển thị'");
    expect(hits(search, 'bien')).toEqual([1, 0]);
    expect(hits(search, 'hien thi')).toEqual([0, 1]);
    expect(hits(search, 'viet')).toEqual([1, 0]);
    for (const index of INDEXES) {
      expect(() => db.run(`INSERT INTO ${index}(${index}, rank) VALUES('integrity-check', 1)`)).not.toThrow();
    }
  });

  it('is rebuilt once: a later start keeps the same index', () => {
    const { db } = seed();
    useOldTokenizer(db);
    new SessionSearch(db);
    const rebuilt = rootPages(db);
    const version = db.query('PRAGMA schema_version').get();
    new SessionSearch(db);
    expect(rootPages(db)).toEqual(rebuilt);
    expect(db.query('PRAGMA schema_version').get()).toEqual(version);
  });
});
