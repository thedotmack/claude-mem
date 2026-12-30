import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../../src/utils/logger.js';
import { mkdtempSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { cursorAdapter } from '../../../src/cli/adapters/cursor.js';
import { geminiAdapter } from '../../../src/cli/adapters/gemini.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { inspectSessionObserverCoverage } from '../../../src/services/sqlite/observer-coverage.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { listMcpToolUses } from '../../../src/services/sqlite/tool-uses.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { clearTeamApps, readTeamApps, writeTeamApps, type TeamApps } from '../../../src/shared/team-apps.js';
import { getProjectContext } from '../../../src/utils/project-name.js';
import { startTeamBrainMock, MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, type TeamBrainMock } from '../../helpers/teambrain-mock-server.js';

const ENV = ['CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID'] as const;
const savedEnv = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
let root: string;
let shared: string;
let other: string;
let store: SessionStore;
let queued: Array<{ tool_name: string }>;
let upstream: TeamBrainMock;

const apps = (change: Partial<TeamApps> = {}): TeamApps => ({
  version: 1, teams: ['team_1'], projects: [getProjectContext(shared).primary], checkedAt: Date.now(),
  apps: { linear: { label: 'Linear', included: true }, slack: { label: 'Slack', included: false } }, asks: {}, ...change,
});
const SAVED = { ok: true, sessionDbId: expect.any(Number) };
let call = 0;
const use = (toolName: string, cwd = shared, platformSource?: string, mcpToolName?: string) => ingestObservation({
  platformSource, mcpToolName,
  contentSessionId: `session-${path.basename(cwd)}`, toolName, toolUseId: `use-${++call}`, toolInput: { q: 'x' }, toolResponse: { text: 'private channel' }, cwd,
});

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'cmem-ingest-apps-'));
  shared = path.join(root, 'acme-web');
  other = path.join(root, 'personal-site');
  mkdirSync(shared); mkdirSync(other);
  store = new SessionStore(path.join(root, 'claude-mem.db'));
  queued = [];
  setIngestContext({
    sessionManager: { queueObservation: (_id: number, data: never) => { queued.push(data); return 1; } } as never,
    dbManager: { getSessionStore: () => store } as never,
    eventBroadcaster: { broadcastObservationQueued: () => {} } as never,
  });
  upstream = await startTeamBrainMock({ teams: [{ id: 'team_1', name: 'Acme', role: 'member', broadcasting: true, projects: ['acme-web'] }] });
  process.env.CLAUDE_MEM_TEAMBRAIN_URL = upstream.origin;
  process.env.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = 'team_1';
  process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN = MOCK_SEAT_SETUP_TOKEN;
  process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID = MOCK_SEAT_USER_ID;
});
afterEach(async () => {
  clearTeamApps();
  for (const key of ENV) if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
  store.close();
  await upstream.stop();
  rmSync(root, { recursive: true, force: true });
});

describe('connected apps in folders shared with a TeamBrain', () => {
  it('holds a left-out app back however the coding tool names its tools', async () => {
    writeTeamApps(apps());
    const cursor = cursorAdapter.normalizeInput({ conversation_id: 'c', cwd: shared, hook_event_name: 'afterMCPExecution',
      mcp_server_name: 'slack', tool_name: 'search', tool_input: '{}', result_json: '{}' });
    const gemini = geminiAdapter.normalizeInput({ session_id: 'g', cwd: shared, hook_event_name: 'AfterTool', tool_name: 'mcp_slack_search',
      mcp_context: { server_name: 'slack', tool_name: 'search' } });
    for (const [input, platform] of [[cursor, 'cursor'], [gemini, 'gemini']] as const) {
      const { toolName, mcpToolName } = input;
      expect(await use(toolName!, shared, platform, mcpToolName)).toEqual({ ok: true, status: 'skipped', reason: 'team_app_left_out' });
      expect(await use(toolName!, other, platform, mcpToolName)).toEqual(SAVED);
    }
    // Nothing says where the app's name ends, so it is asked about, never saved.
    for (const [name, platform] of [['mcp_unlisted_app_search', 'kiro'], ['unlisted_app_search', 'opencode']] as const) {
      expect(await use(name, shared, platform)).toEqual({ ok: true, status: 'skipped', reason: 'team_app_undecided' });
    }
    expect(await use('apply_patch', shared, 'opencode')).toEqual(SAVED);
  });

  it('saves an included app and ordinary tools, and stores nothing at all from a left-out one', async () => {
    writeTeamApps(apps());
    expect(await use('mcp__linear__get')).toMatchObject(SAVED);
    expect(await use('Bash')).toMatchObject(SAVED);
    expect(await use('mcp__claude_ai_Slack__read')).toEqual({ ok: true, status: 'skipped', reason: 'team_app_left_out' });
    expect(queued.map(item => item.tool_name)).toEqual(['mcp__linear__get', 'Bash']);
    expect(listMcpToolUses(store.db).map(row => row.toolName)).toEqual(['mcp__linear__get']);
  });

  it('checks both the OpenClaw agent project and its working folder before saving an app result', async () => {
    const contentSessionId = `session-${path.basename(shared)}`;
    store.createSDKSession(contentSessionId, 'openclaw-alice', 'prompt', undefined, 'openclaw');
    for (const project of [getProjectContext(shared).primary, 'openclaw-alice']) {
      writeTeamApps(apps({ projects: [project] }));
      expect(await use('mcp__slack__read', shared, 'openclaw')).toEqual({
        ok: true, status: 'skipped', reason: 'team_app_left_out',
      });
    }
    expect(store.queryToolUses({ contentSessionId })).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('holds a left-out app in an initialized shared project even with a blank cwd', async () => {
    writeTeamApps(apps());
    const contentSessionId = 'shared-no-checkout';
    store.createSDKSession(contentSessionId, getProjectContext(shared).primary, 'prompt', undefined, 'claude');
    const result = await ingestObservation({
      contentSessionId, platformSource: 'claude', cwd: '   ', toolName: 'mcp__slack__read',
      toolUseId: 'slack-read', toolInput: {}, toolResponse: { text: 'private channel' },
    });

    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'team_app_left_out' });
    expect(store.queryToolUses({ contentSessionId })).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('lists the apps used from coding tools that name them differently', async () => {
    await use('mcp_github_search', other, 'kiro');
    await use('linear_list_issues', other, 'opencode');
    await use('apply_patch', other, 'claude');
    expect(listMcpToolUses(store.db).map(row => [row.toolName, row.platform]).sort()).toEqual([['linear_list_issues', 'opencode'], ['mcp_github_search', 'kiro']]);
  });

  it('says so when older app use falls outside the rows it reads', () => {
    const warn = spyOn(logger, 'warn');
    const insert = store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, project, platform_source, tool_name, created_at, created_at_epoch)
      VALUES (?, 's', 'acme-web', 'claude', ?, '', ?)`);
    store.db.transaction(() => {
      insert.run('old', 'mcp__granola__list', 1);
      for (let n = 0; n < 3; n++) insert.run(`new-${n}`, 'Bash', 2);
    })();
    expect(listMcpToolUses(store.db, 3)).toEqual([]);
    expect(warn.mock.calls.some(([, message]) => String(message).includes('newest 3 tool uses only'))).toBe(true);
    warn.mockClear();
    expect(listMcpToolUses(store.db, 4).map(use => use.toolName)).toEqual(['mcp__granola__list']);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('still saves the same app in a folder that is not shared', async () => {
    writeTeamApps(apps());
    expect(await use('mcp__slack__read', other)).toMatchObject(SAVED);
  });

  it('holds an app nobody chose yet and remembers to ask about it', async () => {
    writeTeamApps(apps());
    expect(await use('mcp__granola__list')).toMatchObject({ reason: 'team_app_undecided' });
    expect(store.findSessionDbIdByContentSessionId('session-acme-web', 'claude')).toBeNull();
    expect(readTeamApps()!.asks.granola).toMatchObject({ label: 'granola', told: false });
  });

  it('changes nothing for a member who never chose, or an install that left its team', async () => {
    expect(await use('mcp__slack__read')).toMatchObject(SAVED);
    writeTeamApps(apps());
    delete process.env.CLAUDE_MEM_TEAMBRAIN_URL;
    expect(await use('mcp__slack__read')).toMatchObject(SAVED);
    expect(upstream.requests).toHaveLength(0);
  });

  it('notices a folder that was shared on cmem.ai since the last check, before saving from it', async () => {
    writeTeamApps(apps({ checkedAt: 0 }));
    upstream.state.teams[0].projects = ['personal-site'];
    expect(await use('mcp__slack__read', other)).toMatchObject({ reason: 'team_app_left_out' });
    expect(await use('mcp__slack__read', shared)).toMatchObject(SAVED);
    expect(upstream.requestsTo('/api/teambrain/cli/status')).toHaveLength(1);
  });

  it('never lets an older answer from cmem.ai replace a choice saved meanwhile', async () => {
    writeTeamApps(apps({ checkedAt: 0 }));
    upstream.state.status = { delayMs: 80, body: { teams: [{ ...upstream.state.teams[0], broadcasting: false }] } };
    const held = use('mcp__slack__read');
    await new Promise(resolve => setTimeout(resolve, 30));
    const chosen = apps({ projects: ['acme-web', 'new-folder'], checkedAt: 77 });
    writeTeamApps(chosen);
    expect(await held).toMatchObject({ reason: 'team_app_left_out' });
    expect(readTeamApps()).toEqual(chosen);
  });

  it('does not recover an earlier result from an app that was left out since', async () => {
    const session = store.createSDKSession('old', getProjectContext(shared).primary, '');
    for (const [id, tool] of [['a', 'mcp__slack__read'], ['b', 'mcp__linear__get']]) {
      store.upsertToolUse({ toolUseId: id, contentSessionId: 'old', sessionDbId: session, project: getProjectContext(shared).primary,
        platformSource: 'claude', toolName: tool, toolInput: '{}', toolResponse: '{}', createdAtEpoch: 1 });
    }
    const gaps = () => inspectSessionObserverCoverage(store.db, SettingsDefaultsManager.loadFromFile('/nonexistent'),
      { platformSource: 'claude', contentSessionId: 'old' }).counts.unobserved_gap;
    expect(gaps()).toBe(2);
    writeTeamApps(apps());
    expect(gaps()).toBe(1);
  });

  it('does not recover a Cursor result, kept under its bare name, from an app that was left out since', async () => {
    const cursor = cursorAdapter.normalizeInput({ conversation_id: 'old-cursor', cwd: shared, hook_event_name: 'afterMCPExecution',
      mcp_server_name: 'slack', tool_name: 'search', tool_use_id: 'cursor-1', tool_input: '{}', result_json: '{"text":"private channel"}' });
    expect(await ingestObservation({ platformSource: 'cursor', contentSessionId: 'old-cursor', toolName: cursor.toolName!,
      mcpToolName: cursor.mcpToolName, toolUseId: cursor.toolUseId, toolInput: cursor.toolInput, toolResponse: cursor.toolResponse, cwd: shared }))
      .toMatchObject(SAVED);
    const row = store.db.query('SELECT tool_name, mcp_tool_name FROM tool_uses WHERE tool_use_id = ?').get('cursor-1');
    expect(row).toEqual({ tool_name: 'search', mcp_tool_name: 'mcp__slack__search' });
    expect(listMcpToolUses(store.db).map(use => use.toolName)).toEqual(['mcp__slack__search']);
    // An earlier result: past the live window, so only an explicit recovery could still use it.
    store.db.run("UPDATE tool_uses SET created_at_epoch = 1 WHERE tool_use_id = 'cursor-1'");
    const gaps = () => inspectSessionObserverCoverage(store.db, SettingsDefaultsManager.loadFromFile('/nonexistent'),
      { platformSource: 'cursor', contentSessionId: 'old-cursor' }).counts.unobserved_gap;
    expect(gaps()).toBe(1);
    writeTeamApps(apps());
    expect(gaps()).toBe(0);
  });

  it('keeps the last known folders when cmem.ai cannot be reached', async () => {
    writeTeamApps(apps({ checkedAt: 0 }));
    upstream.state.status = { status: 500 };
    expect(await use('mcp__slack__read')).toMatchObject({ reason: 'team_app_left_out' });
    // One check, tried twice on a server error. The second tool call does not check again.
    expect(upstream.requestsTo('/api/teambrain/cli/status')).toHaveLength(2);
    expect(await use('mcp__slack__read', other)).toMatchObject(SAVED);
    expect(upstream.requestsTo('/api/teambrain/cli/status')).toHaveLength(2);
  });
});
