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

  const claude = (...turns: Array<[role: string, content: string | unknown[]]>) => turns.map(([type, content], i) => ({
    type, sessionId: 's', uuid: `u${i}`, cwd: '/app', timestamp: at(i), message: { role: type, content },
  }));
  const codex = (...turns: Array<[role: string, content: string | unknown[]]>) => [
    { type: 'session_meta', payload: { id: 's', source: 'cli', cwd: '/app' } },
    ...turns.map(([role, content], i) => ({ type: 'response_item', timestamp: at(i), payload: {
      type: 'message', id: `m${i}`, role,
      content: Array.isArray(content) ? content : [{ type: role === 'user' ? 'input_text' : 'output_text', text: content }],
    } })),
  ];
  const TOOL_RESULT = [{ type: 'tool_result', tool_use_id: 't', content: 'saved' }];
  const REMINDER = '<system-reminder>Today is Sunday.</system-reminder>';

  test.each([
    PRIVATE,
    OPEN_FILE + PRIVATE,
    REMINDER + PRIVATE,
  ])('is left out of a Claude Code chat with its replies: %s', prompt => {
    expect(imported(claude(
      ['user', prompt], ['assistant', 'Here is the layoff letter for Ann.'],
      ['user', TOOL_RESULT], ['assistant', 'Saved it as ann.md.'],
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

  test.each([[[PRIVATE]], [['# AGENTS.md instructions for /app', PRIVATE]]])(
    'is left out of a Codex chat with its replies: %j', blocks => {
      expect(imported(codex(
        ['user', blocks.map(text => ({ type: 'input_text', text }))], ['assistant', 'Here is the layoff letter for Ann.'],
        ['user', '<environment_context>\n  <cwd>/app</cwd>\n</environment_context>'], ['assistant', 'Saved it as ann.md.'],
        ['user', 'Fix the login test.'], ['assistant', 'Fixed.'],
      ))).toEqual(['Fix the login test.', 'Fixed.']);
    });

  test.each([
    '<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>',
    '<heartbeat>\n  <instructions>\nContinue the work.\n</instructions>\n</heartbeat>',
    '<codex_internal_context source="goal">\nContinue working toward the active thread goal.\n</codex_internal_context>',
    '<codex_delegation>\n  <input>Check the build.</input>\n</codex_delegation>',
    '<recommended_plugins>\nHere is a list of plugins.\n</recommended_plugins>',
  ])('goes on after a message Codex sends, which is no prompt itself: %s', message => {
    expect(imported(codex(
      ['user', PRIVATE], ['user', message], ['assistant', 'Here is the layoff letter for Ann.'],
      ['user', 'Fix the login test.'], ['user', message], ['assistant', 'Fixed.'],
      ['user', '<heartbeat>twice</heartbeat>\nwhy did this run twice?'],
    ))).toEqual(['Fix the login test.', 'Fixed.', '<heartbeat>twice</heartbeat>\nwhy did this run twice?']);
  });

  test('ends at the next prompt, also at one with only an image or document', () => {
    for (const type of ['image', 'document'])
      expect(imported(claude(['user', PRIVATE], ['assistant', 'Done.'], ['user', [{ type }]], ['assistant', 'A login page.'])))
        .toEqual(['A login page.']);
    expect(imported(codex(
      ['user', PRIVATE], ['assistant', 'Done.'], ['user', [{ type: 'input_image' }]], ['assistant', 'A login page.'],
    ))).toEqual(['A login page.']);
  });

  test('is not one with other words in it', () => {
    const rows: Array<[string, string]> = [['user', `Fix the letter. ${PRIVATE}`], ['user', REMINDER], ['assistant', 'Fixed.']];
    expect(imported(claude(...rows))).toEqual(['Fix the letter.', 'Fixed.']);
    expect(imported(codex(rows[0], rows[2])).map(text => text.trim())).toEqual(['Fix the letter.', 'Fixed.']);
  });

  test('keeps a Codex user prompt paired with leading or trailing injected blocks and drops only the injected blocks', () => {
    const agentsBlock = '# AGENTS.md instructions for /app';
    const envBlock = '<environment_context>\n  <cwd>/app</cwd>\n</environment_context>';
    expect(imported(codex(
      ['user', [{ type: 'input_text', text: agentsBlock }, { type: 'input_text', text: 'Fix the login test.' }]],
      ['assistant', 'Fixed.'],
    ))).toEqual(['Fix the login test.', 'Fixed.']);
    expect(imported(codex(
      ['user', [{ type: 'input_text', text: 'Fix the login test.' }, { type: 'input_text', text: envBlock }]],
      ['assistant', 'Fixed.'],
    ))).toEqual(['Fix the login test.', 'Fixed.']);
    // Purely injected user messages remain excluded.
    expect(imported(codex(
      ['user', [{ type: 'input_text', text: agentsBlock }, { type: 'input_text', text: envBlock }]],
      ['assistant', 'Ignored setup.'],
    ))).toEqual(['Ignored setup.']);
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
