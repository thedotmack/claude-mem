import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { decodeFeedCursor, PaginationHelper, type FeedCursorArg } from '../../src/services/worker/PaginationHelper.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

const START = 1_700_000_000_000;

describe('prompt feed of a project with many sessions', () => {
  let store: SessionStore;
  let feeds: PaginationHelper;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    feeds = new PaginationHelper({ getSessionStore: () => store } as unknown as DatabaseManager);
    store.db.transaction(() => {
      for (let i = 0; i < 620; i++) {
        const session = `s-${i}`;
        const project = i < 600 ? (i % 2 ? 'Big' : 'big') : 'small';
        store.createSDKSession(session, project, 'prompt', undefined, i % 3 ? 'claude' : 'codex');
        store.saveUserPrompt(session, 1, `prompt ${i}`);
      }
      // Pairs share an instant, and every fifth prompt is a legacy row stored in seconds.
      store.db.run(`UPDATE user_prompts SET created_at_epoch = CASE WHEN id % 5 = 0
        THEN ${START / 1000} + id / 2 ELSE (${START / 1000} + id / 2) * 1000 END`);
    })();
  });

  afterEach(() => store.close());

  it('pages every prompt by time, then id', () => {
    const expected = (store.db.query(`
      SELECT up.id, up.id / 2 AS at FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id WHERE s.project LIKE 'big'
    `).all() as Array<{ id: number; at: number }>).sort((a, b) => Math.floor(b.at) - Math.floor(a.at) || b.id - a.id).map(row => row.id);
    expect(expected).toHaveLength(600);
    const paged: number[] = [];
    for (let cursor: FeedCursorArg = null; cursor !== undefined;) {
      const page = feeds.getPrompts(0, 90, 'big', undefined, undefined, cursor);
      paged.push(...page.items.map(row => row.id));
      cursor = page.nextCursor ? decodeFeedCursor(page.nextCursor) : undefined;
    }
    expect(paged).toEqual(expected);
    expect(feeds.getPrompts(30, 5, 'big').items.map(row => row.id)).toEqual(expected.slice(30, 35));
    expect(feeds.getPrompts(0, 1000, 'small').items).toHaveLength(20);
    expect(feeds.getPrompts(0, 1000, 'big', 'codex').items).toHaveLength(200);
    expect(feeds.getPrompts(0, 5, 'big', undefined, 's-7').items.map(row => row.content_session_id)).toEqual(['s-7']);
  });

  it('stops at a full page instead of sorting every prompt of the project', () => {
    const plan = (project: string) => {
      const prepare = spyOn(store.db, 'prepare');
      feeds.getPrompts(0, 20, project);
      const sql = prepare.mock.calls.map(call => String(call[0])).find(text => text.includes('up.prompt_text,'))!;
      prepare.mockRestore();
      const values = Array.from(sql.matchAll(/\?/g), () => null);
      return (store.db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
    };
    expect(plan('big')).toContain('SCAN up USING INDEX idx_user_prompts_created_ms');
    expect(plan('big')).not.toContain('USE TEMP B-TREE FOR ORDER BY');
    expect(plan('small').some(detail => /^SEARCH s USING .*project_nocase/.test(detail))).toBe(true);
  });
});
