import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexAdapter } from '../../../src/cli/adapters/codex.js';
import { summarizeHandler } from '../../../src/cli/handlers/summarize.js';
import { extractTranscriptFileActivity } from '../../../src/shared/deliverables-transcript.js';
import { extractCodexAssistantTurn } from '../../../src/shared/transcript-parser.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

const row = (type: string, payload: object) => JSON.stringify({ type, payload });
const start = (turn_id: string) => row('event_msg', { type: 'task_started', turn_id });
const user = (text: string) => row('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const answer = (text: string, phase?: string) => row('response_item', { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] });
const complete = (turn_id: string, last_agent_message: string) => row('event_msg', { type: 'task_complete', turn_id, last_agent_message });

let capture: ReturnType<typeof useTempHookSpoolDataDir>;
let transcript: string;
beforeEach(() => {
  capture = useTempHookSpoolDataDir();
  transcript = join(capture.dataDir, 'rollout.jsonl');
});
afterEach(() => capture.restore());

async function stop(lines: string[], turn_id?: string, last_assistant_message?: string | null) {
  writeFileSync(transcript, lines.join('\n'));
  const input = codexAdapter.normalizeInput({ session_id: 'native', hook_event_name: 'Stop', cwd: process.cwd(),
    transcript_path: transcript, turn_id, last_assistant_message });
  await summarizeHandler.execute({ ...input, platform: 'codex' });
  return (await spooledEntries('summarize')).map(entry => entry.payload);
}

describe('Codex Stop live fallback', () => {
  const lines = [start('T'), row('turn_context', { turn_id: 'T', model: 'host-A' }), user('probe'), answer('done'), complete('T', 'done')];

  it('reads the current model when Stop includes the answer', async () => {
    expect(await stop(lines, 'T', 'done')).toMatchObject([{ lastAssistantMessage: 'done', observedModel: 'host-A' }]);
  });

  it('reads the current model when Stop omits the answer', async () => {
    expect(await stop(lines, 'T')).toMatchObject([{ lastAssistantMessage: 'done', observedModel: 'host-A' }]);
  });

  it('keeps the reply to a reminder-only prompt', async () => {
    const prompt = '<system-reminder>image attached</system-reminder>';
    expect(await stop([start('live'), user(prompt), answer('A cat.')], 'live'))
      .toMatchObject([{ lastAssistantMessage: 'A cat.' }]);
  });

  it('keeps the inline answer without borrowing a model from a different turn', async () => {
    const actual = await stop(lines, 'other', 'inline');
    expect(actual).toMatchObject([{ lastAssistantMessage: 'inline', observedModel: undefined }]);
  });

  it('uses the current multipart response when the hook omits the answer', async () => {
    const actual = await stop([
      start('old'), user('old'), answer('old'), start('live'), row('turn_context', { turn_id: 'live', model: 'test-model' }),
      user('new'), answer('progress', 'commentary'), row('response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [
        { type: 'output_text', text: 'one' }, { type: 'reasoning', text: 'hidden' }, { type: 'output_text', text: 'two<private>secret</private>' },
      ] }), '{partial',
    ], 'live');
    expect(actual).toMatchObject([{ platformSource: 'codex', lastAssistantMessage: 'one\ntwo', observedModel: 'test-model' }]);
  });

  it('keeps the running turn when a message is sent while Codex works', async () => {
    const lines = [
      start('old'), user('old'), answer('old'), complete('old', 'old'),
      start('live'), row('turn_context', { turn_id: 'live', model: 'test-model' }), user('Build the page'), answer('Working', 'commentary'),
      user('Use blue'), row('event_msg', { type: 'item_completed', turn_id: 'live', item: { type: 'UserMessage' } }),
      answer('Switching to blue', 'commentary'), answer('The page is blue', 'final_answer'), complete('live', 'The page is blue'),
    ];
    expect(await stop(lines, 'live')).toMatchObject([{ lastAssistantMessage: 'The page is blue', observedModel: 'test-model' }]);
    expect(await stop([...lines, start('next'), user('next')], 'live')).toHaveLength(1);
  });

  it('keeps the running turn when its start is outside the tail', () => {
    writeFileSync(transcript, [start('live'), user('Build the page'), 'x'.repeat(2 * 1024 * 1024),
      row('turn_context', { turn_id: 'live', model: 'test-model' }), user('Use blue'), answer('Working', 'commentary'),
      user('Make it bigger'), answer('The page is bigger', 'final_answer'), complete('live', 'The page is bigger')].join('\n'));
    expect(extractCodexAssistantTurn(transcript, 'live')).toEqual({ text: 'The page is bigger', model: 'test-model' });
  });

  it('finds a file made before a follow-up message when the first read starts after it', () => {
    const patched = (id: string, file: string) => [row('response_item', { type: 'custom_tool_call', call_id: id, name: 'apply_patch', input: '' }),
      row('response_item', { type: 'custom_tool_call_output', call_id: id, output: `Success. Updated the following files:\nA ${file}` })];
    const followUp = [row('turn_context', { turn_id: 'live' }), user('Add a chart'), ...patched('2', 'chart.svg')];
    writeFileSync(transcript, [start('live'), user('Build the page'), ...patched('1', 'page.html'), ...followUp].join('\n'));
    const activity = extractTranscriptFileActivity(transcript, { codexTurnId: 'live', maxTailBytes: followUp.join('\n').length + 1 });
    expect(activity.writes.map(write => write.path)).toEqual(['page.html', 'chart.svg']);
  });

  it('uses task_complete for a null hook field', async () => {
    expect(await stop([complete('live', 'finished')], 'live', null)).toMatchObject([{ lastAssistantMessage: 'finished' }]);
  });

  it('prefers an inline answer over any transcript fallback', async () => {
    expect(await stop(lines, 'T', 'inline')).toMatchObject([{ lastAssistantMessage: 'inline', observedModel: 'host-A' }]);
  });

  it('recognizes legacy unphased responses following a user boundary', async () => {
    expect(await stop([user('new'), answer('done')])).toMatchObject([{ lastAssistantMessage: 'done' }]);
  });

  const prior = [start('old'), user('previous'), answer('stale')];
  const unidentified = row('event_msg', { type: 'task_complete', last_agent_message: 'stale' });
  it('accepts a first legacy completion but ignores an anonymous replacement', async () => {
    expect(await stop([user('question'), row('event_msg', { type: 'task_complete', last_agent_message: 'first' }), unidentified]))
      .toMatchObject([{ lastAssistantMessage: 'first' }]);
  });

  it('preserves B when a late completion has no identity', async () => {
    expect(await stop([...prior, complete('old', 'first'), start('live'), user('second'), complete('live', 'current'), unidentified], 'live'))
      .toMatchObject([{ lastAssistantMessage: 'current' }]);
  });

  it.each([5, 2_100_000])('keeps the privacy of a prompt with a %i-byte image and an empty echo', async size => {
    const lines = [start('live'), row('response_item', { type: 'message', role: 'user', content: [
      { type: 'input_text', text: '<private>hidden</private>' }, { type: 'input_image', image_url: 'x'.repeat(size) },
    ] }), row('event_msg', { type: 'user_message', message: '' }), complete('live', '[Report](/tmp/hidden.pdf)')];
    expect(await stop(lines, 'live')).toEqual([]);
    expect(extractTranscriptFileActivity(transcript, { codexTurnId: 'live' }))
      .toMatchObject({ promptSeen: true, privateTurn: true, writes: [] });
  });

  const delayed = [...prior, complete('old', 'first'), start('live'), user('latest'), complete('live', 'second'), complete('old', 'late')];
  it('preserves the latest completed answer after a delayed terminal event', async () => {
    expect(await stop(delayed, 'live')).toMatchObject([{ lastAssistantMessage: 'second' }]);
  });

  it.each([
    { name: 'anonymous prompt and completion', lines: [...prior, complete('old', 'first'), user('fresh'), unidentified] },
    { name: 'anonymous completion after abort', lines: [start('old'), row('event_msg', { type: 'turn_aborted', turn_id: 'old' }), start('live'), unidentified], id: 'live' },
    { name: 'first id after two prompts', lines: [user('one'), answer('first'), user('two'), complete('old', 'late')], id: 'old' },
    { name: 'empty prompt boundary', lines: [...prior, row('event_msg', { type: 'user_message' })] },
    { name: 'superseded completion', lines: delayed, id: 'old' },
    { name: 'anonymous next prompt', lines: [...prior, complete('old', 'first'), user('fresh'), complete('old', 'late')], id: 'old' },
    { name: 'delayed after abort', lines: [start('old'), row('event_msg', { type: 'turn_aborted', turn_id: 'old' }), complete('old', 'late')], id: 'old' },
    { name: 'distinct private event', lines: [start('live'), user('public'), row('event_msg', { type: 'user_message', message: '<private>new</private>' }), answer('hidden')] },
    { name: 'private before identity', lines: [user('<private>new</private>'), row('turn_context', { turn_id: 'live' }), answer('hidden')], id: 'live' },
    { name: 'new task', lines: [...prior, start('live')], id: 'live' },
    { name: 'late completion', lines: [...prior, start('live'), user('waiting'), complete('old', 'stale')] },
    { name: 'id from completed task', lines: [...prior, complete('old', 'done'), user('fresh'), answer('new')], id: 'old' },
    { name: 'mismatched Stop', lines: prior, id: 'live' },
    { name: 'late Stop', lines: [...prior, start('live')], id: 'old' },
    { name: 'user without id', lines: [...prior, user('new')] },
    { name: 'event user', lines: [...prior, row('event_msg', { type: 'user_message', message: 'new' })] },
    { name: 'tool only', lines: [...prior, row('turn_context', { turn_id: 'live' }), answer('progress', 'commentary')] },
    { name: 'private prompt', lines: [start('live'), user('<private>private</private>'), user('<environment_context>'), answer('private')] },
    { name: 'private completion', lines: [user('<private>private</private>'), complete('live', 'private')], id: 'live' },
    { name: 'duplicate event', lines: [start('live'), user('<private>private</private>'), row('event_msg', { type: 'user_message' }), answer('private')] },
    { name: 'aborted', lines: [...prior, row('event_msg', { type: 'turn_aborted' })] },
    { name: 'imported', lines: [...prior, start('external-import-turn-1'), user('copied'), answer('imported')] },
    { name: 'imported completion', lines: [...prior, complete('external-import-turn-1', 'imported')] },
    { name: 'fork', lines: [row('session_meta', { id: 'child', forked_from_id: 'parent' }), ...prior] },
    { name: 'truncated private prompt', lines: [start('live'), user('<private>new</private>'), 'x'.repeat(2 * 1024 * 1024), complete('live', 'hidden')], id: 'live' },
    { name: 'unbounded history', lines: [...prior, 'x'.repeat(2 * 1024 * 1024), answer('orphan')] },
  ])('makes no live handoff for $name', async ({ lines, id }) => {
    expect(await stop(lines, id)).toEqual([]);
  });

  it('finds a paired current turn after an oversized record without scanning the entire rollout', () => {
    writeFileSync(transcript, ['x'.repeat(3 * 1024 * 1024), start('mine'), user('hello'), answer('done')].join('\n'));
    expect(extractCodexAssistantTurn(transcript, 'mine').text).toBe('done');
  });

  const nestedFork = [
    row('session_meta', { id: 'child', forked_from_id: 'parent' }),
    row('session_meta', { id: 'parent', forked_from_id: 'ancestor' }),
  ];
  const childSettings = row('event_msg', { type: 'thread_settings_applied', thread_id: 'child' });
  it('waits for the child settings when the copied parent was itself a fork', async () => {
    const inherited = [
      ...nestedFork, row('event_msg', { type: 'thread_settings_applied', thread_id: 'parent' }),
      start('old'), user('parent task'), answer('[Parent](/tmp/parent.pdf)', 'final_answer'),
    ];
    expect(await stop(inherited)).toEqual([]);
    const current = [
      ...inherited, childSettings,
      start('live'), user('child task'), answer('[Child](/tmp/child.pdf)', 'final_answer'),
    ];
    expect(await stop(current, 'live')).toMatchObject([{ lastAssistantMessage: '[Child](/tmp/child.pdf)' }]);
    const activity = extractTranscriptFileActivity(transcript, { currentTurnOnly: false });
    expect(activity.writes.map(write => write.path)).toEqual(['/tmp/child.pdf']);
  });

  it('resumes at the child settings even when the copied parent has no settings record', async () => {
    expect(await stop([...nestedFork, childSettings, ...lines], 'T')).toMatchObject([{ lastAssistantMessage: 'done' }]);
  });

  it('resumes at a child boundary, ignoring inherited and imported turns', () => {
    writeFileSync(transcript, [row('session_meta', { id: 'child', forked_from_id: 'parent' }), ...prior,
      row('event_msg', { type: 'thread_settings_applied', thread_id: 'child' }), start('external-import-turn-1'), answer('imported'),
      start('mine'), user('hello'), answer('child')].join('\n'));
    expect(extractCodexAssistantTurn(transcript, 'mine').text).toBe('child');
  });
});
