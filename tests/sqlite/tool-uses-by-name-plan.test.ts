import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createToolUsesSchema, queryToolUseIndex, upsertToolUse, type ToolUseQueryFilters } from '../../src/services/sqlite/tool-uses.js';

const START = 1_700_000_000_000;

describe('listing the newest calls of a tool', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    createToolUsesSchema(db);
    db.transaction(() => {
      for (let i = 0; i < 2300; i++) {
        upsertToolUse(db, {
          toolUseId: `call-${i}`, contentSessionId: 'session', project: i % 2 ? 'repo' : 'other',
          toolName: i % 23 === 0 ? 'Grep' : 'Bash', createdAtEpoch: START + i,
        });
      }
      // The newest call, stored in seconds as a legacy row is.
      upsertToolUse(db, { toolUseId: 'legacy', contentSessionId: 'session', project: 'repo', toolName: 'Bash', createdAtEpoch: START / 1000 + 60 });
    })();
  });

  afterEach(() => db.close());

  function read(filters: ToolUseQueryFilters) {
    const prepare = spyOn(db, 'prepare');
    const calls = queryToolUseIndex(db, filters).map(row => row.tool_use_id);
    const sql = String(prepare.mock.calls[0]![0]);
    prepare.mockRestore();
    const values = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...values) as Array<{ detail: string }>).map(row => row.detail).join('\n');
    return { calls, plan };
  }

  it('reads a common tool in date order instead of sorting all of its calls', () => {
    const newest = read({ toolName: 'Bash', limit: 3 });
    expect(newest.calls).toEqual(['legacy', 'call-2299', 'call-2298']);
    expect(newest.plan).toContain('idx_tool_uses_created_at_epoch');
    expect(newest.plan).not.toContain('TEMP B-TREE FOR ORDER BY');
    expect(read({ toolName: ['Bash', 'Grep'], limit: 2, offset: 1 }).calls).toEqual(['call-2299', 'call-2298']);
    expect(read({ toolName: 'Bash', limit: 2, orderBy: 'date_asc' }).calls).toEqual(['call-1', 'call-2']);
  });

  it('keeps the name index for a rare tool and the project index for a project', () => {
    const rare = read({ toolName: 'Grep', limit: 2 });
    expect(rare.calls).toEqual(['call-2277', 'call-2254']);
    expect(rare.plan).toContain('idx_tool_uses_tool_name');
    const project = read({ toolName: 'Bash', project: 'repo', limit: 2 });
    expect(project.calls).toEqual(['legacy', 'call-2299']);
    expect(project.plan).toContain('idx_tool_uses_project_nocase_created');
  });
});
