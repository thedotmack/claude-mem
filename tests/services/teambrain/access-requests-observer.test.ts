import { expect, it, spyOn } from 'bun:test';
import { settleAccessRequests, resetAccessRequests } from '../../../src/services/teambrain/access-requests.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { processAgentResponse } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { startTeamBrainMock, MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, MOCK_TEAM } from '../../helpers/teambrain-mock-server.js';

/** The observer's answer to one chat window, through the same path every note takes. */
it('hands an access request to TeamBrain when the observer notes one, and once', async () => {
  const hub = await startTeamBrainMock();
  const config = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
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
    getSessionById: (id: number) => store.getSessionById(id), getSessionStore: () => store, getCloudSync: () => null,
  } as unknown as DatabaseManager;
  const manager = new SessionManager(db);
  const cleanup: (() => Promise<unknown>)[] = [];
  const observe = async (platform: string, content: string) => {
    const sid = store.createSDKSession(content, 'imessage-agi-irl-e1a6eb7b', 'Group chat AGI IRL', undefined, platform);
    store.ensureMemorySessionIdRegistered(sid, `memory-${content}`);
    const session = manager.initializeSession(sid, undefined, 1);
    session.memorySessionId = `memory-${content}`;
    const messages = manager.getMessageIterator(sid);
    cleanup.push(async () => {
      await messages.return(undefined);
      session.abortController.abort();
      manager.removeSessionImmediate(sid);
    });
    return async (answer: string) => {
      manager.queueObservation(sid, {
        tool_name: 'iMessageGroupChat', tool_input: { chat: 'AGI IRL', messages: 1 }, tool_response: '[2:40 PM] Phone ending 4762: hello', prompt_number: 1,
      });
      await messages.next();
      await processAgentResponse(answer, session, db, manager, undefined, 0, null, 'SDK');
      await settleAccessRequests();
    };
  };
  const ask = `<observation><type>access_request</type><title>Shawn needs the claude mem pro repo</title>
    <facts><fact>Asked by: Phone ending 4762</fact><fact>Asked of: Alex</fact><fact>For: shawn</fact>
    <fact>Access to: the claude mem pro repo</fact><fact>State: waiting</fact></facts><narrative>Asked in the group.</narrative></observation>`;
  const raised = () => hub.requestsTo('/api/teambrain/cli/requests').filter(r => r.method === 'POST').map(r => r.body);
  try {
    const chat = await observe('imessage', 'chat-1');
    await chat('<observation><type>request</type><title>Review the new page</title><narrative>Please look.</narrative></observation>');
    await chat('<skip_summary reason="noise" />');
    expect(raised()).toEqual([]);
    await chat(ask);
    expect(raised()).toMatchObject([{ action: 'raise', asked_by: 'Phone ending 4762', asked_of: 'Alex', for: 'shawn', thing: 'the claude mem pro repo', chat: 'AGI IRL' }]);
    expect(store.db.query("SELECT type FROM observations WHERE title = 'Shawn needs the claude mem pro repo'").get()).toEqual({ type: 'access_request' });
    await chat(ask);
    expect(raised()).toHaveLength(1);
    // The same words from a coding session are that session's own note.
    await (await observe('claude', 'code-1'))(ask.replace('Shawn needs', 'Somebody needs'));
    expect(raised()).toHaveLength(1);
  } finally {
    await settleAccessRequests();
    resetAccessRequests();
    for (const done of cleanup) await done();
    store.close();
    Object.assign(mode, { activeMode, activeModeId });
    config.mockRestore();
    await hub.stop();
  }
}, 15_000);
