import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const START = 1_700_000_000_000;

describe('listing the newest observations of a type', () => {
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    store.ensureMemorySessionIdRegistered(store.createSDKSession('content', 'repo', 'prompt'), 'memory');
    const insert = store.db.query(`INSERT INTO observations (memory_session_id, project, type, text, concepts, created_at, created_at_epoch)
      VALUES ('memory', ?, ?, ?, '["how-it-works"]', '', ?)`);
    store.db.transaction(() => {
      // Ids 1 to 4600. Pairs share an instant; every tenth row is a decision.
      for (let i = 1; i <= 4600; i++) insert.run(i % 2 ? 'repo' : 'other', i % 10 ? 'bugfix' : 'decision', `row ${i}`, START + Math.floor(i / 2));
      // The newest bugfix is a legacy row, stored in seconds.
      insert.run('repo', 'bugfix', 'legacy', START / 1000 + 60);
    })();
  });

  afterEach(() => store.close());

  function read(list: () => Array<{ id: number }>) {
    const prepare = spyOn(store.db, 'prepare');
    const ids = list().map(row => row.id);
    const sql = String(prepare.mock.calls[0]![0]);
    prepare.mockRestore();
    const values = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail).join('\n');
    return { ids, plan };
  }

  it('reads a common type in date order instead of sorting every row of it', () => {
    for (const { ids, plan } of [
      read(() => search.findByType('bugfix', { limit: 3 })),
      read(() => search.searchObservations(undefined, { type: 'bugfix', limit: 3 })),
    ]) {
      expect(ids).toEqual([4601, 4599, 4598]);
      expect(plan).toContain('idx_observations_created_ms');
      expect(plan).not.toContain('TEMP B-TREE');
    }
    expect(search.findByType('bugfix', { limit: 2, offset: 1, project: 'other' }).map(row => row.id)).toEqual([4596, 4594]);
    expect(search.findByType('bugfix', { limit: 2, orderBy: 'date_asc' }).map(row => row.id)).toEqual([1, 2]);
    expect(search.findByType(['bugfix', 'decision'], { limit: 2 }).map(row => row.id)).toEqual([4601, 4600]);
  });

  it('keeps the type index in a project with more rows than the type', () => {
    // 'other' holds 2,300 rows; there are 2,100 refactors, more than the common-type limit.
    const insert = store.db.query(`INSERT INTO observations (memory_session_id, project, type, text, created_at, created_at_epoch)
      VALUES ('memory', 'third', 'refactor', ?, '', ?)`);
    store.db.transaction(() => { for (let i = 1; i <= 2100; i++) insert.run(`refactor ${i}`, START - i); })();

    const larger = read(() => search.findByType('refactor', { limit: 2, project: 'other' }));
    expect(larger.ids).toEqual([]);
    expect(larger.plan).toContain('idx_observations_type');
    const smaller = read(() => search.findByType('bugfix', { limit: 2, project: 'other' }));
    expect(smaller.ids).toEqual([4598, 4596]);
    expect(smaller.plan).not.toContain('idx_observations_type');
  });

  it('keeps the type index for a rare type and for a filter that can match few rows', () => {
    const rare = read(() => search.findByType('decision', { limit: 2 }));
    expect(rare.ids).toEqual([4600, 4590]);
    expect(rare.plan).toContain('idx_observations_type');
    for (const filter of [{ concepts: 'how-it-works' }, { platformSource: 'claude' }]) {
      const narrowed = read(() => search.findByType('bugfix', { limit: 2, ...filter }));
      expect(narrowed.ids).toEqual([4601, 4599]);
      expect(narrowed.plan).toContain('idx_observations_type');
    }
    expect(search.findByType('bugfix', { limit: 2, platformSource: 'codex' })).toEqual([]);
  });
});
