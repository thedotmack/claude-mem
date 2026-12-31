import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createToolUsesSchema, getToolUsesByIds, upsertToolUse } from '../../src/services/sqlite/tool-uses.js';

describe('fetching tool uses by id', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    createToolUsesSchema(db);
    const seed = (toolUseId: string, contentSessionId: string, project: string, createdAtEpoch: number) =>
      upsertToolUse(db, { toolUseId, contentSessionId, project, toolName: 'Read', toolResponse: toolUseId, createdAtEpoch: 1_700_000_000_000 + createdAtEpoch });
    // Row 1 has the host id "2", so the string "2" names both rows.
    expect(seed('2', 'one', 'repo', 1)).toBe(1);
    expect(seed('toolu_b', 'one', 'Repo', 2)).toBe(2);
    expect(seed('toolu_c', 'two', 'other', 3)).toBe(3);
    expect(seed('toolu_c', 'one', 'repo', 4)).toBe(4);
  });

  afterEach(() => db.close());

  const ids = (requested: Array<number | string>, options = {}) => getToolUsesByIds(db, requested, options).map(row => row.id);

  it('matches row ids and host ids once each, newest first, inside every scope', () => {
    expect(ids(['2'])).toEqual([2, 1]);
    expect(ids([2])).toEqual([2]);
    expect(ids([2, '2', 'toolu_b', 'toolu_c'])).toEqual([4, 3, 2, 1]);
    expect(ids([2, '2', 'toolu_b', 'toolu_c'], { limit: 2 })).toEqual([4, 3]);
    expect(ids([1, 'toolu_c'], { project: 'repo' })).toEqual([4, 1]);
    expect(ids([3, 'toolu_c'], { contentSessionId: 'one' })).toEqual([4]);
    expect(ids(['2', 'toolu_c'], { project: 'other', contentSessionId: 'two' })).toEqual([3]);
    expect(ids(['missing', 99])).toEqual([]);
  });

  it('never reads the tool bodies of the whole table', () => {
    for (const [requested, options] of [[['2'], {}], [['2', 3], { project: 'repo' }], [['toolu_c'], { project: 'repo' }]] as const) {
      const prepare = spyOn(db, 'prepare');
      getToolUsesByIds(db, [...requested], options);
      const sql = String(prepare.mock.calls[0]![0]);
      prepare.mockRestore();
      const values = Array.from(sql.matchAll(/\?/g), () => null);
      const plan = (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.filter(detail => /^SCAN tool_uses(?! USING COVERING INDEX)/.test(detail))).toEqual([]);
      expect(plan).toContain('SEARCH tool_uses USING INTEGER PRIMARY KEY (rowid=?)');
    }
  });
});
