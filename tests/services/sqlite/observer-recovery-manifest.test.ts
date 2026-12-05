// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../src/shared/observer-work-policy.js';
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
  return { store, nowMs, settings: SettingsDefaultsManager.getAllDefaults() };
}

describe('observer-recovery manifest', () => {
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
});
