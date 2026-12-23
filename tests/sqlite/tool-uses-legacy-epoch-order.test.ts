import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  countToolUses,
  createToolUsesSchema,
  getToolUsesByIds,
  listMcpToolUses,
  purgeLinkedToolUses,
  queryToolUseIndex,
  queryToolUses,
  upsertToolUse,
} from '../../src/services/sqlite/tool-uses.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const oldest = Date.UTC(2024, 0, 10, 9, 0);
const middle = Date.UTC(2025, 0, 1, 12, 0);
const newest = Date.UTC(2025, 5, 15, 14, 30);

interface SeedOptions {
  inSeconds?: boolean;
  toolName?: string;
  observationId?: number | null;
}

function freshDb(): Database {
  const db = new Database(':memory:');
  createToolUsesSchema(db);
  db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY)');
  return db;
}

function seed(db: Database, toolUseId: string, epoch: number, options: SeedOptions = {}): number {
  const id = upsertToolUse(db, {
    toolUseId,
    contentSessionId: 'content-session-legacy',
    project: 'tool-uses-legacy-epochs',
    toolName: options.toolName ?? 'Read',
    toolInput: `{"file_path":"/tmp/${toolUseId}.ts"}`,
    toolResponse: '{"ok":true}',
    createdAtEpoch: epoch,
  });
  if (id === null) throw new Error(`seed ${toolUseId} was not written`);
  if (options.inSeconds) {
    db.prepare('UPDATE tool_uses SET created_at_epoch = ? WHERE id = ?').run(Math.floor(epoch / 1000), id);
  }
  if (options.observationId != null) {
    db.prepare('INSERT OR IGNORE INTO observations (id) VALUES (?)').run(options.observationId);
    db.prepare('UPDATE tool_uses SET observation_id = ? WHERE id = ?').run(options.observationId, id);
  }
  return id;
}

function names(rows: Array<{ tool_use_id: string }>): string[] {
  return rows.map(row => row.tool_use_id);
}

describe('tool_uses reads across mixed epoch units', () => {
  it('orders a newer seconds row above an older milliseconds row by instant', () => {
    const db = freshDb();
    seed(db, 'imported-oldest', oldest);
    seed(db, 'imported-middle', middle);
    seed(db, 'legacy-newest', newest, { inSeconds: true });

    expect(names(queryToolUses(db))).toEqual(['legacy-newest', 'imported-middle', 'imported-oldest']);
    expect(names(queryToolUses(db, { orderBy: 'date_asc' })))
      .toEqual(['imported-oldest', 'imported-middle', 'legacy-newest']);
    expect(names(queryToolUseIndex(db))).toEqual(['legacy-newest', 'imported-middle', 'imported-oldest']);
  });

  it('pages without repeating or skipping the seconds row', () => {
    const db = freshDb();
    seed(db, 'imported-oldest', oldest);
    seed(db, 'imported-middle', middle);
    seed(db, 'legacy-newest', newest, { inSeconds: true });

    expect(names(queryToolUses(db, { limit: 2 }))).toEqual(['legacy-newest', 'imported-middle']);
    expect(names(queryToolUses(db, { limit: 2, offset: 2 }))).toEqual(['imported-oldest']);
    expect(names(queryToolUses(db, { orderBy: 'date_asc', limit: 2 })))
      .toEqual(['imported-oldest', 'imported-middle']);
    expect(names(queryToolUses(db, { orderBy: 'date_asc', limit: 2, offset: 2 })))
      .toEqual(['legacy-newest']);
  });

  it('applies date bounds to the instant a seconds row names', () => {
    const db = freshDb();
    seed(db, 'imported-oldest', oldest);
    seed(db, 'legacy-newest', newest, { inSeconds: true });

    const inMayToJuly = { dateStart: Date.UTC(2025, 4, 1), dateEnd: Date.UTC(2025, 6, 1) };
    expect(names(queryToolUses(db, inMayToJuly))).toEqual(['legacy-newest']);
    expect(countToolUses(db, inMayToJuly)).toEqual([{ tool_name: 'Read', uses: 1 }]);

    const beforeMarch = { dateEnd: Date.UTC(2025, 2, 1) };
    expect(names(queryToolUses(db, beforeMarch))).toEqual(['imported-oldest']);
    expect(countToolUses(db, beforeMarch)).toEqual([{ tool_name: 'Read', uses: 1 }]);
  });

  it('bounds and orders getToolUsesByIds by the instant', () => {
    const db = freshDb();
    const oldId = seed(db, 'imported-oldest', oldest);
    const legacyId = seed(db, 'legacy-newest', newest, { inSeconds: true });

    expect(names(getToolUsesByIds(db, [oldId, legacyId], { limit: 1 }))).toEqual(['legacy-newest']);
  });

  it('reports the newest MCP use as a milliseconds epoch', () => {
    const db = freshDb();
    seed(db, 'mcp-legacy', newest, { inSeconds: true, toolName: 'mcp__github__search' });

    expect(listMcpToolUses(db)).toEqual([
      {
        project: 'tool-uses-legacy-epochs',
        toolName: 'mcp__github__search',
        platform: 'claude',
        lastUsedAt: newest,
      },
    ]);
  });

  it('purges a seconds row by its instant instead of treating every seconds row as ancient', () => {
    const now = Date.UTC(2026, 9, 7, 12, 0, 0);
    const db = freshDb();
    seed(db, 'legacy-recent-linked', now - DAY_MS, { inSeconds: true, observationId: 1 });
    seed(db, 'legacy-old-linked', now - 60 * DAY_MS, { inSeconds: true, observationId: 2 });

    expect(purgeLinkedToolUses(db, 30, now)).toBe(1);
    expect(names(queryToolUses(db))).toEqual(['legacy-recent-linked']);
  });
});
