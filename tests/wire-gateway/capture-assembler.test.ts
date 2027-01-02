import { extractObservationFileEvidence } from '../../src/services/worker/agents/ResponseProcessor.js';
import { shellCommandOf } from '../../src/shared/shell-command-skip.js';
import { describe, expect, it } from 'bun:test';
import type { HookSpoolKind, HookSpoolPayloadByKind } from '../../src/shared/hook-spool.js';
import { WireCaptureAssembler } from '../../src/services/wire-gateway/capture/capture-assembler.js';
import type { WireCaptureEventSink } from '../../src/services/wire-gateway/capture/capture-event-sink.js';
import { parseWireRequest } from '../../src/services/wire-gateway/ir/request-parsers.js';
import { emptyWireUsage, type WireReply } from '../../src/services/wire-gateway/ir/types.js';
import type { WireProtocol } from '../../src/services/wire-gateway/relay/protocols.js';
import type { WireIdentity } from '../../src/services/wire-gateway/identity/resolve-identity.js';
import { userTurnPositionOfRequest } from '../../src/services/wire-gateway/identity/turn-start.js';
import { latestUserWordsOfConversation } from '../../src/services/wire-gateway/identity/user-words.js';
import { MEDIA_PROMPT_PLACEHOLDER } from '../../src/services/sqlite/prompt-storage.js';

interface EmittedEvent { kind: HookSpoolKind; payload: Record<string, unknown> }

function recordingSink(): WireCaptureEventSink & { events: EmittedEvent[] } {
  const events: EmittedEvent[] = [];
  return {
    events,
    emit<K extends HookSpoolKind>(kind: K, payload: HookSpoolPayloadByKind[K]) {
      events.push({ kind, payload: payload as unknown as Record<string, unknown> });
    },
  };
}

function reply(fields: Partial<WireReply> = {}): WireReply {
  return { text: '', toolCalls: [], thinking: '', usage: emptyWireUsage(), stop: 'stop', endedCleanly: true, ...fields };
}

/** Feed one request (and its reply) the way the capture observer does, with the identity Phase 4 would resolve. */
function feed(
  assembler: WireCaptureAssembler,
  protocol: WireProtocol,
  body: unknown,
  identityFields: Partial<WireIdentity> = {},
  replyFields: Partial<WireReply> | null = {},
  suffixPath = '',
): void {
  const request = parseWireRequest(protocol, new TextEncoder().encode(JSON.stringify(body)), suffixPath);
  const position = userTurnPositionOfRequest(request);
  const identity: WireIdentity = {
    agentId: 'claude-code',
    sessionId: 'session-1',
    sessionSource: 'header',
    kind: 'turn',
    workDir: '/Users/me/proj',
    userWords: latestUserWordsOfConversation(request),
    userTurnOrdinal: position.userTurnOrdinal,
    turnStart: position.userTurnOrdinal > 0 && !position.withinTurn,
    ...identityFields,
  };
  assembler.observeExchange({ identity, request, reply: replyFields ? reply(replyFields) : null, replyIsWhole: replyFields !== null });
}

const toolUse = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const toolResult = (id: string, text: string) => ({ type: 'tool_result', tool_use_id: id, content: text });

describe('WireCaptureAssembler', () => {
  it('emits one init per user turn and one observation per result, using the prefix to skip history', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const user1 = { role: 'user', content: 'run the tests' };
    const call1 = { role: 'assistant', content: [toolUse('toolu_1', 'bun test')] };
    const result1 = { role: 'user', content: [toolResult('toolu_1', '3 pass')] };
    const answer1 = { role: 'assistant', content: 'All green.' };
    const user2 = { role: 'user', content: 'now lint' };

    feed(assembler, 'anthropic', { model: 'm', messages: [user1] }, {}, { toolCalls: [{ id: 'toolu_1', name: 'Bash', argsJson: '{"command":"bun test"}' }] });
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, call1, result1] }, {}, { text: 'All green.' });
    // A retry of the same request adds nothing.
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, call1, result1] }, {}, { text: 'All green.' });
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, call1, result1, answer1, user2] }, {}, { text: 'Clean.' });

    expect(sink.events.map(event => event.kind)).toEqual(['session_init', 'observation', 'session_init']);
    expect(sink.events[0].payload).toMatchObject({ contentSessionId: 'session-1', platformSource: 'claude-code', prompt: 'run the tests', cwd: '/Users/me/proj' });
    expect(sink.events[0].payload.nativePromptId).toMatch(/^wire:[0-9a-f]{32}$/);
    expect(sink.events[1].payload).toEqual({
      contentSessionId: 'session-1', platformSource: 'claude-code', toolName: 'Bash', toolInput: { command: 'bun test' },
      toolResponse: '3 pass', toolUseId: 'toolu_1', cwd: '/Users/me/proj',
    });
    expect(sink.events[2].payload).toMatchObject({ prompt: 'now lint' });
    expect(sink.events[2].payload.nativePromptId).not.toBe(sink.events[0].payload.nativePromptId);
  });

  it('the agent\'s own prompt id wins over the derived one', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'hello' }] }, { nativePromptId: 'prompt-abc' });
    expect(sink.events[0].payload.nativePromptId).toBe('prompt-abc');
  });

  it('first sight mid-conversation replays nothing before the latest user turn', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'anthropic', { model: 'm', messages: [
      { role: 'user', content: 'old ask' },
      { role: 'assistant', content: [toolUse('toolu_old', 'ls')] },
      { role: 'user', content: [toolResult('toolu_old', 'x')] },
      { role: 'assistant', content: 'done' },
      { role: 'user', content: 'new ask' },
      { role: 'assistant', content: [toolUse('toolu_new', 'pwd')] },
      { role: 'user', content: [toolResult('toolu_new', '/x')] },
    ] });
    expect(sink.events.map(event => [event.kind, event.payload.prompt ?? event.payload.toolUseId])).toEqual([
      ['session_init', 'new ask'],
      ['observation', 'toolu_new'],
    ]);
  });

  it('a compaction mismatch adds no duplicate prompt or observation, and a later new turn still counts', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const user1 = { role: 'user', content: 'refactor the parser' };
    const call1 = { role: 'assistant', content: [toolUse('toolu_1', 'cat parser.ts')] };
    const result1 = { role: 'user', content: [toolResult('toolu_1', 'source')] };
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'and the tests' }] });
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'and the tests' }, call1, result1] });
    const before = sink.events.length;

    // The compaction side call keeps its summary as an observation.
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, call1, result1, { role: 'user', content: 'Summarize this conversation.' }] },
      { kind: 'compaction' }, { text: 'Summary: refactoring the parser; tests next.' });
    expect(sink.events.slice(before).map(event => event.payload.toolName)).toEqual(['context_compaction']);
    expect(sink.events.at(-1)!.payload.toolUseId).toMatch(/^compaction-[0-9a-f]{32}$/);

    // The history after compaction no longer matches; the same turn goes on.
    const compacted = [
      { role: 'user', content: 'Summary: refactoring the parser; tests next.' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'and the tests' },
      call1, result1,
    ];
    const afterCompaction = sink.events.length;
    feed(assembler, 'anthropic', { model: 'm', messages: compacted });
    expect(sink.events.length).toBe(afterCompaction);

    // A new turn after the compaction is still a new turn.
    feed(assembler, 'anthropic', { model: 'm', messages: [...compacted, { role: 'assistant', content: 'done' }, { role: 'user', content: 'ship it' }] });
    expect(sink.events.slice(afterCompaction).map(event => [event.kind, event.payload.prompt])).toEqual([['session_init', 'ship it']]);
  });

  it('an image-only first turn still emits session_init, with the media placeholder', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const imageOnly = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] };
    feed(assembler, 'anthropic', { model: 'm', messages: [imageOnly] }, {}, { text: 'A cat.' });
    expect(sink.events.map(event => [event.kind, event.payload.prompt])).toEqual([['session_init', MEDIA_PROMPT_PLACEHOLDER]]);
    expect(sink.events[0].payload.nativePromptId).toMatch(/^wire:[0-9a-f]{32}$/);
  });

  it('an attachment-only turn after a text turn is saved with the placeholder, never the older words', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const user1 = { role: 'user', content: 'review this design' };
    const answer1 = { role: 'assistant', content: 'Send it over.' };
    const fileOnly = { role: 'user', content: [{ type: 'document', title: 'spec.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'AA' } }] };
    feed(assembler, 'anthropic', { model: 'm', messages: [user1] }, {}, { text: 'Send it over.' });
    feed(assembler, 'anthropic', { model: 'm', messages: [user1, answer1, fileOnly] }, {}, { text: 'Looks good.' });
    expect(sink.events.map(event => [event.kind, event.payload.prompt])).toEqual([
      ['session_init', 'review this design'],
      ['session_init', MEDIA_PROMPT_PLACEHOLDER],
    ]);
    expect(sink.events[1].payload.nativePromptId).not.toBe(sink.events[0].payload.nativePromptId);
  });

  it('first sight of an image-only turn with earlier text uses the placeholder, not the earlier words', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const imageOnly = { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] };
    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'old words' }, { role: 'assistant', content: 'ok' }, imageOnly] });
    expect(sink.events.map(event => [event.kind, event.payload.prompt])).toEqual([['session_init', MEDIA_PROMPT_PLACEHOLDER]]);
  });

  it('helper requests never become events', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'title this' }] }, { kind: 'helper:title' }, { text: 'A title' });
    expect(sink.events).toEqual([]);
  });

  it('a subagent\'s results are observations marked as a subagent\'s, and its task is not a user prompt', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'anthropic', { model: 'm', messages: [
      { role: 'user', content: 'Explore the repo' },
      { role: 'assistant', content: [toolUse('toolu_sub', 'ls')] },
      { role: 'user', content: [toolResult('toolu_sub', 'src')] },
    ] }, { kind: 'subagent', subagent: 'a143287ac46b82a96' });
    expect(sink.events.map(event => event.kind)).toEqual(['observation']);
    expect(sink.events[0].payload).toMatchObject({ toolUseId: 'toolu_sub', agentId: 'a143287ac46b82a96', agentType: 'subagent', contentSessionId: 'session-1' });
  });

  it('an unknown folder files events under <agentId>-unattributed with no cwd, and counts them', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'hi' }] }, { workDir: undefined });
    expect(sink.events[0].payload).toMatchObject({ project: 'claude-code-unattributed' });
    expect(sink.events[0].payload.cwd).toBeUndefined();
    expect(assembler.unattributedEventCount).toBe(1);
  });

  it('Gemini calls without ids get ids from their content, never the positional ones, stable across turns', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const suffixPath = '/v1beta/models/gemini-3:streamGenerateContent';
    const user = { role: 'user', parts: [{ text: 'read both files' }] };
    const calls = { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } } }, { functionCall: { name: 'read_file', args: { path: 'a.ts' } } }] };
    const results = { role: 'user', parts: [
      { functionResponse: { name: 'read_file', response: { output: 'A' } } },
      { functionResponse: { name: 'read_file', response: { output: 'A' } } },
    ] };
    feed(assembler, 'gemini', { contents: [user] }, { agentId: 'gemini-cli' },
      { toolCalls: [{ id: 'gemini:reply:0', name: 'read_file', argsJson: '{"path":"a.ts"}' }] }, suffixPath);
    feed(assembler, 'gemini', { contents: [user, calls, results] }, { agentId: 'gemini-cli' }, { text: 'Both say A.' }, suffixPath);
    feed(assembler, 'gemini', { contents: [user, calls, results, { role: 'model', parts: [{ text: 'Both say A.' }] }, { role: 'user', parts: [{ text: 'thanks' }] }] },
      { agentId: 'gemini-cli' }, { text: 'np' }, suffixPath);

    const observationIds = sink.events.filter(event => event.kind === 'observation').map(event => event.payload.toolUseId as string);
    expect(observationIds).toHaveLength(2);
    for (const id of observationIds) expect(id).toMatch(/^gemini-[0-9a-f]{32}$/);
    expect(new Set(observationIds).size).toBe(2);

    // The same history seen fresh (an assembler restart) derives the same ids.
    const freshSink = recordingSink();
    const fresh = new WireCaptureAssembler({ eventSink: freshSink });
    feed(fresh, 'gemini', { contents: [user, calls, results] }, { agentId: 'gemini-cli' }, null, suffixPath);
    expect(freshSink.events.filter(event => event.kind === 'observation').map(event => event.payload.toolUseId)).toEqual(observationIds);
  });

  it('Gemini: the same function called twice without ids pairs each result with its own call\'s args', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const suffixPath = '/v1beta/models/gemini-3:streamGenerateContent';
    feed(assembler, 'gemini', { contents: [
      { role: 'user', parts: [{ text: 'read both files' }] },
      { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } } }, { functionCall: { name: 'read_file', args: { path: 'b.ts' } } }] },
      { role: 'user', parts: [
        { functionResponse: { name: 'read_file', response: { output: 'contents of a' } } },
        { functionResponse: { name: 'read_file', response: { output: 'contents of b' } } },
      ] },
    ] }, { agentId: 'gemini-cli' }, { text: 'Read.' }, suffixPath);
    const observations = sink.events.filter(event => event.kind === 'observation').map(event => [event.payload.toolInput, event.payload.toolResponse]);
    expect(observations).toEqual([
      [{ path: 'a.ts' }, 'contents of a'],
      [{ path: 'b.ts' }, 'contents of b'],
    ]);
  });

  it('a new agent prompt id is a new turn even when the words and the sent input repeat (Responses previous_response_id)', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run the tests' }] }];
    feed(assembler, 'openai-responses', { model: 'm', input }, { agentId: 'codex', nativePromptId: 'turn-1' }, { text: 'Green.' }, '/v1/responses');
    // The same turn sent again (a retry) is not a new turn.
    feed(assembler, 'openai-responses', { model: 'm', input }, { agentId: 'codex', nativePromptId: 'turn-1' }, { text: 'Green.' }, '/v1/responses');
    // Only the new input goes up, and it is the same prompt as before: a new turn by its id.
    feed(assembler, 'openai-responses', { model: 'm', previous_response_id: 'resp_1', input }, { agentId: 'codex', nativePromptId: 'turn-2' }, { text: 'Green again.' }, '/v1/responses');
    const inits = sink.events.filter(event => event.kind === 'session_init').map(event => [event.payload.prompt, event.payload.nativePromptId]);
    expect(inits).toEqual([['run the tests', 'turn-1'], ['run the tests', 'turn-2']]);
  });

  it('a Responses result whose call is only in the previous reply pairs with that reply\'s call', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    feed(assembler, 'openai-responses', { model: 'm', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'weather?' }] }] },
      { agentId: 'opencode' }, { toolCalls: [{ id: 'call_w', name: 'get_weather', argsJson: '{"city":"Boston"}' }] }, '/v1/responses');
    // previous_response_id style: the call is not resent.
    feed(assembler, 'openai-responses', { model: 'm', previous_response_id: 'resp_1', input: [{ type: 'function_call_output', call_id: 'call_w', output: 'sunny' }] },
      { agentId: 'opencode' }, { text: 'Sunny.' }, '/v1/responses');
    const observation = sink.events.find(event => event.kind === 'observation');
    expect(observation?.payload).toMatchObject({ toolName: 'get_weather', toolInput: { city: 'Boston' }, toolResponse: 'sunny', toolUseId: 'call_w' });
  });

  // Tool names and fields from the agents' own sources: Pi, Crush, Cline (tools/schemas.ts), Factory Droid (hooks reference).
  it('reports each agent\'s shell and file tools under the names the worker knows', () => {
    const captured = (name: string, input: unknown) => {
      const sink = recordingSink();
      feed(new WireCaptureAssembler({ eventSink: sink }), 'anthropic', { model: 'm', messages: [
        { role: 'user', content: 'do it' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name, input }] },
        { role: 'user', content: [toolResult('toolu_1', 'ok')] },
      ] }, { agentId: 'pi' });
      const payload = sink.events.find(event => event.kind === 'observation')!.payload as any;
      const files = extractObservationFileEvidence([{
        type: 'observation', tool_name: payload.toolName, tool_input: payload.toolInput, tool_response: payload.toolResponse,
      }]);
      return { command: shellCommandOf(payload.toolName, payload.toolInput), read: files.files_read, modified: files.files_modified };
    };
    const shell = { command: 'gh auth token', read: [], modified: [] };
    expect(captured('bash', { command: 'gh auth token' })).toEqual(shell);
    expect(captured('Execute', { command: 'gh auth token' })).toEqual(shell);
    expect(captured('run_commands', { commands: ['gh auth token'] })).toEqual(shell);
    const read = { command: '', read: ['/repo/a.ts'], modified: [] };
    expect(captured('read', { path: '/repo/a.ts' })).toEqual(read);
    expect(captured('view', { file_path: '/repo/a.ts' })).toEqual(read);
    const modified = { command: '', read: [], modified: ['/repo/a.ts'] };
    expect(captured('write', { path: '/repo/a.ts', content: 'x' })).toEqual(modified);
    expect(captured('Create', { file_path: '/repo/a.ts', content: 'x' })).toEqual(modified);
    expect(captured('editor', { path: '/repo/a.ts', old_text: 'a', new_text: 'b' })).toEqual(modified);
  });

  it('turn ends summarize with the last reply text; a stale session ends and is forgotten', () => {
    const sink = recordingSink();
    const assembler = new WireCaptureAssembler({ eventSink: sink });
    // A session that produced nothing is unknown to the worker: no summary, no end.
    assembler.handleTurnEnd({ agentId: 'claude-code', sessionId: 'nothing', turnStartedAt: 0, lastReplyEndedAt: 1 });
    assembler.handleSessionStale({ agentId: 'claude-code', sessionId: 'nothing', lastActivityAt: 1 });
    expect(sink.events).toEqual([]);

    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'hello' }] }, {}, { text: 'Hi there.' });
    assembler.handleTurnEnd({ agentId: 'claude-code', sessionId: 'session-1', workDir: '/Users/me/proj', turnStartedAt: 0, lastReplyEndedAt: 1 });
    assembler.handleSessionStale({ agentId: 'claude-code', sessionId: 'session-1', lastActivityAt: 1 });
    expect(sink.events.slice(1)).toEqual([
      { kind: 'summarize', payload: { contentSessionId: 'session-1', platformSource: 'claude-code', lastAssistantMessage: 'Hi there.', cwd: '/Users/me/proj' } },
      { kind: 'session_end', payload: { contentSessionId: 'session-1', platformSource: 'claude-code' } },
    ]);
    // Forgotten: the same request again is a first sight, so its prompt is sent again.
    const eventsBefore = sink.events.length;
    feed(assembler, 'anthropic', { model: 'm', messages: [{ role: 'user', content: 'hello' }] }, {}, { text: 'Hi there.' });
    expect(sink.events[eventsBefore]).toEqual(sink.events[0]);
  });

  describe('a turn whose prompt is entirely <private>', () => {
    const publicTurn = [
      { role: 'user', content: 'fix the login page' },
      { role: 'assistant', content: [toolUse('toolu_public', 'cat login.ts')] },
      { role: 'user', content: [toolResult('toolu_public', 'login source')] },
      { role: 'assistant', content: 'Fixed.' },
    ];
    const privatePrompt = { role: 'user', content: '<private>read the contract</private>' };
    const privateCall = { role: 'assistant', content: [toolUse('toolu_private', 'cat contract.md')] };
    const privateResult = { role: 'user', content: [toolResult('toolu_private', 'contract terms')] };
    const nextPrompt = { role: 'user', content: 'ship it' };
    const turnEnd = { agentId: 'claude-code', sessionId: 'session-1', turnStartedAt: 0, lastReplyEndedAt: 1 };
    const body = (...messages: unknown[]) => ({ model: 'm', messages });
    const start = () => {
      const sink = recordingSink();
      return { sink, assembler: new WireCaptureAssembler({ eventSink: sink }) };
    };
    const eventsOf = (sink: { events: EmittedEvent[] }) => sink.events.map(({ kind, payload }) => [kind, payload.prompt ?? payload.toolUseId ?? payload.lastAssistantMessage]);

    it('sends its prompt and nothing else; the turns around it are whole', () => {
      const { sink, assembler } = start();
      feed(assembler, 'anthropic', body(...publicTurn.slice(0, 3)), {}, { text: 'Fixed.' });
      assembler.handleTurnEnd(turnEnd);
      feed(assembler, 'anthropic', body(...publicTurn, privatePrompt, privateCall, privateResult), {}, { text: 'The contract says no.' });
      assembler.handleTurnEnd(turnEnd);
      // A turn that ends with no text of its own does not send the private reply either.
      feed(assembler, 'anthropic', body(...publicTurn, privatePrompt, privateCall, privateResult, { role: 'assistant', content: 'The contract says no.' }, nextPrompt), {}, { text: '' });
      assembler.handleTurnEnd(turnEnd);
      expect(eventsOf(sink)).toEqual([
        ['session_init', 'fix the login page'], ['observation', 'toolu_public'], ['summarize', 'Fixed.'],
        ['session_init', '<private></private>'],
        ['session_init', 'ship it'], ['summarize', ''],
      ]);
    });

    it('a result that arrives with the next prompt (the user stopped the turn) stays with its own', () => {
      const { sink, assembler } = start();
      feed(assembler, 'anthropic', body(privatePrompt));
      feed(assembler, 'anthropic', body(privatePrompt, privateCall, privateResult, nextPrompt));
      feed(assembler, 'anthropic', body(privatePrompt, privateCall, privateResult, nextPrompt, { role: 'assistant', content: [toolUse('toolu_next', 'git push')] }, { role: 'user', content: [toolResult('toolu_next', 'pushed')] }));
      expect(eventsOf(sink)).toEqual([['session_init', '<private></private>'], ['session_init', 'ship it'], ['observation', 'toolu_next']]);

      // And the other way round: a public result that comes with a private prompt is kept.
      const other = start();
      feed(other.assembler, 'anthropic', body(publicTurn[0]));
      feed(other.assembler, 'anthropic', body(...publicTurn.slice(0, 3), privatePrompt));
      expect(eventsOf(other.sink)).toEqual([['session_init', 'fix the login page'], ['session_init', '<private></private>'], ['observation', 'toolu_public']]);
    });

    it('Claude Code sends the prompt after a stopped tool in the message with its result: each side keeps its own', () => {
      const stopped = (id: string, text: string, next: string) => ({ role: 'user', content: [
        toolResult(id, text), { type: 'text', text: '[Request interrupted by user for tool use]' }, { type: 'text', text: next },
      ] });
      const after = [{ role: 'assistant', content: [toolUse('toolu_after', 'ls')] }, { role: 'user', content: [toolResult('toolu_after', 'done')] }];
      const observed = (...history: unknown[]) => {
        const { sink, assembler } = start();
        for (const length of [1, 3, 5]) feed(assembler, 'anthropic', body(...history.slice(0, length)));
        return sink.events.filter(event => event.kind === 'observation').map(event => event.payload.toolUseId);
      };
      expect(observed(privatePrompt, privateCall, stopped('toolu_private', 'contract terms', 'ship it'), ...after)).toEqual(['toolu_after']);
      expect(observed(...publicTurn.slice(0, 2), stopped('toolu_public', 'login source', privatePrompt.content), ...after)).toEqual(['toolu_public']);
      // Stopped again before an answer: the newest prompt decides.
      const stoppedTwice = stopped('toolu_public', 'login source', 'ship it');
      stoppedTwice.content.push({ type: 'text', text: '[Request interrupted by user]' }, { type: 'text', text: privatePrompt.content });
      expect(observed(...publicTurn.slice(0, 2), stoppedTwice, ...after)).toEqual(['toolu_public']);
      // Its own text beside a result is no prompt.
      const loaded = { role: 'user', content: [toolResult('toolu_private', 'contract terms'), { type: 'text', text: 'Tool loaded.' }] };
      expect(observed(privatePrompt, privateCall, loaded, ...after)).toEqual([]);
    });

    it('a result sent without its history stays with the turn before the prompt beside it (Responses previous_response_id)', () => {
      const { sink, assembler } = start();
      const say = (text: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
      const responses = (input: unknown[], replyFields: Partial<WireReply>) => feed(assembler, 'openai-responses', { model: 'm', input }, {}, replyFields, '/v1/responses');
      responses([say(privatePrompt.content)], { toolCalls: [{ id: 'call_1', name: 'shell', argsJson: '{}' }] });
      responses([{ type: 'function_call_output', call_id: 'call_1', output: 'contract terms' }, say('ship it')], { toolCalls: [{ id: 'call_2', name: 'shell', argsJson: '{}' }] });
      responses([{ type: 'function_call_output', call_id: 'call_2', output: 'shipped' }], {});
      expect(sink.events.filter(event => event.kind === 'observation').map(event => event.payload.toolUseId)).toEqual(['call_2']);
    });

    it('stays private when a compaction takes its prompt out of the history, summary included', () => {
      const { sink, assembler } = start();
      feed(assembler, 'anthropic', body(privatePrompt), { nativePromptId: 'prompt-1' });
      feed(assembler, 'anthropic', body(privatePrompt, { role: 'user', content: 'Summarize this conversation.' }), { kind: 'compaction' }, { text: 'Summary: the contract.' });
      const compacted = { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. The contract.' };
      feed(assembler, 'anthropic', body(compacted, privateCall, privateResult), { nativePromptId: 'prompt-1' }, { text: 'The contract says no.' });
      assembler.handleTurnEnd(turnEnd);
      // A second compaction finds only the first one's summary.
      feed(assembler, 'anthropic', body(compacted, privateCall, privateResult, { role: 'user', content: 'Summarize this conversation.' }), { kind: 'compaction' }, { text: 'Summary: the contract again.' });
      expect(eventsOf(sink)).toEqual([['session_init', '<private></private>']]);
      feed(assembler, 'anthropic', body(compacted, privateCall, privateResult, { role: 'assistant', content: 'The contract says no.' }, nextPrompt), { nativePromptId: 'prompt-2' }, { text: 'Shipped.' });
      assembler.handleTurnEnd(turnEnd);
      // A summary made in the public turn after it still covers the private one.
      feed(assembler, 'anthropic', body(compacted, { role: 'assistant', content: 'The contract says no.' }, nextPrompt, { role: 'user', content: 'Summarize this conversation.' }), { kind: 'compaction' }, { text: 'Summary: the contract, then shipping.' });
      expect(eventsOf(sink).slice(1)).toEqual([['session_init', 'ship it'], ['summarize', 'Shipped.']]);
    });

    it('an older prompt a compaction keeps in front of its summary does not decide for the running turn', () => {
      const summary = { role: 'user', content: '[CONTEXT COMPACTION] The work so far.' };
      const observed = (older: string, running: string) => {
        const { sink, assembler } = start();
        const history = [{ role: 'user', content: older }, { role: 'assistant', content: 'ok' }];
        feed(assembler, 'anthropic', body(history[0]));
        feed(assembler, 'anthropic', body(...history, { role: 'user', content: running }));
        feed(assembler, 'anthropic', body(...history, summary, privateCall, privateResult));
        return sink.events.some(event => event.kind === 'observation');
      };
      expect(observed(privatePrompt.content, 'ship it')).toBe(true);
      expect(observed('ship it', privatePrompt.content)).toBe(false);
    });

    it('Codex keeps its older prompts in front of the summary, and they parse to one message with the next prompt', () => {
      const say = (text: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
      const summary = say('Another language model started to solve this problem and produced a summary of its thinking process. The work so far.');
      const result = (id: string) => [{ type: 'function_call', call_id: id, name: 'shell', arguments: '{}' }, { type: 'function_call_output', call_id: id, output: id }];
      const played = (older: string, latest: string, compactedBefore: boolean) => {
        const { sink, assembler } = start();
        const send = (turn: string, ...input: unknown[]) => feed(assembler, 'openai-responses', { model: 'm', input }, { agentId: 'codex', nativePromptId: turn }, {}, '/v1/responses');
        send('turn-1', say(older));
        if (!compactedBefore) send('turn-2', say(older), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }, say(latest));
        // Compacted before the next prompt, or in the middle of its turn.
        const compacted = compactedBefore ? [say(older), summary, say(latest)] : [say(older), say(latest), summary];
        send('turn-2', ...compacted);
        send('turn-2', ...compacted, ...result('call_1'));
        return eventsOf(sink).slice(1);
      };
      for (const compactedBefore of [true, false]) {
        expect(played('fix the login page', privatePrompt.content, compactedBefore)).toEqual([['session_init', '<private></private>']]);
        expect(played(privatePrompt.content, 'ship it', compactedBefore)).toEqual([['session_init', 'ship it'], ['observation', 'call_1']]);
      }
    });

    it('a compaction that is the first request seen is told by its own history', () => {
      const summarized = (prompt: string) => {
        const { sink, assembler } = start();
        feed(assembler, 'anthropic', body({ role: 'user', content: prompt }, { role: 'assistant', content: 'ok' }, nextPrompt, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'Summarize this conversation.' }), { kind: 'compaction' }, { text: 'Summary.' });
        return sink.events.length;
      };
      expect(summarized(privatePrompt.content)).toBe(0);
      expect(summarized('fix the login page')).toBe(1);
    });

    it('covers its subagents and tool runs reported on their own', () => {
      const { sink, assembler } = start();
      const report = (callId: string) => assembler.observeToolRun({
        identity: { agentId: 'claude-code', sessionId: 'session-1', sessionSource: 'header', kind: 'turn', userWords: '', userTurnOrdinal: 1, turnStart: false },
        callId, toolName: 'Bash', argsText: '{}', resultText: callId,
      });
      const subagentWork = (id: string) => body({ role: 'user', content: 'Look into it' }, { role: 'assistant', content: [toolUse(id, 'ls')] }, { role: 'user', content: [toolResult(id, id)] });
      feed(assembler, 'anthropic', body(privatePrompt));
      feed(assembler, 'anthropic', subagentWork('toolu_sub_private'), { kind: 'subagent', subagent: 'a1' });
      feed(assembler, 'anthropic', subagentWork('toolu_child_private'), { kind: 'subagent', subagent: 'a2', sessionId: 'child', parentSessionId: 'session-1' });
      report('run_private');
      feed(assembler, 'anthropic', body(privatePrompt, { role: 'assistant', content: 'ok' }, nextPrompt));
      feed(assembler, 'anthropic', subagentWork('toolu_sub_public'), { kind: 'subagent', subagent: 'a3' });
      // One that was started in the private turn and is still at work.
      feed(assembler, 'anthropic', subagentWork('toolu_sub_late'), { kind: 'subagent', subagent: 'a1' });
      report('run_public');
      expect(eventsOf(sink)).toEqual([['session_init', '<private></private>'], ['session_init', 'ship it'], ['observation', 'toolu_sub_public'], ['observation', 'run_public']]);
    });

    it('is told by what the user typed: lines the editor put in front do not count and stay out, words outside the block count', () => {
      const emitted = (content: string) => {
        const { sink, assembler } = start();
        feed(assembler, 'anthropic', body({ role: 'user', content }, privateCall, privateResult));
        return eventsOf(sink);
      };
      expect(emitted('<ide_selection>The user selected: contract terms</ide_selection>\n<private>read the contract</private>')).toEqual([['session_init', '<private></private>']]);
      const mixed = '<private>the client is Acme</private> list the files';
      expect(emitted(mixed)).toEqual([['session_init', mixed], ['observation', 'toolu_private']]);
    });
  });
});
