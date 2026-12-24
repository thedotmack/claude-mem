import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { nativeChats, visibleClaudeRole } from '../../../src/services/history-import/native-sources.js';
import { replayHistoricalChats } from '../../../src/services/history-import/replay.js';
import { HistoryReplayStore } from '../../../src/services/history-import/store.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

describe('Claude Code native row provenance', () => {
  test('distinguishes explicitly typed rows from task notifications, tool scaffolding and compaction', () => {
    expect(visibleClaudeRole({ type: 'user', origin: { kind: 'human' } }, true)).toBe('user');
    for (const row of [
      { type: 'user', origin: { kind: 'task-notification' } },
      { type: 'user', origin: { kind: 'human' }, isMeta: true },
      { type: 'user', isCompactSummary: true },
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'attachment' },
      { type: 'assistant', isSidechain: true },
      { type: 'user' },
    ])
      expect(visibleClaudeRole(row, true)).toBeNull();
    expect(visibleClaudeRole({ type: 'assistant' }, true)).toBe('assistant');
    expect(visibleClaudeRole({ type: 'user' }, false)).toBe('user');
  });
});

test('only the typed words of a VS Code prompt are evidence, and a turn imported with the open file is still recognized', async () => {
  const openFile = '<ide_opened_file>The user opened the file /app/a.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>';
  const typed = 'Keep the orders in Postgres.';
  const reply = openFile + ' is the text VS Code adds.';
  const at = '2026-12-20T10:00:00Z';
  const row = (type: string, ...texts: string[]) => ({ type, sessionId: 's', uuid: type, cwd: '/app', timestamp: at,
    message: { role: type, content: texts.map(text => ({ type: 'text', text })) } });
  const [chat] = nativeChats([row('user', openFile, typed), row('assistant', reply)], '', '').chats;
  const evidence: unknown[] = [];
  const sessions = new SessionStore(':memory:');
  try {
    await replayHistoricalChats([chat], new HistoryReplayStore(sessions), async () => ({
      model: 'test',
      async observe(_system, input) { evidence.push(JSON.parse(input).current); return '<skip/>'; },
    }), JSON.parse(readFileSync(new URL('../../../plugin/modes/code.json', import.meta.url), 'utf8')), Infinity, () => {});
    expect(evidence).toMatchObject([{ text: typed, passages: [{ text: typed }] }, { text: reply }]);
    // Receipts written before hold the digest of the whole text. Another one would stop the next import.
    const digest = createHash('sha256').update(JSON.stringify([chat.project, chat.projectId, 'user',
      Date.parse(at), openFile + '\n' + typed])).digest('hex');
    expect(sessions.db.query('SELECT 1 FROM history_replay_receipts WHERE source_digest=?').all(digest)).toHaveLength(1);
  } finally {
    sessions.close();
  }
});
