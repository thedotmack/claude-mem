import { describe, it, expect, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  createToolUsesSchema,
  countToolUses,
  listMcpToolUses,
  purgeLinkedToolUses,
  queryToolUseIndex,
  queryToolUses,
  upsertToolUse,
} from '../../src/services/sqlite/tool-uses.js';
import { configureToolUseIndex, searchToolUses } from '../../src/services/sqlite/tool-use-search.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
// A seconds-stored legacy row truncated from this real instant.
const legacyMs = NOW - 60 * 60 * 1000;
const legacySeconds = Math.floor(legacyMs / 1000);

function toolDb(): Database {
  const db = new Database(':memory:');
  createToolUsesSchema(db);
  return db;
}

function addTool(
  db: Database,
  toolUseId: string,
  toolName: string,
  createdAtEpoch: number,
  overrides: { toolInput?: string; toolResponse?: string; contentSessionId?: string } = {},
): number {
  const id = upsertToolUse(db, {
    toolUseId,
    contentSessionId: overrides.contentSessionId ?? 'content-session-a',
    project: 'proj',
    toolName,
    toolInput: overrides.toolInput ?? '{}',
    toolResponse: overrides.toolResponse ?? '{}',
    createdAtEpoch,
  });
  if (id === null) throw new Error('tool use was not written');
  return id;
}

describe('mixed seconds and milliseconds epochs in tool_uses', () => {
  it('lists, filters, sorts, and counts legacy seconds rows as milliseconds', () => {
    const db = toolDb();
    try {
      addTool(db, 'fresh-ms', 'Read', NOW - DAY_MS);
      addTool(db, 'legacy-seconds', 'Read', legacySeconds);

      const range = queryToolUseIndex(db, { dateStart: NOW - 2 * DAY_MS, dateEnd: NOW });
      expect(range.map(row => row.tool_use_id)).toEqual(['legacy-seconds', 'fresh-ms']);
      expect(range.find(row => row.tool_use_id === 'legacy-seconds')?.created_at_epoch).toBe(legacySeconds * 1000);

      const all = queryToolUses(db, {});
      expect(all.map(row => row.tool_use_id)).toEqual(['legacy-seconds', 'fresh-ms']);

      expect(countToolUses(db, { dateStart: NOW - 2 * DAY_MS, dateEnd: NOW })).toEqual([
        { tool_name: 'Read', uses: 2 },
      ]);
    } finally {
      db.close();
    }
  });

  it('purges linked legacy seconds rows by their real age', () => {
    const db = toolDb();
    try {
      db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY)');
      db.run('INSERT INTO observations (id) VALUES (1)');
      const recentId = addTool(db, 'recent-seconds', 'Read', Math.floor((NOW - DAY_MS) / 1000));
      const oldId = addTool(db, 'old-seconds', 'Read', Math.floor((NOW - 40 * DAY_MS) / 1000));
      db.prepare('UPDATE tool_uses SET observation_id = 1 WHERE id IN (?, ?)').run(recentId, oldId);

      expect(purgeLinkedToolUses(db, 30, NOW)).toBe(1);
      const remaining = db.query('SELECT tool_use_id FROM tool_uses').all() as Array<{ tool_use_id: string }>;
      expect(remaining.map(row => row.tool_use_id)).toEqual(['recent-seconds']);
    } finally {
      db.close();
    }
  });

  it('reports the newest connected-app timestamp in milliseconds', () => {
    const db = toolDb();
    try {
      addTool(db, 'mcp-1', 'mcp_server_tool', legacySeconds);
      expect(listMcpToolUses(db)).toEqual([
        { project: 'proj', toolName: 'mcp_server_tool', platform: 'claude', lastUsedAt: legacySeconds * 1000 },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('mixed seconds and milliseconds epochs in prompt reads', () => {
  let store: SessionStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function insertLegacyPrompt(sessionDbId: number, contentSessionId: string, promptNumber: number, text: string, epochSeconds: number, nativePromptId: string | null = null): number {
    const result = store!.db.prepare(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id)
      VALUES (?, ?, ?, ?, 'legacy', ?, ?)`).run(sessionDbId, contentSessionId, promptNumber, text, epochSeconds, nativePromptId);
    return Number(result.lastInsertRowid);
  }

  it('finds a legacy seconds prompt inside the duplicate window', () => {
    store = new SessionStore(':memory:');
    const sessionDbId = store.createSDKSession('content-session-a', 'proj', 'first');
    const seconds = Math.floor((Date.now() - 1_000) / 1000);
    const id = insertLegacyPrompt(sessionDbId, 'content-session-a', 1, 'Repeated prompt', seconds);

    const duplicate = store.findRecentDuplicateUserPrompt('content-session-a', 'Repeated prompt', 10_000, sessionDbId);
    expect(duplicate?.id).toBe(id);
    expect(duplicate?.created_at_epoch).toBe(seconds * 1000);
  });

  it('returns the prompt turn boundary in milliseconds for a legacy seconds row', () => {
    store = new SessionStore(':memory:');
    const sessionDbId = store.createSDKSession('content-session-a', 'proj', 'first');
    const seconds = Math.floor(Date.parse('2026-11-10T10:00:00.000Z') / 1000);
    insertLegacyPrompt(sessionDbId, 'content-session-a', 1, 'first', seconds);

    expect(store.latestPromptTurnBoundaryAt(sessionDbId)).toBe(seconds * 1000);
  });

  it('matches a transcript prompt to a legacy seconds hook row', () => {
    store = new SessionStore(':memory:');
    const epoch = Date.parse('2026-11-10T10:00:00.000Z');
    const sessionDbId = store.createSDKSession('conversation', 'repo', 'first');
    const hookRowId = insertLegacyPrompt(sessionDbId, 'conversation', 1, 'continue', epoch / 1000);
    const claimedHookRowIds = new Set<number>();

    const result = store.importTranscriptUserPrompt({
      platformSource: 'claude', contentSessionId: 'conversation', project: 'repo',
      nativePromptId: 'transcript-turn', promptText: 'continue', createdAtEpoch: epoch,
      hookMatchWindowMs: 1_000, claimedHookRowIds,
    });

    expect(result).toEqual({ reason: 'recorded-by-hook', hookRowId });
    expect([...claimedHookRowIds]).toEqual([hookRowId]);
  });

  it('lists a legacy seconds hook prompt inside the scan window with a millisecond timestamp', () => {
    store = new SessionStore(':memory:');
    const epoch = Date.parse('2026-11-10T10:00:00.000Z');
    const sessionDbId = store.createSDKSession('conversation', 'repo', 'first');
    const hookRowId = insertLegacyPrompt(sessionDbId, 'conversation', 1, 'hook prompt', epoch / 1000);

    const listed = store.listHookRecordedPrompts(epoch - 60_000);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: hookRowId, promptText: 'hook prompt', createdAtEpoch: epoch });
  });

  it('reports the newest captured activity as milliseconds across legacy seconds rows', () => {
    store = new SessionStore(':memory:');
    const epoch = Date.parse('2026-11-10T10:00:00.000Z');
    const sessionDbId = store.createSDKSession('conversation', 'repo', 'first');
    insertLegacyPrompt(sessionDbId, 'conversation', 1, 'newer legacy prompt', epoch / 1000);
    store.upsertToolUse({
      toolUseId: 'older-ms', contentSessionId: 'conversation', sessionDbId, project: 'repo',
      toolName: 'Read', createdAtEpoch: epoch - 60 * 60 * 1000,
    });

    expect(store.getNewestCapturedActivityEpoch()).toBe(epoch);
  });
});

describe('mixed seconds and milliseconds epochs in tool-use deep search', () => {
  let store: SessionStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it('filters and orders legacy seconds rows as milliseconds', () => {
    store = new SessionStore(':memory:');
    addTool(store.db, 'fresh-ms', 'Read', NOW - DAY_MS, { toolInput: '{"file_path":"needle"}' });
    addTool(store.db, 'legacy-seconds', 'Read', legacySeconds, { toolInput: '{"file_path":"needle"}' });
    expect(configureToolUseIndex(store.db, true)).toBe('ready');

    const result = searchToolUses(store.db, 'needle', {
      project: 'proj',
      dateRange: { start: String(NOW - 2 * DAY_MS), end: String(NOW) },
      orderBy: 'date_desc',
    });

    expect(result.toolUses.map(hit => hit.tool_use_id)).toEqual(['legacy-seconds', 'fresh-ms']);
    expect(result.toolUses[0].created_at_epoch).toBe(legacySeconds * 1000);
  });
});
