// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runObserverCommand } from '../../../src/cli/observer-gaps.js';
import { upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../src/shared/observer-work-policy.js';
import { coverageSessionKey, inspectSessionObserverCoverage, isToolUseCommitted, summarizeObserverGaps } from '../../../src/services/sqlite/observer-coverage.js';

/** Run `claude-mem observer gaps --json ...` against a database file and return its parsed report. */
async function observerGapsJson(args: string[], dbPath: string, settingsPath: string): Promise<any> {
  const written: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    expect(await runObserverCommand('gaps', ['--json', ...args], { dbPath, settingsPath })).toBe(0);
  } finally {
    process.stdout.write = write;
  }
  return JSON.parse(written.join(''));
}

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
  it('matches legacy observation links by normalized platform even when tool IDs overlap', () => {
    const store = new SessionStore(':memory:');
    try {
      const row = { tool_use_id: 'call-1', content_session_id: 'shared', created_at_epoch: 1_700_000_000_000 };
      insertToolUse(store.db, { ...row, platform_source: 'codex', observation_id: 11 });
      expect(isToolUseCommitted(store.db, 'claude', 'shared', 'call-1')).toBe(false);
      insertToolUse(store.db, { ...row, platform_source: 'claude-code', observation_id: 12 });
      expect(isToolUseCommitted(store.db, 'claude', 'shared', 'call-1')).toBe(true);
      expect(isToolUseCommitted(store.db, 'cursor', 'shared', 'call-1')).toBe(false);
    } finally {
      store.close();
    }
  });

  it('preserves response-only classification for large, empty and NUL-containing bodies', () => {
    const store = new SessionStore(':memory:');
    try {
      const nowMs = 1_700_000_600_000;
      const expiredMs = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
      const settings = SettingsDefaultsManager.getAllDefaults();
      const responses = [null, '', '\0', ' ', '0', 'large-result-'.repeat(100_000)];
      for (const [index, response] of responses.entries()) {
        insertToolUse(store.db, {
          tool_use_id: `response-${index}`, content_session_id: 'response-only',
          tool_input: null, tool_response: response, created_at_epoch: expiredMs,
        });
      }
      const query = { platformSource: 'claude-code', contentSessionId: 'response-only', nowMs };
      const expected = { committed: 0, pending: 0, policy_skipped: 0, source_incomplete: 2, unobserved_gap: 4 };
      expect(inspectSessionObserverCoverage(store.db, settings, query).counts).toEqual(expected);
      // Coverage also supports older databases without the session table.
      store.db.exec('PRAGMA foreign_keys = OFF');
      store.db.exec('DROP TABLE sdk_sessions');
      expect(inspectSessionObserverCoverage(store.db, settings, query).counts).toEqual(expected);
      expect(summarizeObserverGaps(store.db, settings, { nowMs }).sessions[0]).toMatchObject({
        gapCount: 4, sourceIncompleteCount: 2,
      });
    } finally {
      store.close();
    }
  });

  it('counts every session after the display limit and keeps overlapping tool IDs scoped to their platform', () => {
    const store = new SessionStore(':memory:');
    try {
      const settings = SettingsDefaultsManager.getAllDefaults();
      const nowMs = 1_700_000_600_000;
      const expired = nowMs - LIVE_OBSERVER_MAX_AGE_MS - 1000;
      const claude = store.createSDKSession('shared', 'proj-a', 'start', undefined, 'claude');
      const codex = store.createSDKSession('shared', 'proj-b', 'start', undefined, 'codex');
      store.saveUserPrompt('shared', 3, '  ', claude);
      store.db.run('INSERT INTO private_prompt_turns (session_db_id, prompt_number, created_at_epoch) VALUES (?, 2, ?)', [claude, expired]);
      store.markCommittedToolUses({ platformSource: 'claude', contentSessionId: 'shared', toolUseIds: ['saved'] });
      const first = { content_session_id: 'shared', platform_source: 'claude', session_db_id: claude };
      const second = { content_session_id: 'shared', platform_source: 'codex', session_db_id: codex, project: 'proj-b' };
      insertToolUse(store.db, { ...first, tool_use_id: 'early', created_at_epoch: expired });
      insertToolUse(store.db, { ...second, tool_use_id: 'saved', created_at_epoch: expired + 1 });
      insertToolUse(store.db, { ...first, tool_use_id: 'saved', created_at_epoch: expired + 2 });
      insertToolUse(store.db, { ...first, tool_use_id: 'private', session_db_id: 999, prompt_number: 2, created_at_epoch: expired + 3 });
      insertToolUse(store.db, { ...second, tool_use_id: 'claimed', prompt_number: 2, created_at_epoch: expired + 4 });
      insertToolUse(store.db, { ...first, tool_use_id: 'blank', prompt_number: 3, created_at_epoch: expired + 5 });
      insertToolUse(store.db, { ...first, tool_use_id: 'late', created_at_epoch: expired + 6 });
      insertToolUse(store.db, { ...first, tool_use_id: 'claimed', created_at_epoch: expired + 7 });

      const query = { nowMs, inFlightToolUseIds: new Map([[coverageSessionKey('claude', 'shared'), new Set(['claimed'])]]) };
      const newest = {
        contentSessionId: 'shared', platformSource: 'claude', project: 'proj-a',
        gapCount: 2, pendingCount: 1, policySkippedCount: 2, sourceIncompleteCount: 0,
        earliestGapEpochMs: expired, latestGapEpochMs: expired + 6,
      };
      const older = {
        contentSessionId: 'shared', platformSource: 'codex', project: 'proj-b',
        gapCount: 2, pendingCount: 0, policySkippedCount: 0, sourceIncompleteCount: 0,
        earliestGapEpochMs: expired + 1, latestGapEpochMs: expired + 4,
      };
      expect(summarizeObserverGaps(store.db, settings, { ...query, limit: 1 })).toEqual({
        totalGapCount: 4, sessions: [newest], truncated: true,
      });
      expect(summarizeObserverGaps(store.db, settings, query)).toEqual({
        totalGapCount: 4, sessions: [newest, older], truncated: false,
      });
      expect(summarizeObserverGaps(store.db, settings, {
        ...query, platformSource: 'codex', sinceEpochMs: expired + 4,
      })).toEqual({
        totalGapCount: 1, sessions: [{ ...older, gapCount: 1, earliestGapEpochMs: expired + 4 }], truncated: false,
      });
    } finally {
      store.close();
    }
  });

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
      inFlightToolUseIds: new Map([
        [coverageSessionKey('claude', 'sess-1'), new Set(['tu-inflight-6m', 'tu-committed', 'tu-legacy-obs'])],
      ]),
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

  it('dates, filters and orders legacy rows saved in seconds by the instant they name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-epochs-'));
    try {
      const dbPath = join(dir, 'claude-mem.db');
      const settingsPath = join(dir, 'settings.json');
      const day = 24 * 60 * 60 * 1000;
      const since = Date.UTC(2026, 8, 10);
      const store = new SessionStore(dbPath);
      const save = (toolUseId: string, contentSessionId: string, created_at_epoch: number) =>
        insertToolUse(store.db, { tool_use_id: toolUseId, content_session_id: contentSessionId, created_at_epoch });
      save('ms-first', 'sess-older', since + day);
      save('seconds-before', 'sess-newer', (since - day) / 1000);
      save('ms-middle', 'sess-newer', since + 2 * day);
      save('seconds-last', 'sess-newer', (since + 3 * day) / 1000);
      save('seconds-only', 'sess-newest', (since + 4 * day) / 1000);
      const settings = SettingsDefaultsManager.getAllDefaults();
      const gaps = inspectSessionObserverCoverage(store.db, settings, { platformSource: 'claude-code', contentSessionId: 'sess-newer' }).gaps;
      // The bound includes a seconds row's own instant and nothing after it.
      const newest = since + 4 * day;
      const sessionsSince = [newest, newest + 1].map(sinceEpochMs => summarizeObserverGaps(store.db, settings, { sinceEpochMs }).sessions.map(s => s.contentSessionId));
      store.close();
      expect(sessionsSince).toEqual([['sess-newest'], []]);
      expect(gaps.map(gap => [gap.toolUseId, gap.createdAtEpoch])).toEqual([
        ['seconds-before', since - day], ['ms-middle', since + 2 * day], ['seconds-last', since + 3 * day],
      ]);

      const recent = await observerGapsJson(['--since-ms', String(since)], dbPath, settingsPath);
      expect(recent.sessions.map((s: any) => [s.contentSessionId, s.gapCount, s.earliestGapEpochMs, s.latestGapEpochMs])).toEqual([
        ['sess-newest', 1, since + 4 * day, since + 4 * day],
        ['sess-newer', 2, since + 2 * day, since + 3 * day],
        ['sess-older', 1, since + day, since + day],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts only the gaps inside --since-ms and --project, not the rest of a session that has one row inside them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-'));
    try {
      const dbPath = join(dir, 'claude-mem.db');
      const settingsPath = join(dir, 'settings.json');
      const now = Date.now();
      const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
      const hourAgo = now - 60 * 60 * 1000;
      const since = now - 24 * 60 * 60 * 1000;
      const store = new SessionStore(dbPath);
      const save = (toolUseId: string, contentSessionId: string, project: string, createdAtEpoch: number) => upsertToolUse(store.db, {
        toolUseId, contentSessionId, project, platformSource: 'claude-code', toolName: 'Edit',
        toolInput: '{"file_path":"a.ts"}', toolResponse: 'ok', promptNumber: 1, createdAtEpoch,
      });
      // One resumed conversation: a gap from last week, and one from the last hour.
      save('tu-last-week', 'sess-resumed', 'proj-a', weekAgo);
      save('tu-last-hour', 'sess-resumed', 'proj-a', hourAgo);
      // The same conversation also ran a tool in another project.
      save('tu-other-project', 'sess-resumed', 'proj-b', hourAgo);
      store.close();

      const all = await observerGapsJson([], dbPath, settingsPath);
      expect(all.totalGapCount).toBe(3);
      expect(all.sessions[0].earliestGapEpochMs).toBe(weekAgo);

      const recent = await observerGapsJson(['--since-ms', String(since)], dbPath, settingsPath);
      expect(recent.totalGapCount).toBe(2);
      expect(recent.sessions).toHaveLength(1);
      expect(recent.sessions[0].gapCount).toBe(2);
      expect(recent.sessions[0].earliestGapEpochMs).toBe(hourAgo);

      const projectA = await observerGapsJson(['--project', 'proj-a'], dbPath, settingsPath);
      expect(projectA.totalGapCount).toBe(2);
      expect(projectA.sessions[0].project).toBe('proj-a');
      expect(projectA.sessions[0].earliestGapEpochMs).toBe(weekAgo);

      const projectARecent = await observerGapsJson(['--project', 'proj-a', '--since-ms', String(since)], dbPath, settingsPath);
      expect(projectARecent.totalGapCount).toBe(1);
      expect(projectARecent.sessions[0].earliestGapEpochMs).toBe(hourAgo);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
