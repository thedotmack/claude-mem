import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { decodeFeedCursor, PaginationHelper, type FeedCursorArg } from '../../src/services/worker/PaginationHelper.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

const FEEDS = [
  { method: 'getObservations', table: 'observations' },
  { method: 'getSummaries', table: 'session_summaries' },
] as const;
const SECONDS = 1_700_000_000;

describe('viewer feed of one project', () => {
  let store: SessionStore;
  let feeds: PaginationHelper;
  let expected: number[];
  let codex: Set<number>;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    feeds = new PaginationHelper({ getSessionStore: () => store } as unknown as DatabaseManager);
    codex = new Set();
    const rows: Array<{ id: number; at: number }> = [];
    for (let i = 0; i < 24; i++) {
      const session = `feed-${i}`;
      const project = ['repo', 'REPO', 'worktree', 'other'][i % 4]!;
      store.ensureMemorySessionIdRegistered(
        store.createSDKSession(session, project, 'prompt', undefined, i % 5 === 0 ? 'codex' : 'claude'), session);
      // Pairs share an instant; every third row is a legacy one, stored in seconds.
      const seconds = SECONDS + Math.floor(i / 2);
      const epoch = i % 3 === 0 ? seconds : seconds * 1000;
      const { id } = store.storeObservation(session, project, {
        type: 'discovery', title: session, subtitle: null, narrative: session,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1, 0, epoch);
      expect(store.storeSummary(session, project, {
        request: session, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      }, 1, 0, epoch).id).toBe(id);
      // Two of the worktree's rows were merged into the project, the rest were not.
      if (i === 2 || i === 10) {
        for (const { table } of FEEDS) store.db.query(`UPDATE ${table} SET merged_into_project = 'repo' WHERE id = ?`).run(id);
      }
      if (i % 5 === 0) codex.add(id);
      if (i % 4 < 2 || i === 2 || i === 10) rows.push({ id, at: seconds });
    }
    expected = rows.sort((a, b) => b.at - a.at || b.id - a.id).map(row => row.id);
  });

  afterEach(() => store.close());

  for (const { method, table } of FEEDS) {
    it(`${method} pages own, recased and merged rows by time, by offset and by cursor`, () => {
      const byOffset: number[] = [];
      for (let offset = 0; offset < expected.length; offset += 4) {
        byOffset.push(...feeds[method](offset, 4, 'repo').items.map(row => row.id));
      }
      const byCursor: number[] = [];
      for (let cursor: FeedCursorArg = null; cursor !== undefined;) {
        const page = feeds[method](0, 4, 'repo', undefined, undefined, cursor);
        byCursor.push(...page.items.map(row => row.id));
        expect(page.hasMore).toBe(byCursor.length < expected.length);
        cursor = page.nextCursor ? decodeFeedCursor(page.nextCursor) : undefined;
      }
      expect(byOffset).toEqual(expected);
      expect(byCursor).toEqual(expected);
      expect(feeds[method](1, 2, 'repo', 'codex').items.map(row => row.id)).toEqual(expected.filter(id => codex.has(id)).slice(1, 3));
      expect(feeds[method](0, 50, 'repo', undefined, 'feed-2').items).toHaveLength(1);
    });

    it(`${method} does not walk the rows of every project`, () => {
      const prepare = spyOn(store.db, 'prepare');
      feeds[method](0, 20, 'repo');
      const sql = prepare.mock.calls.map(call => String(call[0])).find(text => text.includes(`FROM ${table}`) && text.includes('LIMIT ?'))!;
      prepare.mockRestore();
      const values = Array.from(sql.matchAll(/\?/g), () => null);
      const plan = (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.filter(detail => /^SCAN (o|ss)\b/.test(detail))).toEqual([]);
    });
  }
});
