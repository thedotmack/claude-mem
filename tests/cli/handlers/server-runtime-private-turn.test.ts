import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';

// bun's mock.module is process-global: keep the real exports to restore them.
const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };
const sent: string[] = [];
mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  ...realRuntimeSelectorSnapshot,
  resolveRuntimeContext: () => ({
    runtime: 'server',
    projectId: 'proj-1',
    serverBaseUrl: 'http://server.test',
    client: {
      startSession: async () => ({ session: { id: 'srv-1' } }),
      recordEvent: async (event: { payload: unknown }) => { sent.push(JSON.stringify(event.payload)); },
      endSession: async () => {},
    },
  }),
}));
afterAll(() => { mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot); });

import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { summarizeHandler } from '../../../src/cli/handlers/summarize.js';
import { logger } from '../../../src/utils/logger.js';
import { useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

const PRIVATE_PROMPT = '<private>What does the contract say?</private>';
const user = (promptId: string, content: unknown, extra = {}) => ({ type: 'user', promptId, message: { role: 'user', content }, ...extra });
/** What a prompt leaves behind: a tool call with its result, and an answer. */
const work = (promptId: string) => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `call-${promptId}`, name: 'Bash', input: {} }] } },
  user(promptId, [{ type: 'tool_result', tool_use_id: `call-${promptId}`, content: 'ok' }]),
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
];
const notice = (promptId: string) => user(promptId, '<task-notification><task-id>b1</task-id></task-notification>', { origin: { kind: 'task-notification' } });

describe('a wholly private turn in server runtime', () => {
  let directory: string;
  let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];
  let platform: string;
  const transcript = (...rows: object[]) => writeFileSync(join(directory, 't.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  /** The hooks of one prompt, as the host reports them: a tool use, then the reply. */
  const hooks = async (turnId: string, words: string, extra = {}) => {
    const input = { sessionId: 's1', cwd: directory, platform, transcriptPath: join(directory, 't.jsonl'), turnId, ...extra };
    await observationHandler.execute({ ...input, toolName: 'Bash', toolInput: { command: 'cat note.txt' }, toolResponse: words });
    await summarizeHandler.execute({ ...input, lastAssistantMessage: words });
  };

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'private-turn-'));
    tempSpool = useTempHookSpoolDataDir();
    sent.length = 0;
    platform = 'claude-code';
    loggerSpies = (['debug', 'info', 'warn', 'error', 'dataIn'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
  });
  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    tempSpool.restore();
    rmSync(directory, { recursive: true, force: true });
  });

  it('sends neither its tool output nor its reply', async () => {
    transcript(user('p1', 'Fix the login page'), ...work('p1'), user('p2', PRIVATE_PROMPT), ...work('p2'));
    await hooks('p2', 'private words');
    expect(sent).toEqual([]);
  });

  it('is told apart by the prompt_id Claude Code sends with every hook', () => {
    expect(claudeCodeAdapter.normalizeInput({ session_id: 's1', cwd: directory, prompt_id: 'p2' }).turnId).toBe('p2');
  });

  it('is over with the next prompt, also when that one has a private part', async () => {
    transcript(user('p1', PRIVATE_PROMPT), ...work('p1'), user('p2', 'Now the login page. <private>For Acme.</private>'), ...work('p2'));
    await hooks('p2', 'login ok');
    expect(sent).toHaveLength(2);
  });

  it('goes on when Claude Code compacts the conversation', async () => {
    transcript(user('p1', PRIVATE_PROMPT), ...work('p1'),
      user('p1', 'This session is being continued from a previous conversation.', { isCompactSummary: true }),
      user('p1', 'Continue from where you left off.', { isMeta: true }), ...work('p1'));
    await hooks('p1', 'private words');
    expect(sent).toEqual([]);
  });

  it('goes on when background tasks report in', async () => {
    transcript(user('p1', PRIVATE_PROMPT), ...work('p1'), notice('n1'), ...work('n1'), notice('n2'), ...work('n2'));
    await hooks('n1', 'private words');
    await hooks('n2', 'private words');
    expect(sent).toEqual([]);
  });

  // Claude Code runs these hooks async, so later prompts can already be in the transcript.
  it('decides for its own events, however late they are handled', async () => {
    const later = [user('p2', 'Now the login page'), ...work('p2'), user('p3', 'And the footer'), ...work('p3')];
    transcript(user('p1', PRIVATE_PROMPT), ...work('p1'), ...later);
    await hooks('p1', 'private words', { agentId: 'agent-1', agentType: 'general-purpose' });
    await hooks('p1', 'private words');
    expect(sent).toEqual([]);
    const [call, result, answer] = work('p1');
    transcript(user('p1', 'Fix the header'), call, ...later, user('p4', PRIVATE_PROMPT), result, answer, ...work('p4'));
    await hooks('p1', 'header ok');
    expect(sent).toHaveLength(2);
  });

  it('holds in Codex, turn by turn', async () => {
    platform = 'codex';
    const turn = (turnId: string, prompt: string, output = 'ok') => [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
      { type: 'turn_context', payload: { turn_id: turnId, model: 'gpt' } },
      { type: 'event_msg', payload: { type: 'user_message', message: prompt } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output } },
    ];
    // The last row alone is longer than the tail that is read first.
    transcript({ type: 'session_meta', payload: { id: 's1' } }, ...turn('t1', 'Fix the login page'), ...turn('t2', PRIVATE_PROMPT, 'x'.repeat(3 * 1024 * 1024)));
    await hooks('t2', 'private words');
    expect(sent).toEqual([]);
    await hooks('t1', 'login ok');
    expect(sent).toHaveLength(2);
    transcript({ type: 'session_meta', payload: { id: 's1' } }, ...turn('t1', PRIVATE_PROMPT), ...turn('t2', 'Fix the login page'));
    await hooks('t1', 'private words');
    // Older rollouts name the turn only after its prompt.
    const [, context, prompt, output] = turn('t3', PRIVATE_PROMPT);
    transcript({ type: 'session_meta', payload: { id: 's1' } }, prompt, context, output);
    await hooks('t3', 'private words');
    expect(sent).toHaveLength(2);
    // A private turn says nothing about a later one whose prompt was not recorded.
    const [started, next, , later] = turn('t4', '');
    transcript({ type: 'session_meta', payload: { id: 's1' } }, ...turn('t1', PRIVATE_PROMPT), started, next, later);
    await hooks('t4', 'login ok');
    expect(sent).toHaveLength(4);
  });
});
