import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

describe('finding observations by one file', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let clock = 1_700_000_000_000;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => store.close());

  function seed(filesRead: string[], filesModified: string[] = [], project = 'repo'): number {
    const session = `file-${clock++}`;
    store.ensureMemorySessionIdRegistered(store.createSDKSession(session, project, 'prompt'), session);
    return store.storeObservation(session, project, {
      type: 'discovery', title: session, subtitle: null, narrative: session,
      facts: [], concepts: [], files_read: filesRead, files_modified: filesModified,
    }, 1, 0, clock).id;
  }

  const found = (path: string, options = {}) => search.findByFile(path, options).observations.map(row => row.id);

  it('matches read and changed files, in every stored form, newest first', () => {
    const absolute = seed(['/work/repo/src/main.ts', '/work/repo/src/util.ts']);
    const windows = seed([], ['C:\\repo\\src/main.ts']);
    const both = seed(['src/main.ts'], ['src/main.ts']);
    seed(['src/main_ts', 'docs/readme.md']);
    seed([]);
    const elsewhere = seed(['src/main.ts'], [], 'other');
    expect(found('src/main.ts')).toEqual([elsewhere, both, windows, absolute]);
    expect(found('src\\main.ts')).toEqual([elsewhere, both, windows, absolute]);
    expect(found('src/main.ts', { project: 'repo', limit: 2, offset: 1 })).toEqual([windows, absolute]);
    expect(found('src/main.ts', { project: 'repo', orderBy: 'date_asc' })).toEqual([absolute, windows, both]);
    expect(found('util.ts')).toEqual([absolute]);
    expect(found('missing.ts')).toEqual([]);
    expect([...search.findFileObservationIds('src/main.ts', { project: 'repo' })].sort()).toEqual([absolute, windows, both]);
  });

  it('does not parse the file lists of observations', () => {
    seed(['src/main.ts']);
    const prepare = spyOn(store.db, 'prepare');
    search.findFileObservationIds('src/main.ts', {});
    const sql = String(prepare.mock.calls[0]![0]);
    prepare.mockRestore();
    const values = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
    expect(plan.filter(detail => detail.includes('VIRTUAL TABLE'))).toEqual([]);
    expect(plan.some(detail => /^SEARCH f USING .*INDEX .*\(path=\?\)/.test(detail))).toBe(true);
  });

  it('parses only its own lists for a project with few rows', () => {
    const own = seed(['src/main.ts']);
    seed(['src/main.ts'], [], 'other');
    const prepare = spyOn(store.db, 'prepare');
    expect([...search.findFileObservationIds('src/main.ts', { project: 'repo' })]).toEqual([own]);
    const sql = prepare.mock.calls.map(call => String(call[0])).join('\n');
    prepare.mockRestore();
    expect(sql).not.toContain('observation_files');
  });

  it('gives a project the same matches on both sides of the small-project limit', () => {
    const matches = [seed(['src/main.ts']), seed([], ['lib/src/main.ts'])];
    seed(['src/main.ts'], [], 'other');
    expect(found('src/main.ts', { project: 'repo' })).toEqual([...matches].reverse());
    const insert = store.db.query(`INSERT INTO observations (memory_session_id, project, type, text, created_at, created_at_epoch)
      SELECT memory_session_id, 'repo', 'discovery', ?, '', 1 FROM observations WHERE id = ?`);
    store.db.transaction(() => { for (let i = 0; i < 1000; i++) insert.run(`row ${i}`, matches[0]); })();
    const prepare = spyOn(store.db, 'prepare');
    expect(found('src/main.ts', { project: 'repo' })).toEqual([...matches].reverse());
    const sql = prepare.mock.calls.map(call => String(call[0])).join('\n');
    prepare.mockRestore();
    expect(sql).toContain('observation_files');
  });
});
