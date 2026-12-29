// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../src/shared/observer-work-policy.js';
import { observationFieldMaxChars } from '../../../src/services/worker/context-window.js';
import {
  buildRecoveryManifest, loadRecoveryReconstructionContext, RECOVERY_PRIOR_CONTEXT_MAX_BYTES,
} from '../../../src/services/sqlite/observer-coverage.js';

function seedRecoveryStore() {
  const store = new SessionStore(':memory:');
  const nowMs = 1_700_000_600_000;
  const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
  const sId = store.createSDKSession('sess-1', 'proj', 'prompt 1', undefined, 'claude-code');
  store.saveUserPrompt('sess-1', 1, 'initial prompt', sId);
  store.saveUserPrompt('sess-1', 2, '   ', sId); // blank -> policy_skipped
  store.saveUserPrompt('sess-1', 3, 'fix observer gap', sId);
  store.db.prepare('INSERT INTO private_prompt_turns (session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)').run(sId, 5, expiredMs);

  const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
    VALUES (?, 'sess-1', ?, 'proj', 'claude-code', 'Read', ?, ?, ?, '2026-12-05T00:00:00Z', ?)`);
  insert.run('tu-gap-1', sId, '{"path":"SECRET_TOOL_INPUT_1"}', '{"ok":true}', 3, expiredMs);
  insert.run('tu-gap-2', sId, '{"path":"SECRET_TOOL_INPUT_2"}', '{"ok":true}', 3, expiredMs + 10);
  insert.run('tu-no-prompt-num', sId, '{"path":"x"}', '{"ok":true}', null, expiredMs); // boundary_missing
  insert.run('tu-2794-no-row', sId, '{"path":"y"}', '{"ok":true}', 4, expiredMs); // missing user_prompts -> boundary_missing
  insert.run('tu-blank-prompt', sId, '{"path":"z"}', '{"ok":true}', 2, expiredMs); // blank prompt -> policy_skipped
  insert.run('tu-private', sId, '{"path":"PRIVATE_SECRET"}', '{"ok":true}', 5, expiredMs); // private_prompt_turns -> policy_skipped
  return { store, nowMs, settings: SettingsDefaultsManager.getAllDefaults(), sdkSessionId: sId };
}

function seedSharedSessions() {
  const store = new SessionStore(':memory:');
  const nowMs = 1_700_000_600_000;
  const expiredMs = nowMs - 6 * 60 * 60 * 1000;
  const alpha = store.createSDKSession('shared', 'alpha', 'first', undefined, 'claude-code');
  const beta = store.createSDKSession('shared', 'beta', 'second', undefined, 'codex');
  const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
    VALUES ('call_1', 'shared', ?, ?, ?, 'Edit', '{}', 'ok', 1, ?, ?)`);
  insert.run(alpha, 'alpha', 'claude', new Date(expiredMs).toISOString(), expiredMs);
  insert.run(beta, 'beta', 'codex', new Date(expiredMs).toISOString(), expiredMs);
  return { store, nowMs, alpha, beta };
}

describe('observer-recovery manifest', () => {
  const alphaRequest = ['alpha', 'alpha-request'] as const;
  const betaRequest = ['beta', 'beta-request'] as const;
  for (const { name, requests, expected, missing, skipped } of [
    { name: 'alpha then beta', requests: [alphaRequest, betaRequest], expected: ['alpha-request'], missing: 0, skipped: 0 },
    { name: 'beta then alpha', requests: [betaRequest, alphaRequest], expected: ['alpha-request'], missing: 0, skipped: 0 },
    { name: 'beta only', requests: [betaRequest], expected: [], missing: 1, skipped: 0 },
    { name: 'alpha then blank beta', requests: [alphaRequest, ['beta', '   ']], expected: ['alpha-request'], missing: 0, skipped: 0 },
    { name: 'blank alpha then beta', requests: [['alpha', '   '], betaRequest], expected: [], missing: 0, skipped: 1 },
  ] as const) {
    it(`isolates Claude recovery when platforms share a session ID (${name})`, () => {
      const { store, nowMs, ...sessions } = seedSharedSessions();
      try {
        for (const [owner, text] of requests) {
          store.saveUserPrompt('shared', 1, text, sessions[owner]);
        }
        const manifest = buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
          platformSource: 'claude-code', contentSessionId: 'shared', nowMs,
        });
        const { turns } = loadRecoveryReconstructionContext(store.db, manifest);
        expect(manifest.candidateCount).toBe(expected.length);
        expect(manifest.counts).toEqual({
          committed: 0, pending: 0, policy_skipped: skipped, source_incomplete: 0,
          unobserved_gap: expected.length, boundary_missing: missing,
        });
        expect(turns.map(turn => turn.promptText)).toEqual(expected);
        expect(JSON.stringify(manifest)).not.toMatch(/alpha-request|beta-request/);
      } finally {
        store.close();
      }
    });
  }

  it('resolves the Claude alias and keeps Codex recovery independent of Claude privacy gates', () => {
    const { store, nowMs, alpha, beta } = seedSharedSessions();
    try {
      store.saveUserPrompt('shared', 1, 'beta-request', beta);
      store.saveUserPrompt('shared', 1, 'alpha-request', alpha);
      const preview = (platformSource: string) => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
        platformSource, contentSessionId: 'shared', nowMs,
      });
      const claude = preview('claude');
      expect(claude).toEqual(preview('claude-code'));
      expect(loadRecoveryReconstructionContext(store.db, claude).turns.map(turn => turn.promptText)).toEqual(['alpha-request']);
      expect(loadRecoveryReconstructionContext(store.db, preview('codex')).turns.map(turn => turn.promptText)).toEqual(['beta-request']);

      store.db.prepare("UPDATE user_prompts SET prompt_text = 'revised' WHERE session_db_id = ?").run(beta);
      expect(preview('claude').previewToken).toBe(claude.previewToken);

      store.db.prepare('INSERT INTO private_prompt_turns (session_db_id, prompt_number, created_at_epoch) VALUES (?, 1, ?)').run(alpha, nowMs);
      expect(preview('claude')).toMatchObject({ candidateCount: 0, counts: { policy_skipped: 1 } });
      expect(preview('codex').candidateCount).toBe(1);
    } finally {
      store.close();
    }
  });

  it('keeps recovery available on another platform with the same session ID', () => {
    const { store, nowMs, alpha, beta } = seedSharedSessions();
    try {
      store.saveUserPrompt('shared', 1, 'alpha-request', alpha);
      store.saveUserPrompt('shared', 1, 'beta-request', beta);
      const preview = (platformSource: string) => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
        platformSource, contentSessionId: 'shared', nowMs,
      });
      const before = preview('codex');
      expect(before.candidateCount).toBe(1);
      store.markSessionDeleted('claude', 'shared');
      expect(preview('claude-code').candidateCount).toBe(0);
      expect(preview('codex')).toEqual(before);
    } finally {
      store.close();
    }
  });

  it('does not assign an unlinked request to the last remaining platform after a deletion', () => {
    const { store, nowMs, alpha, beta } = seedSharedSessions();
    try {
      const legacy = store.saveUserPrompt('shared', 1, 'beta-request', beta);
      store.db.prepare('UPDATE user_prompts SET session_db_id = NULL WHERE id = ?').run(legacy);
      store.markSessionDeleted('codex', 'shared');
      store.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(beta);
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
        platformSource: 'claude-code', contentSessionId: 'shared', nowMs,
      });
      expect(preview()).toMatchObject({ candidateCount: 0, counts: { boundary_missing: 1 } });
      store.saveUserPrompt('shared', 1, 'alpha-request', alpha);
      expect(loadRecoveryReconstructionContext(store.db, preview()).turns.map(turn => turn.promptText)).toEqual(['alpha-request']);
    } finally {
      store.close();
    }
  });

  it('accepts unlinked legacy prompts only while the target is the sole possible owner', () => {
    const { store, nowMs, settings } = seedRecoveryStore();
    try {
      store.db.exec('UPDATE user_prompts SET session_db_id = NULL');
      const preview = () => buildRecoveryManifest(store.db, settings, {
        platformSource: 'claude-code', contentSessionId: 'sess-1', fromPrompt: 2, toPrompt: 3, nowMs,
      });
      const unique = preview();
      expect(unique).toMatchObject({ candidateCount: 2, counts: { policy_skipped: 1, boundary_missing: 0 } });
      expect(loadRecoveryReconstructionContext(store.db, unique).turns.map(turn => turn.promptText)).toEqual(['fix observer gap']);

      const beta = store.createSDKSession('sess-1', 'beta', 'second', undefined, 'codex');
      store.saveUserPrompt('sess-1', 3, 'beta-request', beta);
      expect(preview()).toMatchObject({ candidateCount: 0, counts: { policy_skipped: 1, boundary_missing: 2 } });
      expect(loadRecoveryReconstructionContext(store.db, unique).turns).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('keeps a known request over ambiguous text and honors a possible legacy blank', () => {
    const { store, nowMs, alpha, beta } = seedSharedSessions();
    try {
      store.saveUserPrompt('shared', 1, 'alpha-request', alpha);
      const legacyId = store.saveUserPrompt('shared', 1, 'other-request', beta);
      store.db.prepare('UPDATE user_prompts SET session_db_id = NULL WHERE id = ?').run(legacyId);
      const preview = () => buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
        platformSource: 'claude', contentSessionId: 'shared', nowMs,
      });
      const manifest = preview();
      expect(loadRecoveryReconstructionContext(store.db, manifest).turns.map(turn => turn.promptText)).toEqual(['alpha-request']);
      store.db.prepare("UPDATE user_prompts SET prompt_text = '   ' WHERE id = ?").run(legacyId);
      expect(preview()).toMatchObject({ candidateCount: 0, counts: { policy_skipped: 1 } });
      expect(loadRecoveryReconstructionContext(store.db, manifest).turns).toEqual([]);
    } finally {
      store.close();
    }
  });

  for (const [label, character] of [['ASCII', 'a'], ['two-byte', 'é'], ['three-byte', '界'], ['four-byte', '😀']]) {
    it(`keeps the longest complete ${label} prefix within the prior context byte budget`, () => {
      const { store, nowMs, settings, sdkSessionId } = seedRecoveryStore();
      try {
        const memoryId = store.ensureMemorySessionIdRegistered(sdkSessionId, 'memory-utf8');
        const summary = store.storeSummary(memoryId, 'proj', {
          request: character.repeat(5000), investigated: '', learned: '', completed: '', next_steps: '', notes: null,
        }, 1);
        const manifest = buildRecoveryManifest(store.db, settings, {
          platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs,
        });
        expect(manifest.boundary.priorSummaryId).toBe(summary.id);
        const context = loadRecoveryReconstructionContext(store.db, manifest).priorContextText;
        const prefix = 'Summary: ';
        const fittingCharacters = Math.floor((RECOVERY_PRIOR_CONTEXT_MAX_BYTES - Buffer.byteLength(prefix)) / Buffer.byteLength(character));
        expect(context).toBe(prefix + character.repeat(fittingCharacters));
        expect(Buffer.byteLength(context)).toBeLessThanOrEqual(RECOVERY_PRIOR_CONTEXT_MAX_BYTES);
        expect(Buffer.from(context, 'utf8').toString('utf8')).toBe(context);
        // A sync update past the reconstruction cut cannot change the request.
        store.db.prepare("UPDATE session_summaries SET learned = 'outside the limit' WHERE id = ?").run(summary.id);
        expect(buildRecoveryManifest(store.db, settings, {
          platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs,
        }).previewToken).toBe(manifest.previewToken);
      } finally {
        store.close();
      }
    });
  }

  it('excludes private_prompt_turns, blank user_prompts, missing prompt_number, and #2794 rows without user_prompts, caps priorContext <= 4096 bytes, and loads bounded tool payloads', () => {
    const { store, nowMs, settings } = seedRecoveryStore();
    const manifest = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 10, nowMs });
    expect(manifest.candidateCount).toBe(2);
    expect(manifest.counts.boundary_missing).toBe(2);
    expect(manifest.counts.policy_skipped).toBe(2);
    expect(manifest.previewToken).toMatch(/^[0-9a-f]{64}$/);
    const json = JSON.stringify(manifest);
    expect(json).not.toContain('SECRET_TOOL_INPUT_1');
    expect(json).not.toContain('PRIVATE_SECRET');
    expect(json).not.toContain('fix observer gap');

    const ctx = loadRecoveryReconstructionContext(store.db, manifest);
    expect(Buffer.byteLength(ctx.priorContextText, 'utf8')).toBeLessThanOrEqual(RECOVERY_PRIOR_CONTEXT_MAX_BYTES);
    expect(ctx.turns).toHaveLength(1);
    expect(ctx.turns[0].promptNumber).toBe(3);
    expect(ctx.turns[0].promptText).toBe('fix observer gap');
    expect(ctx.turns[0].toolUses.map((t) => t.toolUseId)).toEqual(['tu-gap-1', 'tu-gap-2']);
    store.close();
  });

  it('keeps an emoji whole where a long tool input or response is cut', () => {
    const { store, nowMs, settings } = seedRecoveryStore();
    const kept = 'a'.repeat(observationFieldMaxChars(undefined) - 1);
    store.db.prepare("UPDATE tool_uses SET tool_input = ?, tool_response = ? WHERE tool_use_id = 'tu-gap-1'")
      .run(`${kept}🚀 more`, `${kept}🚀 more`);
    const manifest = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs });
    const [cut] = loadRecoveryReconstructionContext(store.db, manifest).turns[0].toolUses;
    expect(cut.toolInput).toBe(kept);
    expect(cut.toolResponse).toBe(kept);
    store.close();
  });

  it('invalidates previewToken on BOTH tool_input payload mutation and new commits, and clamps maxPaidSends to [1, 50]', () => {
    const { store, nowMs, settings } = seedRecoveryStore();
    const m1 = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs });
    expect(m1.maxPaidSends).toBe(10);
    expect(buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 999, nowMs }).maxPaidSends).toBe(50);
    expect(buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', maxPaidSends: 0, nowMs }).maxPaidSends).toBe(1);

    // Payload mutation changes previewToken even with identical candidateIds
    store.db.prepare("UPDATE tool_uses SET tool_input = ? WHERE tool_use_id = 'tu-gap-1'").run('{"path":"MUTATED_INPUT"}');
    const mMutated = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs });
    expect(mMutated.previewToken).not.toBe(m1.previewToken);

    // Commit changes previewToken and reduces candidateCount
    store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-1', toolUseIds: ['tu-gap-1'] });
    const mCommitted = buildRecoveryManifest(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-1', nowMs });
    expect(mCommitted.previewToken).not.toBe(mMutated.previewToken);
    expect(mCommitted.candidateCount).toBe(1);
    store.close();
  });

  it('does not duplicate candidates when another platform shares the content_session_id', () => {
    const { store, nowMs, settings, sdkSessionId } = seedRecoveryStore();
    const otherId = store.createSDKSession('sess-1', 'proj', 'other platform prompt', undefined, 'opencode');
    expect(otherId).not.toBe(sdkSessionId);
    const count = store.db
      .prepare('SELECT COUNT(*) AS n FROM sdk_sessions WHERE content_session_id = ?')
      .get('sess-1') as { n: number };
    expect(count.n).toBe(2);

    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-1',
      maxPaidSends: 10,
      nowMs,
    });
    expect(manifest.candidateCount).toBe(2);
    const ctx = loadRecoveryReconstructionContext(store.db, manifest);
    expect(ctx.turns).toHaveLength(1);
    expect(ctx.turns[0].toolUses.map((toolUse) => toolUse.toolUseId)).toEqual(['tu-gap-1', 'tu-gap-2']);
    store.close();
  });

  it('keeps the paid-send estimate coherent when distinct turns exceed maxPaidSends', () => {
    const { store, nowMs, settings, sdkSessionId } = seedRecoveryStore();
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
      VALUES (?, 'sess-1', ?, 'proj', 'claude-code', 'Read', '{"path":"x"}', '{"ok":true}', ?, '2026-12-05T00:00:00Z', ?)`);
    for (let prompt = 6; prompt <= 20; prompt++) {
      store.saveUserPrompt('sess-1', prompt, `prompt ${prompt}`, sdkSessionId);
      insert.run(`tu-estimate-${prompt}`, sdkSessionId, prompt, expiredMs + prompt);
    }

    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-1',
      maxPaidSends: 5,
      nowMs,
    });
    expect(manifest.estimatedPaidSends.min).toBe(5);
    expect(manifest.estimatedPaidSends.min).toBeLessThanOrEqual(manifest.estimatedPaidSends.max);
    store.close();
  });

  it('queries candidate payloads in chunks without dropping any above the variable threshold', () => {
    const store = new SessionStore(':memory:');
    const nowMs = 1_700_000_600_000;
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const sessionDbId = store.createSDKSession('sess-big', 'proj', 'prompt 1', undefined, 'claude-code');
    store.saveUserPrompt('sess-big', 1, 'prompt 1', sessionDbId);
    const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
      VALUES (?, 'sess-big', ?, 'proj', 'claude-code', 'Read', '{"path":"x"}', '{"ok":true}', 1, '2026-12-05T00:00:00Z', ?)`);
    for (let i = 0; i < 501; i++) insert.run(`tu-big-${i}`, sessionDbId, expiredMs + i);

    const manifest = buildRecoveryManifest(store.db, SettingsDefaultsManager.getAllDefaults(), {
      platformSource: 'claude-code',
      contentSessionId: 'sess-big',
      maxPaidSends: 10,
      nowMs,
    });
    expect(manifest.candidateCount).toBe(501);
    const ctx = loadRecoveryReconstructionContext(store.db, manifest);
    expect(ctx.turns).toHaveLength(1);
    expect(ctx.turns[0].toolUses).toHaveLength(501);
    store.close();
  });

  it('orders and stamps recovered tool uses by epoch instant across seconds and milliseconds', () => {
    const { store, nowMs, settings, sdkSessionId } = seedRecoveryStore();
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const secondsInstant = expiredMs + 30_000;
    const secondsEpoch = Math.floor(secondsInstant / 1000);
    // A legacy seconds row written after tu-gap-2 (raw value ~1000x smaller).
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch)
      VALUES ('tu-gap-seconds', 'sess-1', ?, 'proj', 'claude-code', 'Read', '{"path":"s"}', '{"ok":true}', 3, '2026-12-05T00:00:00Z', ?)`)
      .run(sdkSessionId, secondsEpoch);

    const manifest = buildRecoveryManifest(store.db, settings, {
      platformSource: 'claude-code',
      contentSessionId: 'sess-1',
      maxPaidSends: 10,
      nowMs,
    });
    expect(manifest.candidateCount).toBe(3);
    const ctx = loadRecoveryReconstructionContext(store.db, manifest);
    expect(ctx.turns[0].toolUses.map((t) => t.toolUseId)).toEqual(['tu-gap-1', 'tu-gap-2', 'tu-gap-seconds']);
    expect(ctx.turns[0].toolUses.map((t) => t.createdAtEpoch)).toEqual([expiredMs, expiredMs + 10, secondsEpoch * 1000]);
    store.close();
  });
});
