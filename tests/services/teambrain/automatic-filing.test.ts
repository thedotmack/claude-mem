import { matchesGuardrails, readGuardrails, previewId, saveGuardrails } from '../../../src/services/teambrain/guardrails.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  fileTeamOutcomes,
  flushTeamOutcomes,
  isDisallowedAutoFilingTool,
  matchFolder,
  parseCanonicalGitRemote,
  resetTeamOutcomeStatusCache,
} from '../../../src/services/teambrain/automatic-filing.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { processAgentResponse } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { clearTeamApps, readTeamApps, writeTeamApps } from '../../../src/shared/team-apps.js';
import { teamCategories } from '../../../src/shared/team-categories.js';
import { starterFolders } from '../../../src/shared/team-folder-catalog.js';
import { fetchTeamBrainStatus } from '../../../src/shared/teambrain.js';
import { startTeamBrainMock, MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, MOCK_TEAM } from '../../helpers/teambrain-mock-server.js';

function allow(origin: string, repositories: string[], projects: string[] = [], id = MOCK_TEAM.id) {
  const c = { syncToken: MOCK_SEAT_SETUP_TOKEN, syncUserId: MOCK_SEAT_USER_ID, teambrainUrl: origin, teamId: id };
  const rule = { projects, repositories };
  expect(saveGuardrails(c, id, rule, previewId(c, id, rule))).toBe(true);
  return c;
}

afterEach(async () => {
  await flushTeamOutcomes();
  resetTeamOutcomeStatusCache();
  clearTeamApps();
});

const obs = (overrides: Partial<{
  title: string; type: string; subtitle: string | null; narrative: string | null; facts: string[];
}> = {}) => ({
  title: 'Updated roadmap',
  type: 'discovery',
  subtitle: null,
  narrative: null,
  concepts: [],
  facts: [],
  files_read: [],
  files_modified: [],
  ...overrides,
});

describe('automatic-filing unit checks', () => {
  it('derives immutable teamCategories keys without mutable team name slug', () => {
    const a = teamCategories('https://cmem.ai', { id: 'team-1', name: 'Acme Eng' });
    const b = teamCategories('https://cmem.ai', { id: 'team-1', name: 'Acme Renamed Corp' });
    expect(a).toEqual(b);
    expect(a[0]).toMatch(/^tb-[0-9a-f]{16}-decisions$/);
    expect(a[0]).not.toContain('acme');
  });

  it('parses canonical git remotes while preserving full GitLab and Azure subgroup paths', () => {
    expect(parseCanonicalGitRemote('https://github.com/beige-ai/backend.git')).toEqual({
      host: 'github.com', ownerSegments: ['beige-ai'], ownerPath: 'beige-ai', repo: 'backend',
    });
    expect(parseCanonicalGitRemote('git@github.com:beige-ai/backend.git')).toEqual({
      host: 'github.com', ownerSegments: ['beige-ai'], ownerPath: 'beige-ai', repo: 'backend',
    });
    expect(parseCanonicalGitRemote('https://gitlab.com/other-client/beige-ai/secret.git')).toEqual({
      host: 'gitlab.com', ownerSegments: ['other-client', 'beige-ai'], ownerPath: 'other-client/beige-ai', repo: 'secret',
    });
    expect(parseCanonicalGitRemote('https://dev.azure.com/other-client/Beige%20AI/_git/secret')).toEqual({
      host: 'dev.azure.com', ownerSegments: ['other-client', 'Beige AI'], ownerPath: 'other-client/Beige AI', repo: 'secret',
    });
    expect(parseCanonicalGitRemote('git@ssh.dev.azure.com:v3/other-client/Beige%20AI/secret')).toEqual({
      host: 'ssh.dev.azure.com', ownerSegments: ['other-client', 'Beige AI'], ownerPath: 'other-client/Beige AI', repo: 'secret',
    });
    expect(parseCanonicalGitRemote('file:///tmp/beige-ai/repo')).toBeNull();
    expect(parseCanonicalGitRemote('https://github.com/acme/../other/repo')).toBeNull();
    expect(parseCanonicalGitRemote('https://github.com/acme%2frepo/app')).toBeNull();
  });

  it('blocks built-in secrets, formatted PII, NFKC homoglyphs, and narrative/facts redaction markers while allowing clean code titles and CJK', () => {
    // Built-in redaction patterns missed by wire-only findSecretSpans
    expect(matchFolder(obs({ title: 'Rotated roadmap sb_secret_abcdefghijklmnopqrstuvwxyz1234' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Updated roadmap whsec_abcdefghijklmnopqrstuvwxyz123456' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Synced roadmap lin_api_abcdefghijklmnopqrstuvwxyz1234567890' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Added roadmap GOCSPX-abcdefghijklmnopqrstuvwxyz12' }), starterFolders)).toBe(-1);

    // Formatted PII: SSN, phone, credit card, IPv4, email, local home path
    expect(matchFolder(obs({ title: 'Updated customer 123-45-6789' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Called customer 415-555-0199' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Tested billing 4242-4242-4242-4242' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Deployed API to 10.0.1.42' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Emailed alice@example.com about roadmap' }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Updated /Users/alice/roadmap.md' }), starterFolders)).toBe(-1);

    // NFKC fullwidth keyword bypass
    expect(matchFolder(obs({ title: 'Changed roadmap ｐａｓｓｗｏｒｄ' }), starterFolders)).toBe(-1);

    // Redaction markers in narrative or facts
    expect(matchFolder(obs({ title: 'Updated roadmap', narrative: "Rotated <redacted type='stripe_key'/>" }), starterFolders)).toBe(-1);
    expect(matchFolder(obs({ title: 'Updated roadmap', facts: ["Found <redacted type='github_token'/> in env"] }), starterFolders)).toBe(-1);

    // Routine engineering titles with paths, scoped packages, or generics stay allowed
    expect(matchFolder(obs({ title: 'Refactored src/auth.ts for @google/genai Result<T> bug' }), starterFolders)).toBe(2);

    // CJK phrase matching without spaces
    const cjkFolders = [{ id: 'jp', name: '意思決定', terms: ['ローンチ承認'] }];
    expect(matchFolder(obs({ title: '新機能のローンチ承認を完了した' }), cjkFolders)).toBe(0);
  });

  it('rejects echoed TeamBrain, memory retrieval, and browser extension tools', () => {
    expect(isDisallowedAutoFilingTool('Edit', 'claude-code')).toBe(false);
    expect(isDisallowedAutoFilingTool('mcp__claude-mem__team_search', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__claude-mem__top_of_mind', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__cmem__search', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('team_search', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('top_of_mind', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__claude-in-chrome__navigate', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__claude-browser__read_page', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__computer-use__screenshot', 'claude-code')).toBe(true);
    expect(isDisallowedAutoFilingTool('mcp__gmail__search', 'claude-code')).toBe(true);
  });
});

it('files new observer outcomes asynchronously, follows folder edits, prunes remote-off enrollment, and handles folder_catalog: null', async () => {
  const hub = await startTeamBrainMock();
  const cwd = mkdtempSync(path.join(tmpdir(), 'cmem-outcomes-'));
  execFileSync('git', ['init', '-q', cwd]);
  execFileSync('git', ['-C', cwd, 'remote', 'add', 'origin', 'git@github.com:acme-eng/repo.git']);
  allow(hub.origin, ['github.com/acme-eng/repo']);
  const config = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_PROJECT_NAME_SOURCE: 'git-remote',
    CLAUDE_MEM_TEAMBRAIN_URL: hub.origin,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
  }));
  const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
  const { activeMode, activeModeId } = mode;
  mode.loadMode('code');
  const store = new SessionStore(':memory:');
  const db = {
    getSessionById: (id: number) => store.getSessionById(id),
    getSessionStore: () => store,
    getCloudSync: () => null,
  } as unknown as DatabaseManager;
  const manager = new SessionManager(db);
  const projects = teamCategories(hub.origin, MOCK_TEAM);
  const member = { ...MOCK_TEAM, role: 'member', broadcasting: true, projects };
  const enroll = (since: number) => {
    resetTeamOutcomeStatusCache();
    writeTeamApps({
      version: 1, projects, teams: [member.id], checkedAt: Date.now(), apps: {}, asks: {},
      teamProjects: { [member.id]: projects },
      categoryEnrollment: { [member.id]: { origin: hub.origin, user: MOCK_SEAT_USER_ID, since, name: member.name } },
    });
  };
  hub.state.teams = [{ ...member, folder_catalog: null }];
  const sid = store.createSDKSession('content', 'acme-eng/repo', 'Update the app');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const session = manager.initializeSession(sid, undefined, 1);
  session.memorySessionId = 'memory';
  const messages = manager.getMessageIterator(sid);
  const turn = async (titles: string[], tool = 'Edit', source = session.project, subtitle = '', mcpToolName?: string) => {
    manager.queueObservation(sid, { cwd, tool_name: tool, mcpToolName, tool_input: {}, tool_response: 'ok', prompt_number: 1, captureProject: source });
    await messages.next();
    await processAgentResponse(titles.map(title => `<observation><type>discovery</type><title>${title}</title>
      <subtitle>${subtitle}</subtitle><narrative>Private details</narrative></observation>`).join(''), session, db, manager, undefined, 0, null, 'SDK');
    await flushTeamOutcomes();
  };
  const rows = () => store.db.query("SELECT project, title, narrative FROM observations WHERE project LIKE 'tb-%' ORDER BY id").all();
  try {
    enroll(1);
    const titles = ['Approved the launch', 'Updated roadmap', 'Fixed API bug', 'Improved customer support',
      'Launched marketing campaign', 'Updated hiring runbook'];
    // folder_catalog: null must be accepted as absent (using starterFolders)
    await turn(titles);
    expect(rows()).toEqual(titles.map((title, i) => ({ project: projects[i], title, narrative: null })));
    // Second turn within TTL reuses cached status and deduplicates identical rows
    const statusCallsBefore = hub.requestsTo('/api/teambrain/cli/status').length;
    await turn(titles);
    expect(hub.requestsTo('/api/teambrain/cli/status').length).toBe(statusCallsBefore);
    expect(rows()).toHaveLength(6);

    // Custom catalog + team rename preserves immutable tb-<hash>-<folder> keys
    const folders = [...starterFolders, { id: 'eu', name: 'Partnerships', terms: ['reseller agreement'] }];
    const custom = teamCategories(hub.origin, { ...member, name: 'Acme Renamed', folderCatalog: { folders } });
    hub.state.teams = [{ ...member, name: 'Acme Renamed', projects: custom, folder_catalog: { revision: 1, folders } }];
    resetTeamOutcomeStatusCache();
    await turn(['Finalized reseller agreement']);
    expect(rows().at(-1)).toMatchObject({ project: custom[6] });

    folders[6] = { id: 'eu', name: 'Events', terms: ['summit'] };
    resetTeamOutcomeStatusCache();
    await turn(['Scheduled annual summit', 'Another reseller agreement']);
    expect(rows()).toHaveLength(8);
    expect(rows().at(-1)).toMatchObject({ project: custom[6], title: 'Scheduled annual summit' });

    await turn(['Signed the release'], 'Edit', session.project, 'Confirmed the autumn summit');
    expect(store.db.query("SELECT project, subtitle, narrative FROM observations WHERE project=? ORDER BY id DESC LIMIT 1")
      .get(custom[6])).toEqual({ project: custom[6], subtitle: 'Confirmed the autumn summit', narrative: null });

    hub.state.status = { status: 503 };
    resetTeamOutcomeStatusCache();
    await turn(['Confirmed summit speakers']);
    hub.state.status = null;

    await turn(['Revised sales plan'], 'Edit', 'private');
    await turn(['Personal customer details', 'API password changed', 'No match', 'Marketing hiring']);

    // Another team already receives all projects
    hub.state.teams.push({ ...member, id: 'other', projects: null });
    resetTeamOutcomeStatusCache();
    await turn(['New API build']);

    // Remote sharing OFF prunes stale local categoryEnrollment
    hub.state.teams = [{ ...member, broadcasting: false, projects: [] }];
    resetTeamOutcomeStatusCache();
    await turn(['Revised roadmap']);
    expect(readTeamApps()?.categoryEnrollment?.[member.id]).toBeUndefined();

    // Re-enroll and verify partial folder sharing skips unselected folder
    enroll(1);
    hub.state.teams = [{ ...member, projects: projects.slice(0, 1) }];
    await turn(['New product roadmap']);

    hub.state.teams = [member];
    enroll(Date.now() + 10000);
    await turn(['Approved release']);
    expect(rows()).toHaveLength(9);

    enroll(1);
    // Connected apps, echoed TeamBrain tools, browser extension tools, sensitive subtitles
    await turn(['New support ticket'], 'mcp__gmail__search');
    await turn(['Another support ticket'], 'Search', session.project, '', 'mcp__gmail__search');
    await turn(['Another summit update'], 'mcp__claude-mem__team_search');
    await turn(['Personal summit reminder'], 'mcp__claude-mem__top_of_mind');
    await turn(['Browser summit note'], 'mcp__claude-in-chrome__navigate');
    await turn(['Scheduled summit'], 'Edit', session.project, 'Private transcript');

    // A later plain edit may still summarize a previously seen app result.
    await turn(['Approved follow-up from ordinary edit']);
    expect(rows()).toHaveLength(9);
    expect(store.db.query("SELECT title FROM observations WHERE title='Approved follow-up from ordinary edit'").get()).toBeTruthy();

    // Cloud Sync notify wakes once per batch (even with multiple inserted notes) and not on duplicates
    enroll(1);
    let notifyCount = 0;
    const syncDb = {
      getSessionStore: () => store,
      getCloudSync: () => ({ notify: () => { notifyCount += 1; } }),
    } as unknown as DatabaseManager;
    const fileBatch = (batchNotes: ReturnType<typeof obs>[]) => fileTeamOutcomes(syncDb, 'acme-eng/repo', 'claude-code', [
      { type: 'observation', cwd, tool_name: 'Edit', _persistentId: 1, _originalTimestamp: Date.now() },
    ], batchNotes);
    await fileBatch([obs({ title: 'Approved launch schedule', type: 'decision' }), obs({ title: 'Shipped new UX feature', type: 'feature' })]);
    expect(notifyCount).toBe(1);
    await fileBatch([obs({ title: 'Approved launch schedule', type: 'decision' })]);
    expect(notifyCount).toBe(1);
    // Pre-filter avoids HTTP calls when no notes are shareable
    resetTeamOutcomeStatusCache();
    const statusCallsPreFilter = hub.requestsTo('/api/teambrain/cli/status').length;
    await fileBatch([obs({ title: 'Leaked 123-45-6789 roadmap', type: 'decision' })]);
    expect(hub.requestsTo('/api/teambrain/cli/status').length).toBe(statusCallsPreFilter);

    // Remote OFF prunes enrollment and does not wake sync
    hub.state.teams = [{ ...member, broadcasting: false, projects: [] }];
    resetTeamOutcomeStatusCache();
    await fileBatch([obs({ title: 'Approved revised launch', type: 'decision' })]);
    expect(notifyCount).toBe(1);
    expect(readTeamApps()?.categoryEnrollment?.[member.id]).toBeUndefined();
    expect(store.db.query("SELECT title FROM observations WHERE title='Revised roadmap'").get()).toBeTruthy();
  } finally {
    await messages.return(undefined);
    session.abortController.abort();
    manager.removeSessionImmediate(sid);
    store.close();
    Object.assign(mode, { activeMode, activeModeId });
    config.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
    await hub.stop();
  }
}, 15000);

it('enforces verified org scope (no bare path-mode matching, rejects subgroups/non-canonical hosts/system/temp/excluded cwds) and never blocks processAgentResponse', async () => {
  const hub = await startTeamBrainMock();
  const projects = teamCategories(hub.origin, MOCK_TEAM);
  const member = { ...MOCK_TEAM, role: 'member', broadcasting: true, projects };
  hub.state.teams = [member];

  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'cmem-autofiling-'));
  const initRepo = (dirName: string, remoteUrl?: string) => {
    const dir = path.join(tmpRoot, dirName);
    execFileSync('git', ['init', dir], { stdio: 'ignore' });
    if (remoteUrl) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remoteUrl], { stdio: 'ignore' });
    return dir;
  };
  const validGithubRepo = initRepo('gh-acme', 'https://github.com/acme-eng/backend.git');
  const gitlabSubgroupRepo = initRepo('gl-subgroup', 'https://gitlab.com/other-client/acme-eng/secret.git');
  const azureSubgroupRepo = initRepo('az-subgroup', 'https://dev.azure.com/other-client/Acme%20Eng/_git/secret');
  const foreignHostRepo = initRepo('foreign-host', 'https://git.other-client.com/acme-eng/backend.git');
  const noRemoteRepo = initRepo('local-only');
  const envDir = initRepo('custom-dir');

  let settingsOverride: Partial<ReturnType<typeof SettingsDefaultsManager.getAllDefaults>> = {};
  const config = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_TEAMBRAIN_URL: hub.origin,
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    ...settingsOverride,
  }));

  const store = new SessionStore(':memory:');
  const db = {
    getSessionById: (id: number) => store.getSessionById(id),
    getSessionStore: () => store,
    getCloudSync: () => null,
  } as unknown as DatabaseManager;

  const writeEnrollment = () => {
    resetTeamOutcomeStatusCache();
    writeTeamApps({
      version: 1, projects, teams: [member.id], checkedAt: Date.now(), apps: {}, asks: {},
      teamProjects: { [member.id]: projects },
      categoryEnrollment: { [member.id]: { origin: hub.origin, user: MOCK_SEAT_USER_ID, since: 1, name: member.name } },
    });
  };
  const countFiled = () => (store.db.query("SELECT COUNT(*) as n FROM observations WHERE project LIKE 'tb-%'").get() as { n: number }).n;

  try {
    writeEnrollment();

    const batch = [{ type: 'observation' as const, tool_name: 'Edit', cwd: validGithubRepo, _persistentId: 1, _originalTimestamp: Date.now() }];
    const attempt = (title: string, items = batch) => fileTeamOutcomes(db, 'acme-eng/backend', 'claude-code', items, [obs({ title, type: 'decision' })]);
    await attempt('No member choice');
    const connection = allow(hub.origin, ['github.com/acme-eng/*']);
    expect(readGuardrails({ ...connection, syncUserId: 'another' }, member.id)).toBeNull();
    expect(readGuardrails(connection, 'another')).toBeNull();
    await attempt('Old work', [{ ...batch[0], _originalTimestamp: 1 }]);
    await attempt('Mixed checkout', [...batch, { ...batch[0], cwd: noRemoteRepo }]);
    await attempt('Missing checkout', [{ ...batch[0], cwd: '' }]);
    await attempt('Mixed missing checkout', [{ ...batch[0], _originalTimestamp: Date.now() }, { ...batch[0], cwd: '', _originalTimestamp: Date.now() }]);
    expect(countFiled()).toBe(0);
    expect(hub.requests).toHaveLength(0);

    // 1. Default 'path' mode: bare local folder named after the team MUST NOT file
    settingsOverride = { CLAUDE_MEM_PROJECT_NAME_SOURCE: 'path' };
    await fileTeamOutcomes(db, 'acme-eng', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', _persistentId: 1, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved bare path leak', type: 'decision' })]);
    await fileTeamOutcomes(db, 'acme-eng/scratch', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', _persistentId: 2, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved path worktree leak', type: 'decision' })]);
    expect(countFiled()).toBe(0);

    // 2. Hard-blocked internal/system projects and temp/fixture folders
    settingsOverride = { CLAUDE_MEM_PROJECT_NAME_SOURCE: 'git-remote' };
    for (const blocked of ['__my_work__', '__top_of_mind__', 'acme-eng/__my_work__', 'tmp-fixture-123', 'acme-eng/tmp']) {
      await fileTeamOutcomes(db, blocked, 'claude-code', [
        { type: 'observation', tool_name: 'Edit', _persistentId: 3, _originalTimestamp: Date.now() },
      ], [obs({ title: `Approved ${blocked}`, type: 'decision' })]);
    }
    expect(countFiled()).toBe(0);

    // 3. Git-remote mode with cwd: rejects GitLab/Azure subgroups, non-canonical host, and local-only repo
    for (const [slug, cwd] of [
      ['acme-eng/secret', gitlabSubgroupRepo],
      ['Acme Eng/secret', azureSubgroupRepo],
      ['acme-eng/backend', foreignHostRepo],
      ['acme-eng', noRemoteRepo],
      ['acme-eng/backend', noRemoteRepo],
    ]) {
      await fileTeamOutcomes(db, slug, 'claude-code', [
        { type: 'observation', tool_name: 'Edit', cwd, _persistentId: 4, _originalTimestamp: Date.now() },
      ], [obs({ title: `Approved from ${path.basename(cwd)}`, type: 'decision' })]);
    }
    expect(countFiled()).toBe(0);

    // 4. Path-glob exclusion on m.cwd blocks filing even when git remote matches
    settingsOverride = {
      CLAUDE_MEM_PROJECT_NAME_SOURCE: 'git-remote',
      CLAUDE_MEM_EXCLUDED_PROJECTS: `${validGithubRepo}/**`,
    };
    await fileTeamOutcomes(db, 'acme-eng/backend', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', cwd: validGithubRepo, _persistentId: 5, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved excluded cwd', type: 'decision' })]);
    expect(countFiled()).toBe(0);

    // 5. Canonical GitHub repo without exclusion DOES file
    settingsOverride = { CLAUDE_MEM_PROJECT_NAME_SOURCE: 'git-remote', CLAUDE_MEM_EXCLUDED_PROJECTS: '' };
    await fileTeamOutcomes(db, 'acme-eng/backend', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', cwd: validGithubRepo, _persistentId: 6, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved canonical GitHub repo', type: 'decision' })]);
    await fileTeamOutcomes(db, 'other/backend', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', cwd: validGithubRepo, _persistentId: 7, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved mismatched repo label', type: 'decision' })]);
    expect(countFiled()).toBe(1);

    const current = readTeamApps()!;
    allow(hub.origin, ['github.com/acme-eng/backend'], [], 'second');
    writeTeamApps({ ...current, categoryEnrollment: { ...current.categoryEnrollment, second: current.categoryEnrollment![member.id] } });
    const fresh = () => [{ ...batch[0], _originalTimestamp: Date.now() }];
    await attempt('Ambiguous routing', fresh());
    expect(countFiled()).toBe(1);
    writeEnrollment();
    hub.state.status = { delayMs: 100, body: { teams: [member] } };
    const pending = attempt('Paused during lookup', fresh());
    allow(hub.origin, []);
    await pending;
    hub.state.status = null;
    expect(countFiled()).toBe(1);

    // 6. Explicit CLAUDE_MEM_PROJECT_ENVIRONMENTS match works even in path mode (and rejects mismatched cwd)
    settingsOverride = {
      CLAUDE_MEM_PROJECT_NAME_SOURCE: 'path',
      CLAUDE_MEM_PROJECT_ENVIRONMENTS: JSON.stringify([{ name: 'acme-eng/custom', patterns: [`${envDir}/**`] }]),
    };
    allow(hub.origin, [], ['acme-eng/custom']);
    await fileTeamOutcomes(db, 'acme-eng/custom', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', cwd: foreignHostRepo, _persistentId: 7, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved outside env dir', type: 'decision' })]);
    expect(countFiled()).toBe(1);
    await fileTeamOutcomes(db, 'acme-eng/custom', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', cwd: envDir, _persistentId: 8, _originalTimestamp: Date.now() },
    ], [obs({ title: 'Approved inside env dir', type: 'decision' })]);
    expect(countFiled()).toBe(2);

    allow(hub.origin, ['github.com/acme-eng/backend']);
    // 7. processAgentResponse does NOT block on slow /api/teambrain/cli/status
    settingsOverride = { CLAUDE_MEM_PROJECT_NAME_SOURCE: 'git-remote', CLAUDE_MEM_PROJECT_ENVIRONMENTS: '' };
    resetTeamOutcomeStatusCache();
    hub.state.status = { delayMs: 350, status: 200, body: { teams: [member] } };
    const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
    const { activeMode, activeModeId } = mode;
    mode.loadMode('code');
    const manager = new SessionManager(db);
    const sid = store.createSDKSession('nonblocking', 'acme-eng/backend', 'Ship feature');
    store.ensureMemorySessionIdRegistered(sid, 'mem-nb');
    const session = manager.initializeSession(sid, undefined, 1);
    session.memorySessionId = 'mem-nb';
    const messages = manager.getMessageIterator(sid);
    try {
      manager.queueObservation(sid, {
        tool_name: 'Edit', tool_input: {}, tool_response: 'ok', prompt_number: 1,
        captureProject: 'acme-eng/backend', cwd: validGithubRepo,
      });
      await messages.next();
      const startedAt = Date.now();
      await processAgentResponse(
        '<observation><type>decision</type><title>Approved nonblocking pipeline</title><subtitle></subtitle><narrative>Detail</narrative></observation>',
        session, db, manager, undefined, 0, null, 'SDK',
      );
      const elapsed = Date.now() - startedAt;
      // Must return well before the 350ms status delay finishes
      expect(elapsed).toBeLessThan(250);
      await flushTeamOutcomes();
      expect(countFiled()).toBe(3);
    } finally {
      await messages.return(undefined);
      session.abortController.abort();
      manager.removeSessionImmediate(sid);
      Object.assign(mode, { activeMode, activeModeId });
    }
  } finally {
    store.close();
    config.mockRestore();
    rmSync(tmpRoot, { recursive: true, force: true });
    await hub.stop();
  }
}, 15000);

it('requires both filters and matches full repository paths without prefix or subgroup leakage', () => {
  const rule = { projects: ['Acme'], repositories: ['github.com/acme/*'] };
  expect(matchesGuardrails(rule, 'Acme', 'github.com/acme/app')).toBe(true);
  expect(matchesGuardrails(rule, 'Acme', 'github.com/acme-old/app')).toBe(false);
  expect(matchesGuardrails(rule, 'Acme', 'github.com/acme/sub/app')).toBe(false);
  expect(matchesGuardrails(rule, 'Other', 'github.com/acme/app')).toBe(false);
  expect(matchesGuardrails(rule, 'Acme', null)).toBe(false);
  expect(matchesGuardrails({ projects: [], repositories: [] }, 'Acme', 'github.com/acme/app')).toBe(false);
});

it('treats an unreadable folder_catalog as absent instead of failing status for every team', async () => {
  const hub = await startTeamBrainMock();
  const connection = {
    teambrainUrl: hub.origin,
    syncToken: MOCK_SEAT_SETUP_TOKEN,
    syncUserId: MOCK_SEAT_USER_ID,
    teamId: MOCK_TEAM.id,
  };
  try {
    for (const unreadable of [
      { version: 99, items: [] },
      { revision: 0, folders: [{ id: 'BAD ID!', name: 'Broken', terms: ['x'] }] },
      { revision: 0, folders: [{ id: 'decisions', name: 'Decisions' }, { id: 'product', name: 'Product', terms: null }] },
      'not-an-object',
    ]) {
      hub.state.teams = [
        { ...MOCK_TEAM, role: 'owner', broadcasting: true, projects: [], folder_catalog: unreadable },
        { id: 'team_2', name: 'Beta', role: 'member', broadcasting: true, projects: ['beta-app'] },
      ];
      const result = await fetchTeamBrainStatus(connection, 2_000);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.value).toHaveLength(2);
      expect(result.value[0].id).toBe(MOCK_TEAM.id);
      expect(result.value[0].folderCatalog).toBeUndefined();
      expect(result.value[0].folderCatalogReadOnly).toBeUndefined();
      expect(result.value[1].id).toBe('team_2');
    }
  } finally {
    await hub.stop();
  }
});
