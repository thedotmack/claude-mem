// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { GeneratorRunnerDependencies } from '../../src/services/worker/session/GeneratorRunner.js';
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

    const tAfter = t0 + QUOTA_EXHAUSTED_RECHECK_COOLDOWN_MS + LIVE_OBSERVER_MAX_AGE_MS + 1_000;
    clock.mockReturnValue(tAfter);
    expect(manager.getResumableSessionIds(true)).toEqual([]);

    const invokedProviders: string[] = [];
    const runner = new ObserverRecoveryRunner({
      dbManager, sessionManager: manager,
      generatorDeps: { sessionManager: manager } as unknown as GeneratorRunnerDependencies,
      startGenerator: (async (sess, provider) => {
        invokedProviders.push(provider);
        const ids: string[] = [];
        const buf = manager.getMessageBuffer();
        for (let next = buf.claimNextMatching(sess.sessionDbId, () => true); next; next = buf.claimNextMatching(sess.sessionDbId, () => true)) {
          if (next.toolUseId) ids.push(next.toolUseId);
        }
        store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-outage', toolUseIds: ids });
        manager.discardBufferedWork(sess.sessionDbId);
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
});
