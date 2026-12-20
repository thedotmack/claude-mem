import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

describe('recent session context selection', () => {
  let store: SessionStore;
  const epoch = Date.UTC(2026, 0, 1);

  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => store.close());

  function session(name: string, order: number, project = 'app', platform = 'claude-code', summaries = 0) {
    const id = store.createSDKSession(name, project, `request ${name}`, undefined, platform);
    const memory = store.ensureMemorySessionIdRegistered(id, `memory-${name}`);
    store.db.run('UPDATE sdk_sessions SET started_at = ?, started_at_epoch = ? WHERE id = ?',
      [new Date(epoch + order).toISOString(), epoch + order, id]);
    for (let i = 0; i < summaries; i++) store.storeSummary(memory, project, {
      request: `summary ${name} ${i}`, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, i + 1, 0, epoch + order + i);
    return id;
  }

  it('returns each selected session once despite multiple summaries, oldest selected first', () => {
    session('old', 1, 'app', 'claude-code', 3);
    session('second', 2, 'app', 'claude-code', 5);
    session('third', 3);
    session('newest', 4, 'app', 'claude-code', 2);
    expect(store.getRecentSessionsWithStatus('app', 3).map(row => [row.memory_session_id, row.has_summary]))
      .toEqual([['memory-second', 1], ['memory-third', 0], ['memory-newest', 1]]);
  });

  it('filters project spelling and platform before choosing the newest sessions', () => {
    session('old', 1);
    session('selected', 2, 'APP');
    session('other-platform', 3, 'app', 'codex', 2);
    session('other-project', 4, 'elsewhere');
    store.createSDKSession('no-memory', 'app', 'pending');
    expect(store.getRecentSessionsWithStatus('App', 1, 'Claude Code').map(row => row.memory_session_id))
      .toEqual(['memory-selected']);
  });

  it('chooses the newest sessions across epoch units before the limit, then shows them oldest first', () => {
    session('old', 1000);
    const newest = session('new', 3000);
    session('middle', 2000);
    session('elsewhere', 4000, 'app', 'codex');
    const seconds = (epoch + 3000) / 1000;
    store.db.run('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?', [seconds, newest]);

    const rows = store.getRecentSessionsWithStatus('app', 2, 'claude-code');
    expect(rows.map(row => row.memory_session_id)).toEqual(['memory-middle', 'memory-new']);
    expect(rows[1]).toMatchObject({ started_at_epoch: seconds });
  });

  it('picks the latest summary even when its timestamp is in seconds', () => {
    session('done', 0, 'app', 'claude-code', 1);
    store.storeSummary('memory-done', 'app', {
      request: 'latest', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 2, 0, (epoch + 1000) / 1000);
    expect(store.getSummaryForSession('memory-done')?.request).toBe('latest');
  });

  it('lists active observations in time order across epoch units', () => {
    session('active', 0);
    for (const [index, time] of [(epoch + 1000) / 1000, epoch].entries()) {
      store.storeObservation('memory-active', 'app', {
        type: 'discovery', title: `observation ${index}`, subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, index + 1, 0, time);
    }

    expect(store.getObservationsForSession('memory-active').map(row => row.title))
      .toEqual(['observation 1', 'observation 0']);
  });

  it('keeps status, prompt and source timestamp fields unchanged', () => {
    const id = session('done', 7, 'app', 'claude-code', 2);
    store.markSessionCompleted(id);
    expect(store.getRecentSessionsWithStatus('app', 1)).toEqual([{
      memory_session_id: 'memory-done', status: 'completed', started_at: new Date(epoch + 7).toISOString(),
      started_at_epoch: epoch + 7, user_prompt: 'request done', has_summary: 1,
    }]);
    expect(store.getRecentSessionsWithStatus('absent')).toEqual([]);
  });

  it('does not group the project history before applying the recent-session limit', () => {
    session('saved', 1, 'app', 'claude-code', 3);
    const prepare = store.db.prepare;
    let query = '';
    try {
      store.db.prepare = ((...args: Parameters<typeof prepare>) => {
        query = args[0];
        return prepare.apply(store.db, args);
      }) as typeof prepare;
      store.getRecentSessionsWithStatus('app', 3);
    } finally {
      store.db.prepare = prepare;
    }
    const plan = store.db.query(`EXPLAIN QUERY PLAN ${query}`).all('app', 3) as Array<{ id: number; parent: number; detail: string }>;
    expect(plan.map(row => row.detail).join('\n')).not.toContain('GROUP BY');
    const sessionReads = plan.filter(row => row.detail.includes('SEARCH s USING INDEX idx_sdk_sessions_project_nocase_recent'));
    expect(sessionReads).toHaveLength(2);
    // Each epoch range must stop in index order, before the bounded merge.
    for (const read of sessionReads) {
      const innerPlan = plan.filter(row => row.parent === read.parent);
      expect(innerPlan.some(row => row.detail.includes('TEMP B-TREE'))).toBe(false);
    }
    const sorts = plan.filter(row => row.detail.includes('TEMP B-TREE FOR ORDER BY'));
    expect(sorts).toHaveLength(1);
    expect(sorts[0].parent).toBe(0); // only the outer merge
    expect(plan.some(row => row.detail.includes('SEARCH sum USING COVERING INDEX'))).toBe(true);
  });
});
