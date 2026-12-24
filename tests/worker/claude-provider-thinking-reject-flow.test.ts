import { describe, it, expect, beforeEach, afterAll, afterEach, mock } from 'bun:test';
import { installScriptedClaudeSdk, createScriptedSession } from '../fixtures/worker/scripted-claude-sdk.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

// Provider-level coverage for #4732: drives ClaudeProvider.startSession over a
// scripted SDK stream and asserts what the session and the next generation's
// SDK options look like after a gateway rejects the thinking param.
//
// bun's mock.module is process-global and sticky, so every real module is
// snapshotted first and re-registered in afterAll.
const sdkFixture = installScriptedClaudeSdk();
const capturedSdkOptions = sdkFixture.capturedOptions;

const previousThinkingSetting = process.env.CLAUDE_MEM_OBSERVER_THINKING;
// Pin the operator setting so a developer's own settings.json can't change the
// shipped default this suite asserts.
process.env.CLAUDE_MEM_OBSERVER_THINKING = 'disabled';
const previousEffortSetting = process.env.CLAUDE_MEM_OBSERVER_EFFORT;
delete process.env.CLAUDE_MEM_OBSERVER_EFFORT;

afterAll(() => {
  if (previousEffortSetting === undefined) delete process.env.CLAUDE_MEM_OBSERVER_EFFORT;
  else process.env.CLAUDE_MEM_OBSERVER_EFFORT = previousEffortSetting;
  if (previousThinkingSetting === undefined) delete process.env.CLAUDE_MEM_OBSERVER_THINKING;
  else process.env.CLAUDE_MEM_OBSERVER_THINKING = previousThinkingSetting;
  sdkFixture.restore();
});

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');

const MEMORY_SESSION_ID = 'memory-session-4732';
const GLM_REJECTION =
  'API Error: 400 {[1210][该模型始终思考，不支持关闭思考；请使用 low、high 或 max。]} (model_id: thudm-glm-5.3-flash)';

function thinkingRejectedResultFrame() {
  return {
    type: 'result',
    session_id: MEMORY_SESSION_ID,
    subtype: 'success',
    is_error: true,
    result: GLM_REJECTION,
    usage: { input_tokens: 0, output_tokens: 0 },
    total_cost_usd: 0,
  };
}

function textlessFailureResultFrame() {
  return {
    type: 'result',
    session_id: MEMORY_SESSION_ID,
    subtype: 'error_during_execution',
    is_error: true,
    usage: { input_tokens: 0, output_tokens: 0 },
    total_cost_usd: 0,
  };
}

function createSession(): ActiveSession {
  return createScriptedSession(4732, { earliestPendingTimestamp: 1700000000000, claimedMessageIds: [1] });
}

function createHarness(session: ActiveSession) {
  const confirmClaimedMessages = mock(async () => {
    session.claimedMessageIds = [];
    return 1;
  });
  const resetProcessingToPending = mock(async () => 1);
  const sessionManager = {
    confirmClaimedMessages,
    resetProcessingToPending,
    getClaimedMessages: () => [{ type: 'observation', tool_name: 'Read', tool_input: { file_path: 'a.ts' } }],
    getMessageIterator: async function* () {},
  };
  const dbManager = {
    getSessionStore: () => ({
      updateMemorySessionId: () => {},
      ensureMemorySessionIdRegistered: () => {},
      getSessionById: () => ({ memory_session_id: MEMORY_SESSION_ID }),
      storeObservations: () => ({ observationIds: [], summaryId: null, createdAtEpoch: 0 }),
    }),
    getCloudSync: () => null,
  };
  return {
    confirmClaimedMessages,
    resetProcessingToPending,
    provider: new ClaudeProvider(dbManager as never, sessionManager as never),
  };
}

/** Start the next generation on the same session, the way the transport resume does. */
async function runNextGeneration(provider: InstanceType<typeof ClaudeProvider>, session: ActiveSession) {
  session.abortController = new AbortController();
  session.abortReason = undefined;
  sdkFixture.messages = [];
  await provider.startSession(session);
  return capturedSdkOptions[capturedSdkOptions.length - 1];
}

describe('ClaudeProvider thinking-param rejection (#4732)', () => {
  beforeEach(() => {
    sdkFixture.messages = [];
    capturedSdkOptions.length = 0;
  });

  it('strips the param and releases the batch when a result frame carries the rejection', async () => {
    const session = createSession();
    session.modelOverride = 'haiku';
    const harness = createHarness(session);
    sdkFixture.messages = [thinkingRejectedResultFrame()];

    await harness.provider.startSession(session);

    expect(capturedSdkOptions[0].thinking).toEqual({ type: 'disabled' });
    expect(JSON.parse(capturedSdkOptions[0].settings).env).toEqual({
      CLAUDE_CODE_DISABLE_THINKING: '1',
      CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
    });
    expect(capturedSdkOptions[0].env.DISABLE_PROMPT_CACHING).toBeUndefined();
    expect(session.observerThinkingStripped).toBe(true);
    expect(session.abortReason).toBe('transport:thinking_rejected');
    expect(harness.resetProcessingToPending).toHaveBeenCalledTimes(1);
    expect(harness.confirmClaimedMessages).not.toHaveBeenCalled();

    const nextOptions = await runNextGeneration(harness.provider, session);
    expect('thinking' in nextOptions).toBe(false);
    expect(JSON.parse(nextOptions.settings).env).toBeUndefined();
  });

  it('strips the param when the rejection is thrown with a structured HTTP status', async () => {
    const session = createSession();
    const harness = createHarness(session);
    // The message alone names thinking but not the 400; only the structured
    // status says the request itself was refused.
    sdkFixture.messages = [{ throwError: Object.assign(new Error('thinking parameter is not supported'), { status: 400 }) }];

    await expect(harness.provider.startSession(session)).rejects.toThrow('thinking parameter is not supported');

    expect(session.observerThinkingStripped).toBe(true);
    expect(session.abortReason).toBe('transport:thinking_rejected');
    expect(session.abortController.signal.aborted).toBe(true);
    expect(harness.resetProcessingToPending).toHaveBeenCalledTimes(1);

    const nextOptions = await runNextGeneration(harness.provider, session);
    expect('thinking' in nextOptions).toBe(false);
  });

  it('does not loop on a second rejection once the param is already stripped', async () => {
    const session = createSession();
    session.observerThinkingStripped = true;
    const harness = createHarness(session);
    sdkFixture.messages = [thinkingRejectedResultFrame()];

    await harness.provider.startSession(session);

    expect('thinking' in capturedSdkOptions[0]).toBe(false);
    // The ordinary failed-turn retry, then the stream's own end: not another
    // thinking pause, which would re-send the same request forever.
    expect(session.observerThinkingStripped).toBe(true);
    expect(session.abortReason).toBe('transport:sdk_eof');
  });

  it('still strips when an earlier textless failure already used the ordinary retry', async () => {
    const session = createSession();
    const harness = createHarness(session);
    sdkFixture.messages = [textlessFailureResultFrame(), thinkingRejectedResultFrame()];

    await harness.provider.startSession(session);

    expect(session.observerThinkingStripped).toBe(true);
    expect(session.abortReason).toBe('transport:thinking_rejected');
    // One reset for the ordinary retry, one for the thinking pause; the
    // rejected turn's empty reply never reached the skip contract.
    expect(harness.resetProcessingToPending).toHaveBeenCalledTimes(2);
    expect(harness.confirmClaimedMessages).not.toHaveBeenCalled();
  });
});

describe('ClaudeProvider observer effort (#8040)', () => {
  beforeEach(() => {
    sdkFixture.messages = [];
    capturedSdkOptions.length = 0;
  });

  afterEach(() => {
    delete process.env.CLAUDE_MEM_OBSERVER_EFFORT;
  });

  it('sends no effort while the setting is empty', async () => {
    const session = createSession();
    await createHarness(session).provider.startSession(session);
    expect(capturedSdkOptions).toHaveLength(1);
    expect('effort' in capturedSdkOptions[0]).toBe(false);
  });

  it('keeps the effort when a rejection strips the thinking param', async () => {
    process.env.CLAUDE_MEM_OBSERVER_EFFORT = 'low';
    const session = createSession();
    const harness = createHarness(session);
    sdkFixture.messages = [thinkingRejectedResultFrame()];

    await harness.provider.startSession(session);
    expect(capturedSdkOptions[0].effort).toBe('low');
    expect(session.observerThinkingStripped).toBe(true);

    const nextOptions = await runNextGeneration(harness.provider, session);
    expect('thinking' in nextOptions).toBe(false);
    expect(nextOptions.effort).toBe('low');
  });

  it('applies a changed value to the next generation of the same provider', async () => {
    process.env.CLAUDE_MEM_OBSERVER_EFFORT = 'low';
    const session = createSession();
    const { provider } = createHarness(session);
    await provider.startSession(session);
    expect(capturedSdkOptions[0].effort).toBe('low');

    process.env.CLAUDE_MEM_OBSERVER_EFFORT = 'high';
    expect((await runNextGeneration(provider, session)).effort).toBe('high');
  });

  it('treats an unrecognized value as empty', async () => {
    process.env.CLAUDE_MEM_OBSERVER_EFFORT = 'ultra';
    const session = createSession();
    await createHarness(session).provider.startSession(session);
    expect('effort' in capturedSdkOptions[0]).toBe(false);
  });
});
