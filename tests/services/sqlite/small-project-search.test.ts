import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../../src/shared/paths.js';

const SECONDS = 1_700_000_000;

describe('listing the newest memory of one project', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let expected: number[];

  function seed(project: string, epoch: number, platform = 'claude'): number {
    const session = `${project}-${epoch}-${platform}`;
    store.ensureMemorySessionIdRegistered(store.createSDKSession(session, project, 'prompt', undefined, platform), session);
    const { id } = store.storeObservation(session, project, {
      type: 'discovery', title: session, subtitle: null, narrative: session,
      facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [],
    }, 1, 0, epoch);
    expect(store.storeSummary(session, project, {
      request: session, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch).id).toBe(id);
    return id;
  }

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    const oldest = seed('repo', SECONDS * 1000);
    // A legacy row is stored in seconds and still sorts by the time it names.
    const legacy = seed('REPO', SECONDS + 30, 'codex');
    seed('other', (SECONDS + 40) * 1000);
    const merged = seed('worktree', (SECONDS + 20) * 1000);
    seed('worktree', (SECONDS + 50) * 1000);
    const newest = seed('repo', (SECONDS + 60) * 1000);
    for (const table of ['observations', 'session_summaries']) {
      store.db.query(`UPDATE ${table} SET merged_into_project = 'repo' WHERE id = ?`).run(merged);
    }
    expected = [newest, legacy, merged, oldest];
  });

  afterEach(() => store.close());

  const listings = {
    observations: (options: Record<string, unknown>) => search.searchObservations(undefined, options),
    summaries: (options: Record<string, unknown>) => search.searchSessions(undefined, options),
    'one concept': (options: Record<string, unknown>) => search.findByConcept('how-it-works', options),
  };

  it('leaves out a summary without its session in the viewer', () => {
    store.db.run('PRAGMA foreign_keys = OFF');
    store.db.query('DELETE FROM sdk_sessions WHERE memory_session_id = (SELECT memory_session_id FROM session_summaries WHERE id = ?)').run(expected[0]!);
    const ids = (viewerSearch: boolean) => search.searchSessions(undefined, { project: 'repo', viewerSearch }).map(row => row.id);
    expect(ids(true)).toEqual(expected.slice(1));
    expect(ids(false)).toEqual(expected);
  });

  for (const [name, list] of Object.entries(listings)) {
    it(`pages ${name} by time inside the project and its filters`, () => {
      const ids = (options: Record<string, unknown>) => list({ project: 'repo', ...options }).map(row => row.id);
      expect(ids({})).toEqual(expected);
      expect(ids({ limit: 2, offset: 1 })).toEqual(expected.slice(1, 3));
      expect(ids({ orderBy: 'date_asc' })).toEqual(expected.toReversed());
      expect(ids({ platformSource: 'codex' })).toEqual([expected[1]]);
      expect(ids({ dateRange: { end: (SECONDS + 30) * 1000 } })).toEqual(expected.slice(1));
      expect(ids({ project: undefined, projects: ['repo', 'worktree'] })).toHaveLength(5);
      expect(ids({ project: 'missing' })).toEqual([]);
    });

    it(`lists ${name} of a hidden project the viewer names`, () => {
      const hidden = seed(OBSERVER_SESSIONS_PROJECT, SECONDS * 1000);
      expect(list({ project: OBSERVER_SESSIONS_PROJECT, viewerSearch: true }).map(row => row.id)).toEqual([hidden]);
    });

    it(`does not walk every project to list ${name}`, () => {
      const prepare = spyOn(store.db, 'prepare');
      list({ project: 'repo' });
      const sql = prepare.mock.calls.map(call => String(call[0])).find(text => /FROM (observations|session_summaries)/.test(text))!;
      prepare.mockRestore();
      const values = Array.from(sql.matchAll(/\?/g), () => null);
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.filter(detail => /^SCAN [os]\b/.test(detail))).toEqual([]);
    });
  }
});
