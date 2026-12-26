import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rmSync } from 'fs';
import { join } from 'path';
import { installScriptedClaudeSdk, type FakeSdk } from '../fixtures/worker/scripted-claude-sdk.js';
import { sessionDbWithoutMedia } from '../fixtures/worker/session-db-without-media.js';

// What happens after a batch has used both of its paid sends, through the real
// routes, runner, providers and buffer. Only the Claude SDK and fetch are faked.
// docs/architecture/observer-lifecycle.md: such a batch is never resent, on any
// provider, and live work behind it goes on.

const sdkFixture = installScriptedClaudeSdk({ eager: true, endOnInputDone: false, startTimeoutMs: 5_000 });

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');
const { OpenRouterProvider } = await import('../../src/services/worker/OpenRouterProvider.js');
const { SessionManager } = await import('../../src/services/worker/SessionManager.js');
const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
const { getQuotaCooldown, isQuotaCooldownActive, resetQuotaCooldownsForTesting } = await import('../../src/shared/quota-cooldown.js');
const { resetDependencyStatusesForTesting } = await import('../../src/shared/dependency-health.js');
const { setClaudeFallbackReadinessForTesting } = await import('../../src/shared/claude-fallback-readiness.js');
const { resetQuotaFallbackStateForTesting } = await import('../../src/services/worker/provider-dispatch.js');
const { readObserverHealth, renderObserverHealthWarning, isObserverUnhealthy } = await import('../../src/shared/observer-health.js');

const { paths } = await import('../../src/shared/paths.js');

/** In the throwaway data directory tests/preload.ts sets up. */
const healthPath = join(paths.dataDir(), 'observer-health.json');
const SKIP_REPLY = '<skip_summary reason="noise" />';
const ENV_KEYS = ['CLAUDE_MEM_PROVIDER', 'CLAUDE_MEM_OPENROUTER_BASE_URL', 'CLAUDE_MEM_OPENROUTER_API_KEY',
  'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER', 'CLAUDE_MEM_TIER_ROUTING_ENABLED', 'CLAUDE_MEM_OBSERVE_BARE_PROMPTS'] as const;

let savedEnv: Record<string, string | undefined>;
let endLiveSessions: Array<() => Promise<void>>;
let nextSessionId = 8100;
const realFetch = globalThis.fetch;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  rmSync(healthPath, { force: true });
  process.env.CLAUDE_MEM_OBSERVE_BARE_PROMPTS = 'false';
  process.env.CLAUDE_MEM_TIER_ROUTING_ENABLED = 'false';
  sdkFixture.currentSdk = null;
  endLiveSessions = [];
  resetQuotaCooldownsForTesting();
  resetDependencyStatusesForTesting();
  resetQuotaFallbackStateForTesting();
});

afterEach(async () => {
  // Delete, not just abort: a session between two generations has nothing to
  // abort, and its resume timer would start a query inside the next test and
  // take over sdkFixture.currentSdk.
  for (const endSession of endLiveSessions) await endSession();
  globalThis.fetch = realFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
  rmSync(healthPath, { force: true });
});

afterAll(() => sdkFixture.restore());

function build() {
  const sessionDbId = ++nextSessionId;
  const dbManager = {
    getSessionById: () => ({
      content_session_id: `content-${sessionDbId}`, memory_session_id: null, project: 'observer-project',
      platform_source: 'claude', user_prompt: 'go', observed_model: null, observed_billing: null,
    }),
    getSessionStore: () => ({
      db: sessionDbWithoutMedia(),
      getPromptNumberFromUserPrompts: () => 1,
      ensureMemorySessionIdRegistered: (_id: number, memoryId: string) => memoryId,
      updateMemorySessionId: () => {},
      storeObservations: () => ({ observationIds: [1], summaryId: null, createdAtEpoch: Date.now() }),
      linkToolUsesToObservation: () => 0,
      markCommittedToolUses: () => {},
    }),
    getCloudSync: () => null,
  } as never;
  const sessionManager = new SessionManager(dbManager);
  const session = sessionManager.initializeSession(sessionDbId, 'go', 1);
  endLiveSessions.push(() => sessionManager.deleteSession(sessionDbId));
  const routes = new SessionRoutes(
    sessionManager, dbManager,
    new ClaudeProvider(dbManager, sessionManager) as never,
    { startSession: async () => {} } as never,
    new OpenRouterProvider(dbManager, sessionManager) as never,
    {} as never, {} as never,
    { finalizeSession: async () => {} } as never,
  ) as unknown as { ensureGeneratorRunning(id: number, source: string): Promise<void> };
  const buffer = sessionManager.getMessageBuffer();
  let step = 0;
  return {
    session,
    pending: () => buffer.getPendingCount(sessionDbId),
    parked: () => buffer.getParkedMessages(sessionDbId).length,
    /** One captured tool event, then the start every captured event asks for. */
    capture: async () => {
      const command = `step ${step++} end`;
      await sessionManager.queueObservation(sessionDbId, {
        tool_name: 'Bash', tool_input: { command }, tool_response: 'x', prompt_number: 2, toolUseId: `t-${sessionDbId}-${step}`,
      });
      await routes.ensureGeneratorRunning(sessionDbId, 'observation');
    },
    /** The start a transport resume asks for: buffered work only, no new event. */
    resume: () => routes.ensureGeneratorRunning(sessionDbId, 'transport-resume'),
  };
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  // Under bun's 5 s test limit, so a stuck wait names itself and the test's
  // finally stops its responder before the next test starts.
  const deadline = Date.now() + 4_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** Every prompt the fake Claude receives, each answered by `react`. */
function answerClaude(react: (sdk: FakeSdk) => void) {
  const prompts: string[] = [];
  const answered = new Map<FakeSdk, number>();
  const timer = setInterval(() => {
    const sdk = sdkFixture.currentSdk;
    if (!sdk) return;
    const seen = answered.get(sdk) ?? 0;
    if (sdk.prompts.length <= seen) return;
    answered.set(sdk, seen + 1);
    prompts.push(sdk.prompts[seen]);
    react(sdk);
  }, 2);
  return { prompts, stop: () => clearInterval(timer) };
}

describe('a batch whose paid sends are spent', () => {
  it('is not sent to the Claude fallback after two gateway answers without XML, and the next batch is', async () => {
    Object.assign(process.env, {
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
      CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_0123456789abcdef01234567',
      CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: '',
    });
    const previousReadiness = setClaudeFallbackReadinessForTesting(() => true);
    const gatewayBodies: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      const body = String(init?.body ?? '');
      if (!body.includes('"messages"')) return Response.json({ data: [] });
      gatewayBodies.push(body);
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'I will wait for more work.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }) as typeof fetch;
    const claude = answerClaude(sdk => sdk.answer(SKIP_REPLY));
    try {
      const h = build();
      await h.capture();
      await until(() => h.parked() === 1 && h.session.generatorPromise === null, 'the spent batch parked');
      // Long enough for a wrongly scheduled resume to reach Claude.
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(gatewayBodies.filter(body => body.includes('step 0 end'))).toHaveLength(2);
      expect(claude.prompts).toEqual([]);
      expect(h.pending()).toBe(0);
      const hold = getQuotaCooldown('openrouter');
      expect(hold?.window).toBe('unavailable');
      expect(isQuotaCooldownActive('openrouter', hold!.armedAtMs + 89_999)).toBe(true);
      expect(isQuotaCooldownActive('openrouter', hold!.armedAtMs + 90_001)).toBe(false);

      await h.capture();
      await until(() => claude.prompts.length === 1 && h.pending() === 0, 'the next batch answered by Claude');
      expect(claude.prompts[0]).toContain('step 1 end');
      expect(claude.prompts[0]).not.toContain('step 0 end');
      expect(gatewayBodies).toHaveLength(2);
    } finally {
      claude.stop();
      setClaudeFallbackReadinessForTesting(previousReadiness);
    }
  });

  // The LiteLLM envelope is a billed output failure, so each batch gets one send.
  for (const { name, replies, held } of [
    { name: 'two in a row hold the provider and move new work to Claude', replies: ['failure', 'failure'], held: true },
    { name: 'an answer in between starts the count again', replies: ['failure', 'answer', 'failure'], held: false },
  ] as const) {
    it(`billed output failures are never resent: ${name}`, async () => {
      Object.assign(process.env, {
        CLAUDE_MEM_PROVIDER: 'openrouter',
        CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
        CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_0123456789abcdef01234567',
        CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: '',
      });
      const previousReadiness = setClaudeFallbackReadinessForTesting(() => true);
      const gatewayBodies: string[] = [];
      globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
        const body = String(init?.body ?? '');
        if (!body.includes('"messages"')) return Response.json({ data: [] });
        const reply = replies[gatewayBodies.push(body) - 1];
        return reply === 'failure'
          ? Response.json({ error: { code: 200, message: 'Unable to get json response - Expecting value: line 45 column 1' } })
          : Response.json({ choices: [{ message: { role: 'assistant', content: SKIP_REPLY }, finish_reason: 'stop' }] });
      }) as typeof fetch;
      const claude = answerClaude(sdk => sdk.answer(SKIP_REPLY));
      try {
        const h = build();
        for (let sent = 1; sent <= replies.length; sent++) {
          await h.capture();
          await until(() => gatewayBodies.length === sent && h.pending() === 0 && h.session.claimedMessageIds.length === 0, `batch ${sent} settled`);
        }
        expect(getQuotaCooldown('openrouter')?.window ?? null).toBe(held ? 'unavailable' : null);
        expect(claude.prompts).toEqual([]);

        await h.capture();
        if (held) {
          await until(() => claude.prompts.length === 1 && h.pending() === 0, 'the next batch answered by Claude');
          expect(claude.prompts[0]).toContain(`step ${replies.length} end`);
          expect(claude.prompts[0]).not.toContain('step 0 end');
        } else {
          await until(() => gatewayBodies.length === replies.length + 1 && h.pending() === 0, 'the next batch answered by the gateway');
          expect(claude.prompts).toEqual([]);
        }
        expect(gatewayBodies).toHaveLength(held ? replies.length : replies.length + 1);
      } finally {
        claude.stop();
        setClaudeFallbackReadinessForTesting(previousReadiness);
      }
    });
  }

  it('still raises the session-start warning when every turn of the observer fails without text', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'claude';
    const claude = answerClaude(sdk => sdk.failTurn());
    const failures = () => readObserverHealth(healthPath)?.consecutiveFailures ?? 0;
    try {
      const h = build();
      for (let batch = 0; batch < 3; batch++) {
        await h.capture();
        await until(() => failures() === batch + 1, `failure ${batch + 1} recorded`);
        expect(claude.prompts.filter(prompt => prompt.includes(`step ${batch} end`))).toHaveLength(2);
      }
      const health = readObserverHealth(healthPath);
      expect(isObserverUnhealthy(health)).toBe(true);
      expect(renderObserverHealthWarning(health!)).toContain('gave no usable output for a queued batch in two tries');
      expect(claude.prompts).toHaveLength(6);
    } finally {
      claude.stop();
    }
  });

  it('reports a failure when a silent exit and one unusable answer used both sends', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'claude';
    let turn = 0;
    const claude = answerClaude(sdk => (turn++ === 0 ? sdk.end() : sdk.answer('I will wait for more work.')));
    try {
      const h = build();
      await h.capture();
      await until(() => h.session.generatorPromise === null && claude.prompts.length === 1, 'the first generation ended');
      // No second event: its batch would fail too, and the count could pass 1
      // between two polls.
      await h.resume();
      await until(() => readObserverHealth(healthPath)?.consecutiveFailures === 1, 'the failure recorded');
      expect(claude.prompts.filter(prompt => prompt.includes('step 0 end'))).toHaveLength(2);
    } finally {
      claude.stop();
    }
  });

  it('does not count "Prompt is too long" as a paid send', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'claude';
    let turn = 0;
    const claude = answerClaude(sdk => {
      turn += 1;
      if (turn === 1) sdk.end();
      else sdk.answer(turn === 2 ? 'Prompt is too long' : SKIP_REPLY);
    });
    try {
      const h = build();
      await h.capture();
      await until(() => h.session.generatorPromise === null && claude.prompts.length === 1, 'the first generation ended');
      await h.capture();
      await until(() => h.pending() === 0, 'the batch answered after the recycle');
      expect(h.parked()).toBe(0);
      expect(claude.prompts.filter(prompt => prompt.includes('step 0 end'))).toHaveLength(3);
    } finally {
      claude.stop();
    }
  });
});
