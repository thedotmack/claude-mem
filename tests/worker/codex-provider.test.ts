import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { CodexProvider, classifyCodexError, CODEX_EXIT_REPORT_LINES, isCodexModelRefusal, resolveCodexFallbackModel } from '../../src/services/worker/CodexProvider.js';
import { logger } from '../../src/utils/logger.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { CodexAppServerClient, CODEX_SETUP_REQUIRED_CODE } from '../../src/services/worker/CodexAppServerClient.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { validateSettings } from '../../src/services/worker/http/routes/settings-validation.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ClassifiedProviderError, CODEX_LOGIN_REQUIRED_CODE } from '../../src/services/worker/provider-errors.js';
import { getSelectedProvider, selectProviderForGenerator } from '../../src/services/worker/provider-dispatch.js';
import {
  getQuotaCooldown,
  recordAuthCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
  QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS,
} from '../../src/shared/quota-cooldown.js';
import {
  CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS,
  clearDependencyStatus,
  getDependencyStatus,
  recordCodexCliSetupRequired,
} from '../../src/shared/dependency-health.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { processAgentResponse } from '../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { sessionDbWithoutMedia } from '../fixtures/worker/session-db-without-media.js';
import { readObserverHealth } from '../../src/shared/observer-health.js';
import { observerHealthWarning } from '../../src/services/context/ContextBuilder.js';

const config = { apiKey: 'native', model: '', reasoningEffort: null, codexPath: 'codex' };

function stubCompletedAppServerTurns(provider: any, contents: Array<string | null>): string[] {
  const methods: string[] = [];
  let turn = 0;
  for (const client of provider.appServer.clients) {
    client.ensureStarted = async () => {};
    client.workspace = 'private-test-workspace';
    client.readInheritedMcpServerNames = async () => [];
    client.attestMcpServersDisabled = async () => {};
    client.request = async (method: string) => {
      methods.push(method);
      if (method === 'thread/start') return { thread: { id: `thread-${turn + 1}` }, instructionSources: [] };
      if (method === 'turn/start') {
        const content = contents[turn++];
        return { turn: { id: `turn-${turn}`, status: 'completed', items: content === null ? [] : [
          { type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ content }) },
        ] } };
      }
      if (method === 'thread/unsubscribe') return {};
      throw new Error(`Unexpected request: ${method}`);
    };
  }
  return methods;
}
let savedProvider: string | undefined;
let savedMaxConcurrentAgents: string | undefined;
beforeEach(() => {
  savedProvider = process.env.CLAUDE_MEM_PROVIDER;
  savedMaxConcurrentAgents = process.env.CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS;
  process.env.CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS = '2';
  process.env.CLAUDE_MEM_PROVIDER = 'codex';
  resetQuotaCooldownsForTesting();
  clearDependencyStatus('codex_cli');
});
afterEach(() => {
  resetQuotaCooldownsForTesting();
  clearDependencyStatus('codex_cli');
  if (savedProvider === undefined) delete process.env.CLAUDE_MEM_PROVIDER;
  else process.env.CLAUDE_MEM_PROVIDER = savedProvider;
  if (savedMaxConcurrentAgents === undefined) delete process.env.CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS;
  else process.env.CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS = savedMaxConcurrentAgents;
});

let nextSessionId = 710;
function session(): ActiveSession {
  const id = nextSessionId++;
  return { sessionDbId: id, contentSessionId: `codex-test-${id}`, memorySessionId: `codex-test-${id}`, project: 'test',
    platformSource: 'codex', userPrompt: 'Remember the change', abortController: new AbortController(),
    generatorPromise: null, lastPromptNumber: 1, startTime: Date.now(), cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0, earliestPendingTimestamp: 1, claimedMessageIds: [1], conversationHistory: [],
    currentProvider: null, consecutiveRestarts: 0, consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0, lastGeneratorActivity: Date.now() } as ActiveSession;
}

/** Ages a recorded codex_cli status past its recheck window. */
function ageCodexSetupStatus(): void {
  const status = getDependencyStatus('codex_cli');
  if (status) status.recordedAtMs = Date.now() - CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS - 1;
}

function harness(startSession: (s: ActiveSession) => Promise<void>) {
  const s = session();
  const reset = mock(async () => 1);
  const other = mock(async () => {});
  const finalize = mock(async () => {});
  const scheduleTransportResume = mock(() => {});
  const discard = mock(() => 1);
  const codex = mock(startSession);
  const manager = { getSession: () => s, resetProcessingToPending: reset, discardBufferedWork: discard,
    getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
    clearTransportResume: mock(() => {}), scheduleTransportResume,
    removeSessionImmediate: mock(() => {}) };
  const routes = new SessionRoutes(manager as any, {} as any, { startSession: other } as any,
    { startSession: other } as any, { startSession: other } as any, {} as any, {} as any,
    { finalizeSession: finalize } as any, { startSession: codex } as any);
  return { s, routes, codex, other, reset, finalize, scheduleTransportResume, discard };
}

/** A generator that fails the way the real provider does: through its handleSessionError. */
function failingLikeCodex(error: ClassifiedProviderError) {
  const provider = new CodexProvider(null as any, null as any) as any;
  return async (s: ActiveSession) => provider.handleSessionError(error, s);
}

describe('Codex provider integration', () => {
  const observation = `<observation><type>bugfix</type><title>Preserve quota pause</title>
    <subtitle>Concurrent storage</subtitle><narrative>Storage preserves newer quota failures.</narrative>
    <facts><fact>Two turns can finish out of order.</fact></facts>
    <concepts><concept>problem-solution</concept></concepts>
    <files_read></files_read><files_modified></files_modified></observation>`;

  function storageHarness() {
    ModeManager.getInstance().loadMode('code');
    const store = mock(() => ({ observationIds: [1], summaryId: null, createdAtEpoch: 1 }));
    const confirm = mock(async () => 1);
    const db = { getSessionStore: () => ({ storeObservations: store,
      db: sessionDbWithoutMedia(), ensureMemorySessionIdRegistered: () => 'codex-test' }),
      getCloudSync: () => null };
    const manager = { getClaimedMessages: () => [], confirmClaimedMessages: confirm };
    const process = (text: string, s = session()) =>
      processAgentResponse(text, s, db as any, manager as any, undefined, 0, 1, 'Codex');
    return { store, confirm, process };
  }

  for (const failureBeforeSuccess of [true, false]) {
    it(`preserves concurrent quota refusal through valid observation storage (failure before success: ${failureBeforeSuccess})`, async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const pending: Array<{ options: any; resolve: (value: any) => void; reject: (error: unknown) => void }> = [];
      let expectedAdmissions = 2;
      let admitted!: () => void;
      let ready = new Promise<void>(resolve => { admitted = resolve; });
      for (const client of provider.appServer.clients) client.runTurn = (options: any) => {
        options.beforeSend();
        return new Promise((resolve, reject) => {
          pending.push({ options, resolve, reject });
          if (pending.length === expectedAdmissions) admitted();
        });
      };
      const earlier = provider.query([], config);
      const later = provider.query([], config).catch((error: unknown) => error);
      await ready;
      expect(pending).toHaveLength(2);
      const fail = async () => {
        const error = new Error('usage limit reached');
        pending[1].options.onFailure(error);
        pending[1].reject(error);
        expect(await later).toHaveProperty('kind', 'quota_exhausted');
      };
      if (failureBeforeSuccess) await fail();
      pending[0].resolve({ content: observation });
      const result = await earlier;
      if (!failureBeforeSuccess) await fail();
      const newer = getQuotaCooldown('codex');
      expect(newer).not.toBeNull();
      const h = storageHarness();
      await h.process(result.content, { ...session(), currentProvider: 'codex' });
      expect(h.store).toHaveBeenCalledTimes(1);
      expect((h.store.mock.calls[0] as any)[2]).toMatchObject([{ title: 'Preserve quota pause' }]);
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(getQuotaCooldown('codex')).toBe(newer);
      expect(tryAdmitQuotaProbe('codex').admitted).toBe(false);

      // Once the window has elapsed, the recovery probe clears the pause and stores its reply.
      recordQuotaExhausted('codex', 'usage limit reached', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1);
      expectedAdmissions = 3;
      ready = new Promise<void>(resolve => { admitted = resolve; });
      const recovery = provider.query([], config);
      await ready;
      pending[2].resolve({ content: observation });
      await h.process((await recovery).content, { ...session(), currentProvider: 'codex' });
      expect(h.store).toHaveBeenCalledTimes(2);
      expect(getQuotaCooldown('codex')).toBeNull();
    });
  }

  it('drops the Claude pause notice once Codex stores memory after CLAUDE_MEM_PROVIDER was switched to codex (#6372)', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'claude';
    recordQuotaExhausted('claude', 'weekly reserve guard', 'seven_day', undefined, undefined, 'subscription', {
      kind: 'limit_guard', window: 'seven_day', usagePercent: 93, thresholdPercent: 93,
    });
    expect(observerHealthWarning()).toContain('paused saving memories');

    process.env.CLAUDE_MEM_PROVIDER = 'codex';
    const h = storageHarness();
    await h.process(observation, { ...session(), currentProvider: 'codex' });
    expect(h.store).toHaveBeenCalledTimes(1);
    expect(readObserverHealth()?.quotaCooldown?.notice?.mainProvider).toBe('codex');
    expect(observerHealthWarning()).toBe('');
    // Only the notice is restated: the Claude breaker still holds Claude.
    expect(getQuotaCooldown('claude')).not.toBeNull();
  });

  for (const currentProvider of ['claude', 'gemini', 'openrouter', 'cmem-gateway'] as const) {
    it(`still clears ${currentProvider} cooldown after valid observation storage`, async () => {
      recordQuotaExhausted(currentProvider, 'fixture');
      const h = storageHarness();
      await h.process(observation, { ...session(), currentProvider });
      expect(h.store).toHaveBeenCalledTimes(1);
      expect(h.confirm).toHaveBeenCalledTimes(1);
      expect(getQuotaCooldown(currentProvider)).toBeNull();
    });
  }

  for (const [message, kind] of [
    ['usage limit reached', 'quota_exhausted'],
    ['unauthorized', 'auth_invalid'],
    ['Codex executable not found', 'setup_required'],
  ] as const) {
    it(`does not let a delayed ${kind} rejection undo a later successful probe`, async () => {
      const armed = () => kind === 'setup_required' ? getDependencyStatus('codex_cli') : getQuotaCooldown('codex');
      const age = () => {
        if (kind === 'setup_required') {
          const status = getDependencyStatus('codex_cli');
          if (status) status.recordedAtMs = Date.now() - CODEX_CLI_SETUP_RECHECK_COOLDOWN_MS - 1;
        } else {
          const state = getQuotaCooldown('codex');
          if (state) state.armedAtMs = Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1;
        }
      };
      const provider = new CodexProvider(null as any, null as any) as any;
      const failure = new Error(message);
      let rejectOld!: (error: unknown) => void;
      let sends = 0;
      let admitted!: () => void;
      const ready = new Promise<void>(resolve => { admitted = resolve; });
      for (const client of provider.appServer.clients) client.runTurn = (options: any) => {
        options.beforeSend();
        if (++sends === 1) {
          options.onFailure(failure);
          admitted();
          return new Promise((_, reject) => { rejectOld = reject; });
        }
        return Promise.resolve({ content: 'Recovered' });
      };
      const old = provider.query([], config).catch((error: unknown) => error);
      await ready;
      const published = armed();
      expect(published).not.toBeNull();
      age();
      await provider.query([], config);
      expect(armed()).toBeNull();
      // The first request's rejection lands after the probe: it was published
      // once, when it happened, and is not published again.
      rejectOld(failure);
      expect(await old).toHaveProperty('kind', kind);
      expect(armed()).toBeNull();
      await provider.query([], config);
      expect(sends).toBe(3);
      // A new failure arms a fresh window.
      for (const client of provider.appServer.clients) client.runTurn = async (options: any) => { options.onFailure(failure); throw failure; };
      await expect(provider.query([], config)).rejects.toMatchObject({ kind });
      expect(armed()).not.toBeNull();
      expect(armed()).not.toBe(published);
    });
  }

  // Never pay twice (Phase 1): a transient Codex fault (connection closed) is
  // ambiguous — the turn may have run — so it is no longer retried in place.
  // It surfaces as the transient pause; the session's transport resume and the
  // batch's paid-send budget decide about a resend. A refusal on the first send
  // still publishes its breaker.
  it('does not resend after an ambiguous transient attempt', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    let sends = 0;
    for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
      const failure = new Error(++sends === 1 ? 'connection closed' : 'usage limit reached');
      options.onFailure(failure);
      throw failure;
    };
    await expect(provider.query([], config)).rejects.toMatchObject({ kind: 'transient' });
    expect(sends).toBe(1);
  });

  it('accepts an empty structured initialization reply without retrying', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const methods = stubCompletedAppServerTurns(provider, ['']);
    const result = await provider.query([{ role: 'user', content: 'initialize' }], config);
    expect(result.content).toBe('');
    expect(methods.filter(method => method === 'turn/start')).toHaveLength(1);
  });

  // Never pay twice (Phase 1): a completed turn without an agent message was
  // billed, so it is an output failure, never resent. The session turn passes
  // it on as an empty reply (OpenAICompatibleProvider.queryObserverTurn, shared
  // with the HTTP providers).
  it('raises a completed app-server turn without an agent message as an output failure, without a second turn', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const methods = stubCompletedAppServerTurns(provider, [null, 'Recovered memory']);
    await expect(provider.query([{ role: 'user', content: 'input' }], config))
      .rejects.toMatchObject({ paidSendOutcome: 'output_failure' });
    expect(methods.filter(method => method === 'turn/start')).toHaveLength(1);
  });

  it('passes an output failure on to the session as an empty reply', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    stubCompletedAppServerTurns(provider, [null]);
    const s = session();
    s.conversationHistory = [{ role: 'user', content: 'input' }];
    const result = await provider.queryObserverTurn(s, config, undefined);
    expect(result.content).toBe('');
  });

  it('passes blank structured output on as the reply, without a second turn', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const methods = stubCompletedAppServerTurns(provider, [' ', '<observation/>']);
    const result = await provider.query([{ role: 'user', content: 'input' }], config);
    expect(result.content).toBe('');
    expect(methods.filter(method => method === 'turn/start')).toHaveLength(1);
  });

  it('cancels a compression request while the session signal remains active', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const sessionController = new AbortController();
    const compressionController = new AbortController();
    const c = { ...config, signal: sessionController.signal };
    let started!: () => void;
    let nativeSignal: AbortSignal | undefined;
    const ready = new Promise<void>(resolve => { started = resolve; });
    for (const client of provider.appServer.clients) client.runTurn = (options: any) => new Promise((_, reject) => {
      nativeSignal = options.signal;
      options.signal.addEventListener('abort', () => reject(new Error('compression aborted')), { once: true });
      started();
    });
    const result = provider.query([{ role: 'user', content: 'compress payload' }], c, compressionController.signal);
    await ready;
    compressionController.abort();
    await expect(result).rejects.toThrow('Aborted');
    expect(nativeSignal?.aborted).toBe(true);
    expect(sessionController.signal.aborted).toBe(false);
  });

  it('accepts Codex settings without changing the default provider or pinning a model', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    expect(defaults.CLAUDE_MEM_PROVIDER).toBe('claude');
    expect(defaults.CLAUDE_MEM_CODEX_MODEL).toBe('');
    expect(defaults.CLAUDE_MEM_CODEX_REASONING_EFFORT).toBe('low');
    expect(validateSettings({ CLAUDE_MEM_PROVIDER: 'codex' }).valid).toBe(true);
  });

  for (const [kind, pause] of [
    ['quota_exhausted', 'quota'], ['auth_invalid', 'auth'], ['rate_limit', 'rate_limit'], ['transient', 'transport'],
  ] as const) {
    it(`pauses on ${kind}, keeps Codex selected and ${kind === 'quota_exhausted' || kind === 'auth_invalid' ? 'discards' : 'preserves'} buffered work`, async () => {
      const h = harness(failingLikeCodex(new ClassifiedProviderError('fixture failure', { kind, cause: null })));
      await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'test');
      await h.s.generatorPromise;
      expect(h.codex).toHaveBeenCalledTimes(1);
      expect(h.other).not.toHaveBeenCalled();
      expect(h.finalize).not.toHaveBeenCalled();
      expect(h.s.pausedReason).toBe(pause);
      // Quota and auth discard pending inputs; other pauses keep the bounded live buffer.
      if (pause === 'quota' || pause === 'auth') expect(h.discard).toHaveBeenCalledWith(h.s.sessionDbId);
      else expect(h.discard).not.toHaveBeenCalled();
      expect(getSelectedProvider()).toBe('codex');
      expect(selectProviderForGenerator().provider).toBe('codex');
      expect(h.s.generatorPromise).toBeNull();
      // main's runner books each kind on the shared 'codex' breaker
      const cooldown = getQuotaCooldown('codex');
      if (kind === 'transient') {
        expect(cooldown).toBeNull();
        expect(h.scheduleTransportResume).toHaveBeenCalledTimes(1);
      } else {
        expect(cooldown).not.toBeNull();
        if (kind === 'auth_invalid') expect(cooldown?.cause).toBe('auth');
        if (kind === 'rate_limit') expect(cooldown?.window).toBe('rate_limit');
      }
    });
  }

  it('withholds starts during the breaker window and releases the probe after failure', async () => {
    const h = harness(failingLikeCodex(new ClassifiedProviderError('auth fixture', { kind: 'auth_invalid', cause: null })));
    recordQuotaExhausted('codex', 'fixture');
    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'test');
    expect(h.codex).not.toHaveBeenCalled();
    // The withheld start skips the work it found rather than holding it for the reset.
    expect(h.discard).toHaveBeenCalledTimes(1);
    expect(h.s.pausedReason).toBe('quota');
    recordQuotaExhausted('codex', 'fixture', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1);
    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'test');
    await h.s.generatorPromise;
    expect(h.codex).toHaveBeenCalledTimes(1);
    // the failed probe re-armed the breaker, and no claim outlived the run
    expect(getQuotaCooldown('codex')?.probeClaimId).toBeNull();
    expect(tryAdmitQuotaProbe('codex').admitted).toBe(false);
  });

  it('discards inputs across sessions during a missing login, even after the setup gate reopens', async () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-no-login-'));
    const client = new CodexAppServerClient({ nativeCodexHome: home });
    // No auth.json. Startup must fail before a child can run.
    let error: unknown;
    try {
      await client.runTurn({ codexPath: 'missing-codex-fixture', model: '', reasoningEffort: null,
        prompt: 'Summarize.', timeoutMs: 5000 });
    } catch (cause) {
      error = cause;
    } finally {
      await client.close();
      rmSync(home, { recursive: true, force: true });
    }
    expect(String(error)).toContain('No Codex ChatGPT login');
    const manager = new SessionManager({} as any);
    const buffer = manager.getMessageBuffer();
    const a = session();
    const b = session();
    for (const s of [a, b]) {
      s.claimedMessageIds = [];
      (manager as any).sessions.set(s.sessionDbId, s);
    }
    const enqueue = (s: ActiveSession, id: string) => buffer.enqueue(s.sessionDbId, {
      type: 'observation', tool_name: 'Bash', tool_input: { command: id }, tool_response: 'done', toolUseId: id,
    });
    const start = mock(failingLikeCodex(classifyCodexError(error)));
    const unused = { startSession: mock(async () => {}) } as any;
    const routes = new SessionRoutes(manager, {} as any, unused, unused, unused, {} as any, {} as any,
      { finalizeSession: mock(async () => {}) } as any, { startSession: start } as any);

    enqueue(a, 'before');
    await routes.ensureGeneratorRunning(a.sessionDbId, 'first');
    await a.generatorPromise;
    expect(getDependencyStatus('codex_cli')).not.toBeNull();
    enqueue(b, 'during');
    await routes.ensureGeneratorRunning(b.sessionDbId, 'second');
    expect(start).toHaveBeenCalledTimes(1);
    ageCodexSetupStatus();
    expect(manager.getResumableSessionIds()).toEqual([]);
    expect(manager.getResumableSessionIds(true)).toEqual([]);
    expect(manager.getDiscardedObserverInputCount()).toBe(2);
    expect(getQuotaCooldown('codex')).toBeNull();

    // A duplicate delivery after login stays suppressed. Only fresh work can start.
    enqueue(b, 'during');
    expect(buffer.getPendingCount(b.sessionDbId)).toBe(0);
    enqueue(b, 'fresh');
    expect(buffer.getPendingCount(b.sessionDbId)).toBe(1);
    start.mockImplementation(async () => {});
    await routes.ensureGeneratorRunning(b.sessionDbId, 'fresh');
    await b.generatorPromise;
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('pauses Codex starts after a setup failure and lets one recovery probe through after the window', async () => {
    const setup = new ClassifiedProviderError('Codex executable not found', { kind: 'setup_required', cause: null });
    const h = harness(failingLikeCodex(setup));
    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'first');
    await h.s.generatorPromise;
    expect(h.finalize).not.toHaveBeenCalled();
    expect(h.s.pausedReason).toBe('setup_required');
    expect(getDependencyStatus('codex_cli')?.message).toBe('Codex executable not found');
    expect(getQuotaCooldown('codex')).toBeNull();

    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'second');
    expect(h.codex).toHaveBeenCalledTimes(1);

    ageCodexSetupStatus();
    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'probe');
    await h.s.generatorPromise;
    expect(h.codex).toHaveBeenCalledTimes(2);
    // the failed probe started a fresh window
    await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'third');
    expect(h.codex).toHaveBeenCalledTimes(2);
    expect(h.finalize).not.toHaveBeenCalled();
    expect(h.other).not.toHaveBeenCalled();
  });

  it.each([
    ['missing CLI', 'ENOENT', 'setup_required'],
    ['missing login', CODEX_LOGIN_REQUIRED_CODE, 'auth'],
  ] as const)('withholds requests queued behind a failed setup probe (%s)', async (message, code, pause) => {
    const provider = new CodexProvider(null as any, null as any) as any;
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const starts = mock(async () => { await blocked; throw Object.assign(new Error(message), { code }); });
    // Keep the real pool, client queues and failure callback; only replace process startup.
    for (const client of provider.appServer.clients) client.ensureStarted = starts;
    const runs = Array.from({ length: 3 }, () => harness(async s => {
      const c = { ...config };
      provider.prepareSessionExtras(s, c);
      try {
        await provider.query([{ role: 'user', content: 'input' }], c);
      } catch (error) {
        provider.handleSessionError(error, s);
      }
    }));
    try {
      for (const h of runs) await h.routes.ensureGeneratorRunning(h.s.sessionDbId, 'queued');
      release();
      await Promise.all(runs.map(h => h.s.generatorPromise));
      // Two pool slots were already starting; the request queued behind them is withheld.
      expect(starts).toHaveBeenCalledTimes(2);
      expect(getDependencyStatus('codex_cli')).not.toBeNull();
      expect(getQuotaCooldown('codex')).toBeNull();
      for (const h of runs) {
        expect(h.s.pausedReason).toBe(pause);
        expect(h.discard).toHaveBeenCalledTimes(pause === 'auth' ? 1 : 0);
        expect(h.finalize).not.toHaveBeenCalled();
        expect(h.other).not.toHaveBeenCalled();
      }
      ageCodexSetupStatus();
      await runs[0].routes.ensureGeneratorRunning(runs[0].s.sessionDbId, 'recovery');
      await runs[0].s.generatorPromise;
      expect(starts).toHaveBeenCalledTimes(3);
    } finally {
      release();
      await provider.close();
    }
  });

  it('clears the breaker and the setup status when a request is served', async () => {
    recordQuotaExhausted('codex', 'fixture', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1);
    recordCodexCliSetupRequired('fixture');
    ageCodexSetupStatus();
    const provider = new CodexProvider(null as any, null as any) as any;
    for (const client of provider.appServer.clients) client.runTurn = mock(async (options: any) => { options.beforeSend(); return { content: '' }; });
    await provider.query([{ role: 'user', content: 'probe' }], config);
    expect(getQuotaCooldown('codex')).toBeNull();
    expect(getDependencyStatus('codex_cli')).toBeNull();
  });

  for (const [arm, kind] of [
    [() => recordQuotaExhausted('codex', 'usage limit fixture'), 'quota_exhausted'],
    [() => recordAuthCooldown('codex', 'login fixture'), 'auth_invalid'],
    [() => recordCodexCliSetupRequired('setup fixture'), 'setup_required'],
  ] as const) {
    it(`does not send a queued request once another request armed ${kind}`, async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      let release!: () => void;
      const queued = new Promise<void>(resolve => { release = resolve; });
      let sends = 0;
      for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
        await queued;
        try {
          options.beforeSend();
        } catch (error) {
          options.onFailure(error);
          throw error;
        }
        sends++;
        return { content: '' };
      };
      const result = provider.query([{ role: 'user', content: 'input' }], config);
      arm();
      const armedAt = getQuotaCooldown('codex')?.armedAtMs;
      release();
      await expect(result).rejects.toMatchObject({ kind });
      expect(sends).toBe(0);
      // the withheld request repeats a known refusal; it does not re-arm the breaker
      expect(getQuotaCooldown('codex')?.armedAtMs).toBe(armedAt);
    });
  }

  it('sends once the breaker window has elapsed (the probe is not withheld)', async () => {
    recordQuotaExhausted('codex', 'fixture', undefined, Date.now() - QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS - 1);
    const provider = new CodexProvider(null as any, null as any) as any;
    const sends = mock(async (options: any) => { options.beforeSend(); return { content: '<observation/>' }; });
    for (const client of provider.appServer.clients) client.runTurn = sends;
    await provider.query([{ role: 'user', content: 'input' }], config);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(getQuotaCooldown('codex')).toBeNull();
  });

  it('forwards all conversation text and accepts successful quota-related prose', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const turn = mock(async () => ({ content: 'The application session limit is configurable.', inputTokens: 10, outputTokens: 4 }));
    for (const client of provider.appServer.clients) client.runTurn = turn;
    const history = [{ role: 'user', content: 'observation input' }, { role: 'assistant', content: 'prior observation' }, { role: 'user', content: 'summary request' }];
    const result = await provider.query(history, config);
    for (const message of history) expect((turn.mock.calls[0] as any)[0].prompt).toContain(message.content);
    expect(result.content).toContain('session limit');
    expect(getQuotaCooldown('codex')).toBeNull();
    expect(provider.buildLastUsage(result)).toEqual({ input: 10, output: 4 });
    const close = mock(async () => {});
    provider.appServer.close = close;
    await provider.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  for (const [stage, charged] of [['thread/start', 0], ['turn/start', 1]] as const) {
    it(`charges ${charged} paid sends when a hook runs during ${stage}`, async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const sent = stubCompletedAppServerTurns(provider, ['unused']);
      for (const client of provider.appServer.clients) {
        const answer = client.request;
        client.request = (method: string) => {
          if (method !== stage) return answer(method);
          sent.push(method);
          return new Promise((resolve, reject) => {
            client.pending.set(1, { resolve, reject });
            client.handleNotification('hook/started', { run: { status: 'running' } });
          });
        };
      }
      const { PaidSendBudget } = await import('../../src/services/worker/paid-send-budget.js');
      const budget = new PaidSendBudget(1, 2);
      const error = await provider.query([{ role: 'user', content: 'input' }], config, undefined, undefined, budget)
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({ kind: 'setup_required' });
      expect(sent.filter(method => method === stage)).toHaveLength(1);
      expect(budget.spentPaidSends).toBe(charged);
      await provider.close();
    });
  }

  it('uses the shared LLM deadline, or the caller\'s own (the field pass)', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const turn = mock(async () => ({ content: 'ok' }));
    for (const client of provider.appServer.clients) client.runTurn = turn;
    const savedTimeout = process.env.CLAUDE_MEM_LLM_TIMEOUT_MS;
    process.env.CLAUDE_MEM_LLM_TIMEOUT_MS = '45000';
    try {
      await provider.query([{ role: 'user', content: 'input' }], config);
      await provider.query([{ role: 'user', content: 'condense' }], config, undefined, 9000);
    } finally {
      if (savedTimeout === undefined) delete process.env.CLAUDE_MEM_LLM_TIMEOUT_MS;
      else process.env.CLAUDE_MEM_LLM_TIMEOUT_MS = savedTimeout;
    }
    expect((turn.mock.calls[0] as any)[0].timeoutMs).toBe(45000);
    expect((turn.mock.calls[1] as any)[0].timeoutMs).toBe(9000);
  });

  it('retires only a deadline-stalled client before its next job, without resending', async () => {
    process.env.CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS = '1';
    const provider = new CodexProvider(null as any, null as any) as any;
    expect(provider.appServer.clients).toHaveLength(1);
    const client = provider.appServer.clients[0];
    const order: string[] = [];
    client.recycle = mock(async () => {
      await Bun.sleep(10);
      order.push('retired');
    });
    client.runTurn = mock(async ({signal}: any) => {
      if (order.length) {
        order.push('next');
        return { content: 'ok' };
      }
      order.push('stalled');
      return new Promise((_, reject) => signal.addEventListener('abort',
        () => reject(new Error('Codex app-server turn aborted')), { once: true }));
    });
    const { PaidSendBudget } = await import('../../src/services/worker/paid-send-budget.js');
    const budget = new PaidSendBudget(1, 2);
    const first = provider.query([{ role: 'user', content: 'input' }], config, undefined, 30, budget);
    const next = provider.query([{ role: 'user', content: 'next' }], config);
    await expect(first).rejects.toThrow('deadline');
    await next;
    expect(order).toEqual(['stalled', 'retired', 'next']);
    expect(client.runTurn).toHaveBeenCalledTimes(2);
    expect(budget.spentPaidSends).toBe(1);
    await provider.close();
  });

  for (const source of ['session', 'caller'] as const) {
    it(`cancels the native request when the ${source} signal aborts`, async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const s = session();
      const c = { ...config };
      provider.prepareSessionExtras(s, c);
      const caller = new AbortController();
      const recycled = mock(async () => {});
      for (const client of provider.appServer.clients) client.recycle = recycled;
      let started!: () => void;
      let nativeSignal: AbortSignal | undefined;
      const ready = new Promise<void>(resolve => { started = resolve; });
      for (const client of provider.appServer.clients) client.runTurn = (options: any) => new Promise((_, reject) => {
        nativeSignal = options.signal;
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        started();
      });
      const result = provider.query([{ role: 'user', content: 'input' }], c, caller.signal);
      await ready;
      if (source === 'session') s.abortController.abort(new Error('stopped'));
      else caller.abort(new Error('field deadline'));
      await expect(result).rejects.toThrow('Aborted');
      expect(nativeSignal?.aborted).toBe(true);
      expect(recycled).not.toHaveBeenCalled();
    });
  }

  for (const [error, kind] of [
    [new Error('Codex executable not found'), 'setup_required'],
    [Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }), 'setup_required'],
    [Object.assign(new Error('auth file readable by others'), { code: CODEX_SETUP_REQUIRED_CODE }), 'setup_required'],
    [new Error('not logged in'), 'auth_invalid'],
    [new Error('usage limit reached'), 'quota_exhausted'], [new Error('429 rate limit'), 'rate_limit'],
    [new Error('context window exceeded'), 'context_overflow'], [new Error('connection closed'), 'transient'],
  ] as const) {
    it(`classifies "${error.message}" as ${kind}`, () => {
      expect(classifyCodexError(error).kind).toBe(kind);
    });
  }

  it('classifies SIGTERM exit as transient', () => {
    const error = Object.assign(
      new Error('Codex app-server exited with code null signal SIGTERM: graceful shutdown'),
      { exitCode: null, exitSignal: 'SIGTERM' },
    );
    expect(classifyCodexError(error).kind).toBe('transient');
  });

  it('classifies a 401 on an ordinary exit as auth_invalid', () => {
    const error = Object.assign(
      new Error('Codex app-server exited with code 1 signal null: authentication failed with 401 unauthorized'),
      { exitCode: 1, exitSignal: null },
    );
    expect(classifyCodexError(error).kind).toBe('auth_invalid');
  });

  // #5275 follow-up: an ordinary exit still quotes the lifetime stderr tail.
  // A 401 that is no longer in the trailing lines did not stop this process.
  describe('ordinary app-server exits read auth text only from the recent stderr tail', () => {
    const staleAuthLine = '2026-11-02T07:14:14.708504Z ERROR codex_api::endpoint::responses_websocket: authentication failed with 401 unauthorized';
    const benign = (index: number) =>
      `2026-11-02T07:20:${String(index % 60).padStart(2, '0')}Z ERROR codex_api::endpoint::responses_websocket: failed to connect to websocket: IO error: Connection reset by peer (os error 54)`;

    function ordinaryExit(lines: string[]): Error {
      return Object.assign(
        new Error(`Codex app-server exited with code 1 signal null: ${lines.join('\n')}`),
        { exitCode: 1, exitSignal: null },
      );
    }

    function authHeuristicLogs(warn: ReturnType<typeof spyOn>): Array<unknown[]> {
      return warn.mock.calls.filter((call: unknown[]) => String(call[1]).includes('text heuristic'));
    }

    /** Logger arguments, including Error.message, which JSON.stringify skips. */
    function argumentsContain(value: unknown, token: string, seen = new Set<object>()): boolean {
      if (typeof value === 'string') return value.includes(token);
      if (typeof value !== 'object' || value === null || seen.has(value)) return false;
      seen.add(value);
      if (value instanceof Error && (value.message.includes(token) || (value.stack?.includes(token) ?? false))) return true;
      return Object.values(value).some(nested => argumentsContain(nested, token, seen));
    }

    it('is not auth_invalid when the only 401 is above the recent tail', () => {
      const lines = [staleAuthLine, ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i))];
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(ordinaryExit(lines)).kind).toBe('transient');
        expect(authHeuristicLogs(warn)).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });

    it('is auth_invalid when a recent stderr line is an auth error, and logs the matched category', () => {
      const lines = [
        ...Array.from({ length: CODEX_EXIT_REPORT_LINES + 8 }, (_, i) => benign(i)),
        'not logged in',
        benign(0),
        benign(1),
      ];
      const error = ordinaryExit(lines);
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(error).kind).toBe('auth_invalid');
        // The close path classifies once to arm the breaker and again to throw.
        expect(classifyCodexError(error).kind).toBe('auth_invalid');
        const logs = authHeuristicLogs(warn);
        expect(logs).toHaveLength(1);
        expect(logs[0]?.[2]).toEqual({ match: 'not logged in' });
      } finally {
        warn.mockRestore();
      }
    });

    it('does not log a bearer token adjacent to a 401', () => {
      const token = 'cm-synthetic-bearer-7f3a9c2e1b';
      const lines = [
        ...Array.from({ length: 4 }, (_, i) => benign(i)),
        `401 Unauthorized Authorization: Bearer ${token}`,
      ];
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(ordinaryExit(lines)).kind).toBe('auth_invalid');
        const logs = authHeuristicLogs(warn);
        expect(logs).toHaveLength(1);
        expect(logs[0]?.[2]).toEqual({ match: '401' });
        expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
      } finally {
        warn.mockRestore();
      }
    });

    // The test above pads the token past the 500-character stored slice and
    // only calls classifyCodexError. A one-line 401 keeps the token inside
    // that slice, and onFailure stores and logs the classified message.
    it('does not keep a bearer token from an early auth failure in the message, cooldown, or logs', async () => {
      const token = 'cm-synthetic-bearer-7f3a9c2e1b';
      const failure = new Error(`401 Unauthorized Authorization: Bearer ${token}`);
      expect(failure.message).toContain(token);
      expect(failure.message.length).toBeLessThan(500);
      const provider = new CodexProvider(null as any, null as any) as any;
      const debug = spyOn(logger, 'debug').mockImplementation(() => {});
      const info = spyOn(logger, 'info').mockImplementation(() => {});
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      const errorLog = spyOn(logger, 'error').mockImplementation(() => {});
      try {
        for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
          options.onFailure(failure);
          throw failure;
        };
        const rejected = await provider.query([], config).catch((error: unknown) => error);
        expect(rejected).toBeInstanceOf(ClassifiedProviderError);
        const classified = rejected as ClassifiedProviderError;
        expect(classified.kind).toBe('auth_invalid');
        expect(classified.message).toContain('401');
        expect(classified.message).not.toContain(token);
        const cooldown = getQuotaCooldown('codex');
        expect(cooldown?.cause).toBe('auth');
        expect(cooldown?.message ?? '').not.toContain(token);
        expect(JSON.stringify(cooldown)).not.toContain(token);
        const calls = [debug, info, warn, errorLog].flatMap(spy => spy.mock.calls);
        expect(calls.some(call => String(call[1]).includes('pausing Codex requests'))).toBe(true);
        expect(calls.some(call => argumentsContain(call, token))).toBe(false);
      } finally {
        debug.mockRestore();
        info.mockRestore();
        warn.mockRestore();
        errorLog.mockRestore();
        await provider.close();
      }
    });

    it('is auth_invalid for a 401 on the last stderr line of an ordinary exit', () => {
      const lines = [
        ...Array.from({ length: CODEX_EXIT_REPORT_LINES + 4 }, (_, i) => benign(i)),
        staleAuthLine,
      ];
      expect(classifyCodexError(ordinaryExit(lines)).kind).toBe('auth_invalid');
    });

    it('stays transient for a signaled exit even when the recent stderr line is a 401', () => {
      const message = `Codex app-server exited with code null signal SIGKILL: ${[...Array.from({ length: 4 }, (_, i) => benign(i)), staleAuthLine].join('\n')}`;
      const error = Object.assign(new Error(message), { exitCode: null, exitSignal: 'SIGKILL' });
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(error).kind).toBe('transient');
        expect(authHeuristicLogs(warn)).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });

    it('prefers a structured HTTP 403 over an ordinary exit with no recent auth line', () => {
      const error = Object.assign(ordinaryExit(Array.from({ length: 4 }, (_, i) => benign(i))), {
        codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 403 } },
      });
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(error).kind).toBe('auth_invalid');
        expect(authHeuristicLogs(warn)).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    });

    it('still reads auth text anywhere in a non-exit error', () => {
      const lines = ['HTTP 401 unauthorized', ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i))];
      const warn = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        expect(classifyCodexError(new Error(lines.join('\n'))).kind).toBe('auth_invalid');
        const logs = authHeuristicLogs(warn);
        expect(logs).toHaveLength(1);
        expect(logs[0]?.[2]).toEqual({ match: '401' });
      } finally {
        warn.mockRestore();
      }
    });

    it.each([
      ['usage limit', 'usage limit reached for this plan'],
      ['billing', 'billing problem on the account'],
      ['rate limit', 'HTTP 429 rate limit'],
      ['context overflow', 'context window exceeded'],
      ['missing command', 'sh: rg: command not found'],
      ['ENOENT', 'spawn rg ENOENT'],
      ['protocol refusal', "error: unexpected argument '--strict-config' found"],
      ['RPC refusal', 'Codex app-server RPC error -32601: Method not found'],
    ])('stays transient when the only %s line is above the recent tail', (_name, staleLine) => {
      const lines = [staleLine, ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i))];
      expect(classifyCodexError(ordinaryExit(lines)).kind).toBe('transient');
    });

    it('does not arm a quota cooldown when an ordinary exit only quotes an old usage limit', async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const failure = ordinaryExit([
        'usage limit reached for this plan',
        ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i)),
      ]);
      for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
        options.onFailure(failure);
        throw failure;
      };
      await expect(provider.query([], config)).rejects.toMatchObject({ kind: 'transient' });
      expect(getQuotaCooldown('codex')).toBeNull();
    });

    it('still reads a real multi-line refusal, whose error is on its first line', () => {
      // Printed by codex-cli 0.164.0 for an unknown flag.
      const refusal = [
        "error: unexpected argument '--strict-confi' found",
        '',
        "  tip: a similar argument exists: '--strict-config'",
        '',
        'Usage: codex app-server --strict-config',
        '',
        "For more information, try '--help'.",
      ];
      expect(refusal).toHaveLength(CODEX_EXIT_REPORT_LINES);
      expect(classifyCodexError(ordinaryExit([staleAuthLine, ...refusal])).kind).toBe('setup_required');
    });

    it('lets a recent auth line decide when only an older line is a server fault', () => {
      const lines = ['Codex app-server RPC error -32603: internal error', ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i)), 'not logged in'];
      expect(classifyCodexError(ordinaryExit(lines)).kind).toBe('auth_invalid');
    });

    it('marks only an exit-text auth verdict as read from the exit', () => {
      expect(classifyCodexError(ordinaryExit(['not logged in'])).code).toBe('codex_auth_from_exit_text');
      expect(classifyCodexError(new Error('Codex app-server turn failed: 401 Unauthorized')).code).toBeUndefined();
      const structured = Object.assign(ordinaryExit(['not logged in']), { codexErrorInfo: 'unauthorized' });
      expect(classifyCodexError(structured).code).toBeUndefined();
    });

    it('does not arm an auth cooldown when an ordinary exit only quotes a stale 401', async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const failure = ordinaryExit([
        staleAuthLine,
        ...Array.from({ length: CODEX_EXIT_REPORT_LINES }, (_, i) => benign(i)),
      ]);
      for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
        options.onFailure(failure);
        throw failure;
      };
      await expect(provider.query([], config)).rejects.toMatchObject({ kind: 'transient' });
      expect(getQuotaCooldown('codex')).toBeNull();
    });
  });

  it('does not arm an auth cooldown when a recycle SIGKILL quotes a stale 401', async () => {
    const provider = new CodexProvider(null as any, null as any) as any;
    const failure = Object.assign(
      new Error('Codex app-server exited with code null signal SIGKILL: authentication failed with 401 unauthorized'),
      { exitCode: null, exitSignal: 'SIGKILL' },
    );
    for (const client of provider.appServer.clients) client.runTurn = async (options: any) => {
      options.onFailure(failure);
      throw failure;
    };
    await expect(provider.query([], config)).rejects.toMatchObject({ kind: 'transient' });
    expect(getQuotaCooldown('codex')).toBeNull();
  });

  for (const [info, kind] of [
    ['usageLimitExceeded', 'quota_exhausted'], ['unauthorized', 'auth_invalid'],
    ['rateLimitExceeded', 'rate_limit'], ['contextWindowExceeded', 'context_overflow'],
    [{ responseStreamConnectionFailed: { httpStatusCode: 401 } }, 'auth_invalid'],
    [{ httpConnectionFailed: { httpStatusCode: 429 } }, 'rate_limit'],
    [{ responseStreamDisconnected: { httpStatusCode: null } }, 'transient'],
  ] as const) {
    it(`classifies structured Codex error ${JSON.stringify(info)} as ${kind}`, () => {
      const error = Object.assign(new Error('Codex app-server reported an error'), { codexErrorInfo: info });
      expect(classifyCodexError(error).kind).toBe(kind);
    });
  }

  for (const [info, check] of [
    ['usageLimitExceeded', () => expect(getQuotaCooldown('codex')?.cause).toBeUndefined()],
    ['unauthorized', () => expect(getQuotaCooldown('codex')?.cause).toBe('auth')],
  ] as const) {
    it(`arms the shared breaker before the queue moves on, without retrying ${info}`, async () => {
      const provider = new CodexProvider(null as any, null as any) as any;
      const sends = mock(async (options: any) => {
        const error = Object.assign(new Error('Codex app-server reported an error'), { codexErrorInfo: info });
        options.onFailure(error);
        throw error;
      });
      for (const client of provider.appServer.clients) client.runTurn = sends;
      try {
        await expect(provider.query([{ role: 'user', content: 'input' }], { ...config })).rejects.toBeInstanceOf(ClassifiedProviderError);
        expect(sends).toHaveBeenCalledTimes(1);
        expect(getQuotaCooldown('codex')).not.toBeNull();
        check();
        expect(getDependencyStatus('codex_cli')).toBeNull();
      } finally {
        await provider.close();
      }
    });
  }

  it('falls back to the top visible model in models_cache.json when Codex rejects its default model and caches it', async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'codex-model-fallback-'));
    const savedCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;
    writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({
      models: [
        { slug: 'gpt-hidden-internal', visibility: 'hide', priority: 1 },
        { slug: 'gpt-6.2-sol', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] },
        { slug: 'gpt-6-luna', visibility: 'list', priority: 5, supported_reasoning_levels: [{ effort: 'low' }] },
      ],
    }));

    const provider = new CodexProvider(null as any, null as any) as any;
    const triedModels: Array<{ model: string; reasoningEffort: string | null }> = [];
    const sends = mock(async (options: any) => {
      triedModels.push({ model: options.model, reasoningEffort: options.reasoningEffort });
      if (!options.model) {
        const err = Object.assign(
          new Error('The default model is not supported when using Codex with a ChatGPT account (model_not_found)'),
          { codexErrorInfo: 'badRequest' },
        );
        options.onFailure(err);
        throw err;
      }
      return { content: '<observation><title>ok</title></observation>' };
    });
    for (const client of provider.appServer.clients) client.runTurn = sends;

    try {
      const first = await provider.query([{ role: 'user', content: 'first turn' }], { ...config, model: '', reasoningEffort: 'low' });
      expect(first.content).toContain('<observation>');
      expect(triedModels).toEqual([
        { model: '', reasoningEffort: 'low' },
        { model: 'gpt-6.2-sol', reasoningEffort: 'low' },
      ]);
      expect(getDependencyStatus('codex_cli')).toBeNull();

      // Subsequent turn uses the cached fallback directly without failing first.
      const second = await provider.query([{ role: 'user', content: 'second turn' }], { ...config, model: '', reasoningEffort: 'low' });
      expect(second.content).toContain('<observation>');
      expect(triedModels).toEqual([
        { model: '', reasoningEffort: 'low' },
        { model: 'gpt-6.2-sol', reasoningEffort: 'low' },
        { model: 'gpt-6.2-sol', reasoningEffort: 'low' },
      ]);
    } finally {
      await provider.close();
      if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = savedCodexHome;
      rmSync(codexHome, { recursive: true, force: true });
    }
  });

  it('prefers a listed namesake and drops unsupported reasoningEffort during model fallback', () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'codex-model-namesake-'));
    writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({
      models: [
        { slug: 'gpt-6.2-sol', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'low' }] },
        { slug: 'gpt-5.6-luna', visibility: 'list', priority: 4, supported_reasoning_levels: [{ effort: 'medium' }] },
      ],
    }));
    try {
      expect(isCodexModelRefusal(Object.assign(new Error('model_not_found: gpt-6-luna'), { codexErrorInfo: 'badRequest' }))).toBe(true);
      expect(isCodexModelRefusal(Object.assign(new Error('rate limit exceeded'), { codexErrorInfo: 'rateLimitExceeded' }))).toBe(false);
      expect(resolveCodexFallbackModel('gpt-6-luna', 'low', { CODEX_HOME: codexHome })).toEqual({
        model: 'gpt-5.6-luna',
        reasoningEffort: null,
      });
      expect(resolveCodexFallbackModel('gpt-6-luna', 'medium', { CODEX_HOME: codexHome })).toEqual({
        model: 'gpt-5.6-luna',
        reasoningEffort: 'medium',
      });
    } finally {
      rmSync(codexHome, { recursive: true, force: true });
    }
  });

  it('arms codex_cli setup cooldown when a model is refused and no fallback exists in models_cache.json', async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'codex-model-empty-'));
    const savedCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = codexHome;

    const provider = new CodexProvider(null as any, null as any) as any;
    const sends = mock(async (options: any) => {
      const err = Object.assign(new Error('model_not_found: unsupported model'), { codexErrorInfo: 'badRequest' });
      options.onFailure(err);
      throw err;
    });
    for (const client of provider.appServer.clients) client.runTurn = sends;

    try {
      await expect(provider.query([{ role: 'user', content: 'turn' }], { ...config })).rejects.toMatchObject({ kind: 'setup_required' });
      expect(sends).toHaveBeenCalledTimes(1);
      expect(getDependencyStatus('codex_cli')).not.toBeNull();
    } finally {
      await provider.close();
      if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = savedCodexHome;
      rmSync(codexHome, { recursive: true, force: true });
    }
  });
});
