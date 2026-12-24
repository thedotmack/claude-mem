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

describe('a turn whose prompt is entirely private', () => {
  const OPEN_FILE = '<ide_opened_file>The user opened the file /app/a.ts in the IDE.</ide_opened_file>\n';
  const PRIVATE = '<private>draft the layoff letter for Ann</private>';
  const imported = (rows: unknown[]) => nativeChats(rows, '', '').chats.flatMap(chat => chat.messages.map(message => message.text));
  const at = (i: number) => new Date(Date.UTC(2026, 11, 20, 10, i)).toISOString();

  /** Claude Code's rows. `null` is a tool result, which has the role user as well. */
  const claude = (...turns: Array<[role: string, text: string | null]>) => turns.map(([type, text], i) => ({
    type, sessionId: 's', uuid: `u${i}`, cwd: '/app', timestamp: at(i),
    message: { role: type, content: text === null ? [{ type: 'tool_result', tool_use_id: 't', content: 'saved' }] : text },
  }));
  const codex = (...turns: Array<[role: string, text: string]>) => [
    { type: 'session_meta', payload: { id: 's', source: 'cli', cwd: '/app' } },
    ...turns.map(([role, text], i) => ({ type: 'response_item', timestamp: at(i), payload: {
      type: 'message', id: `m${i}`, role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
    } })),
  ];

  test.each([PRIVATE, OPEN_FILE + PRIVATE])('is left out of a Claude Code chat with its replies: %s', prompt => {
    expect(imported(claude(
      ['user', prompt], ['assistant', 'Here is the layoff letter for Ann.'], ['user', null], ['assistant', 'Saved it as ann.md.'],
      ['user', '<task-notification>done</task-notification>'], ['assistant', 'The letter is printed.'],
      ['user', 'Fix the login test.'], ['assistant', 'Fixed.'],
    ))).toEqual(['Fix the login test.', 'Fixed.']);
  });

  test('ends at the next slash command', () => {
    expect(imported(claude(
      ['user', PRIVATE], ['assistant', 'Here is the layoff letter for Ann.'],
      ['user', '<command-name>/review</command-name>'], ['assistant', 'The change looks good.'],
    ))).toEqual(['The change looks good.']);
  });

  test('is left out of a Codex chat with its replies', () => {
    expect(imported(codex(
      ['user', PRIVATE], ['assistant', 'Here is the layoff letter for Ann.'], ['user', 'Fix the login test.'], ['assistant', 'Fixed.'],
    ))).toEqual(['Fix the login test.', 'Fixed.']);
  });

  test('is not one with other words in it', () => {
    const rows: Array<[string, string]> = [['user', `Fix the letter. ${PRIVATE}`], ['assistant', 'Fixed.']];
    expect(imported(claude(...rows))).toEqual(['Fix the letter.', 'Fixed.']);
    expect(imported(codex(...rows)).map(text => text.trim())).toEqual(['Fix the letter.', 'Fixed.']);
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
