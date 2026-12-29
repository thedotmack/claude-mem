import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTurnTranscript } from '../../src/shared/turn-transcript.js';

let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'turn-transcript-'));
  path = join(directory, 'turn.jsonl');
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const opts = { sessionId: 'one', platformSource: 'claude', lastAssistantMessage: 'Done.', settings: {} } as const;
const claude = (role: string, content: unknown, extra = {}) => ({
  type: role, message: { role, content }, sessionId: 'one', timestamp: '2026-10-06T10:30:00.000Z', ...extra,
});
const call = (id: string, name = 'Bash', input = { command: 'make test' }) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: unknown, is_error = false) =>
  claude('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }]);
const reply = claude('assistant', 'Done.');
const write = (...rows: unknown[]) => writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
// What VS Code puts in front of the typed prompt, as a block of its own.
const openFile = { type: 'text', text: '<ide_opened_file>The user opened the file /app/a.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>' };

describe('Stop transcript source', () => {
  it('reads the full current turn in order, including intermediate text, an error and a large successful retry', () => {
    const large = 'x'.repeat(250_000) + 'tail';
    write(claude('user', 'old'), reply, claude('user', 'Run <private>secret</private>tests'),
      claude('assistant', [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Trying.' }, call('a')]),
      result('a', 'timed out', true), claude('assistant', [call('b')]), result('b', large), reply);
    const turn = readTurnTranscript(path, opts)!;
    expect(turn.partial).toBe(false);
    expect(turn.events.map(e => e.role)).toEqual(['user', 'assistant', 'tool_use', 'tool_result', 'tool_use', 'tool_result', 'assistant']);
    expect(turn.events[0]).toMatchObject({ text: 'Run tests', createdAtEpoch: Date.parse(reply.timestamp) });
    expect(turn.events[1].text).toBe('Trying.');
    expect(turn.events[3]).toMatchObject({ toolName: 'Bash', toolUseId: 'a' });
    expect(JSON.parse(turn.events[3].text)).toEqual({ is_error: true, content: 'timed out' });
    expect(turn.events[5].text).toBe(large);
    expect(JSON.stringify(turn)).not.toContain('secret');
    expect(JSON.stringify(turn)).not.toContain('hidden');
  });

  it('drops excluded calls and their replies, hidden blocks, other agents, media and orphan results', () => {
    write(claude('user', 'Run tests'),
      claude('assistant', [call('a'), call('b', 'Read'), call('c', 'get_transcript_segment'), call('d', 'Mcp'),
        call('e', 'save_meta_observation'), call('f', 'mcp__claude-mem__save_memory')]),
      result('a', 'secret command'), result('b', 'secret file'), result('c', 'secret transcript'),
      result('d', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'secret media' } }]),
      result('e', 'secret note'), result('f', 'secret memory'),
      result('orphan', 'secret reply'),
      claude('assistant', 'secret agent', { isSidechain: true }),
      claude('assistant', 'secret analysis', { channel: 'analysis' }),
      claude('user', 'secret automatic message', { isMeta: true }), reply);
    const turn = readTurnTranscript(path, { ...opts, settings: { CLAUDE_MEM_SKIP_TOOLS: 'Read', CLAUDE_MEM_SKIP_BASH_PATTERNS: '^make' } })!;
    expect(turn.events.map(e => e.toolUseId)).toEqual([undefined, 'd', 'd', undefined]);
    expect(turn.partial).toBe(true);
    expect(JSON.stringify(turn)).not.toContain('secret');
  });

  it('drops what a credential reader printed and keeps the output of the call after it', () => {
    write(claude('user', 'Check the login'),
      claude('assistant', [call('a', 'Bash', { command: 'op read op://vault/item/field' }), call('b')]),
      result('a', 'k3Jx9QpLm2VbN7tRzW4yHc8D'), result('b', 'tests pass'), reply);
    const turn = readTurnTranscript(path, opts)!;
    expect(turn.events.map(e => e.text)).toEqual(['Check the login', '{"command":"op read op://vault/item/field"}',
      '{"command":"make test"}', "<redacted type='credential_reader_output'/>", 'tests pass', 'Done.']);
    expect(turn.partial).toBe(false);
  });

  it('keeps meta tool acknowledgements, excluding notices, and strips tags across adjacent text blocks', () => {
    write(claude('user', 'Run'), claude('assistant', [call('a')]),
      claude('user', [{ type: 'tool_result', tool_use_id: 'a', content: 'success' },
        { type: 'text', text: 'secret notification' }], { isMeta: true }),
      claude('assistant', [{ type: 'text', text: 'Do<private>secret' }, { type: 'text', text: 'hidden</private>ne.' }]));
    const turn = readTurnTranscript(path, opts)!;
    expect(turn.partial).toBe(false);
    expect(turn.events.map(e => e.text)).toEqual(['Run', '{"command":"make test"}', 'success', 'Done.']);
  });

  it('reads the prompt as typed, without the file open in VS Code', () => {
    write(claude('user', [openFile, { type: 'text', text: 'Run tests' }]), reply);
    expect(readTurnTranscript(path, opts)?.events.map(e => e.text)).toEqual(['Run tests', 'Done.']);
  });

  it('does not cross private turns, image-only prompts or session and reply mismatches', () => {
    for (const prompt of ['<private>secret</private>', [openFile, { type: 'text', text: '<private>secret</private>' }], [{ type: 'image' }]]) {
      write(claude('user', 'public'), reply, claude('user', prompt), reply);
      expect(readTurnTranscript(path, opts)).toBeUndefined();
    }
    write(claude('user', 'public'), reply);
    expect(readTurnTranscript(path, { ...opts, sessionId: 'other' })).toBeUndefined();
    expect(readTurnTranscript(path, { ...opts, lastAssistantMessage: 'different' })).toBeUndefined();
  });

  it('reads the named Codex rollout turn, omits reasoning and developer messages, and does not duplicate the answer', () => {
    const event = (type: string, payload: object) => ({ type: 'event_msg', payload: { type, ...payload } });
    const item = (type: string, payload: object) => ({ type: 'response_item', payload: { type, ...payload } });
    const rows = [
      { type: 'session_meta', payload: { id: 'one' } },
      event('task_started', { turn_id: 'previous' }), event('user_message', { message: 'stale' }),
      event('task_started', { turn_id: 'now' }),
      item('message', { role: 'developer', content: [{ type: 'input_text', text: 'hidden' }] }),
      item('message', { role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md hidden' }, { type: 'input_text', text: 'Test' }] }),
      event('user_message', { message: 'Test' }),
      item('reasoning', { text: 'hidden' }),
      item('message', { role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Working' }] }),
      item('function_call', { name: 'functions.exec_command', arguments: '{"cmd":"make test"}', call_id: 'a' }),
      item('function_call_output', { call_id: 'a', output: 'passed<private>hidden</private>' }),
      item('message', { role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Done.' }] }),
      event('task_complete', { turn_id: 'now', last_agent_message: 'Done.' }),
    ];
    write(...rows);
    const options = { ...opts, platformSource: 'codex' as const, turnId: 'now' };
    const turn = readTurnTranscript(path, options)!;
    expect(turn.events.map(e => e.text)).toEqual(['Test', 'Working', '{"cmd":"make test"}', 'passed', 'Done.']);
    expect(readTurnTranscript(path, { ...options, turnId: 'previous' })).toBeUndefined();
    expect(readTurnTranscript(path, { ...options, sessionId: 'other' })).toBeUndefined();
    expect(readTurnTranscript(path, { ...options, lastAssistantMessage: 'stale' })).toBeUndefined();
    const excluded = readTurnTranscript(path, { ...options, settings: { CLAUDE_MEM_SKIP_BASH_PATTERNS: '^make' } });
    expect(excluded?.events.map(e => e.text)).toEqual(['Test', 'Working', 'Done.']);
    write(...rows.slice(0, -2));
    const incomplete = readTurnTranscript(path, options);
    expect(incomplete?.partial).toBe(true);
    expect(incomplete?.events.at(-1)).toMatchObject({ role: 'assistant', text: 'Done.' });
    expect(readTurnTranscript(path, { ...options, turnId: 'other' })).toBeUndefined();
    write(...rows, event('turn_aborted', { turn_id: 'now' }));
    expect(readTurnTranscript(path, options)).toBeUndefined();
    write(...rows, event('task_started', { turn_id: 'next' }),
      event('user_message', { message: '<private>private prompt</private>' }),
      event('task_complete', { turn_id: 'next', last_agent_message: 'Done.' }));
    expect(readTurnTranscript(path, { ...options, turnId: 'next' })).toBeUndefined();
  });

  it('reads a Codex turn from the last message sent while it was running', () => {
    const event = (type: string, payload: object) => ({ type: 'event_msg', payload: { type, ...payload } });
    const message = (role: string, text: string, phase?: string) => ({ type: 'response_item', payload: {
      type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
    } });
    write({ type: 'session_meta', payload: { id: 'one' } }, event('task_started', { turn_id: 'now' }),
      message('user', 'Build the page'), message('assistant', 'Building', 'commentary'),
      message('user', 'Use blue'), message('assistant', 'Switching', 'commentary'), message('assistant', 'Done.', 'final_answer'),
      event('task_complete', { turn_id: 'now', last_agent_message: 'Done.' }));
    const turn = readTurnTranscript(path, { ...opts, platformSource: 'codex', turnId: 'now' });
    // The prompt hook runs for each message, so the worker pairs the turn with the last one.
    expect(turn?.events.map(e => [e.role, e.text])).toEqual([['user', 'Use blue'], ['assistant', 'Switching'], ['assistant', 'Done.']]);
    expect(turn?.partial).toBe(false);
  });

  it('archives only child turns in single, nested and oversized Codex forks without accepting foreign sessions', () => {
    const meta = (id: string, forked_from_id?: string) => ({ type: 'session_meta', payload: forked_from_id ? { id, forked_from_id } : { id } });
    const event = (type: string, payload: object) => ({ type: 'event_msg', payload: { type, ...payload } });
    const item = (type: string, payload: object) => ({ type: 'response_item', payload: { type, ...payload } });
    const msg = (role: string, text: string, phase?: string) =>
      item('message', { role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
    const settings = (thread_id: string) => event('thread_settings_applied', { thread_id });
    const parentTurn = [
      event('task_started', { turn_id: 'old' }), msg('user', 'Parent'), msg('assistant', 'Done.', 'final_answer'),
      event('task_complete', { turn_id: 'old', last_agent_message: 'Done.' }),
    ];
    const childTurn = [
      event('task_started', { turn_id: 'now' }), msg('user', 'Child'), msg('assistant', 'Checking', 'commentary'),
      item('function_call', { name: 'functions.exec_command', arguments: '{"cmd":"pwd"}', call_id: 'c1' }),
      item('function_call_output', { call_id: 'c1', output: '/repo' }),
      msg('assistant', 'Done.', 'final_answer'), event('task_complete', { turn_id: 'now', last_agent_message: 'Done.' }),
    ];
    const codex = { ...opts, platformSource: 'codex' as const, turnId: 'now' };
    const expected = [['user', 'Child'], ['assistant', 'Checking'], ['tool_use', '{"cmd":"pwd"}'], ['tool_result', '/repo'], ['assistant', 'Done.']];

    write(meta('one', 'parent'), meta('parent'), ...parentTurn, settings('one'), ...childTurn);
    const forked = readTurnTranscript(path, codex)!;
    expect(forked.partial).toBe(false);
    expect(forked.events.map(e => [e.role, e.text])).toEqual(expected);

    write(meta('one', 'parent'), meta('parent', 'ancestor'), meta('ancestor'),
      settings('parent'), meta('parent'), ...parentTurn, settings('one'), ...childTurn);
    const nested = readTurnTranscript(path, codex)!;
    expect(nested.partial).toBe(false);
    expect(nested.events.map(e => [e.role, e.text])).toEqual(expected);

    // Ensure the initial 128 KiB tail drops line 1 (child) and begins at line 2 (parent).
    const oversizedRows = (head: object) => {
      const rest = [meta('parent'), msg('assistant', '', 'commentary'), ...parentTurn, settings('one'), ...childTurn];
      const baseBytes = rest.reduce((sum, r) => sum + Buffer.byteLength(JSON.stringify(r)) + 1, 0);
      rest[1] = msg('assistant', 'x'.repeat(128 * 1024 - baseBytes - 16), 'commentary');
      return [head, ...rest];
    };
    write(...oversizedRows(meta('one', 'parent')));
    const widened = readTurnTranscript(path, codex)!;
    expect(widened.partial).toBe(false);
    expect(widened.events.map(e => [e.role, e.text])).toEqual(expected);

    // Unstarted fork: no child settings boundary yet, so parent turns cannot leak.
    write(meta('one', 'parent'), meta('parent'), ...parentTurn);
    expect(readTurnTranscript(path, { ...codex, turnId: 'old' })).toBeUndefined();
    expect(readTurnTranscript(path, { ...codex, turnId: undefined })).toBeUndefined();

    // Foreign-session guards and malformed-prefix rejection.
    write(...oversizedRows(meta('other', 'parent')));
    expect(readTurnTranscript(path, codex)).toBeUndefined();
    write(meta('one', 'parent'), meta('parent'), ...parentTurn, settings('one'), meta('other'), ...childTurn);
    expect(readTurnTranscript(path, codex)).toBeUndefined();
    writeFileSync(path, [JSON.stringify(meta('one', 'parent')), '{bad', JSON.stringify(settings('one')), ...childTurn.map(r => JSON.stringify(r))].join('\n') + '\n');
    expect(() => readTurnTranscript(path, codex)).toThrow();
  });
});
