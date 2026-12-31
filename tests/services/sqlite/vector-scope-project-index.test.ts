import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

describe('project scope of a search by meaning', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let serial = 0;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => store.close());

  function seed(project: string, options: { mergedInto?: string; type?: string; platform?: string } = {}) {
    const session = `scope-${++serial}`;
    const dbId = store.createSDKSession(session, project, 'prompt', undefined, options.platform ?? 'claude');
    store.ensureMemorySessionIdRegistered(dbId, session);
    const observation = store.storeObservation(session, project, {
      type: options.type ?? 'discovery', title: session, subtitle: null, narrative: session,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1).id;
    const summary = store.storeSummary(session, project, {
      request: session, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1).id;
    for (const table of ['observations', 'session_summaries']) {
      store.db.query(`UPDATE ${table} SET merged_into_project = ? WHERE memory_session_id = ?`).run(options.mergedInto ?? null, session);
    }
    return { observation, summary };
  }

  async function scoped(kind: 'observation' | 'summary', ids: number[], filters: Record<string, unknown>) {
    const scope = await search.getVectorScopeIds(kind, filters);
    return ids.filter(id => scope!.has(id));
  }

  it('keeps own, merged and differently cased rows, and no other project', async () => {
    const rows = [
      seed('repo'), seed('Repo'), seed('repo/worktree', { mergedInto: 'REPO' }),
      seed('repo', { mergedInto: 'repo' }), seed('other'), seed('repo-2', { mergedInto: 'other' }),
    ];
    for (const kind of ['observation', 'summary'] as const) {
      const ids = rows.map(row => row[kind]);
      expect(await scoped(kind, ids, { project: 'repo' })).toEqual(ids.slice(0, 4));
      expect(await scoped(kind, ids, { projects: ['repo', 'other'] })).toEqual(ids);
      expect(await scoped(kind, ids, { project: 'missing' })).toEqual([]);
    }
  });

  it('applies the other filters inside the project', async () => {
    const rows = [
      seed('repo', { type: 'bugfix' }), seed('repo'), seed('repo', { type: 'bugfix', platform: 'codex' }),
      seed('other', { type: 'bugfix' }), seed('worktree', { type: 'bugfix', mergedInto: 'repo' }),
    ].map(row => row.observation);
    expect(await scoped('observation', rows, { project: 'repo', type: 'bugfix' })).toEqual([rows[0], rows[2], rows[4]]);
    expect(await scoped('observation', rows, { project: 'repo', type: 'bugfix', platformSource: 'claude' })).toEqual([rows[0], rows[4]]);
  });

  it('skips gaps in the ID space without skipping a merged project or a filtered match', async () => {
    const first = seed('repo');
    for (const table of ['observations', 'session_summaries']) {
      store.db.run('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', [1_000_000, table]);
    }
    const merged = seed('topic', { mergedInto: 'REPO', type: 'bugfix' });
    const other = seed('other', { type: 'bugfix' });
    expect(merged.observation).toBe(1_000_001);

    let reads = 0;
    const prepare = store.db.prepare.bind(store.db);
    const query = spyOn(store.db, 'query').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      const iterate = statement.iterate.bind(statement);
      statement.iterate = function* (...params: any[]) {
        reads++;
        yield* iterate(...params);
      } as typeof statement.iterate;
      return statement;
    });
    try {
      for (const kind of ['observation', 'summary'] as const) {
        const ids = [first[kind], 500_000, merged[kind], other[kind]];
        expect(await scoped(kind, ids, { project: 'repo' })).toEqual([first[kind], merged[kind]]);
      }
      const ids = [first.observation, merged.observation, other.observation];
      expect(await scoped('observation', ids, { project: 'repo', type: 'bugfix' })).toEqual([merged.observation]);
      // At most the first slice, one empty slice and the distant match
      // per scope. Walking every ID range takes 245 reads per scope.
      expect(reads).toBeLessThanOrEqual(3 * 3);
    } finally {
      query.mockRestore();
    }
  });

  it('reads a project with no other filter from its indexes, never the whole table', async () => {
    seed('repo');
    const query = store.db.query;
    const statements: string[] = [];
    store.db.query = ((...args: Parameters<typeof query>) => {
      statements.push(args[0]);
      return query.apply(store.db, args);
    }) as typeof query;
    try {
      for (const kind of ['observation', 'summary'] as const) {
        await search.getVectorScopeIds(kind, { project: 'repo' });
      }
    } finally {
      store.db.query = query;
    }
    const scopes = statements.filter(sql => /AND id <= \?3/.test(sql));
    const seeks = statements.filter(sql => /AND id > \?2 ORDER BY id LIMIT 1/.test(sql));
    expect(scopes).toHaveLength(2);
    expect(seeks).toHaveLength(2);
    for (const sql of [...scopes, ...seeks]) {
      const plan = (query.call(store.db, `EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(row => row.detail);
      // A rowid range on the table itself visits every record in it.
      expect(plan.filter(step => /USING INTEGER PRIMARY KEY \(rowid>/.test(step))).toEqual([]);
      expect(plan.filter(step => /COVERING INDEX \w+ \((project|merged_into_project)=\? AND rowid>/.test(step))).toHaveLength(2);
    }
  });
});
