import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { projectRowScopeSql } from '../../../src/services/sqlite/project-read-keys.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const START = 1_700_000_000_000;

describe('timeline of a project with few rows', () => {
  let store: SessionStore;

  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => store.close());

  function seed(project: string, minute: number, platform = 'claude'): number {
    const session = `${project}-${minute}`;
    const at = START + minute * 60_000;
    store.ensureMemorySessionIdRegistered(store.createSDKSession(session, project, 'prompt', undefined, platform), session);
    const { id } = store.storeObservation(session, project, {
      type: 'discovery', title: session, subtitle: null, narrative: session,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, at);
    expect(store.storeSummary(session, project, {
      request: session, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, at).id).toBe(id);
    return id;
  }

  function seedProject() {
    const own = seed('repo', 0);
    seed('other', 1);
    const merged = seed('worktree', 2);
    seed('worktree', 3);
    const recased = seed('REPO', 4, 'codex');
    seed('other', 5);
    const last = seed('repo', 6);
    for (const table of ['observations', 'session_summaries']) {
      store.db.query(`UPDATE ${table} SET merged_into_project = 'repo' WHERE id = ?`).run(merged);
    }
    return { own, merged, recased, last };
  }

  it('returns own, recased and merged rows around the anchor and nothing else', () => {
    const { own, merged, recased, last } = seedProject();
    const at = START + 2 * 60_000;
    const ids = (depth: number, platform?: string, project = 'repo') => {
      const timeline = store.getTimelineAroundObservation(merged, at, depth, depth, project, platform);
      return [timeline.observations.map(row => row.id), timeline.sessions.map(row => row.id)];
    };
    expect(ids(10)).toEqual([[own, merged, recased, last], [own, merged, recased, last]]);
    expect(ids(1)).toEqual([[own, merged, recased], [own, merged, recased]]);
    expect(ids(10, 'codex')).toEqual([[recased], [recased]]);
    expect(ids(10, undefined, 'missing')).toEqual([[], []]);
    expect(store.getTimelineAroundObservation(null, at, 10, 10, 'repo').observations.map(row => row.id))
      .toEqual([own, merged, recased, last]);
  });

  it('does not walk the dates of every project', () => {
    const { merged } = seedProject();
    const prepare = spyOn(store.db, 'prepare');
    store.getTimelineAroundObservation(merged, START + 2 * 60_000, 10, 10, 'repo');
    const queries = prepare.mock.calls.map(call => String(call[0])).filter(sql => /FROM (observations o|session_summaries ss)/.test(sql));
    prepare.mockRestore();
    expect(queries.length).toBeGreaterThan(0);
    for (const sql of queries) {
      const numbered = new Set(sql.match(/\?\d+/g)).size;
      const values = Array.from({ length: numbered + (sql.match(/\?(?!\d)/g)?.length ?? 0) }, () => null);
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.filter(detail => /_created_ms \(<expr>[<>]/.test(detail))).toEqual([]);
    }
  });

  it('leaves a project with many rows to the date index', () => {
    const insert = store.db.query(`INSERT INTO observations (memory_session_id, project, type, text, created_at, created_at_epoch)
      VALUES ('repo-0', 'repo', 'discovery', ?, '', ?)`);
    seed('repo', 0);
    store.db.transaction(() => { for (let i = 1; i < 1000; i++) insert.run(`row ${i}`, START + i); })();
    const scope = () => projectRowScopeSql(store.db, 'observations', 'o', ['repo']).sql;
    expect(scope()).toStartWith('o.id IN');
    insert.run('one more', START + 1000);
    expect(scope()).toContain('o.project COLLATE NOCASE IN');
    expect(store.getTimelineAroundObservation(null, START + 500, 2, 2, 'repo').observations.map(row => row.created_at_epoch - START))
      .toEqual([498, 499, 500, 501, 502]);
  });
});
