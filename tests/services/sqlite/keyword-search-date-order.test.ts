import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

describe('keyword search in date order', () => {
  let store: SessionStore;
  let search: SessionSearch;
  const expected = { observation: [] as number[], summary: [] as number[] };

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    expected.observation = [];
    expected.summary = [];
    // Row 2 and 3 share a time, so the id decides between them.
    for (const [index, epoch] of [3000, 1000, 2000, 2000, 4000].entries()) {
      const session = `date-${index}`;
      const project = index === 4 ? 'other' : 'repo';
      store.ensureMemorySessionIdRegistered(store.createSDKSession(session, project, 'prompt'), session);
      expected.observation.push(store.storeObservation(session, project, {
        type: 'discovery', title: `latency ${index}`, subtitle: null, narrative: `body ${index}`,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch).id);
      expected.summary.push(store.storeSummary(session, project, {
        request: `latency ${index}`, investigated: '', learned: `body ${index}`, completed: '', next_steps: '', notes: null,
      }, 1, 0, epoch).id);
    }
  });

  afterEach(() => store.close());

  const run = {
    observation: (options: Record<string, unknown>) => search.searchObservations('latency', options),
    summary: (options: Record<string, unknown>) => search.searchSessions('latency', options),
  };

  for (const kind of ['observation', 'summary'] as const) {
    it(`pages ${kind} matches by time, then id, inside the filters`, () => {
      const page = (options: Record<string, unknown>) =>
        run[kind]({ project: 'repo', ...options }).map(row => expected[kind].indexOf(row.id));
      expect(page({ orderBy: 'date_desc' })).toEqual([0, 3, 2, 1]);
      expect(page({ orderBy: 'date_desc', limit: 2, offset: 1 })).toEqual([3, 2]);
      expect(page({ orderBy: 'date_asc', limit: 1 })).toEqual([1]);
      expect(run[kind]({ orderBy: 'date_desc', limit: 1 })[0]).toMatchObject(
        kind === 'observation' ? { title: 'latency 4', narrative: 'body 4' } : { request: 'latency 4', learned: 'body 4' });
    });

    it(`sorts ${kind} ids before it reads their bodies`, () => {
      const prepare = spyOn(store.db, 'prepare');
      run[kind]({ orderBy: 'date_desc' });
      const sql = prepare.mock.calls.map(call => String(call[0])).find(text => /_fts MATCH \?/.test(text))!;
      prepare.mockRestore();
      const values = Array.from(sql.matchAll(/\?/g), () => null);
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>)
        .map(row => row.detail);
      const sorted = plan.findIndex(detail => detail.includes('USE TEMP B-TREE'));
      const bodies = plan.findLastIndex(detail => detail.includes('USING INTEGER PRIMARY KEY'));
      expect(plan.some(detail => /(CO-ROUTINE|MATERIALIZE) page/.test(detail))).toBe(true);
      expect(sorted).toBeGreaterThanOrEqual(0);
      expect(bodies).toBeGreaterThan(sorted);
    });
  }
});
