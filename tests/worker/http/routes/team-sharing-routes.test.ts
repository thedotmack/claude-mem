import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { TeamSharingRoutes } from '../../../../src/services/worker/http/routes/TeamSharingRoutes.js';
import type { TeamSharing } from '../../../../src/shared/team-sharing.js';
import { clearTeamApps, readTeamApps, recordTeamAppAsk, teamAppHold, writeTeamApps, type TeamApps } from '../../../../src/shared/team-apps.js';
import { teamProjectKey, type TeamBrainSettings } from '../../../../src/shared/teambrain.js';
import { folderContextUpdates } from '../../../../src/shared/folder-context.js';
import type { SettingsDefaults } from '../../../../src/shared/SettingsDefaultsManager.js';
import { MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, startTeamBrainMock, type TeamBrainMock } from '../../../helpers/teambrain-mock-server.js';

const TEAM = { id: 'team_1', name: 'Acme', role: 'member', broadcasting: false, projects: null as string[] | null };
const folders = ['acme-web/feature', 'acme-web', 'Acme-API', 'personal-site', 'owner/repo'];
let upstream: TeamBrainMock;
let worker: Server;
let url: string;
let settings: Partial<TeamBrainSettings & SettingsDefaults>;
/** Stands in for settings.json: what the route saves is what it reads next. */
let saveContext = (answers: Parameters<typeof folderContextUpdates>[1]) => {
  settings = { ...settings, ...folderContextUpdates(settings, answers) };
  return { ok: true } as { ok: true } | { ok: false; reason: string };
};

beforeAll(async () => {
  upstream = await startTeamBrainMock();
  const app = express();
  app.use(express.json());
  new TeamSharingRoutes(() => settings, () => ({
    projects: folders,
    registered: [{ name: 'Linear', account: 'me@example.com', local: false }, { name: 'Granola', local: true }],
    used: [{ project: 'acme-web', toolName: 'mcp__linear__get', lastUsedAt: 9 }, { project: 'acme-api', toolName: 'mcp__slack__read', lastUsedAt: 5 }],
    connectorNames: new Map(),
  }), 300, answers => saveContext(answers)).setupRoutes(app);
  worker = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => worker.once('listening', () => resolve()));
  url = `http://127.0.0.1:${(worker.address() as { port: number }).port}/api/teambrain/sharing`;
});
afterAll(async () => {
  await new Promise<void>(resolve => worker.close(() => resolve()));
  await upstream.stop();
});
beforeEach(() => {
  upstream.requests.length = 0;
  upstream.state.teams = [{ ...TEAM }];
  upstream.state.status = null;
  upstream.state.membership = {};
  settings = { CLAUDE_MEM_TEAMBRAIN_URL: upstream.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'team_1',
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN, CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID };
});
afterEach(() => clearTeamApps());

const read = async (team = '') => (await fetch(`${url}?team_id=${team}`)).json() as Promise<TeamSharing>;
const save = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const slack = { key: 'slack', label: 'slack' };
const kept: TeamApps = { version: 1, teams: ['team_1'], projects: ['acme-web'], checkedAt: 1, asks: {},
  apps: { linear: { label: 'Linear', included: true } } };

describe('reading what a TeamBrain gets from this computer', () => {
  it('lists each folder once and each app with the folders it was used in, none chosen', async () => {
    expect(await read()).toEqual({
      configured: true, chosen: false, team: { id: 'team_1', name: 'Acme' }, projects: [],
      workspaceUrl: `${upstream.origin}/teambrain/app?team=team_1&view=projects`,
      folders: [
        { key: 'acme-web', label: 'acme-web', project: 'acme-web' },
        { key: 'acme-api', label: 'Acme-API', project: 'Acme-API' },
        { key: 'personal-site', label: 'personal-site', project: 'personal-site' },
        { key: 'owner', label: 'owner/repo', project: 'owner/repo' },
      ],
      apps: [
        { key: 'linear', label: 'Linear', projects: ['acme-web'], accounts: ['me@example.com'], local: false, category: 'dev', choice: null },
        { key: 'slack', label: 'slack', projects: ['acme-api'], accounts: [], local: false, category: 'other', choice: null },
        { key: 'granola', label: 'Granola', projects: [], accounts: [], local: true, category: 'other', choice: null },
      ],
      context: { folderFilesEverywhere: false, folderFiles: [], briefLeftOut: [] },
    });
  });

  it('sorts folders by recency, includes observation counts, flags temp fixtures, and classifies dev vs personal apps', async () => {
    const customApp = express();
    customApp.use(express.json());
    new TeamSharingRoutes(() => settings, () => ({
      projects: ['old-repo', 'tmp-fixture-123', 'active-repo/branch', 'active-repo'],
      projectStats: {
        'old-repo': { observationCount: 3, lastObservedAt: 1_000 },
        'tmp-fixture-123': { observationCount: 1, lastObservedAt: 2_000 },
        'active-repo/branch': { observationCount: 4, lastObservedAt: 5_000 },
        'active-repo': { observationCount: 10, lastObservedAt: 4_000 },
      },
      registered: [
        { name: 'GitHub', local: true },
        { name: 'PostHog', local: false },
        { name: 'Gmail', local: false },
        { name: 'Google Calendar', local: false },
      ],
      used: [],
      connectorNames: new Map(),
    }), 300).setupRoutes(customApp);
    const server = customApp.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    try {
      const port = (server.address() as { port: number }).port;
      const body = await (await fetch(`http://127.0.0.1:${port}/api/teambrain/sharing`)).json() as Extract<TeamSharing, { configured: true }>;
      expect(body.folders).toEqual([
        { key: 'active-repo', label: 'active-repo', project: 'active-repo', observationCount: 14, lastObservedAt: 5_000 },
        { key: 'tmp-fixture-123', label: 'tmp-fixture-123', project: 'tmp-fixture-123', observationCount: 1, lastObservedAt: 2_000, isTempOrFixture: true },
        { key: 'old-repo', label: 'old-repo', project: 'old-repo', observationCount: 3, lastObservedAt: 1_000 },
      ]);
      expect(body.apps.map(a => [a.key, a.category, a.choice])).toEqual([
        ['github', 'dev', null],
        ['gmail', 'personal', null],
        ['google-calendar', 'personal', null],
        ['posthog', 'dev', null],
      ]);

      // Overlapping names between work.projects and team.projects must not double-count observationCount.
      upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['active-repo', 'remote-only'] }];
      const overlapped = await (await fetch(`http://127.0.0.1:${port}/api/teambrain/sharing`)).json() as Extract<TeamSharing, { configured: true }>;
      expect(overlapped.folders.find(f => f.key === 'active-repo')?.observationCount).toBe(14);
      expect(overlapped.folders.find(f => f.key === 'remote-only')?.observationCount).toBe(0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('shows saved choices, folders shared from another computer, and an app that was held before it was chosen', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['acme-web', 'other-laptop'] }];
    writeTeamApps({ ...kept, asks: { granola: { label: 'Granola', project: 'acme-web', told: true } } });
    const sharing = await read() as Extract<TeamSharing, { configured: true }>;
    expect(sharing.chosen).toBe(true);
    expect(sharing.projects).toEqual(['acme-web', 'other-laptop']);
    expect(sharing.folders.map(folder => folder.key)).toContain('other-laptop');
    expect(sharing.apps.find(app => app.key === 'linear')?.choice).toBe('included');
    expect(sharing.apps.find(app => app.key === 'granola')).toMatchObject({ projects: ['acme-web'], choice: null });
  });

  it('says when this computer is in no team, and why a team could not be read', async () => {
    settings = {};
    expect(await read()).toEqual({ configured: false });
    settings = { CLAUDE_MEM_TEAMBRAIN_URL: upstream.origin, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'gone',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN, CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID };
    upstream.state.teams = [];
    expect((await fetch(url)).status).toBe(404);
  });

  it('offers workspace names without exposing other sharing choices or changing the default', async () => {
    upstream.state.teams = [TEAM, { ...TEAM, id: 'team_2', name: 'Beta', broadcasting: true, projects: ['personal-site'] }];
    const teams = [{ id: TEAM.id, name: TEAM.name }, { id: 'team_2', name: 'Beta' }];
    expect(await read('team_2')).toMatchObject({ team: teams[1], teams, projects: ['personal-site'] });
    expect(await read()).toMatchObject({ team: teams[0], projects: [] });
    const missing = await fetch(url + '?team_id=gone');
    expect(missing.status).toBe(404);
    expect((await missing.json()).teams).toEqual(teams);
    expect(upstream.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
  });

  it('recovers only an implicit read with exactly one membership, never an explicit read or write', async () => {
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = 'gone';
    expect((await read()).team?.id).toBe(TEAM.id);
    expect((await fetch(url + '?team_id=gone')).status).toBe(404);
    expect((await save({ teamId: 'gone', projects: null })).status).toBe(404);
    expect(upstream.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    upstream.state.teams = [TEAM, { ...TEAM, id: 'team_2' }];
    expect((await fetch(url)).status).toBe(404);
  });

  it('is closed to other websites', async () => {
    expect((await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await save({ teamId: 'team_1', projects: null }, { origin: 'http://localhost:9' })).status).toBe(403);
    expect(upstream.requests).toHaveLength(0);
  });

  it('keeps label-only catalogs read-only and hides the editor on unreadable catalogs instead of failing status', async () => {
    const catalog = { revision: 0, folders: [{ id: 'decisions', name: 'Decisions' }, { id: 'product', name: 'Product' }] };
    upstream.state.teams = [{ ...TEAM, role: 'owner', projects: [], folder_catalog: catalog }];
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const result = await response.json() as { canEditFolders: boolean; catalog: { folders: { terms: string[] }[] } };
    expect(result.canEditFolders).toBe(false);
    expect(result.catalog.folders.every(f => f.terms.length === 0)).toBe(true);
    upstream.state.teams = [
      { ...TEAM, role: 'owner', projects: [], folder_catalog: {
        revision: 0, folders: [catalog.folders[0], { ...catalog.folders[1], terms: null }],
      } },
      { ...TEAM, id: 'team_2', name: 'Beta', projects: [] },
    ];
    const degradedRes = await fetch(url);
    expect(degradedRes.status).toBe(200);
    const degraded = await degradedRes.json() as Extract<TeamSharing, { configured: true }>;
    expect(degraded.catalog).toBeUndefined();
    expect(degraded.canEditFolders).toBeUndefined();
    expect(degraded.teams).toEqual([{ id: 'team_1', name: 'Acme' }, { id: 'team_2', name: 'Beta' }]);
  });

  it('labels retired team category keys gracefully while preserving the canonical key in project', async () => {
    const retiredKey = 'tb-0123456789abcdef-retired';
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: [retiredKey] }];
    const sharing = await read() as Extract<TeamSharing, { configured: true }>;
    const retired = sharing.folders.find(f => f.key === retiredKey);
    expect(retired).toEqual({ key: retiredKey, label: 'Removed team folder', project: retiredKey, teamFolder: true });
  });

  it('marks team folders with teamFolder: true even when renamed to match a member local repo', async () => {
    folders.push('dotfiles');
    try {
      const catalog = {
        revision: 1,
        folders: [{ id: 'custom1', name: 'dotfiles', terms: ['partner'] }],
      };
      upstream.state.teams = [{ ...TEAM, role: 'member', broadcasting: true, projects: [], folder_catalog: catalog }];
      const sharing = await read() as Extract<TeamSharing, { configured: true }>;
      const teamFolderRow = sharing.folders.find(f => f.key.endsWith('-custom1'));
      const localRepoRow = sharing.folders.find(f => f.key === 'dotfiles');
      expect(teamFolderRow).toMatchObject({ label: 'dotfiles', teamFolder: true });
      expect(teamFolderRow?.project).toBe(teamFolderRow?.key);
      expect(localRepoRow).toEqual({ key: 'dotfiles', label: 'dotfiles', project: 'dotfiles' });
      expect(localRepoRow?.teamFolder).toBeUndefined();
    } finally {
      folders.pop();
    }
  });
});

describe('saving what a TeamBrain gets', () => {
  it('shares the folders and keeps every app that was not included out of them', async () => {
    const response = await save({ teamId: 'team_1', projects: ['acme-web'], apps: { linear: true, slack: false, granola: false } });
    expect(response.status).toBe(200);
    expect(upstream.requestsTo('/api/teambrain/cli/membership')[0].body).toEqual({ team_id: 'team_1', broadcasting: true, projects: ['acme-web'] });
    expect(JSON.stringify([upstream.requests, readTeamApps()])).not.toContain('me@example.com');
    const saved = readTeamApps()!;
    expect(saved).toMatchObject({ teams: ['team_1'], projects: ['acme-web'] });
    expect(teamAppHold(saved, 'acme-web', { key: 'linear', label: '' })).toBeNull();
    expect(teamAppHold(saved, 'acme-web', slack)).toBe('left_out');
  });

  it('starts someone who shared nothing before with every app left out, even when the request names none', async () => {
    expect((await save({ teamId: 'team_1', projects: ['acme-web'] })).status).toBe(200);
    expect(teamAppHold(readTeamApps(), 'acme-web', slack)).toBe('undecided');
  });

  it('shares the folder the page shows when it is known by two names, one folder per owner as cmem.ai shares it', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['thedotmack/claude-mem', 'owner/web', 'owner/api'] }];
    folders.push('claude-mem');
    try {
      const { folders: shown } = await read() as Extract<TeamSharing, { configured: true }>;
      for (const { key, label } of shown) expect(teamProjectKey(label)).toBe(key);
      expect(shown.filter(f => f.key.startsWith('owner'))).toHaveLength(1);
    } finally { folders.pop(); }
  });

  it('does not carry the apps included for one team over to a team joined later and preserves existing teams', async () => {
    await save({ teamId: 'team_1', projects: ['acme-web'], apps: { linear: true } });
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['acme-web'] }, { ...TEAM, id: 'team_2', name: 'Beta' }];
    const choiceFor = async (team: string, appKey = 'linear') =>
      ((await read(team)) as Extract<TeamSharing, { configured: true }>).apps.find(app => app.key === appKey)!.choice;
    expect(await choiceFor('team_1')).toBe('included');
    expect(await choiceFor('team_2')).toBeNull();

    // Saving choices for team_2 must preserve team_1's choices and keep per-project holds accurate.
    await save({ teamId: 'team_2', projects: ['personal-site'], apps: { slack: true } });
    expect(await choiceFor('team_1', 'linear')).toBe('included');
    expect(await choiceFor('team_2', 'slack')).toBe('included');
    expect(await choiceFor('team_2', 'linear')).toBeNull();
    const savedApps = readTeamApps()!;
    expect(teamAppHold(savedApps, 'acme-web', { key: 'linear', label: 'Linear' })).toBeNull();
    expect(teamAppHold(savedApps, 'personal-site', { key: 'linear', label: 'Linear' })).toBe('undecided');
    expect(teamAppHold(savedApps, 'personal-site', slack)).toBeNull();
  });

  it('lets older days be copied on day one only when every app used there was answered about and included', async () => {
    const cutoffAfter = async (apps?: Record<string, boolean>) => {
      clearTeamApps();
      await save({ teamId: 'team_1', projects: ['acme-web'], ...(apps ? { apps } : {}) });
      return readTeamApps()!.heldSince;
    };
    expect(await cutoffAfter({ linear: true })).toBeUndefined();
    expect(await cutoffAfter()).toBeGreaterThan(0);
    expect(await cutoffAfter({ linear: false })).toBeGreaterThan(0);
  });

  it('already holds apps back while cmem.ai is being told to share', async () => {
    upstream.state.membership = { delayMs: 120 };
    const saving = save({ teamId: 'team_1', projects: null, apps: { linear: true } });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(teamAppHold(readTeamApps(), 'anything', slack)).toBe('undecided');
    await saving;
  });

  it('keeps a question about a new app that capture recorded while cmem.ai was answering', async () => {
    writeTeamApps(kept);
    for (const membership of [{ delayMs: 120 }, { delayMs: 120, status: 403, body: { error: 'forbidden' } }, { delayMs: 600 }]) {
      upstream.state.membership = membership;
      const saving = save({ teamId: 'team_1', projects: ['acme-web'], apps: { linear: true } });
      await new Promise(resolve => setTimeout(resolve, 60));
      recordTeamAppAsk({ key: 'granola', label: 'Granola' }, 'acme-web');
      await saving;
      expect(readTeamApps()!.asks.granola).toEqual({ label: 'Granola', project: 'acme-web', told: false });
      writeTeamApps(kept);
    }
  });

  it('stops sharing when no folder is chosen', async () => {
    writeTeamApps(kept);
    await save({ teamId: 'team_1', projects: [] });
    expect(upstream.requestsTo('/api/teambrain/cli/membership')[0].body).toMatchObject({ broadcasting: false, projects: [] });
    expect(teamAppHold(readTeamApps(), 'acme-web', slack)).toBeNull();
  });

  it('puts the earlier choice back when cmem.ai refuses', async () => {
    upstream.state.membership = { status: 403, body: { error: 'forbidden' } };
    expect((await save({ teamId: 'team_1', projects: null, apps: { linear: true } })).status).toBe(403);
    expect(readTeamApps()).toBeNull();
    writeTeamApps(kept);
    await save({ teamId: 'team_1', projects: null, apps: { linear: false } });
    expect(readTeamApps()).toEqual(kept);
  });

  it('stays on the safe side when it is not known whether cmem.ai took the change', async () => {
    writeTeamApps(kept);
    upstream.state.membership = { delayMs: 600 };
    expect((await save({ teamId: 'team_1', projects: ['personal-site'], apps: { slack: true } })).status).toBe(504);
    const saved = readTeamApps()!;
    expect(teamAppHold(saved, 'personal-site', slack)).toBe('undecided');
    expect(saved.checkedAt).toBe(0);
  });

  it('leaves a member who never chose apps alone when only folders change, unless they just joined', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['personal-site'] }];
    await save({ teamId: 'team_1', projects: ['acme-web'] });
    expect(readTeamApps()).toBeNull();
    await save({ teamId: 'team_1', projects: ['acme-web'], apps: {} });
    expect(teamAppHold(readTeamApps(), 'acme-web', slack)).toBe('undecided');
  });

  it('records since when left-out apps were held back, and starts again when one more is', async () => {
    const start = Date.now();
    await save({ teamId: 'team_1', projects: ['acme-web'], apps: { linear: true, slack: false } });
    expect(readTeamApps()!.heldSince).toBeGreaterThanOrEqual(start);

    const held = { ...readTeamApps()!, heldSince: 5 };
    writeTeamApps(held);
    await save({ teamId: 'team_1', projects: ['acme-web'], apps: { slack: true } });
    expect(readTeamApps()!.heldSince).toBe(5);
    await save({ teamId: 'team_1', projects: ['acme-web'], apps: { linear: false } });
    expect(readTeamApps()!.heldSince).toBeGreaterThanOrEqual(start);
  });

  it('saves which folders get context automatically once the team has the folders, and reads it back', async () => {
    const response = await save({ teamId: 'team_1', projects: ['acme-web', 'Acme-API'], apps: {},
      context: { 'acme-web': { files: true, brief: true }, 'acme-api': { files: false, brief: false } } });
    expect(response.status).toBe(200);
    const sharing = await response.json() as Extract<TeamSharing, { configured: true }>;
    expect(sharing.context).toEqual({ folderFilesEverywhere: false, folderFiles: ['acme-web'], briefLeftOut: ['acme-api'] });
    expect((await read() as Extract<TeamSharing, { configured: true }>).context).toEqual(sharing.context);
  });

  it('saves no context when cmem.ai refuses the folders', async () => {
    upstream.state.membership = { status: 403, body: { error: 'forbidden' } };
    const response = await save({ teamId: 'team_1', projects: ['acme-web'], apps: {}, context: { 'acme-web': { files: true, brief: false } } });
    expect(response.status).toBe(403);
    expect(settings.CLAUDE_MEM_FOLDER_MD_PROJECTS).toBeUndefined();
  });

  it('says the folders were shared when their context could not be saved', async () => {
    const before = saveContext;
    saveContext = () => ({ ok: false, reason: 'settings.json could not be updated (EACCES)' });
    try {
      const response = await save({ teamId: 'team_1', projects: ['acme-web'], apps: {}, context: { 'acme-web': { files: true, brief: true } } });
      expect(response.status).toBe(500);
      expect((await response.json() as { error: string }).error)
        .toBe('The folders were shared, but which of them get context automatically was not saved: settings.json could not be updated (EACCES)');
      expect(upstream.requestsTo('/api/teambrain/cli/membership')).toHaveLength(1);
    } finally {
      saveContext = before;
    }
  });

  it('refuses an app or body it does not know', async () => {
    for (const body of [{ teamId: 'team_1', projects: null, apps: { nope: true } }, { teamId: 'team_1', projects: 'all' }, { projects: null },
      { teamId: 'team_1', projects: null, context: { web: { files: 'yes', brief: true } } }]) {
      expect((await save(body)).status).toBe(400);
    }
    expect(upstream.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    expect(readTeamApps()).toBeNull();
  });
});

describe('team category defaults', () => {
  const CATALOG = {
    revision: 0,
    folders: [
      { id: 'decisions', name: 'Decisions' },
      { id: 'product', name: 'Product' },
      { id: 'engineering', name: 'Engineering' },
      { id: 'customers', name: 'Customers' },
      { id: 'growth', name: 'Growth' },
      { id: 'operations', name: 'Operations' },
    ],
  };
  const request = () => ({ teamId: TEAM.id, userId: MOCK_SEAT_USER_ID, origin: upstream.origin, defaults: 'join' });
  const changes = () => upstream.requestsTo('/api/teambrain/cli/membership');

  it('suggests starter folders with human labels on GET /api/teambrain/sharing without sharing until saved', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: false, projects: [], folder_catalog: CATALOG }];
    const described = await read();
    if (!described.configured) throw new Error('expected configured sharing');
    expect(described.projects).toEqual([]);
    expect(described.suggestedProjects).toHaveLength(6);
    const categoryFolders = described.folders.filter(f => f.teamFolder === true);
    expect(categoryFolders.map(f => f.label)).toEqual(
      ['Decisions', 'Product', 'Engineering', 'Customers', 'Growth', 'Operations']);
    expect(categoryFolders.map(f => f.project)).toEqual(described.suggestedProjects);
    expect(changes()).toHaveLength(0);

    // Paused sharing on another computer (broadcasting: false with retained projects) does not suggest defaults.
    upstream.state.teams = [{ ...TEAM, broadcasting: false, projects: ['old-proj'], folder_catalog: CATALOG }];
    const paused = await read();
    if (!paused.configured) throw new Error('expected configured sharing');
    expect(paused.suggestedProjects).toBeUndefined();

    // Saving the suggested starter folders from the sharing page shares those, never folders the team adds later.
    upstream.state.teams = [{ ...TEAM, broadcasting: false, projects: [], folder_catalog: CATALOG }];
    const saved = await save({ teamId: TEAM.id, projects: described.suggestedProjects!, apps: {} });
    expect(saved.status).toBe(200);
    expect(changes().map(hit => hit.body)).toEqual([
      { team_id: TEAM.id, broadcasting: true, projects: described.suggestedProjects },
    ]);
    expect(readTeamApps()?.categoryEnrollment?.[TEAM.id]?.name).toBe(TEAM.name);
  });

  it('enables starter folders on explicit join --defaults and share --defaults even without folder_catalog, omitting follow_folders', async () => {
    for (const extra of [{}, { folder_catalog: null }]) {
      upstream.requests.length = 0;
      clearTeamApps();
      upstream.state.teams = [{ ...TEAM, projects: [], ...extra }];
      const joinRes = await save(request());
      expect(joinRes.status).toBe(200);
      const joinBody = await joinRes.json() as { projects: string[]; folders: Array<{ key: string; label: string; project?: string; teamFolder?: boolean }> };
      expect(joinBody.projects.every(key => /^tb-[a-f0-9]{16}-[a-z0-9]+$/.test(key))).toBe(true);
      expect(joinBody.projects.map(key => key.split('-').at(-1))).toEqual(
        ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations']);
      expect(joinBody.folders.filter(f => f.teamFolder === true).map(f => f.label)).toEqual(
        ['Decisions', 'Product', 'Engineering', 'Customers', 'Growth', 'Operations']);
      expect(changes().map(hit => hit.body)).toEqual([{ team_id: TEAM.id, broadcasting: true, projects: joinBody.projects }]);
    }

    upstream.requests.length = 0;
    clearTeamApps();
    upstream.state.teams = [{ ...TEAM, projects: [] }];
    const enableRes = await save({ ...request(), defaults: 'enable' });
    expect(enableRes.status).toBe(200);
    const { projects } = await enableRes.json() as { projects: string[] };
    expect(projects.every(key => /^tb-[a-f0-9]{16}-[a-z0-9]+$/.test(key))).toBe(true);
    expect(projects.map(key => key.split('-').at(-1))).toEqual(
      ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations']);
    expect(changes().map(hit => hit.body)).toEqual([{ team_id: TEAM.id, broadcasting: true, projects }]);
  });

  it('shares only immutable team-id keys when folder_catalog is advertised, survives team renames, holds apps back, and respects a later stop', async () => {
    upstream.state.teams = [{ ...TEAM, projects: [], folder_catalog: CATALOG }];
    const response = await save(request());
    expect(response.status).toBe(200);
    const { projects } = await response.json() as { projects: string[] };
    expect(projects.map(key => key.split('-').at(-1))).toEqual(
      ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations']);
    expect(projects.every(key => /^tb-[a-f0-9]{16}-[a-z0-9]+$/.test(key) && !key.includes('acme') && !key.includes('/'))).toBe(true);
    expect(changes().map(hit => hit.body)).toEqual([{ team_id: TEAM.id, broadcasting: true, projects, follow_folders: true }]);
    expect(teamAppHold(readTeamApps(), projects[0], slack)).toBe('undecided');
    expect(teamAppHold(readTeamApps(), 'personal-site', slack)).toBeNull();
    expect(readTeamApps()?.categoryEnrollment?.[TEAM.id]?.name).toBe(TEAM.name);

    // Renaming the team produces identical keys and attaches cleanly on a second computer.
    clearTeamApps();
    upstream.state.teams = [{ ...TEAM, name: 'Renamed Corp', broadcasting: true, projects: projects.slice(0, 2), folder_catalog: CATALOG }];
    await save(request());
    expect(changes()).toHaveLength(1);
    expect(readTeamApps()?.teamProjects?.[TEAM.id]).toEqual(projects.slice(0, 2));
    expect(readTeamApps()?.categoryEnrollment?.[TEAM.id]).toBeDefined();

    await save({ teamId: TEAM.id, projects: [] });
    expect(readTeamApps()?.categoryEnrollment?.[TEAM.id]).toBeUndefined();
    upstream.state.teams = [{ ...TEAM, folder_catalog: CATALOG }];
    await save(request());
    expect(changes()).toHaveLength(2);
    await save({ ...request(), defaults: 'enable' });
    expect(changes()).toHaveLength(3);
  });

  it('re-enables defaults on explicit share --defaults even when sharing was paused with retained projects', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: false, projects: ['old-proj'] }];
    const response = await save({ ...request(), defaults: 'enable' });
    expect(response.status).toBe(200);
    const { projects } = await response.json() as { projects: string[] };
    expect(projects).toHaveLength(6);
    expect(changes()).toHaveLength(1);
    expect(changes()[0].body).toEqual({ team_id: TEAM.id, broadcasting: true, projects });
  });

  it('preserves stopped teams and existing asks in team-apps.json during multi-team attach', async () => {
    const teamB = { ...TEAM, id: 'team_2', name: 'Beta', folder_catalog: CATALOG };
    const { teamCategories } = await import('../../../../src/shared/team-categories.js');
    const teamBKeys = teamCategories(upstream.origin, teamB);
    // Team A was explicitly stopped locally (no byTeam entry, recorded in teams[] and asks).
    writeTeamApps({
      version: 1,
      teams: [TEAM.id],
      projects: [],
      checkedAt: 100,
      apps: {},
      asks: { slack: { label: 'Slack', project: 'acme-web', told: false } },
    });
    upstream.state.teams = [
      { ...TEAM, broadcasting: false, projects: [], folder_catalog: CATALOG },
      { ...teamB, broadcasting: true, projects: teamBKeys.slice(0, 2) },
    ];
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = teamB.id;
    const attachRes = await save({ teamId: teamB.id, userId: MOCK_SEAT_USER_ID, origin: upstream.origin, defaults: 'join' });
    expect(attachRes.status).toBe(200);
    const afterAttach = readTeamApps()!;
    expect(afterAttach.teams).toContain(TEAM.id);
    expect(afterAttach.teams).toContain(teamB.id);
    expect(afterAttach.asks.slack).toEqual({ label: 'Slack', project: 'acme-web', told: false });
    expect(afterAttach.categoryEnrollment?.[teamB.id]).toBeDefined();

    // Subsequent defaults: 'join' for stopped Team A still respects its prior stop.
    settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = TEAM.id;
    const teamAJoin = await save(request());
    expect(teamAJoin.status).toBe(200);
    expect(changes()).toHaveLength(0);
  });

  it('leaves existing shares, a different account and ambiguous destinations alone', async () => {
    upstream.state.teams = [{ ...TEAM, broadcasting: true, projects: ['custom'], folder_catalog: CATALOG }];
    await save(request());
    upstream.state.teams = [{ ...TEAM, folder_catalog: CATALOG }];
    expect((await save({ ...request(), userId: 'wrong' })).ok).toBe(false);
    upstream.state.teams = [{ ...TEAM, folder_catalog: CATALOG }, { ...TEAM, id: 'other', broadcasting: true, projects: null }];
    expect((await save(request())).ok).toBe(false);
    expect(changes()).toHaveLength(0);
  });
});
