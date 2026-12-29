import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTitansTurns } from '../../../src/services/history-import/titans-native.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';

let store: SessionStore;
let home: string;
let cwd: string;
let claude: string;
let codex: string;
const at = Date.parse('2020-01-02T12:00:00Z');
const timestamp = new Date(at).toISOString();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'titans-history-'));
  cwd = join(home, 'app');
  claude = join(home, '.claude', 'projects', 'app');
  codex = join(home, '.codex', 'archived_sessions');
  for (const dir of [cwd, claude, codex]) mkdirSync(dir, { recursive: true });
  store = new SessionStore(':memory:');
});
afterEach(() => {
  store.close();
  rmSync(home, { recursive: true, force: true });
});

function prepare(platform: string, text = 'ask') {
  const id = store.createSDKSession('session', 'app', text, undefined, platform);
  store.setSessionCwd(id, cwd);
  const promptId = store.saveUserPrompt('session', 1, text, id, undefined, undefined, at + 1200);
  return { id, promptId };
}
function message(type: string, content: unknown, fields = {}) {
  return { type, sessionId: 'session', message: { role: type, content }, cwd, timestamp, ...fields };
}
function write(path: string, rows: unknown[]) {
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n'));
}
async function scan(excluded = '') {
  const turns = [];
  for await (const turn of nativeTitansTurns(store, excluded, home)) turns.push(turn);
  return turns;
}

test('Claude Code matches older hook prompts, keeps only visible replies and stops at private boundaries', async () => {
  const { promptId } = prepare('claude');
  const file = join(claude, 'session.jsonl');
  write(file, [
    message('user', 'ask<private>secret</private>', { origin: { kind: 'human' } }),
    message('assistant', [{ type: 'thinking', text: 'hidden' }, { type: 'text', text: 'checking' }]),
    message('user', [{ type: 'tool_result', content: 'raw' }]),
    message('assistant', 'hidden', { channel: 'analysis' }),
    message('assistant', 'hidden', { agentId: 'child' }),
    message('assistant', 'done<private>secret</private>'),
    message('user', '<private>hidden</private>'), message('assistant', 'private answer'),
  ]);
  const turns = await scan();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ promptId, userText: 'ask', assistantText: 'checking\ndone' });
  expect(turns[0].valid()).toBe(true);
  appendFileSync(file, '\n');
  expect(turns[0].valid()).toBe(false);
  expect(await scan(cwd)).toHaveLength(0);
  expect(await scan('app')).toHaveLength(0);
});

test('a VS Code prompt is matched whether or not the editor context was recorded with it, except when it is private', async () => {
  const { promptId } = prepare('claude');
  const openFile = '<ide_opened_file>The user opened the file /app/a.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>';
  const selection = `<ide_selection>The user selected the lines 1 to 900 from /app/a.ts:\n${'x = 1;\n'.repeat(900)}</ide_selection>`;
  const recordAndScan = (recorded: string, context: string, typed: string) => {
    store.db.run('UPDATE user_prompts SET prompt_text=?', [recorded]);
    write(join(claude, 'session.jsonl'), [
      message('user', [{ type: 'text', text: context }, { type: 'text', text: typed }]), message('assistant', 'answer'),
    ]);
    return scan();
  };
  for (const [recorded, context] of [['ask', openFile], [openFile + '\nask', openFile], ['ask', selection]]) {
    expect(await recordAndScan(recorded, context, 'ask')).toMatchObject([{ promptId, userText: 'ask', assistantText: 'answer' }]);
  }
  expect(await recordAndScan(openFile, openFile, '<private>secret</private>')).toHaveLength(0);
});

test('neither duplicate direction is accepted and machine or damaged input cannot lend an answer', async () => {
  const { id } = prepare('claude');
  const file = join(claude, 'session.jsonl');
  const prompt = message('user', 'ask');
  const reply = message('assistant', 'answer');
  write(file, [prompt, reply, prompt]);
  expect(await scan()).toHaveLength(0);
  write(file, [message('user', 'ask', { origin: { kind: 'agent' } }), reply]);
  expect(await scan()).toHaveLength(0);
  write(file, [prompt, message('user', 'stop', { isMeta: true }), reply]);
  expect(await scan()).toHaveLength(0);
  write(file, [prompt, reply]);
  appendFileSync(file, '\n{"type":');
  expect(await scan()).toHaveLength(0);
  write(file, [prompt, reply]);
  store.saveUserPrompt('session', 2, 'ask', id, undefined, undefined, at + 1100);
  expect(await scan()).toHaveLength(0);
});

test('local source and reply eligibility are rechecked, including deletion, synced prompts and surviving segments', async () => {
  const { id } = prepare('claude');
  write(join(claude, 'session.jsonl'), [message('user', 'ask'), message('assistant', 'reply')]);
  const [turn] = await scan();
  store.db.run("UPDATE user_prompts SET origin_device_id='peer',origin_local_id='1'");
  expect(turn.valid()).toBe(false);
  expect(await scan()).toHaveLength(0);
  store.db.run('UPDATE user_prompts SET origin_device_id=NULL,origin_local_id=NULL');
  saveTranscriptText(store.db, { sessionDbId: id, promptNumber: 1, role: 'assistant', text: 'recorded' });
  expect(await scan()).toHaveLength(0);
  store.db.run('DELETE FROM transcript_segments');
  saveTranscriptText(store.db, { sessionDbId: id, promptNumber: 1, role: 'user', text: 'ask' });
  expect(await scan()).toHaveLength(0);
  store.db.run('DELETE FROM transcript_segments');
  expect(turn.valid()).toBe(true);
  store.markSessionDeleted('claude', 'session');
  expect(turn.valid()).toBe(false);
  expect(await scan()).toHaveLength(0);
});

test('symlinked transcript directories do not supply evidence', async () => {
  prepare('claude');
  write(join(cwd, 'session.jsonl'), [message('user', 'ask'), message('assistant', 'answer')]);
  symlinkSync(cwd, join(claude, '..', 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(await scan()).toHaveLength(0);
});

test('Codex respects fork boundaries, terminal echoes, analysis channels and duplicate files', async () => {
  const { promptId } = prepare('codex');
  const prompt = { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ask' }] } };
  const answer = (text: string, channel = 'final') => ({ type: 'response_item', timestamp, payload: {
    type: 'message', role: 'assistant', channel, content: [{ type: 'output_text', text }],
  } });
  const rows = [
    { type: 'session_meta', payload: { source: 'cli', id: 'session', cwd, forked_from_id: 'parent' } },
    prompt, answer('parent answer'),
    { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_id: 'session' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
    prompt, answer('hidden', 'analysis'), answer('answer'),
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn', last_agent_message: 'answer' } },
  ];
  write(join(codex, 'rollout.jsonl'), rows);
  const turns = await scan();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ promptId, userText: 'ask', assistantText: 'answer' });
  write(join(codex, 'copy.jsonl'), rows);
  expect(await scan()).toHaveLength(0);
});

test('only a verified full prompt can recover words past the stored preview', async () => {
  const text = 'x'.repeat(4100);
  const id = store.createSDKSession('session', 'app', text, undefined, 'claude');
  store.setSessionCwd(id, cwd);
  const row = store.saveNativeUserPrompt('session', id, 'transcript:u1', text, text, { createdAtEpoch: at });
  const file = join(claude, 'session.jsonl');
  const reply = message('assistant', 'answer');
  write(file, [message('user', text, { uuid: 'u1' }), reply]);
  expect((await scan())[0]).toMatchObject({ userText: text, promptId: row.id });
  write(file, [message('user', text + 'different', { uuid: 'u1' }), reply]);
  expect(await scan()).toHaveLength(0);
  write(file, [message('user', text, { uuid: 'u2' }), reply]);
  expect(await scan()).toHaveLength(0);
  store.db.run('UPDATE user_prompts SET native_prompt_hash=NULL,native_prompt_id=NULL');
  expect(await scan()).toHaveLength(0);
});

test('an old repeated prompt cannot cross a different checkout, a private anchor or a stale hook time', async () => {
  const { id } = prepare('claude');
  const file = join(claude, 'session.jsonl');
  const reply = message('assistant', 'answer');
  write(file, [message('user', 'ask', { cwd: join(home, 'other', 'app') }), reply]);
  expect(await scan()).toHaveLength(0);
  write(file, [message('user', 'ask', { timestamp: new Date(at - 3600000).toISOString() }), reply]);
  expect(await scan()).toHaveLength(0);
  write(file, [message('user', 'ask'), reply]);
  store.db.run('INSERT INTO private_prompt_turns VALUES (?, 1, ?)', [id, at]);
  expect(await scan()).toHaveLength(0);
});

test('repeated and growing Claude snapshots of one API reply are read once', async () => {
  prepare('claude');
  const reply = (id: string, text: string) => ({
    type: 'assistant', sessionId: 'session', cwd, timestamp, message: { id, role: 'assistant', content: [{ type: 'text', text }] },
  });
  write(join(claude, 'session.jsonl'), [
    message('user', 'ask'),
    reply('a', 'Checking.'), reply('a', 'Checking.'), reply('a', 'Checking. Found it.'), reply('a', 'Checking.'),
    reply('b', 'Checking.'),
  ]);
  expect((await scan()).map(turn => turn.assistantText)).toEqual(['Checking.\nFound it.\nChecking.']);
});

test('Codex turns that were aborted or stopped before a final answer are not exchanges', async () => {
  prepare('codex');
  const event = (type: string, fields = {}) => ({ type: 'event_msg', timestamp, payload: { type, turn_id: 'turn', ...fields } });
  const prompt = { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ask' }] } };
  const says = (text: string, phase?: string) => ({ type: 'response_item', timestamp, payload: {
    type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }],
  } });
  const file = join(codex, 'rollout.jsonl');
  const start = [{ type: 'session_meta', payload: { source: 'cli', id: 'session', cwd } }, event('task_started'), prompt];
  const texts = async (...rows: unknown[]) => {
    write(file, [...start, ...rows]);
    return (await scan()).map(turn => turn.assistantText);
  };
  expect(await texts(says('looking', 'commentary'), event('turn_aborted'))).toEqual([]);
  // Older rollouts have no phase, so a half-finished reply looks like a final one until the abort.
  expect(await texts(says('looking'), event('turn_aborted'))).toEqual([]);
  expect(await texts(says('looking', 'commentary'))).toEqual([]);
  expect(await texts(says('looking', 'commentary'), says('done', 'final_answer'))).toEqual(['looking\ndone']);
  expect(await texts(says('looking', 'commentary'), event('task_complete'))).toEqual(['looking']);
});

test('a Claude reply the user interrupted is not a finished exchange', async () => {
  prepare('claude');
  const file = join(claude, 'session.jsonl');
  for (const marker of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
    write(file, [message('user', 'ask'), message('assistant', 'half an ans'), message('user', [{ type: 'text', text: marker }])]);
    expect(await scan()).toHaveLength(0);
  }
  write(file, [message('user', 'ask'), message('assistant', 'answer'), message('user', 'next')]);
  expect(await scan()).toHaveLength(1);
});

test('Codex skips copied parent session_meta in single and nested forks without leaking or loosening guards', async () => {
  const { promptId } = prepare('codex');
  const file = join(codex, 'rollout.jsonl');
  const parentCwd = join(home, 'parent-app');
  const meta = (id: string, dir: string, forked_from_id?: string) => ({
    type: 'session_meta',
    payload: { source: 'cli', id, cwd: dir, ...(forked_from_id ? { forked_from_id } : {}) },
  });
  const event = (type: string, fields = {}) => ({ type: 'event_msg', timestamp, payload: { type, ...fields } });
  const prompt = { type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ask' }] } };
  const answer = (text: string) => ({
    type: 'response_item', timestamp,
    payload: { type: 'message', role: 'assistant', channel: 'final', content: [{ type: 'output_text', text }] },
  });
  const parentTurn = (dir: string, turnId: string, reply: string) => [
    { type: 'turn_context', timestamp, payload: { cwd: dir, turn_id: turnId } },
    event('task_started', { turn_id: turnId }), prompt, answer(reply),
    event('task_complete', { turn_id: turnId, last_agent_message: reply }),
  ];
  const childTurn = (reply: string, midSettings = false) => [
    event('task_started', { turn_id: 'now' }), prompt,
    ...(midSettings ? [event('thread_settings_applied', { thread_id: 'session' })] : []),
    answer(reply), event('task_complete', { turn_id: 'now', last_agent_message: reply }),
  ];

  // Single fork: line-2 copied parent session_meta and parent cwd must not reject or overwrite child cwd.
  write(file, [
    meta('session', cwd, 'parent'), meta('parent', parentCwd), ...parentTurn(parentCwd, 'old', 'parent answer'),
    event('thread_settings_applied', { thread_id: 'session' }), ...childTurn('child answer'),
  ]);
  expect(await scan()).toMatchObject([{ promptId, userText: 'ask', assistantText: 'child answer' }]);

  // Nested 2-level fork: parent's thread_settings_applied and resumed header cannot clear child's boundary;
  // a later mid-session child thread_settings_applied stays a no-op.
  write(file, [
    meta('session', cwd, 'parent'), meta('parent', parentCwd, 'ancestor'), meta('ancestor', cwd),
    ...parentTurn(cwd, 'anc', 'ancestor answer'),
    event('thread_settings_applied', { thread_id: 'parent' }), meta('parent', parentCwd),
    ...parentTurn(parentCwd, 'old', 'parent answer'),
    event('thread_settings_applied', { thread_id: 'session' }), ...childTurn('nested answer', true),
  ]);
  expect(await scan()).toMatchObject([{ promptId, userText: 'ask', assistantText: 'nested answer' }]);

  // Unstarted fork (no child settings boundary) must not leak parent turns even in the same cwd.
  write(file, [
    meta('session', cwd, 'parent'), meta('parent', cwd),
    event('thread_settings_applied', { thread_id: 'parent' }), ...parentTurn(cwd, 'old', 'parent answer'),
  ]);
  expect(await scan()).toHaveLength(0);

  // Wrong-session line 1, post-boundary session_meta, non-fork 2nd session_meta, and malformed copied prefix all reject.
  write(file, [meta('other', cwd, 'parent'), meta('parent', parentCwd), event('thread_settings_applied', { thread_id: 'other' }), ...childTurn('x')]);
  expect(await scan()).toHaveLength(0);
  write(file, [meta('session', cwd, 'parent'), meta('parent', parentCwd), ...parentTurn(parentCwd, 'old', 'p'), event('thread_settings_applied', { thread_id: 'session' }), meta('other', cwd), ...childTurn('x')]);
  expect(await scan()).toHaveLength(0);
  write(file, [meta('session', cwd), meta('session', cwd), ...childTurn('x')]);
  expect(await scan()).toHaveLength(0);
  write(file, [meta('session', cwd), meta('parent', cwd), ...childTurn('x')]);
  expect(await scan()).toHaveLength(0);
  writeFileSync(file, [
    JSON.stringify(meta('session', cwd, 'parent')), '{bad',
    JSON.stringify(event('thread_settings_applied', { thread_id: 'session' })), ...childTurn('x').map(r => JSON.stringify(r)),
  ].join('\n'));
  expect(await scan()).toHaveLength(0);
});
