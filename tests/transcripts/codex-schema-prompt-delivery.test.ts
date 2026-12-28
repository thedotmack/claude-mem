import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';

const sessionInitCalls: NormalizedHookInput[] = [];

// Snapshot the real module BEFORE mock.module mutates the live namespace, then
// re-register it in afterAll. bun's mock.module is process-global and
// mock.restore() does NOT undo it, so this partial session-init stub would
// otherwise leak into other test files in the same `bun test` run.
import * as realSessionInit from '../../src/cli/handlers/session-init.js';
const realSessionInitSnapshot = { ...realSessionInit };

const fakeSessionInit = async (input: NormalizedHookInput) => {
  sessionInitCalls.push(input);
  return { continue: true, suppressOutput: true };
};
mock.module('../../src/cli/handlers/session-init.js', () => ({
  sessionInitHandler: { execute: fakeSessionInit },
  recordSessionPrompt: fakeSessionInit,
}));

afterAll(() => {
  mock.module('../../src/cli/handlers/session-init.js', () => realSessionInitSnapshot);
});

import { logger } from '../../src/utils/logger.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import * as ingestion from '../../src/services/worker/http/shared.js';

interface ExampleConfig {
  schemas: Record<string, TranscriptSchema>;
}

const exampleConfig = JSON.parse(
  readFileSync(join(import.meta.dir, '..', '..', 'docs', 'transcript-watch.example.json'), 'utf8'),
) as ExampleConfig;
const codexSchema = exampleConfig.schemas.codex;

const responseItem = (role: string, text: string) =>
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content: [{ text }] } });

// Rule matching and field extraction are covered in match-rule-multi-field.test.ts.
// This asserts the stronger claim #4211 actually makes: that the prompt which
// reaches session-init (and therefore sdk_sessions.user_prompt) is the real user
// prompt. Codex 0.155 injects a role:user preamble ahead of it, and the shipped
// schema has to drop the preamble without dropping the user's own message.
describe('shipped codex schema: prompt delivery to session-init', () => {
  let tmpRoot: string;
  let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    sessionInitCalls.length = 0;
    tmpRoot = mkdtempSync(join(tmpdir(), 'claude-mem-codex-delivery-'));
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  function rollout(sessionId: string, ...conversation: Array<[string, string]>): string[] {
    return [
      JSON.stringify({ type: 'session_meta', payload: { id: sessionId, cwd: tmpRoot } }),
      ...conversation.map(([role, text]) => responseItem(role, text)),
    ];
  }

  async function deliver(lines: string[], sessionId: string): Promise<void> {
    const filePath = join(tmpRoot, `${sessionId}.jsonl`);
    writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');

    const watch: WatchTarget = {
      name: 'codex',
      path: join(tmpRoot, '*.jsonl'),
      schema: 'codex',
    };
    const watcher = new TranscriptWatcher(
      { version: 1, schemas: exampleConfig.schemas, watches: [watch] },
      join(tmpRoot, 'state.json'),
    );

    await (watcher as any).addTailer(filePath, watch, codexSchema);
    await (watcher as any).tailers.get(filePath).readTask;
    watcher.stop();
  }

  const task = (type: string, turn_id?: string) => JSON.stringify({ type: 'event_msg', payload: { type, turn_id } });

  it('identifies a task sent to a spawned thread without treating a named main agent as a child', async () => {
    const child = '019e050e-7ae0-71b2-b19f-6cc428e57612';
    const parent = '019e050e-7ae0-71b2-b19f-6cc428e57613';
    const source = { subagent: { thread_spawn: { parent_thread_id: parent, agent_role: 'explorer' } } };
    for (const [id, origin] of [[child, source], [parent, 'cli']] as const) {
      await deliver([
        JSON.stringify({ type: 'session_meta', payload: { id, cwd: tmpRoot, source: origin, agent_role: 'worker' } }),
        task('task_started', 'turn-a'), responseItem('user', 'check the log'),
      ], id);
    }
    expect(sessionInitCalls.map(call => [call.sessionId, call.agentId, call.agentType])).toEqual([
      [child, child, 'explorer'], [parent, undefined, undefined],
    ]);
  });

  it('keeps repeated prompts in their Codex turns across a watcher restart', async () => {
    const id = '019e050e-7ae0-71b2-b19f-6cc428e57609';
    const ask = responseItem('user', 'continue');
    const prefix = [
      ...rollout(id), task('task_started', 'first'), ask, task('task_complete', 'first'),
      task('task_started', 'second'),
    ];
    const summary = spyOn(ingestion, 'ingestSummarize').mockResolvedValue({ status: 'accepted' });
    try {
      await deliver(prefix, id);
      await deliver([...prefix, ask, ask, responseItem('user', 'check the log')], id);
      expect(sessionInitCalls.map(call => [call.turnId, call.prompt])).toEqual([
        ['first', 'continue'], ['second', 'continue'], ['second', 'continue'], ['second', 'check the log'],
      ]);
    } finally {
      summary.mockRestore();
    }
  });

  it('never lends the previous task ID to a prompt after a Codex terminal event', async () => {
    const id = '019e050e-7ae0-71b2-b19f-6cc428e57610';
    const ask = responseItem('user', 'continue');
    const summary = spyOn(ingestion, 'ingestSummarize').mockResolvedValue({ status: 'accepted' });
    try {
      await deliver([
        ...rollout(id), JSON.stringify({ type: 'turn_context', payload: { turn_id: 'a', cwd: tmpRoot } }),
        ask, task('turn_aborted', 'a'), ask,
        task('task_started', 'b'), ask, task('turn_completed', 'b'), ask,
        task('task_started', 'c'), ask, task('task_complete'), ask,
      ], id);
      expect(sessionInitCalls.map(call => call.turnId)).toEqual(['a', undefined, 'b', undefined, 'c', undefined]);
    } finally {
      summary.mockRestore();
    }
  });

  it('does not let a late Desktop import take over a native task or its workspace', async () => {
    const id = '019e050e-7ae0-71b2-b19f-6cc428e57611';
    const imported = 'external-import-turn-1';
    await deliver([
      ...rollout(id), task('task_started', imported), responseItem('user', 'copied'),
      task('task_started', 'live'),
      JSON.stringify({ type: 'turn_context', payload: { turn_id: imported, cwd: '/old' } }),
      task('task_complete', imported), responseItem('user', 'continue'),
    ], id);
    expect(sessionInitCalls.map(call => [call.cwd, call.turnId, call.prompt])).toEqual([[tmpRoot, 'live', 'continue']]);
  });

  it('delivers the real user prompt and never the injected preamble', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57601';
    await deliver(rollout(
      sessionId,
      ['developer', '<skills_instructions> ...'],
      ['user', '<recommended_plugins>\nHere is a list of plugins that are available but not installed'],
      ['user', 'Repeat this token back exactly once: ZORBAX-QQ-7731'],
      ['assistant', 'ZORBAX-QQ-7731'],
    ), sessionId);

    expect(sessionInitCalls).toHaveLength(1);
    expect(sessionInitCalls[0].prompt).toBe('Repeat this token back exactly once: ZORBAX-QQ-7731');
    expect(sessionInitCalls[0].sessionId).toBe(sessionId);
  });

  it('still delivers a user prompt that merely mentions the marker', async () => {
    // Regression guard: rejecting the preamble by substring would silently drop
    // this prompt, because it contains the marker without being one.
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57602';
    const ask = 'why does <recommended_plugins> show up before my message?';

    await deliver(rollout(
      sessionId,
      ['user', '<recommended_plugins>\nHere is a list of plugins'],
      ['user', ask],
    ), sessionId);

    expect(sessionInitCalls.map(call => call.prompt)).toEqual([ask]);
  });

  it('ignores developer and assistant turns in the same rollout', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57603';
    await deliver(rollout(
      sessionId,
      ['developer', '<skills_instructions> ...'],
      ['developer', '<multi_agent_mode> ...'],
      ['assistant', 'working on it'],
    ), sessionId);

    expect(sessionInitCalls).toHaveLength(0);
  });

  it('retains every text part of the user request', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57604';
    await deliver([
      ...rollout(sessionId),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [
        { type: 'input_text', text: 'Inspect the failed build.' },
        { type: 'input_text', text: 'Keep the public API unchanged.' },
      ] } }),
    ], sessionId);

    expect(sessionInitCalls.map(call => call.prompt)).toEqual(['Inspect the failed build.\nKeep the public API unchanged.']);
  });

  it('retains the request text when an image comes before it', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57605';
    await deliver([
      ...rollout(sessionId),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [
        { type: 'input_image', image_url: 'data:image/png;base64,fixture' },
        { type: 'input_text', text: 'Fix the layout shown in this screenshot.' },
      ] } }),
    ], sessionId);

    expect(sessionInitCalls.map(call => call.prompt)).toEqual(['Fix the layout shown in this screenshot.']);
  });

  it('summarizes the completed Codex reply without carrying progress or aborted answers forward', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57607';
    const summary = spyOn(ingestion, 'ingestSummarize').mockResolvedValue({ status: 'accepted' });
    const progress = JSON.stringify({ type: 'response_item', payload: {
      type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking.' }],
    } });
    const finish = (reply?: string) => JSON.stringify({
      type: 'event_msg', payload: { type: 'task_complete', last_agent_message: reply },
    });
    try {
      await deliver([
        ...rollout(sessionId, ['user', 'First request']),
        finish('Only on the terminal record.'),
        responseItem('user', 'Second request'), progress, finish('Finished.'),
        responseItem('user', 'Tool-only request'), progress, finish(),
        responseItem('user', 'Missing end record'), responseItem('assistant', 'Previous answer.'),
        responseItem('user', 'Resumed request'), finish(),
        responseItem('user', 'Interrupted request'), responseItem('assistant', 'Unfinished.'),
        JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } }),
      ], sessionId);

      expect(summary.mock.calls.map(([input]) => input.lastAssistantMessage)).toEqual([
        'Only on the terminal record.', 'Finished.', '', '', '',
      ]);
    } finally {
      summary.mockRestore();
    }
  });

  it('does not end the current Codex turn for a late completion from another turn', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57608';
    const summary = spyOn(ingestion, 'ingestSummarize').mockResolvedValue({ status: 'accepted' });
    try {
      await deliver([
        ...rollout(sessionId),
        JSON.stringify({ type: 'turn_context', payload: { turn_id: 'current', cwd: tmpRoot } }),
        responseItem('user', 'Current request'),
        responseItem('assistant', 'Current answer.'),
        JSON.stringify({ type: 'event_msg', payload: {
          type: 'task_complete', turn_id: 'previous', last_agent_message: 'Previous answer.',
        } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'current' } }),
      ], sessionId);

      expect(summary.mock.calls.map(([input]) => input.lastAssistantMessage)).toEqual(['Current answer.']);
    } finally {
      summary.mockRestore();
    }
  });

  it('hands the full assistant answer to summary ingestion', async () => {
    const sessionId = '019e050e-7ae0-71b2-b19f-6cc428e57606';
    const summary = spyOn(ingestion, 'ingestSummarize').mockResolvedValue({ status: 'accepted' });
    try {
      await deliver([
        ...rollout(sessionId, ['user', 'Repair the build and document the remaining issue.']),
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [
          { type: 'output_text', text: 'The build is repaired.' },
          { type: 'output_text', text: 'The deployment still requires a credential.' },
        ] } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
      ], sessionId);

      expect(summary).toHaveBeenCalledTimes(1);
      expect(summary.mock.calls[0][0]).toMatchObject({
        contentSessionId: sessionId,
        lastAssistantMessage: 'The build is repaired.\nThe deployment still requires a credential.',
      });
    } finally {
      summary.mockRestore();
    }
  });
});
