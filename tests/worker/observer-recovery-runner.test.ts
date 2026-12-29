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
import { paidSendBudgetForClaimedBatch } from '../../src/services/worker/paid-send-budget.js';
import { CodexProvider } from '../../src/services/worker/CodexProvider.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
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

function createRunnerHarness(onTurn?: (toolUseIds: string[], signal: AbortSignal, session: ActiveSession) => Promise<void>) {
  const store = new SessionStore(':memory:');
  const dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => store.getSessionById(id),
    getCloudSync: () => null,
  } as unknown as DatabaseManager;
  const sessionManager = new SessionManager(dbManager);
  const nowMs = 1_700_000_600_000;
  const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
  const sessionDbId = store.createSDKSession('sess-1', 'proj', 'p1', undefined, 'claude-code');
  for (let p = 1; p <= 4; p++) {
    store.saveUserPrompt('sess-1', p, `prompt ${p}`, sessionDbId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, 'sess-1', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', ?, '2026-12-05T00:00:00Z', ?)`).run(`tu-${p}`, sessionDbId, p, expiredMs + p);
  }
  const generatorDeps = { sessionManager } as unknown as GeneratorRunnerDependencies;
  const recordedCalls: Array<{ session: ActiveSession; provider: string; source: string; quotaProbeClaimId: number | null; gatewayProbeClaimId: number | null; deps: GeneratorRunnerDependencies }> = [];
  const startGenerator = mock(async (sess: ActiveSession, prov: string, src: string, qClaim: number | null, gClaim: number | null, gDeps: GeneratorRunnerDependencies) => {
    recordedCalls.push({ session: sess, provider: prov, source: src, quotaProbeClaimId: qClaim, gatewayProbeClaimId: gClaim, deps: gDeps });
    const ids: string[] = [];
    const source = sess.transientMessageSource;
    if (source) {
      for await (const msg of source.getMessageIterator()) {
        const budget = paidSendBudgetForClaimedBatch(sess);
        if (budget && !budget.hasRemainingPaidSend()) break;
        budget?.recordPaidSend();
        if (msg.toolUseId) ids.push(msg.toolUseId);
        if (onTurn) await onTurn(msg.toolUseId ? [msg.toolUseId] : [], sess.abortController.signal, sess);
        if (msg.toolUseId) {
          store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-1', toolUseIds: [msg.toolUseId] });
        }
        source.confirmClaimedMessages();
      }
    } else if (onTurn) {
      await onTurn(ids, sess.abortController.signal, sess);
    }
    sess.generatorPromise = null;
  });
  const deps: ObserverRecoveryRunnerDeps = {
    dbManager, sessionManager,
    generatorDeps, startGenerator: startGenerator as never, now: () => nowMs,
  };
  return { store, sessionManager, sessionDbId, nowMs, deps, runner: new ObserverRecoveryRunner(deps), recordedCalls, getCalls: () => recordedCalls.length };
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
  it('reports a paid send while its first turn is still running, without claiming success', async () => {
    setOpenAICompatEnv();
    let acknowledge!: () => void;
    const sent = new Promise<void>(resolve => { acknowledge = resolve; });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const h = createRunnerHarness(async () => { acknowledge(); await gate; });
    const q = { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs: h.nowMs, maxPaidSends: 1 };
    const preview = buildRecoveryManifest(h.store.db, SettingsDefaultsManager.getAllDefaults(), q);
    const r = await h.runner.start({ ...q, previewToken: preview.previewToken });
    if (!r.ok) throw new Error(r.code);
    try {
      await sent;
      expect(h.runner.getRun(r.run.runId)).toMatchObject({ status: 'running', paidSends: 1, observed: 0 });
      finish();
      expect(await waitTerminal(h.runner, r.run.runId)).toMatchObject({ paidSends: 1, observed: 1 });
      expect(h.getCalls()).toBe(1);
    } finally {
      finish();
      await waitTerminal(h.runner, r.run.runId);
      h.store.close();
    }
  });

  it('ignores Codex observation links before dispatch and while settling a Claude turn', async () => {
    setOpenAICompatEnv();
    const { store, deps, nowMs } = createRunnerHarness();
    try {
      const codex = store.createSDKSession('sess-1', 'other', 'second', undefined, 'codex');
      const other = { platformSource: 'codex', contentSessionId: 'sess-1' };
      for (const promptNumber of [1, 2]) {
        store.upsertToolUse({
          ...other, sessionDbId: codex, project: 'other', toolUseId: `tu-${promptNumber}`,
          toolName: 'Read', toolResponse: 'ok', promptNumber, createdAtEpoch: nowMs - LIVE_OBSERVER_MAX_AGE_MS - 1,
        });
      }
      store.linkToolUsesToObservation({ ...other, toolUseIds: ['tu-1'], observationId: 101 });
      const claude = { platformSource: 'claude-code', contentSessionId: 'sess-1' };
      const selected = { ...claude, fromPrompt: 1, toPrompt: 2 };
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), { ...selected, nowMs });
      const initial = preview();
      expect(initial.candidateCount).toBe(2);
      const sent: string[] = [];
      const runner = new ObserverRecoveryRunner({
        ...deps,
        startGenerator: async session => {
          if (!session?.transientMessageSource) throw new Error('missing recovery queue');
          const source = session.transientMessageSource;
          for await (const msg of source.getMessageIterator()) {
            if (!msg.toolUseId) throw new Error('missing tool use ID');
            paidSendBudgetForClaimedBatch(session)?.recordPaidSend();
            sent.push(msg.toolUseId);
            if (msg.toolUseId === 'tu-1') {
              store.markCommittedToolUses({ ...claude, toolUseIds: ['tu-1'] });
            } else {
              // Only Codex finishes this call. Claude should still report a gap.
              store.linkToolUsesToObservation({ ...other, toolUseIds: ['tu-2'], observationId: 102 });
            }
            source.confirmClaimedMessages();
          }
        },
      });
      const started = await runner.start({ ...selected, previewToken: initial.previewToken });
      if (!started.ok) throw new Error(started.code);
      const result = await waitTerminal(runner, started.run.runId);
      expect(sent).toEqual(['tu-1', 'tu-2']);
      expect(result).toMatchObject({ paidSends: 2, alreadyCommitted: 0, observed: 1, failed: 1, remainingGap: 1 });
      expect(preview().candidateIds).toEqual([initial.candidateIds[1]]);
    } finally {
      store.close();
    }
  });

  it('makes no sends when only another platform has a request for the selected turn', async () => {
    setOpenAICompatEnv();
    const { store, sessionDbId, nowMs, runner, getCalls } = createRunnerHarness();
    try {
      const beta = store.createSDKSession('sess-1', 'beta', 'second', undefined, 'codex');
      store.db.prepare('DELETE FROM user_prompts WHERE session_db_id = ? AND prompt_number = 1').run(sessionDbId);
      store.saveUserPrompt('sess-1', 1, 'beta-request', beta);
      const query = { platformSource: 'claude-code', contentSessionId: 'sess-1', fromPrompt: 1, toPrompt: 1 };
      const manifest = buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), { ...query, nowMs });
      expect(manifest.counts.boundary_missing).toBe(1);
      expect(await runner.start({ ...query, previewToken: manifest.previewToken })).toEqual({ ok: false, code: 'no_candidates' });
      expect(getCalls()).toBe(0);
    } finally {
      store.close();
    }
  });

  it('enforces stale_preview, live session collision (session_busy), and active quota breaker with 0 calls', async () => {
    setOpenAICompatEnv();
    const h = createRunnerHarness();
    const settings = SettingsDefaultsManager.getAllDefaults();
    const m = buildRecoveryManifest(h.store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs: h.nowMs });

    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: '0'.repeat(64) })).toEqual({ ok: false, code: 'stale_preview' });

    h.sessionManager.initializeSession(h.sessionDbId, 'p1', 1);
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'session_busy' });
    h.sessionManager.removeSessionImmediate(h.sessionDbId);

    quotaCooldown.recordQuotaExhausted('openai-compatible', '429', 'rate_limit', h.nowMs);
    expect(await h.runner.start({ platformSource: 'claude-code', contentSessionId: 'sess-1', previewToken: m.previewToken })).toEqual({ ok: false, code: 'no_servable_provider' });
    expect(h.getCalls()).toBe(0);
    h.store.close();
  });

  it('counts real provider requests via PaidSendBudget across a single turn with 5 tool uses and maxPaidSends=2', async () => {
    setOpenAICompatEnv();
    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const sessionManager = new SessionManager(dbManager);
    const nowMs = 1_700_000_600_000;
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const sessionDbId = store.createSDKSession('sess-multi', 'proj', 'p1', undefined, 'claude-code');
    store.saveUserPrompt('sess-multi', 1, 'prompt with five tools', sessionDbId);
    for (let i = 1; i <= 5; i++) {
      store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, 'sess-multi', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`).run(`tu-m-${i}`, sessionDbId, expiredMs + i);
    }

    let providerCallCount = 0;
    const runner = new ObserverRecoveryRunner({
      dbManager,
      sessionManager,
      generatorDeps: { sessionManager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess: ActiveSession) => {
        const source = sess.transientMessageSource;
        expect(source).toBeDefined();
        for await (const msg of source!.getMessageIterator()) {
          const budget = paidSendBudgetForClaimedBatch(sess);
          expect(budget).toBeDefined();
          if (!budget!.hasRemainingPaidSend()) break;
          budget!.recordPaidSend();
          providerCallCount = providerCallCount + 1;
          if (msg.toolUseId) {
            store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-multi', toolUseIds: [msg.toolUseId] });
          }
          source!.confirmClaimedMessages();
        }
        sess.generatorPromise = null;
      }) as never,
      now: () => nowMs,
    });

    const settings = SettingsDefaultsManager.getAllDefaults();
    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-multi',
      maxPaidSends: 2,
      nowMs,
    });
    expect(manifest.candidateCount).toBe(5);

    const started = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-multi',
      maxPaidSends: 2,
      previewToken: manifest.previewToken,
    });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(runner, started.ok ? started.run.runId : '');
    expect(providerCallCount).toBe(2);
    expect(snap.paidSends).toBe(2);
    expect(snap.observed).toBe(2);
    expect(snap.remainingGap).toBe(3);
    expect(snap.status).toBe('budget_exhausted');
    store.close();
  });

  it('runs recovery on a transient session off SessionManager with original created_at_epoch', async () => {
    setOpenAICompatEnv();
    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const sessionManager = new SessionManager(dbManager);
    const nowMs = 1_700_000_600_000;
    const sixtyDaysAgoMs = nowMs - 60 * 24 * 60 * 60 * 1000;
    const sessionDbId = store.createSDKSession('sess-old', 'proj', 'p1', undefined, 'claude-code');
    store.saveUserPrompt('sess-old', 1, 'historical prompt', sessionDbId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES ('tu-old-1', 'sess-old', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-10-05T00:00:00Z', ?)`).run(sessionDbId, sixtyDaysAgoMs);

    const enqueueSpy = spyOn(sessionManager.getMessageBuffer(), 'enqueue');
    const seenTimestamps: number[] = [];
    let sawTransientFlag = false;
    let liveSessionDuringRun: ActiveSession | undefined;

    const runner = new ObserverRecoveryRunner({
      dbManager,
      sessionManager,
      generatorDeps: { sessionManager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess: ActiveSession) => {
        sawTransientFlag = sess.isTransientRecovery === true;
        liveSessionDuringRun = sessionManager.getSession(sessionDbId);
        for await (const msg of sess.transientMessageSource!.getMessageIterator()) {
          seenTimestamps.push(msg._originalTimestamp);
          paidSendBudgetForClaimedBatch(sess)?.recordPaidSend();
          store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-old', toolUseIds: [msg.toolUseId!] });
          sess.transientMessageSource!.confirmClaimedMessages();
        }
        sess.generatorPromise = null;
      }) as never,
      now: () => nowMs,
    });

    const settings = SettingsDefaultsManager.getAllDefaults();
    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-old',
      nowMs,
    });
    const started = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-old',
      previewToken: manifest.previewToken,
    });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('completed');
    expect(sawTransientFlag).toBe(true);
    expect(liveSessionDuringRun).toBeUndefined();
    expect(sessionManager.getSession(sessionDbId)).toBeUndefined();
    expect(enqueueSpy).not.toHaveBeenCalled();
    expect(seenTimestamps).toEqual([sixtyDaysAgoMs]);
    store.close();
  });

  it('aborts mid-run when a live session becomes active for the same contentSessionId', async () => {
    setOpenAICompatEnv();
    let turnsExecuted = 0;
    const h = createRunnerHarness(async () => {
      turnsExecuted += 1;
      if (turnsExecuted === 1) {
        h.sessionManager.initializeSession(h.sessionDbId, 'live prompt', 5);
      }
    });
    const settings = SettingsDefaultsManager.getAllDefaults();
    const manifest = buildRecoveryManifest(h.store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-1',
      maxPaidSends: 4,
      nowMs: h.nowMs,
    });
    const started = await h.runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-1',
      maxPaidSends: 4,
      previewToken: manifest.previewToken,
    });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(h.runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('aborted');
    expect(turnsExecuted).toBe(1);
    expect(h.sessionManager.getSession(h.sessionDbId)).toBeDefined();
    h.store.close();
  });

  it('keeps Codex recovery within the approved checkout and send budget when a session moves', async () => {
    setOpenAICompatEnv();
    const { store, deps, nowMs } = createRunnerHarness();
    ModeManager.getInstance().loadMode('code');
    let calls = 0;
    class OfflineCodex extends CodexProvider {
      protected override resolveContextWindow() { return Promise.resolve(128_000); }
      protected override deferInitRequest() { return true; }
      protected override async query(...[, , , , budget]: Parameters<CodexProvider['query']>) {
        budget?.recordPaidSend();
        calls++;
        // Reading the same version file in two projects can yield identical findings.
        return { content: `<observation><type>bugfix</type><title>Read build version</title>
          <narrative>Reviewed build version.</narrative><facts><fact>Read the version file.</fact></facts>
          <concepts><concept>problem-solution</concept></concepts></observation>` };
      }
    }
    const provider = new OfflineCodex(deps.dbManager, deps.sessionManager);
    try {
      const target = { platformSource: 'codex', contentSessionId: 'moved' };
      const sessionDbId = store.createSDKSession('moved', 'current', 'review', undefined, 'codex');
      store.saveUserPrompt('moved', 1, 'review', sessionDbId);
      for (const [i, project] of ['first', 'second'].entries()) {
        store.upsertToolUse({
          ...target, sessionDbId, project, cwd: '/same/path', toolUseId: `read-${i}`,
          toolName: 'Read', toolResponse: 'ok', promptNumber: 1,
          createdAtEpoch: nowMs - LIVE_OBSERVER_MAX_AGE_MS - 100 + i,
        });
      }
      const request = { ...target, maxPaidSends: 1 };
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), { ...request, nowMs });
      const runner = new ObserverRecoveryRunner({
        ...deps,
        startGenerator: async session => {
          if (!session) throw new Error('missing recovery session');
          await provider.startSession(session);
        },
      });
      const initial = preview();
      expect(initial.candidateCount).toBe(2);
      const started = await runner.start({ ...request, previewToken: initial.previewToken });
      if (!started.ok) throw new Error(started.code);
      const result = await waitTerminal(runner, started.run.runId);
      const saved = () => store.db.query('SELECT project FROM observations ORDER BY id').all();
      expect(saved()).toEqual([{ project: 'first' }]);
      expect(result).toMatchObject({ status: 'budget_exhausted', paidSends: 1, observed: 1, remainingGap: 1 });
      const remaining = preview();
      expect(remaining.candidateIds).toEqual([initial.candidateIds[1]]);

      store.db.prepare("UPDATE tool_uses SET project='renamed' WHERE id=?").run(remaining.candidateIds[0]);
      expect(await runner.start({ ...request, previewToken: remaining.previewToken }))
        .toEqual({ ok: false, code: 'stale_preview' });
      expect(calls).toBe(1);

      const confirmed = await runner.start({ ...request, previewToken: preview().previewToken });
      if (!confirmed.ok) throw new Error(confirmed.code);
      expect(await waitTerminal(runner, confirmed.run.runId)).toMatchObject({ status: 'completed', paidSends: 1 });
      expect(saved()).toEqual([{ project: 'first' }, { project: 'renamed' }]);
      expect(store.db.query(`SELECT t.tool_use_id, o.project FROM tool_uses t
        JOIN observations o ON o.id = t.observation_id ORDER BY t.id`).all()).toEqual([
        { tool_use_id: 'read-0', project: 'first' }, { tool_use_id: 'read-1', project: 'renamed' },
      ]);
      expect(store.getSessionById(sessionDbId)?.project).toBe('current');
    } finally {
      await provider.close();
      store.close();
    }
  });

  it('rechecks the selected request and its prior context before the first send', async () => {
    setOpenAICompatEnv();
    const { store, sessionDbId, nowMs, runner, getCalls, recordedCalls } = createRunnerHarness();
    try {
      const memory = store.ensureMemorySessionIdRegistered(sessionDbId, 'mem-recovery');
      const summary = store.storeSummary(memory, 'proj', {
        request: 'initial plan', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      }, 1);
      const note = store.storeObservation(memory, 'proj', {
        type: 'discovery', title: 'Status', narrative: 'pending', subtitle: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 2);
      const q = { platformSource: 'claude-code', contentSessionId: 'sess-1', fromPrompt: 3, toPrompt: 3, nowMs };
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), q);
      const start = (previewToken: string) => runner.start({ ...q, previewToken });
      const initial = preview();
      store.db.prepare("UPDATE user_prompts SET prompt_text = 'unselected' WHERE prompt_number = 4").run();
      expect(preview()).toEqual(initial);

      // Sync can revise these rows in place without changing any candidate or boundary IDs.
      store.db.prepare("UPDATE user_prompts SET prompt_text = 'revised request' WHERE prompt_number = 3").run();
      expect(await start(initial.previewToken)).toEqual({ ok: false, code: 'stale_preview' });
      const afterRequest = preview();
      store.db.prepare("UPDATE session_summaries SET request = 'revised plan' WHERE id = ?").run(summary.id);
      expect(await start(afterRequest.previewToken)).toEqual({ ok: false, code: 'stale_preview' });
      const afterSummary = preview();
      store.db.prepare("UPDATE observations SET narrative = 'revised status' WHERE id = ?").run(note.id);
      expect(await start(afterSummary.previewToken)).toEqual({ ok: false, code: 'stale_preview' });
      expect(getCalls()).toBe(0);

      const current = preview();
      expect(current.boundary).toEqual(initial.boundary);
      expect(current.candidateIds).toEqual(initial.candidateIds);
      expect(JSON.stringify(current)).not.toContain('revised');
      const result = await start(current.previewToken);
      if (!result.ok) throw new Error(result.code);
      expect(await waitTerminal(runner, result.run.runId)).toMatchObject({ status: 'completed', paidSends: 1 });
      expect(recordedCalls[0].session.userPrompt).toBe('Summary: revised plan\nObservation: Status: revised status\n\nrevised request');
    } finally {
      store.close();
    }
  });
  it('rejects a preview when a repeated capture moves a tool to another selected turn', async () => {
    setOpenAICompatEnv();
    const { store, sessionDbId, nowMs, runner, getCalls } = createRunnerHarness();
    try {
      const q = { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs };
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), q);
      const capture = (promptNumber: number) => store.upsertToolUse({
        ...q, sessionDbId, promptNumber, project: 'proj', toolName: 'Read', toolUseId: 'late',
        toolInput: '{"f":"code"}', toolResponse: 'ok', createdAtEpoch: nowMs - LIVE_OBSERVER_MAX_AGE_MS - 1000,
      });
      const id = capture(2);
      if (id === null) throw new Error('missing captured tool use');
      const initial = preview();
      expect(initial.candidateIds).toContain(id);
      expect(capture(3)).toBe(id);
      expect(preview().candidateIds).toEqual(initial.candidateIds);
      expect(await runner.start({ ...q, previewToken: initial.previewToken })).toEqual({ ok: false, code: 'stale_preview' });
      expect(getCalls()).toBe(0);
    } finally {
      store.close();
    }
  });
  it('preserves source attribution and refuses a changed checkout after preview', async () => {
    setOpenAICompatEnv();
    const h = createRunnerHarness();
    try {
      const settings = SettingsDefaultsManager.getAllDefaults();
      const q = { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs: h.nowMs, toPrompt: 1 };
      const [id] = buildRecoveryManifest(h.store.db, settings, q).candidateIds;
      h.store.db.prepare("UPDATE tool_uses SET cwd='/checkout/a', agent_id='helper' WHERE id=?").run(id);
      const manifest = buildRecoveryManifest(h.store.db, settings, q);
      const { loadRecoveryReconstructionContext } = await import('../../src/services/sqlite/observer-coverage.js');
      const ctx = loadRecoveryReconstructionContext(h.store.db, manifest);
      expect(ctx.turns[0].toolUses[0]).toMatchObject({ cwd: '/checkout/a', agentId: 'helper' });
      expect(ctx.turns[0].toolUses[0].captureProject).toBeUndefined();
      h.store.db.prepare("UPDATE tool_uses SET cwd='/checkout/b' WHERE id=?").run(id);
      expect(await h.runner.start({ ...q, previewToken: manifest.previewToken }))
        .toEqual({ ok: false, code: 'stale_preview' });
      expect(h.getCalls()).toBe(0);
    } finally {
      h.store.close();
    }
  });
  it('rejects unknown contentSessionId with unknown_session without creating an sdk_sessions row', async () => {
    setOpenAICompatEnv();
    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const sessionManager = new SessionManager(dbManager);
    const nowMs = 1_700_000_600_000;
    const runner = new ObserverRecoveryRunner({
      dbManager,
      sessionManager,
      generatorDeps: { sessionManager } as unknown as GeneratorRunnerDependencies,
      now: () => nowMs,
    });

    const result = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'never-registered-session',
      previewToken: 'a'.repeat(64),
    });
    expect(result).toEqual({ ok: false, code: 'unknown_session' });
    const countRow = store.db.prepare('SELECT COUNT(*) AS cnt FROM sdk_sessions').get() as { cnt: number };
    expect(countRow.cnt).toBe(0);
    store.close();
  });

  it('uses the platform-scoped sdk_sessions row for the live-session guard', async () => {
    setOpenAICompatEnv();
    const store = new SessionStore(':memory:');
    const dbManager = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager;
    const sessionManager = new SessionManager(dbManager);
    const nowMs = 1_700_000_600_000;
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const otherPlatformId = store.createSDKSession('sess-dup', 'proj', 'other prompt', undefined, 'opencode');
    const targetId = store.createSDKSession('sess-dup', 'proj', 'target prompt', undefined, 'claude-code');
    expect(targetId).not.toBe(otherPlatformId);
    store.saveUserPrompt('sess-dup', 1, 'target prompt', targetId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
      VALUES ('tu-dup-1', 'sess-dup', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`).run(targetId, expiredMs);
    sessionManager.initializeSession(otherPlatformId, 'live on the other platform', 1);

    const runner = new ObserverRecoveryRunner({
      dbManager,
      sessionManager,
      generatorDeps: { sessionManager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess: ActiveSession) => {
        for await (const msg of sess.transientMessageSource!.getMessageIterator()) {
          paidSendBudgetForClaimedBatch(sess)?.recordPaidSend();
          store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-dup', toolUseIds: [msg.toolUseId!] });
          sess.transientMessageSource!.confirmClaimedMessages();
        }
        sess.generatorPromise = null;
      }) as never,
      now: () => nowMs,
    });
    const manifest = buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
      platformSource: 'claude-code',
      contentSessionId: 'sess-dup',
      nowMs,
    });
    const started = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-dup',
      previewToken: manifest.previewToken,
    });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('completed');
    expect(sessionManager.getSession(otherPlatformId)).toBeDefined();
    store.close();
  });

  it('marks the run failed and cleans up when setup throws outside the turn loop', async () => {
    setOpenAICompatEnv();
    const store = new SessionStore(':memory:');
    const sessionManager = new SessionManager({ getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as unknown as DatabaseManager);
    const nowMs = 1_700_000_600_000;
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const sessionDbId = store.createSDKSession('sess-setup', 'proj', 'p1', undefined, 'claude-code');
    store.saveUserPrompt('sess-setup', 1, 'prompt 1', sessionDbId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
      VALUES ('tu-setup', 'sess-setup', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`).run(sessionDbId, expiredMs);
    let storeCalls = 0;
    const dbManager = {
      getSessionStore: () => {
        storeCalls += 1;
        if (storeCalls === 2) throw new Error('simulated setup failure');
        return store;
      },
      getSessionById: (id: number) => store.getSessionById(id),
    } as unknown as DatabaseManager;
    const runner = new ObserverRecoveryRunner({
      dbManager,
      sessionManager,
      generatorDeps: { sessionManager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess: ActiveSession) => { sess.generatorPromise = null; }) as never,
      now: () => nowMs,
    });
    const manifest = buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
      platformSource: 'claude-code',
      contentSessionId: 'sess-setup',
      nowMs,
    });
    const started = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-setup',
      previewToken: manifest.previewToken,
    });
    expect(started.ok).toBe(true);
    const snap = await waitTerminal(runner, started.ok ? started.run.runId : '');
    expect(snap.status).toBe('failed');
    expect(snap.finishedAtMs).not.toBeNull();

    const retry = await runner.start({
      platformSource: 'claude-code',
      contentSessionId: 'sess-setup',
      previewToken: manifest.previewToken,
    });
    expect(retry.ok).toBe(true);
    store.close();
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
