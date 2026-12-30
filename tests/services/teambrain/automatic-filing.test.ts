import { afterEach, expect, it, spyOn } from 'bun:test';
import { fileTeamOutcomes } from '../../../src/services/teambrain/automatic-filing.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { processAgentResponse } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { clearTeamApps, writeTeamApps } from '../../../src/shared/team-apps.js';
import { teamCategories } from '../../../src/shared/team-categories.js';
import { starterFolders } from '../../../src/shared/team-folder-catalog.js';
import { startTeamBrainMock, MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, MOCK_TEAM } from '../../helpers/teambrain-mock-server.js';

afterEach(clearTeamApps);

it('files new observer outcomes without a tool call, follows folder edits and stops on revoked or ambiguous sharing', async () => {
  const hub = await startTeamBrainMock();
  const config = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_TEAMBRAIN_URL: hub.origin, CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
  }));
  const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
  const { activeMode, activeModeId } = mode;
  mode.loadMode('code');
  const store = new SessionStore(':memory:');
  const db = { getSessionById: (id: number) => store.getSessionById(id),
    getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
  const manager = new SessionManager(db);
  const projects = teamCategories(hub.origin, MOCK_TEAM);
  const member = { ...MOCK_TEAM, role: 'member', broadcasting: true, projects };
  const enroll = (since: number) => writeTeamApps({
    version: 1, projects, teams: [member.id], checkedAt: Date.now(), apps: {}, asks: {},
    teamProjects: { [member.id]: projects },
    categoryEnrollment: { [member.id]: { origin: hub.origin, user: MOCK_SEAT_USER_ID, since, name: member.name } },
  });
  hub.state.teams = [member];
  const sid = store.createSDKSession('content', 'acme-eng/repo', 'Update the app');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const session = manager.initializeSession(sid, undefined, 1);
  session.memorySessionId = 'memory';
  const messages = manager.getMessageIterator(sid);
  const turn = async (titles: string[], tool = 'Edit', source = session.project, subtitle = '', mcpToolName?: string) => {
    manager.queueObservation(sid, { tool_name: tool, mcpToolName, tool_input: {}, tool_response: 'ok', prompt_number: 1, captureProject: source });
    await messages.next();
    await processAgentResponse(titles.map(title => `<observation><type>discovery</type><title>${title}</title>
      <subtitle>${subtitle}</subtitle><narrative>Private details</narrative></observation>`).join(''), session, db, manager, undefined, 0, null, 'SDK');
  };
  const rows = () => store.db.query("SELECT project, title, narrative FROM observations WHERE project LIKE 'tb-%' ORDER BY id").all();
  try {
    enroll(1);
    const titles = ['Approved the launch', 'Updated roadmap', 'Fixed API bug', 'Improved customer support',
      'Launched marketing campaign', 'Updated hiring runbook'];
    await turn(titles);
    expect(rows()).toEqual(titles.map((title, i) => ({ project: projects[i], title, narrative: null })));
    await turn(titles);
    expect(rows()).toHaveLength(6);
    const folders = [...starterFolders, { id: 'eu', name: 'Partnerships', terms: ['reseller agreement'] }];
    const custom = teamCategories(hub.origin, { ...member, folderCatalog: { folders } });
    hub.state.teams = [{ ...member, projects: custom, folder_catalog: { revision: 1, folders } }];
    await turn(['Finalized reseller agreement']);
    expect(rows().at(-1)).toMatchObject({ project: custom[6] });
    folders[6] = { id: 'eu', name: 'Events', terms: ['summit'] };
    await turn(['Scheduled annual summit', 'Another reseller agreement']);
    expect(rows()).toHaveLength(8);
    expect(rows().at(-1)).toMatchObject({ project: custom[6], title: 'Scheduled annual summit' });
    await turn(['Signed the release'], 'Edit', session.project, 'Confirmed the autumn summit');
    expect(store.db.query("SELECT project, subtitle, narrative FROM observations WHERE project=? ORDER BY id DESC LIMIT 1")
      .get(custom[6])).toEqual({ project: custom[6], subtitle: 'Confirmed the autumn summit', narrative: null });
    await turn(['New support ticket'], 'mcp__gmail__search');
    await turn(['Another support ticket'], 'Search', session.project, '', 'mcp__gmail__search');
    await turn(['Scheduled summit'], 'Edit', session.project, 'Private transcript');
    hub.state.status = { status: 503 };
    await turn(['Confirmed summit speakers']);
    hub.state.status = null;
    await turn(['Revised sales plan'], 'Edit', 'private');
    await turn(['Personal customer details', 'API password changed', 'No match', 'Marketing hiring']);
    hub.state.teams.push({ ...member, id: 'other', projects: null });
    await turn(['New API build']);
    hub.state.teams = [{ ...member, broadcasting: false, projects: [] }];
    await turn(['Revised roadmap']);
    hub.state.teams = [{ ...member, projects: projects.slice(0, 1) }];
    await turn(['New product roadmap']);
    hub.state.teams = [member];
    enroll(Date.now() + 10000);
    await turn(['Approved release']);
    expect(rows()).toHaveLength(9);

    // Observe the sync handoff independently of the source project's own
    // notifications. Only newly committed, shareable rows should wake sync.
    enroll(1);
    const notifications: unknown[] = [];
    const syncDb = { getSessionStore: () => store, getCloudSync: () => ({
      notify: () => notifications.push(rows().at(-1)),
    }) } as unknown as DatabaseManager;
    const file = (title: string) => fileTeamOutcomes(syncDb, 'acme-eng/repo', 'claude-code', [
      { type: 'observation', tool_name: 'Edit', _persistentId: 1, _originalTimestamp: Date.now() },
    ], [{ title, type: 'decision', subtitle: null, narrative: null, concepts: [], facts: [], files_read: [], files_modified: [] }]);
    await file('Approved launch schedule');
    await file('Approved launch schedule');
    hub.state.teams = [{ ...member, broadcasting: false, projects: [] }];
    await file('Approved revised launch');
    expect(notifications).toEqual([{ project: projects[0], title: 'Approved launch schedule', narrative: null }]);
    expect(store.db.query("SELECT title FROM observations WHERE title='Revised roadmap'").get()).toBeTruthy();
  } finally {
    await messages.return(undefined);
    session.abortController.abort();
    manager.removeSessionImmediate(sid);
    store.close();
    Object.assign(mode, { activeMode, activeModeId });
    config.mockRestore();
    await hub.stop();
  }
}, 15000);
