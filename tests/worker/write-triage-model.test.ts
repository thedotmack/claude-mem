import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import * as decision from '../../src/services/decision/DecisionProvider.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ClaudeProvider } from '../../src/services/worker/ClaudeProvider.js';
import { OpenAICompatProvider } from '../../src/services/worker/OpenAICompatProvider.js';
import { handleGeneratorExit } from '../../src/services/worker/session/GeneratorExitHandler.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { shouldSummarizeObservation } from '../../src/services/worker/write-triage-model.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';

const enabled = { CLAUDE_MEM_WRITE_TRIAGE_MODEL: 'true' };
const read = { tool_name: 'Read', tool_input: { file_path: 'a.ts' }, tool_response: 'source' };
const stores: SessionStore[] = [];
afterEach(() => {
  mock.restore();
  for (const store of stores.splice(0)) store.close();
});

test('only a valid score below the threshold skips an observation', async () => {
  for (const score of [0, 0.39, 0.4, 1]) {
    const scoreBinary = mock(async () => ({ triage: score }));
    expect(await shouldSummarizeObservation(read, enabled, { scoreBinary })).toEqual({
      decision: score < 0.4 ? 'skip' : 'summarize', score,
    });
    expect(scoreBinary).toHaveBeenCalledTimes(1);
  }
  expect(await shouldSummarizeObservation(read, { ...enabled, CLAUDE_MEM_WRITE_TRIAGE_THRESHOLD: '0.7' },
    { scoreBinary: async () => ({ triage: 0.5 }) })).toEqual({ decision: 'skip', score: 0.5 });
});

test('the scorer receives the session signal, timeout and an image-free view', async () => {
  const { signal } = new AbortController();
  const scoreBinary = mock(async (_state: unknown, _items: unknown, _options: unknown) => ({ triage: 1 }));
  const tool_response = JSON.stringify({ stdout: 'x'.repeat(15000),
    image: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(25000) } } });
  await shouldSummarizeObservation({ ...read, tool_response },
    { ...enabled, CLAUDE_MEM_DECISION_TIMEOUT_MS: '700' }, { scoreBinary }, signal);
  const [state, items, options] = scoreBinary.mock.calls[0];
  expect(options).toEqual({ signal, timeoutMs: 700 });
  expect(items).toMatchObject([{ id: 'triage' }]);
  expect(JSON.stringify(state)).not.toContain('A'.repeat(100));
  expect(JSON.stringify(state)).toContain('chars from middle');
});

test('provider errors, timeouts and indeterminate probabilities fail open', async () => {
  for (const result of [new Error('offline'), new DOMException('timeout', 'TimeoutError'),
    new decision.DecisionAnswerError('drex', 'triage'), NaN, -1, 2, undefined]) {
    const scoreBinary = async () => {
      if (result instanceof Error) throw result;
      return { triage: result as number };
    };
    expect(await shouldSummarizeObservation(read, enabled, { scoreBinary }))
      .toEqual({ decision: 'summarize', reason: 'fail_open' });
  }
});

test('an abort during scoring overrides both a result and an error', async () => {
  for (const fails of [true, false]) {
    const controller = new AbortController();
    const scoreBinary = async () => {
      controller.abort(new Error('session ended'));
      if (fails) throw new Error('offline');
      return { triage: 1 };
    };
    expect(await shouldSummarizeObservation(read, enabled, { scoreBinary }, controller.signal))
      .toEqual({ decision: 'abort' });
  }
});

test('disabled, unconfigured, mutating, failed, media and recovery events never call the scorer', async () => {
  const scoreBinary = mock(async () => ({ triage: 0 }));
  const keep = { decision: 'summarize', reason: 'protected' };
  expect(await shouldSummarizeObservation(read, {}, { scoreBinary })).toEqual(keep);
  expect(await shouldSummarizeObservation(read, enabled, null)).toEqual(keep);
  for (const extra of [{ tool_name: 'Edit' }, { tool_name: 'write_file' }, { tool_response: '{"exit_code":1}' },
    { tool_response: 'Error: failed' }, { mediaRefs: [{} as never] }, { isTransientRecovery: true },
    { fixedPaidSendBudget: {} as never }]) {
    expect(await shouldSummarizeObservation({ ...read, ...extra }, enabled, { scoreBinary })).toEqual(keep);
  }
  expect(scoreBinary).not.toHaveBeenCalled();
});

function harness() {
  ModeManager.getInstance().loadMode('code');
  const settings = { ...SettingsDefaultsManager.getAllDefaults(), ...enabled,
    CLAUDE_MEM_SKIP_TOOLS: '', CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
    CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE: '4', CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE: '4' };
  spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue(settings);
  const scoreBinary = mock(async (_state: unknown) => ({ triage: 0 }));
  spyOn(decision, 'decisionProviderFromSettings').mockReturnValue({ scoreBinary } as any);
  const store = new SessionStore(':memory:');
  stores.push(store);
  const id = store.createSDKSession('triage', 'test', 'inspect');
  store.saveUserPrompt('triage', 1, 'inspect', id);
  const db = { getSessionStore: () => store } as any;
  const manager = new SessionManager(db);
  spyOn(manager as any, 'reportInputLoss').mockImplementation(() => {});
  const session = { sessionDbId: id, contentSessionId: 'triage', memorySessionId: 'memory',
    project: 'test', platformSource: 'claude', abortController: new AbortController(), userPrompt: 'inspect',
    claimedMessageIds: [], earliestPendingTimestamp: null, conversationHistory: [], lastPromptNumber: 1 };
  (manager as any).sessions.set(id, session);
  const enqueue = (toolUseId: string, tool_name = 'Read') => manager.getMessageBuffer().enqueue(id,
    { type: 'observation', ...read, tool_name, toolUseId, prompt_number: 1, agentId: 'agent' });
  const first = () => manager.claimNextObservation(id, () => true)!;
  const provider = new OpenAICompatProvider(db, manager) as any;
  const send = mock(async () => { throw new Error('observer reached'); });
  provider.queryObserverTurn = send;
  const processNext = () => provider.processObservationMessage(session, first(), undefined, {}, Date.now());
  return { db, manager, id, session, store, enqueue, settings, scoreBinary, send, processNext };
}

test('Claude skips only the claimed Read, then sends the queued Edit', async () => {
  const h = harness();
  h.enqueue('read');
  const edit = h.enqueue('edit', 'Edit');
  const provider = new ClaudeProvider(h.db, h.manager) as any;
  const turns = provider.createMessageGenerator(h.session, {}, { current: null });
  const turn = await turns.next();
  expect(turn.value.message.content).toContain('Edit');
  expect(h.session.claimedMessageIds).toEqual([edit]);
  expect(h.store.hasCommittedToolUse('claude', 'triage', 'read')).toBe(true);
  expect(h.store.hasCommittedToolUse('claude', 'triage', 'edit')).toBe(false);
  expect(h.scoreBinary).toHaveBeenCalledTimes(1);
  // Summarized increments only once storage confirms, not pre-send.
  expect(h.manager.getTriageStats()).toMatchObject({ modelSkipped: 1, summarized: 0 });
  await turns.return();
});

test('OpenAI-compatible triage confirms the Read before claiming more work', async () => {
  const h = harness();
  h.enqueue('read');
  const edit = h.enqueue('edit', 'Edit');
  expect(await h.processNext()).toBe(true);
  expect(h.store.hasCommittedToolUse('claude', 'triage', 'read')).toBe(true);
  expect(h.session.claimedMessageIds).toEqual([]);
  expect(h.session.earliestPendingTimestamp).toBeNull();
  expect(h.send).not.toHaveBeenCalled();
  await expect(h.processNext()).rejects.toThrow('observer reached');
  expect(h.session.claimedMessageIds).toEqual([edit]);
  expect(h.scoreBinary).toHaveBeenCalledTimes(1);
});

test('a retry keeps the original batch and its paid-send budget without rescoring', async () => {
  const h = harness();
  const ids = [h.enqueue('read'), h.enqueue('edit', 'Edit')];
  h.scoreBinary.mockResolvedValueOnce({ triage: 1 });
  await expect(h.processNext()).rejects.toThrow('observer reached');
  const budget = (h.session as any).paidSendBudget;
  budget.recordPaidSend();
  await h.manager.resetProcessingToPending(h.id);
  await expect(h.processNext()).rejects.toThrow('observer reached');
  expect(h.scoreBinary).toHaveBeenCalledTimes(1);
  expect(h.session.claimedMessageIds).toEqual(ids);
  expect((h.session as any).paidSendBudget).toBe(budget);
  // Failed sends and retries must never inflate summarized count.
  expect(h.manager.getTriageStats().summarized).toBe(0);
});

test('capture disabled during a failed score stops before the observer request', async () => {
  const h = harness();
  h.enqueue('read');
  h.scoreBinary.mockImplementation(async () => {
    h.settings.CLAUDE_MEM_OBSERVER_ENABLED = 'false';
    throw new Error('timeout');
  });
  expect(await h.processNext()).toBe(false);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.manager.getTriageStats().summarized).toBe(0);
});

test('a claim discarded during scoring cannot become a fail-open send', async () => {
  const h = harness();
  h.enqueue('read');
  h.scoreBinary.mockImplementation(async () => {
    h.manager.discardBufferedWork(h.id);
    throw new Error('interrupted');
  });
  expect(await h.processNext()).toBe(false);
  expect(h.send).not.toHaveBeenCalled();
});

test('after quota or auth discard only fresh inputs reach triage', async () => {
  const h = harness();
  for (const reason of ['quota', 'auth']) {
    h.enqueue(reason);
    await handleGeneratorExit(h.session as any, reason, { sessionManager: h.manager, completionHandler: {} as any });
    expect(h.manager.getPendingMessageCount(h.id)).toBe(0);
    expect(h.enqueue(reason)).toBe(0);
  }
  h.enqueue('fresh');
  await h.processNext();
  expect(h.scoreBinary).toHaveBeenCalledTimes(1);
  expect(h.store.hasCommittedToolUse('claude', 'triage', 'fresh')).toBe(true);
  expect(h.manager.getPendingMessageCount(h.id)).toBe(0);
});

test('rule skips leave raw evidence and a terminal receipt before queue admission', async () => {
  const h = harness();
  h.settings.CLAUDE_MEM_WRITE_TRIAGE_RULES = 'true';
  setIngestContext({ dbManager: h.db, sessionManager: h.manager,
    eventBroadcaster: { broadcastObservationQueued() {} } as any, ensureGeneratorRunning() {} });
  const ingest = (toolUseId: string, toolName = 'Read') => ingestObservation({
    contentSessionId: 'triage', platformSource: 'claude', toolName, toolUseId,
    toolInput: read.tool_input, toolResponse: read.tool_response, cwd: '/fixture',
  });
  await ingest('one');
  expect(await ingest('one')).toMatchObject({ reason: 'duplicate_or_live_buffer_limit' });
  expect(h.store.hasCommittedToolUse('claude', 'triage', 'one')).toBe(false);
  expect(await ingest('two')).toEqual({ ok: true, status: 'skipped', reason: 'write_triage_rule' });
  expect(await ingest('two')).toMatchObject({ reason: 'already_processed' });
  expect(h.store.db.query("SELECT 1 FROM tool_uses WHERE tool_use_id = 'two'").get()).toBeTruthy();
  await ingest('edit', 'Edit');
  await ingest('three');
  expect(h.manager.getPendingMessageCount(h.id)).toBe(3);
  expect(h.manager.getTriageStats()).toEqual({ received: 5, ruleSkipped: 1, modelSkipped: 0, summarized: 0 });
});
