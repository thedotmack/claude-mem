import { describe, expect, it } from 'bun:test';
import { foldConversation, textsLost, toolUseIdsOf, type ObservationRow } from '../../src/mods/endless-mode/fold.js';
import type { SessionMessage } from '../../src/mods/endless-mode/mod-api.js';

let handles = 0;
const handle = () => `h${(handles += 1)}`;
const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [], handle: handle() });
const claude = (text: string, ...calls: string[]): SessionMessage => ({
  role: 'assistant', text, toolUses: calls.map(id => ({ tool_use_id: id, tool: 'Bash', input: { command: id } })), handle: handle(),
});
const results = (ids: string[], text = ''): SessionMessage => ({
  role: 'user', text, toolUses: [], toolResults: ids.map(id => ({ tool_use_id: id, text: `output of ${id}`, isError: false })), handle: handle(),
});
const rows = (entries: Record<string, Array<[number, string]>>) =>
  new Map<string, ObservationRow[]>(Object.entries(entries).map(([id, list]) => [id, list.map(([observationId, row]) => ({ observationId, row }))]));
const timeline = (...lines: string[]) => `<claude-mem-timeline>\n${lines.join('\n')}\n</claude-mem-timeline>`;
const words = (messages: readonly SessionMessage[]) => messages.map(message => [message.role, message.text]);

describe('Endless Mode fold', () => {
  it('puts the timeline rows where the tool work was and keeps every word around it', () => {
    const messages = [user('fix it'), claude('Looking.', 'a'), results(['a']), claude('', 'b'), results(['b']), claude('Fixed.')];
    const fold = foldConversation(messages, rows({ a: [[1, '#1 read']], b: [[2, '#2 fixed']] }))!;
    expect(words(fold.messages)).toEqual([
      ['user', 'fix it'], ['assistant', 'Looking.'], ['assistant', timeline('#1 read', '#2 fixed')], ['assistant', 'Fixed.'],
    ]);
    expect(toolUseIdsOf(fold.messages)).toEqual([]);
    expect(fold).toMatchObject({ foldedCalls: 2, rows: 2, isComplete: true });
  });

  it('leaves everything in front of the first folded call exactly as Claude Code has it', () => {
    const before = [user('hello'), claude('hi'), user('go')];
    const fold = foldConversation([...before, claude('', 'a'), results(['a']), claude('Done.')], rows({ a: [[1, '#1']] }))!;
    expect(fold.messages.slice(0, 3)).toEqual(before);
    // Claude's later words are built again: a thinking block in them is signed over the bytes that changed.
    expect(fold.messages.at(-1)).toEqual({ role: 'assistant', text: 'Done.', toolUses: [] });
  });

  it('folds calls the observer skipped once a later call has an observation, and waits for calls after it', () => {
    const messages = [user('go'), claude('', 'skipped'), results(['skipped']), claude('', 'seen'), results(['seen']), claude('', 'late'), results(['late']), claude('Done.')];
    const fold = foldConversation(messages, rows({ seen: [[7, '#7']] }))!;
    expect(toolUseIdsOf(fold.messages)).toEqual(['late']);
    expect(words(fold.messages)).toEqual([['user', 'go'], ['assistant', timeline('#7')], ['assistant', ''], ['user', ''], ['assistant', 'Done.']]);
    expect(fold.messages[3]).toBe(messages[6]);
    expect(fold).toMatchObject({ foldedCalls: 2, rows: 1, isComplete: false });
  });

  it('shows an observation of a whole batch once', () => {
    const messages = [user('go'), claude('', 'a', 'b'), results(['a', 'b']), claude('Done.')];
    const fold = foldConversation(messages, rows({ a: [[1, '#1'], [2, '#2']], b: [[1, '#1'], [2, '#2']] }))!;
    expect(fold.messages[1].text).toBe(timeline('#1', '#2'));
    expect(fold.rows).toBe(2);
  });

  it('splits parallel calls when only the first is covered, results with them', () => {
    const messages = [user('go'), claude('Both.', 'a', 'b'), results(['a', 'b']), claude('Done.')];
    const fold = foldConversation(messages, rows({ a: [[1, '#1']] }))!;
    expect(toolUseIdsOf(fold.messages)).toEqual(['b']);
    const callIndex = fold.messages.findIndex(message => message.toolUses.length > 0);
    // The API wants a call's result in the very next message.
    expect(fold.messages[callIndex + 1].toolResults?.map(result => result.tool_use_id)).toEqual(['b']);
  });

  it('keeps what the person typed beside a tool result', () => {
    const messages = [user('go'), claude('', 'a'), results(['a'], 'also rename it'), claude('Done.')];
    const fold = foldConversation(messages, rows({ a: [[1, '#1']] }))!;
    expect(words(fold.messages)).toEqual([['user', 'go'], ['assistant', timeline('#1')], ['user', 'also rename it'], ['assistant', 'Done.']]);
  });

  it('leaves an earlier fold alone when the next turn folds', () => {
    const first = foldConversation([user('one'), claude('', 'a'), results(['a']), claude('Done one.')], rows({ a: [[1, '#1']] }))!;
    const second = foldConversation([...first.messages, user('two'), claude('', 'b'), results(['b']), claude('Done two.')], rows({ b: [[2, '#2']] }))!;
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(words(second.messages).slice(-3)).toEqual([['user', 'two'], ['assistant', timeline('#2')], ['assistant', 'Done two.']]);
  });

  it('folds nothing without an observation', () => {
    expect(foldConversation([user('go'), claude('', 'a'), results(['a'])], new Map())).toBeNull();
    expect(foldConversation([user('hi'), claude('hello')], new Map())).toBeNull();
  });
});

describe('text a fold may not lose', () => {
  const text = (value: string) => ({ role: 'user', content: [{ type: 'text', text: value }] });
  const context = '<system-reminder>\nSessionStart hook additional context: the timeline\n</system-reminder>';
  const typed = '<system-reminder>\nThe user sent a new message while you were working:\nuse tabs\n</system-reminder>';

  it('finds hook context and words typed mid-turn that are gone after it', () => {
    expect(textsLost([text(context), text('go'), text(typed)], [text('go')])).toEqual([context, typed]);
    expect(textsLost([text(context), text('go')], [{ role: 'user', content: `${context}\ngo` }])).toEqual([]);
    expect(textsLost([text(context), text(context)], [text(context)])).toEqual([context]);
  });

  it('lets everything else go: tool results and other notes are not its business', () => {
    expect(textsLost([{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: context }] }, text('a note')], [])).toEqual([]);
  });
});
