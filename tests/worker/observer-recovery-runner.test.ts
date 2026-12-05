// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { GeneratorRunnerDependencies } from '../../src/services/worker/session/GeneratorRunner.js';
import { buildRecoveryManifest } from '../../src/services/sqlite/observer-coverage.js';
import {
  isRecoveryRunActive,
  isRecoveryRunSuccessful,
  ObserverRecoveryRunner,
  RECOVERY_RUN_STATUS_LABELS,
  RECOVERY_RUN_STATUSES,
  type ObserverRecoveryRunnerDeps,
} from '../../src/services/worker/observer-recovery.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../src/shared/observer-work-policy.js';
import * as quotaCooldown from '../../src/shared/quota-cooldown.js';
import * as providerDispatch from '../../src/services/worker/provider-dispatch.js';

const SAVED_ENV = {
  CLAUDE_MEM_PROVIDER: process.env.CLAUDE_MEM_PROVIDER,
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL,
  CLAUDE_MEM_OPENAI_COMPAT_API_KEY: process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY,
  CLAUDE_MEM_OPENAI_COMPAT_MODEL: process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL,
  CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER,
};

function setOpenAICompatEnv() {
  process.env.CLAUDE_MEM_PROVIDER = 'openai-compatible';
  process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://ep.example/v1';
  process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'sk-test';
  process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'beam';
  process.env.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER = 'off';
}

function restoreEnv() {
  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function createRunnerHarness(onTurn?: (toolUseIds: string[], signal: AbortSignal) => Promise<void>) {
  const store = new SessionStore(':memory:');
  const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
  const sessionManager = new SessionManager(dbManager);
  const nowMs = 1_700_000_600_000;
  const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
  const sessionDbId = store.createSDKSession('sess-1', 'proj', 'p1', undefined, 'claude-code');
  for (let p = 1; p <= 4; p++) {
    store.saveUserPrompt('sess-1', p, `prompt ${p}`, sessionDbId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, 'sess-1', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', ?, '2026-12-05T00:00:00Z', ?)`).run(`tu-${p}`, sessionDbId, p, expiredMs + p);
  }
  const session = sessionManager.initializeSession(sessionDbId, 'p1', 1);
  const generatorDeps = { sessionManager } as unknown as GeneratorRunnerDependencies;
  const recordedCalls: Array<{ provider: string; source: string; quotaProbeClaimId: number | null; gatewayProbeClaimId: number | null; deps: GeneratorRunnerDependencies }> = [];
  const startGenerator = mock(async (sess, prov, src, qClaim, gClaim, gDeps) => {
    recordedCalls.push({ provider: prov, source: src, quotaProbeClaimId: qClaim, gatewayProbeClaimId: gClaim, deps: gDeps });
    const ids: string[] = [];
    const buf = sessionManager.getMessageBuffer();
    for (let next = buf.claimNextMatching(sess.sessionDbId, () => true); next; next = buf.claimNextMatching(sess.sessionDbId, () => true)) {
      if (next.toolUseId) ids.push(next.toolUseId);
    }
    if (onTurn) await onTurn(ids, sess.abortController.signal);
    store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-1', toolUseIds: ids });
    sessionManager.discardBufferedWork(sess.sessionDbId);
    sess.generatorPromise = null;
  });
  const deps: ObserverRecoveryRunnerDeps = {
    dbManager, sessionManager,
    generatorDeps, startGenerator: startGenerator as never, now: () => nowMs,
  };
  return { store, sessionManager, session, sessionDbId, nowMs, deps, runner: new ObserverRecoveryRunner(deps), recordedCalls, getCalls: () => recordedCalls.length };
}

async function waitTerminal(runner: ObserverRecoveryRunner, runId: string) {
  for (let i = 0; i < 100; i++) {
    const snap = runner.getRun(runId);
    if (snap && snap.status !== 'running') return snap;
    await Bun.sleep(5);
  }
  throw new Error('recovery run did not settle');
}

afterEach(() => {
  mock.restore();
  restoreEnv();
  quotaCooldown.resetQuotaCooldownsForTesting();
});

describe('ObserverRecoveryRunner', () => {
  it('enforces stale_preview, full idle guard (pending, claimed, pendingAgentId), and active quota breaker with 0 calls', async () => {
    setOpenAICompatEnv();
    const h = createRunnerHarness();
    const settings = SettingsDefaultsManager.getAllDefaults();
    const m = buildRecoveryManifest(h.store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs: h.nowMs });

    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: '0'.repeat(64) })).toEqual({ ok: false, code: 'stale_preview' });

    h.sessionManager.getMessageBuffer().enqueue(h.sessionDbId, { type: 'observation', tool_name: 'Read', toolUseId: 'live-1' });
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'session_busy' });
    h.sessionManager.discardBufferedWork(h.sessionDbId);

    h.session.claimedMessageIds.push(99);
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'session_busy' });
    h.session.claimedMessageIds.length = 0;

    h.session.pendingAgentId = 'ag-1';
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'session_busy' });
    h.session.pendingAgentId = null;

    quotaCooldown.recordQuotaExhausted('openai-compatible', '429', 'rate_limit', h.nowMs);
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'no_servable_provider' });
    expect(h.getCalls()).toBe(0);
    h.store.close();
  });

  it('forwards quotaProbeClaimId, gatewayProbeClaimId, and generatorDeps to startGenerator and releases both probe claims in try/finally on error or rejection', async () => {
    setOpenAICompatEnv();
    const releaseQuotaSpy = spyOn(quotaCooldown, 'releaseQuotaProbe');
    const releaseGatewaySpy = spyOn(providerDispatch, 'releaseCmemGatewayProbe');
    spyOn(providerDispatch, 'selectProviderForGenerator').mockReturnValue({ provider: 'openai-compatible', gatewayProbeClaimId: 42 } as never);

    const h = createRunnerHarness(async () => { throw new Error('simulated pre-start failure'); });
    const expiredArmMs = h.nowMs - quotaCooldown.RATE_LIMIT_RECHECK_COOLDOWN_MS - 1_000;
    quotaCooldown.recordQuotaExhausted('openai-compatible', '429', 'rate_limit', expiredArmMs);
    const settings = SettingsDefaultsManager.getAllDefaults();
    const m = buildRecoveryManifest(h.store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 1, nowMs: h.nowMs });

    const started = await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 1, previewToken: m.previewToken });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(h.runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('failed');
    expect(h.recordedCalls).toHaveLength(1);
    expect(h.recordedCalls[0].source).toBe('observer-recovery');
    expect(typeof h.recordedCalls[0].quotaProbeClaimId).toBe('number');
    expect(h.recordedCalls[0].gatewayProbeClaimId).toBe(42);
    expect(h.recordedCalls[0].deps).toBe(h.deps.generatorDeps);
    expect(releaseQuotaSpy).toHaveBeenCalledWith('openai-compatible', h.recordedCalls[0].quotaProbeClaimId);
    expect(releaseGatewaySpy).toHaveBeenCalledWith(42);
    expect(quotaCooldown.tryAdmitQuotaProbe('openai-compatible', h.nowMs).admitted).toBe(true);
    h.store.close();
  });

  it('stops at maxPaidSends (budget_exhausted), skips legacy observation_id & committed rows (0 calls), and aborts cleanly via abortAll() without resuming on restart', async () => {
    setOpenAICompatEnv();
    const h = createRunnerHarness();
    const settings = SettingsDefaultsManager.getAllDefaults();
    h.store.db.prepare("UPDATE tool_uses SET observation_id = 77 WHERE tool_use_id = 'tu-1'").run();
    const m = buildRecoveryManifest(h.store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 2, nowMs: h.nowMs });
    expect(m.candidateCount).toBe(3);

    const started = await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 2, previewToken: m.previewToken });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(h.runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('budget_exhausted');
    expect(snap.paidSends).toBe(2);
    expect(snap.remainingGap).toBe(1);

    let releaseBlock!: () => void;
    const hAbort = createRunnerHarness(async () => { await new Promise<void>((r) => { releaseBlock = r; }); });
    const mAbort = buildRecoveryManifest(hAbort.store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 4, nowMs: hAbort.nowMs });
    const sAbort = await hAbort.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 4, previewToken: mAbort.previewToken });
    expect(sAbort.ok).toBe(true);
    await Bun.sleep(10);
    hAbort.runner.abortAll();
    releaseBlock();
    const abortedSnap = await waitTerminal(hAbort.runner, sAbort.ok ? sAbort.run.runId : '');
    expect(abortedSnap.status).toBe('aborted');

    const restarted = new ObserverRecoveryRunner(hAbort.deps);
    expect(restarted.getRun(abortedSnap.runId)).toBeNull();
    h.store.close();
    hAbort.store.close();
  });

  it('defines a single wording label and status predicate for every RecoveryRunStatus', () => {
    for (const status of RECOVERY_RUN_STATUSES) {
      expect(typeof RECOVERY_RUN_STATUS_LABELS[status]).toBe('string');
      expect(RECOVERY_RUN_STATUS_LABELS[status].length).toBeGreaterThan(0);
    }
    expect(isRecoveryRunActive('running')).toBe(true);
    expect(isRecoveryRunActive('completed')).toBe(false);
    expect(isRecoveryRunSuccessful('completed')).toBe(true);
    expect(isRecoveryRunSuccessful('budget_exhausted')).toBe(true);
    expect(isRecoveryRunSuccessful('failed')).toBe(false);
    expect(isRecoveryRunSuccessful('aborted')).toBe(false);
  });
});
