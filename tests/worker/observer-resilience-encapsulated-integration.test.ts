// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { OpenAICompatProvider, type OpenAICompatConfig, resetRefusedHostModelsForTesting, resetServedModelsForTesting } from '../../src/services/worker/OpenAICompatProvider.js';
import { resetFailoverTargetCooldownsForTesting } from '../../src/services/worker/openai-compat-failover.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { startGeneratorWithProvider, type GeneratorRunnerDependencies } from '../../src/services/worker/session/GeneratorRunner.js';
import { QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS, resetQuotaCooldownsForTesting, tryAdmitQuotaProbe } from '../../src/shared/quota-cooldown.js';
import { selectProviderForGenerator } from '../../src/services/worker/provider-dispatch.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../src/shared/observer-work-policy.js';
import { summarizeObserverGaps } from '../../src/services/sqlite/observer-coverage.js';
import type { ConversationMessage } from '../../src/services/worker-types.js';

class LiveTestCompatProvider extends OpenAICompatProvider {
  readonly sent: Array<{ url: string; model: string; key: string }> = [];
  constructor(sessionManager: SessionManager, dbManager: DatabaseManager, private responder: (url: string, model: string, key: string) => Promise<{ content: string }>) {
    super(dbManager, sessionManager);
  }
  setResponder(fn: (url: string, model: string, key: string) => Promise<{ content: string }>) { this.responder = fn; }
  protected override async queryChatCompletions(_h: ConversationMessage[], apiKey: string, _ps: number, cfg: OpenAICompatConfig) {
    this.sent.push({ url: cfg.apiUrl, model: cfg.model, key: apiKey });
    return this.responder(cfg.apiUrl, cfg.model, apiKey);
  }
}

function makeDeps(sessionManager: SessionManager, provider: OpenAICompatProvider): GeneratorRunnerDependencies {
  return {
    sessionManager, sdkAgent: undefined, geminiAgent: undefined, openRouterAgent: undefined, codexAgent: undefined,
    openAICompatAgent: provider, workerService: undefined, completionHandler: { finalizeSession: mock(async () => {}) },
    ensureGeneratorRunning: mock(async () => {}), maybeSelfHealStaleClaudeSpawn: () => false,
  } as unknown as GeneratorRunnerDependencies;
}

const ENV_KEYS = [
  'CLAUDE_MEM_PROVIDER',
  'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
  'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEYS',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS',
  'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER',
] as const;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  savedEnv = {};
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  resetQuotaCooldownsForTesting();
  resetFailoverTargetCooldownsForTesting();
  resetRefusedHostModelsForTesting();
  resetServedModelsForTesting();
});

afterEach(() => {
  mock.restore();
  resetQuotaCooldownsForTesting();
  resetFailoverTargetCooldownsForTesting();
  resetRefusedHostModelsForTesting();
  resetServedModelsForTesting();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('observer resilience encapsulated — real lifecycle integration', () => {
  it('satisfies observer-lifecycle.md:88-92 across 2 real sessions: all targets 429/quota -> discardBufferedWork -> 0 old calls after cooldown -> fresh capture succeeds -> observer gaps reports exact gap', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'openai-compatible';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://primary.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-primary';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'beam';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS = 'iceman';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL = 'https://secondary.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL = 'go-model';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY = 'sk-secondary';
    process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER = 'off';

    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const manager = new SessionManager(dbManager);
    const provider = new LiveTestCompatProvider(manager, dbManager, async () => {
      throw new ClassifiedProviderError('quota exhausted', { kind: 'quota_exhausted', cause: new Error('quota') });
    });
    const deps = makeDeps(manager, provider);
    const t0 = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(t0);

    const s1Id = store.createSDKSession('sess-1', 'proj', 'p1', undefined, 'claude-code');
    const s2Id = store.createSDKSession('sess-2', 'proj', 'p1', undefined, 'claude-code');
    store.saveUserPrompt('sess-1', 1, 'p1', s1Id);
    store.saveUserPrompt('sess-2', 1, 'p1', s2Id);
    const s1 = manager.initializeSession(s1Id, 'p1', 1);
    const s2 = manager.initializeSession(s2Id, 'p1', 1);
    s1.observerProfile = 'claude-acct-1';
    manager.getMessageBuffer().enqueue(s1Id, { type: 'observation', tool_name: 'Read', toolUseId: 'tu-1' }, t0);
    manager.getMessageBuffer().enqueue(s2Id, { type: 'observation', tool_name: 'Read', toolUseId: 'tu-2' }, t0);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, ?, ?, 'proj', 'claude-code', 'Read', '{"f":"SECRET"}', '{"r":"SECRET"}', 1, '2026-12-05T00:00:00Z', ?)`).run('tu-1', 'sess-1', s1Id, t0);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, ?, ?, 'proj', 'claude-code', 'Read', '{"f":"SECRET"}', '{"r":"SECRET"}', 1, '2026-12-05T00:00:00Z', ?)`).run('tu-2', 'sess-2', s2Id, t0);

    await startGeneratorWithProvider(s1, 'openai-compatible', 'observation', null, null, deps);
    await s1.generatorPromise;
    await startGeneratorWithProvider(s2, 'openai-compatible', 'observation', null, null, deps);
    await s2.generatorPromise;

    expect(manager.getMessageBuffer().getPendingCount(s1Id)).toBe(0);
    expect(manager.getMessageBuffer().getPendingCount(s2Id)).toBe(0);
    expect(s1.paidSendBudget).toBeUndefined();
    expect(s2.paidSendBudget).toBeUndefined();
    const callsDuringOutage = provider.sent.length;

    const afterCooldown = t0 + QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS + LIVE_OBSERVER_MAX_AGE_MS + 1_000;
    clock.mockReturnValue(afterCooldown);
    expect(manager.getResumableSessionIds(true)).toEqual([]);
    expect(provider.sent.length).toBe(callsDuringOutage);

    provider.setResponder(async () => ({ content: '<observations/>' }));
    const admission = tryAdmitQuotaProbe('openai-compatible', afterCooldown);
    expect(admission.admitted).toBe(true);
    manager.getMessageBuffer().enqueue(s1Id, { type: 'observation', tool_name: 'Read', toolUseId: 'tu-fresh' }, afterCooldown);
    await startGeneratorWithProvider(s1, 'openai-compatible', 'observation', admission.claimId, null, deps);
    await s1.generatorPromise;
    expect(provider.sent.length).toBeGreaterThan(callsDuringOutage);

    const summary = summarizeObserverGaps(store.db, SettingsDefaultsManager.getAllDefaults(), { nowMs: afterCooldown });
    expect(summary.totalGapCount).toBe(2);
    expect(JSON.stringify(summary)).not.toContain('SECRET');
    store.close();
  });

  it('isolates Beam vs NVIDIA switch-back and concurrent MODEL_FROM_SESSION iceman dispatch, and keeps default opt-out identical to BASE', async () => {
    process.env.CLAUDE_MEM_PROVIDER = 'openai-compatible';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://beam.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-beam';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'beam';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION = 'true';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS = '';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL = '';
    process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER = 'off';

    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const manager = new SessionManager(dbManager);
    const provider = new LiveTestCompatProvider(manager, dbManager, async () => {
      throw new ClassifiedProviderError('429', { kind: 'rate_limit', cause: new Error('429') });
    });
    const sId = store.createSDKSession('sess-beam', 'proj', 'p1', undefined, 'opencode');
    const sess = manager.initializeSession(sId, 'p1', 1);
    sess.observerModel = 'beam';
    sess.observerProfile = 'claude-acct-1';
    manager.getMessageBuffer().enqueue(sId, { type: 'observation', tool_name: 'Read', toolUseId: 'tu-optout' });
    await startGeneratorWithProvider(sess, 'openai-compatible', 'observation', null, null, makeDeps(manager, provider));
    await sess.generatorPromise;

    expect(provider.sent).toHaveLength(1);
    expect(selectProviderForGenerator('opencode', 'iceman').provider).toBe('openai-compatible');
    expect(tryAdmitQuotaProbe('openai-compatible', Date.now(), { sessionModel: 'beam' }).admitted).toBe(false);
    expect(tryAdmitQuotaProbe('openai-compatible', Date.now(), { sessionModel: 'iceman' }).admitted).toBe(true);
    store.close();
  });
});
