// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { startGeneratorWithProvider, type GeneratorRunnerDependencies } from '../../src/services/worker/session/GeneratorRunner.js';
import { paidSendBudgetForClaimedBatch } from '../../src/services/worker/paid-send-budget.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { buildRecoveryManifest, summarizeObserverGaps } from '../../src/services/sqlite/observer-coverage.js';
import { ObserverRecoveryRunner } from '../../src/services/worker/observer-recovery.js';
import { QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS, recordQuotaExhausted, resetQuotaCooldownsForTesting } from '../../src/shared/quota-cooldown.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../src/shared/observer-work-policy.js';

const SAVED_LIFECYCLE_ENV = {
  CLAUDE_MEM_PROVIDER: process.env.CLAUDE_MEM_PROVIDER,
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL,
  CLAUDE_MEM_OPENAI_COMPAT_API_KEY: process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY,
  CLAUDE_MEM_OPENAI_COMPAT_MODEL: process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL,
  CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER,
};

afterEach(() => {
  mock.restore();
  for (const [k, v] of Object.entries(SAVED_LIFECYCLE_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetQuotaCooldownsForTesting();
});

describe('observer recovery — observer-lifecycle.md:88-92 non-regression', () => {
  it('issues 0 automatic calls after quota outage & cooldown expiry, then recovers only the operator-authorized gap under maxPaidSends with idempotent re-run', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'openai-compatible';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://ep.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-test';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'beam';
    process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER = 'off';

    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const manager = new SessionManager(dbManager);
    const t0 = 1_700_000_000_000;
    const clock = spyOn(Date, 'now').mockReturnValue(t0);

    const sId = store.createSDKSession('sess-outage', 'proj', 'p1', undefined, 'claude-code');
    for (let p = 1; p <= 3; p++) {
      store.saveUserPrompt('sess-outage', p, `turn ${p}`, sId);
      store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, 'sess-outage', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', ?, '2026-12-05T00:00:00Z', ?)`).run(`tu-${p}`, sId, p, t0 + p);
    }
    manager.initializeSession(sId, 'p1', 1);
    recordQuotaExhausted('openai-compatible', 'quota', undefined, t0);
    manager.discardBufferedWork(sId);
    manager.removeSessionImmediate(sId);

    const tAfter = t0 + QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS + LIVE_OBSERVER_MAX_AGE_MS + 1_000;
    clock.mockReturnValue(tAfter);
    expect(manager.getResumableSessionIds(true)).toEqual([]);

    const invokedProviders: string[] = [];
    const runner = new ObserverRecoveryRunner({
      dbManager, sessionManager: manager,
      generatorDeps: { sessionManager: manager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess: ActiveSession, provider: string) => {
        invokedProviders.push(provider);
        const source = sess.transientMessageSource!;
        for await (const msg of source.getMessageIterator()) {
          const budget = paidSendBudgetForClaimedBatch(sess);
          if (budget && !budget.hasRemainingPaidSend()) break;
          budget?.recordPaidSend();
          if (msg.toolUseId) {
            store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-outage', toolUseIds: [msg.toolUseId] });
          }
          source.confirmClaimedMessages();
        }
        sess.generatorPromise = null;
      }) as never,
      now: () => tAfter,
    });

    const settings = SettingsDefaultsManager.getAllDefaults();
    const manifest = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-outage', maxPaidSends: 2, nowMs: tAfter });
    expect(manifest.candidateCount).toBe(3);

    const started = await runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-outage', maxPaidSends: 2, previewToken: manifest.previewToken });
    expect(started.ok).toBe(true);
    let snap = runner.getRun(started.ok ? started.run.runId : '')!;
    for (let i = 0; i < 100 && snap.status === 'running'; i++) { await Bun.sleep(5); snap = runner.getRun(snap.runId)!; }
    expect(snap.status).toBe('budget_exhausted');
    expect(invokedProviders).toEqual(['openai-compatible', 'openai-compatible']);
    expect(summarizeObserverGaps(store.db, settings, { nowMs: tAfter }).totalGapCount).toBe(1);

    const m2 = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-outage', fromPrompt: 1, toPrompt: 2, nowMs: tAfter });
    expect(m2.candidateCount).toBe(0);
    expect(await runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-outage', fromPrompt: 1, toPrompt: 2, previewToken: m2.previewToken })).toEqual({ ok: false, code: 'no_candidates' });
    expect(invokedProviders).toHaveLength(2);
    store.close();
  });

  it('quota, auth, rate_limit, unavailable, and stall failures mid-run end as failed with zero further provider calls after cooldown elapses', async () => {
    const failureModes = ['quota', 'auth', 'rate_limit', 'unavailable', 'stall'] as const;

    for (const mode of failureModes) {
      resetQuotaCooldownsForTesting();
      process.env.CLAUDE_MEM_PROVIDER = 'openai-compatible';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://ep.example/v1';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-test';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'beam';
      process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER = 'claude';

      const store = new SessionStore(':memory:');
      const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
      const manager = new SessionManager(dbManager);
      const t0 = 1_700_000_000_000;
      let currentNow = t0;
      const clock = spyOn(Date, 'now').mockImplementation(() => currentNow);

      const sId = store.createSDKSession(`sess-${mode}`, 'proj', 'p1', undefined, 'claude-code');
      for (let p = 1; p <= 3; p++) {
        store.saveUserPrompt(`sess-${mode}`, p, `turn ${p}`, sId);
        store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, ?, ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', ?, '2026-12-05T00:00:00Z', ?)`).run(`tu-${mode}-${p}`, `sess-${mode}`, sId, p, t0 - LIVE_OBSERVER_MAX_AGE_MS - 60_000 + p);
      }

      let providerCallCount = 0;
      let capturedQueue: { remainingCount: number } | undefined;
      const ensureGeneratorRunning = mock(async () => {
        providerCallCount = providerCallCount + 100;
      });
      const openAICompatAgent = {
        startSession: async (sess: ActiveSession) => {
          const source = sess.transientMessageSource!;
          capturedQueue = source;
          for await (const msg of source.getMessageIterator()) {
            providerCallCount = providerCallCount + 1;
            paidSendBudgetForClaimedBatch(sess)?.recordPaidSend();
            if (providerCallCount === 1) {
              store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: `sess-${mode}`, toolUseIds: [msg.toolUseId!] });
              source.confirmClaimedMessages();
              continue;
            }
            if (mode === 'quota') {
              sess.abortReason = 'quota:quota_exhausted';
              sess.abortController.abort();
              throw new ClassifiedProviderError('quota exhausted', { kind: 'quota_exhausted', cause: null });
            }
            if (mode === 'auth') {
              sess.abortReason = 'auth:auth_invalid';
              sess.abortController.abort();
              throw new ClassifiedProviderError('invalid key', { kind: 'auth_invalid', cause: null });
            }
            if (mode === 'rate_limit') {
              sess.abortReason = 'rate_limit:rate_limit';
              sess.abortController.abort();
              throw new ClassifiedProviderError('429 throttled', { kind: 'rate_limit', cause: null, retryAfterMs: 5 });
            }
            if (mode === 'unavailable') {
              sess.abortReason = 'transport:transient';
              sess.abortController.abort();
              throw new ClassifiedProviderError('upstream 503', { kind: 'transient', cause: null });
            }
            sess.abortReason = 'transport:response_stall';
            sess.abortController.abort();
            return;
          }
        },
      };

      const generatorDeps = {
        sessionManager: manager,
        openAICompatAgent,
        sdkAgent: { startSession: async () => { providerCallCount = providerCallCount + 100; } },
        geminiAgent: { startSession: async () => { providerCallCount = providerCallCount + 100; } },
        openRouterAgent: { startSession: async () => { providerCallCount = providerCallCount + 100; } },
        workerService: {},
        completionHandler: { finalizeSession: mock(async () => {}) },
        ensureGeneratorRunning,
        maybeSelfHealStaleClaudeSpawn: () => false,
      } as unknown as GeneratorRunnerDependencies;

      const runner = new ObserverRecoveryRunner({
        dbManager,
        sessionManager: manager,
        generatorDeps,
        startGenerator: startGeneratorWithProvider,
        now: () => currentNow,
      });

      const settings = SettingsDefaultsManager.getAllDefaults();
      const manifest = buildRecoveryManifest(store.db, settings, {
        platformSource: 'claude-code',
        contentSessionId: `sess-${mode}`,
        maxPaidSends: 5,
        nowMs: currentNow,
      });

      const started = await runner.start({
        platformSource: 'claude-code',
        contentSessionId: `sess-${mode}`,
        maxPaidSends: 5,
        previewToken: manifest.previewToken,
      });
      expect(started.ok).toBe(true);
      let snap = runner.getRun(started.ok ? started.run.runId : '')!;
      for (let i = 0; i < 100 && snap.status === 'running'; i++) {
        await Bun.sleep(5);
        snap = runner.getRun(snap.runId)!;
      }
      expect(snap.status).toBe('failed');
      expect(providerCallCount).toBe(2);
      expect(capturedQueue?.remainingCount).toBe(0);

      // Advance clock past cooldown window and wait for any stray timers.
      currentNow = t0 + QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS + 60_000;
      await Bun.sleep(25);

      expect(providerCallCount).toBe(2);
      expect(ensureGeneratorRunning).not.toHaveBeenCalled();
      expect(manager.getSession(sId)).toBeUndefined();
      expect(manager.getResumableSessionIds(true)).toEqual([]);

      clock.mockRestore();
      store.close();
    }
  });
});
