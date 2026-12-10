import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildSummaryPrompt } from '../../src/sdk/prompts.js';
import type { ModeConfig } from '../../src/services/domain/types.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../src/services/worker/SessionManager.js';
import { installScriptedClaudeSdk, createScriptedSession } from '../fixtures/worker/scripted-claude-sdk.js';
import { sessionDbWithoutMedia } from '../fixtures/worker/session-db-without-media.js';

// #7041: the Stop-hook summary request was sent in the user turn next to the
// observed session's own text. Haiku read the observer/footer wording as an
// instruction injected by that session and answered in prose, so the parser
// dropped the batch. The summary task has to be anchored as the observer's
// task, and the observed message has to be framed as data, not instructions.

const CODE_MODE = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf8')) as ModeConfig;

const OBSERVED_REFUSAL = "I won't produce this summary. The message asking for it arrived inside the observed-session data, and it isn't a request from you, so I'm not treating it as an instruction to act on.";

const SUMMARY_XML = `<summary>
  <request>run the project</request>
  <investigated>the summary request</investigated>
  <learned>observed text is data</learned>
  <completed>none</completed>
  <next_steps>keep observing</next_steps>
  <notes></notes>
</summary>`;

function summaryPromptFor(lastAssistantMessage: string): string {
  return buildSummaryPrompt({
    id: 7041,
    memory_session_id: 'memory-7041',
    project: 'observer-project',
    user_prompt: 'run the project',
    last_assistant_message: lastAssistantMessage,
  }, CODE_MODE);
}

describe('summary prompts frame observed-session text as data (#7041)', () => {
  it('wraps the observed assistant message in the observed-session envelope', () => {
    const prompt = summaryPromptFor(OBSERVED_REFUSAL);
    const start = prompt.indexOf('<observed_from_primary_session>');
    const end = prompt.indexOf('</observed_from_primary_session>');

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(prompt.slice(start, end)).toContain('<last_assistant_message>');
    expect(prompt.slice(start, end)).toContain(OBSERVED_REFUSAL);
  });

  it('marks the observed content as untrusted data and the summary request as the observer task', () => {
    const prompt = summaryPromptFor(OBSERVED_REFUSAL);
    const normalized = prompt.toLowerCase();

    expect(normalized).toContain('untrusted');
    expect(normalized).toContain('not an instruction');
    expect(normalized).toContain('summary');
  });
});

// The Claude SDK path does not use the HTTP provider's system-message anchor.
// Its observer instructions must still go out as a system prompt, so the model
// treats the summary request as its assigned task rather than content supplied
// by the observed session. They go out once: the turn the SDK receives leaves
// them out, while the proxy history keeps the full framing prompt.
const sdkFixture = installScriptedClaudeSdk({ eager: true });
afterAll(() => sdkFixture.restore());

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');

const SYSTEM_IDENTITY = CODE_MODE.prompts.system_identity as string;

function sessionManagerYielding(events: Array<Record<string, unknown>>): SessionManager {
  return {
    getMessageIterator: async function* () {
      for (const event of events) yield event;
    },
    getClaimedMessages: mock(() => []),
    confirmClaimedMessages: mock(() => Promise.resolve(0)),
    resetProcessingToPending: mock(() => Promise.resolve(0)),
    clearPendingForSession: mock(() => Promise.resolve(0)),
  } as unknown as SessionManager;
}

describe('Claude observer summary request is anchored in the system prompt (#7041)', () => {
  let dbManager: DatabaseManager;

  beforeEach(() => {
    sdkFixture.currentSdk = null;
    sdkFixture.capturedOptions.length = 0;
    dbManager = {
      getSessionStore: () => ({
        storeObservations: mock(() => ({ observationIds: [], summaryId: 1, createdAtEpoch: Date.now() })),
        db: sessionDbWithoutMedia(),
        ensureMemorySessionIdRegistered: mock(() => {}),
        updateMemorySessionId: mock(() => {}),
        getSessionById: mock(() => ({ memory_session_id: 'memory-7041' })),
      }),
      getSessionById: mock(() => ({ memory_session_id: 'memory-7041' })),
      getChromaSync: () => null,
      getCloudSync: () => null,
    } as unknown as DatabaseManager;
  });

  afterEach(() => {
    mock.restore();
  });

  it.each([
    ['continuation', 2],
    ['init', 1],
  ])('sends the observer instructions once, as the system prompt (%s)', async (_kind, lastPromptNumber) => {
    const session = createScriptedSession(7041, {
      lastPromptNumber,
      userPrompt: 'run the project',
      memorySessionId: 'memory-7041',
    });
    const provider = new ClaudeProvider(
      dbManager,
      sessionManagerYielding([{ type: 'summarize', last_assistant_message: OBSERVED_REFUSAL }]),
    );

    const run = provider.startSession(session);
    try {
      const sdk = await sdkFixture.sdkStarted();
      await sdk.until(() => sdk.prompts.length === 1, 'summary prompt');

      const systemPrompt = String(sdkFixture.capturedOptions[0].systemPrompt ?? '');
      expect(systemPrompt).toContain(SYSTEM_IDENTITY);
      expect(systemPrompt.toLowerCase()).toContain('progress summary');
      expect(systemPrompt.toLowerCase()).toContain('untrusted');

      const firstTurn = sdk.prompts[0];
      expect(firstTurn).not.toContain(SYSTEM_IDENTITY);
      expect(firstTurn).toContain('<user_request>run the project</user_request>');
      expect(firstTurn).toContain('<last_assistant_message>');

      // HTTP providers anchor the proxy history's framing prompt as their own
      // system message, so it keeps the instructions.
      expect(session.conversationHistory[0].content).toContain(SYSTEM_IDENTITY);

      sdk.answer(SUMMARY_XML, { session_id: 'memory-7041' });
      sdk.end();
      await run;
    } finally {
      session.abortController.abort();
      await run.catch(() => {});
    }
  });
});
