// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../src/shared/observer-work-policy.js';
import { inspectSessionObserverCoverage, isToolUseCommitted, summarizeObserverGaps } from '../../../src/services/sqlite/observer-coverage.js';

function insertToolUse(db: Database, row: Record<string, unknown>) {
  db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, agent_id, agent_type, observation_id, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.tool_use_id as string,
    row.content_session_id as string,
    (row.session_db_id ?? null) as number | null,
    (row.project ?? 'proj-a') as string,
    (row.platform_source ?? 'claude-code') as string,
    (row.tool_name ?? 'Read') as string,
    (row.tool_input === undefined ? '{"f":"SECRET_TOOL_INPUT"}' : row.tool_input) as string | null,
    (row.tool_response === undefined ? '{"r":"SECRET_TOOL_OUTPUT"}' : row.tool_response) as string | null,
    (row.prompt_number ?? 1) as number | null,
    (row.agent_id ?? null) as string | null,
    (row.agent_type ?? null) as string | null,
    (row.observation_id ?? null) as number | null,
    '2026-12-05T00:00:00Z',
    row.created_at_epoch as number,
  );
}

describe('observer-coverage', () => {
  it('classifies every category accurately (private turns incl. NULL/stale session_db_id, bash JSON skip, excluded project/subagent/memory tools, source_incomplete, live in-flight >5m, limit/truncated) with zero payload leak', () => {
    const store = new SessionStore(':memory:');
    const nowMs = 1_700_000_600_000;
    const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    const recentMs = nowMs - 30_000;
    const sessionDbId = store.createSDKSession('sess-1', 'proj-a', 'prompt 1', undefined, 'claude-code');
    store.saveUserPrompt('sess-1', 1, 'normal prompt', sessionDbId);
    store.saveUserPrompt('sess-1', 2, '   ', sessionDbId); // blank -> policy_skipped
    store.db.prepare('INSERT INTO private_prompt_turns (session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)').run(sessionDbId, 5, expiredMs);
    store.markCommittedToolUses({ platformSource: 'claude-code', contentSessionId: 'sess-1', toolUseIds: ['tu-committed'] });

    insertToolUse(store.db, { tool_use_id: 'tu-committed', content_session_id: 'sess-1', session_db_id: sessionDbId, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-legacy-obs', content_session_id: 'sess-1', session_db_id: sessionDbId, observation_id: 99, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-recent', content_session_id: 'sess-1', session_db_id: sessionDbId, created_at_epoch: recentMs });
    insertToolUse(store.db, { tool_use_id: 'tu-inflight-6m', content_session_id: 'sess-1', session_db_id: sessionDbId, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-private-match', content_session_id: 'sess-1', session_db_id: sessionDbId, prompt_number: 5, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-private-null', content_session_id: 'sess-1', session_db_id: null, prompt_number: 5, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-private-stale', content_session_id: 'sess-1', session_db_id: 999999, prompt_number: 5, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-blank-prompt', content_session_id: 'sess-1', session_db_id: sessionDbId, prompt_number: 2, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-bash-skip', content_session_id: 'sess-1', session_db_id: sessionDbId, tool_name: 'Bash', tool_input: '{"command":"git status"}', created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-tool-skip', content_session_id: 'sess-1', session_db_id: sessionDbId, tool_name: 'TodoWrite', created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-save-mem', content_session_id: 'sess-1', session_db_id: sessionDbId, tool_name: 'save_memory', created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-recursive', content_session_id: 'sess-1', session_db_id: sessionDbId, tool_name: 'mcp__plugin_claude-mem_mcp-search__search', created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-subagent', content_session_id: 'sess-1', session_db_id: sessionDbId, agent_id: 'sub-1', agent_type: 'Explore', created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-incomplete-body', content_session_id: 'sess-1', session_db_id: sessionDbId, tool_input: null, tool_response: null, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: '', content_session_id: 'sess-1', session_db_id: sessionDbId, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-gap-1', content_session_id: 'sess-1', session_db_id: sessionDbId, prompt_number: 1, created_at_epoch: expiredMs });
    insertToolUse(store.db, { tool_use_id: 'tu-gap-2', content_session_id: 'sess-1', session_db_id: sessionDbId, prompt_number: 3, created_at_epoch: expiredMs + 100 }); // #2794 missing user_prompts -> allowed

    const settings = {
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_SKIP_TOOLS: 'TodoWrite',
      CLAUDE_MEM_SKIP_BASH_PATTERNS: '^git status$',
      CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'true',
      CLAUDE_MEM_EXCLUDED_PROJECTS: 'secret-proj',
    };
    const report = inspectSessionObserverCoverage(store.db, settings, {
      platformSource: 'claude-code', contentSessionId: 'sess-1', limit: 1, nowMs,
      inFlightToolUseIds: new Set(['tu-inflight-6m']),
    });
    expect(isToolUseCommitted(store.db, 'claude-code', 'sess-1', 'tu-legacy-obs')).toBe(true);
    expect(report.counts).toEqual({ committed: 2, pending: 2, policy_skipped: 9, source_incomplete: 2, unobserved_gap: 2 });
    expect(report.gaps).toHaveLength(1);
    expect(report.truncated).toBe(true);
    const json = JSON.stringify(report);
    for (const secret of ['SECRET_TOOL_INPUT', 'SECRET_TOOL_OUTPUT', 'tu-private-match', 'tu-private-null', 'tu-private-stale']) {
      expect(json).not.toContain(secret);
    }

    insertToolUse(store.db, { tool_use_id: 'tu-excl-proj', content_session_id: 'sess-excl', project: 'secret-proj', created_at_epoch: expiredMs });
    const exclReport = inspectSessionObserverCoverage(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-excl', nowMs });
    expect(exclReport.counts.policy_skipped).toBe(1);
    expect(exclReport.counts.unobserved_gap).toBe(0);
    const summary = summarizeObserverGaps(store.db, settings, { project: 'proj-a', platformSource: 'claude-code', sinceEpochMs: expiredMs - 10, nowMs });
    expect(summary.sessions.map((s) => s.contentSessionId)).toEqual(['sess-1']);
    expect(summary.sessions[0].policySkippedCount).toBe(9);

    const emptyDb = new Database(':memory:');
    expect(summarizeObserverGaps(emptyDb, settings, { nowMs }).unsupportedReason).toBe('missing_tool_uses_table');
    emptyDb.close();
    store.close();
  });
});
