import { expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { processAgentResponse } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import type { ObservationSSEPayload, WorkerRef } from '../../../src/services/worker/agents/types.js';

it('keeps the originating Stop, producer and agent on an exact duplicate, including the live event', async () => {
  const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
  });
  const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
  const { activeMode, activeModeId } = mode;
  mode.loadMode('code');
  const store = new SessionStore(':memory:');
  const dbManager = {
    getSessionById: (id: number) => store.getSessionById(id),
    getSessionStore: () => store, getCloudSync: () => null,
  } as unknown as DatabaseManager;
  const manager = new SessionManager(dbManager);
  const sid = store.createSDKSession('live-content', 'live-project', 'Read the example', undefined, 'codex');
  store.ensureMemorySessionIdRegistered(sid, 'live-memory');
  const session = manager.initializeSession(sid, undefined, 1);
  session.memorySessionId = 'live-memory';
  const messages = manager.getMessageIterator(sid);
  const events: ObservationSSEPayload[] = [];
  const worker: WorkerRef = { sseBroadcaster: { broadcast(event) {
    if (event.type === 'new_observation') events.push(event.observation);
  } } };
  try {
    for (const turn of [1, 2]) {
      manager.queueSummarize(sid, 'Read example ' + turn, turn, undefined, undefined, undefined, undefined, undefined, 'host-' + turn);
      await messages.next();
      session.lastPromptNumber = turn;
      session.currentProvider = turn === 1 ? 'gemini' : 'openrouter';
      session.observedModel = 'unrelated-session-model';
      session.pendingAgentId = 'agent-' + turn;
      session.pendingAgentType = 'research';
      await processAgentResponse(
        '<observation><type>discovery</type><title>Read example</title></observation>',
        session, dbManager, manager, worker, 10, null, turn === 1 ? 'Gemini' : 'OpenRouter', undefined, 'writer-' + turn,
      );
    }
    expect(store.db.query('SELECT generated_by_model, agent_id, agent_type FROM observations').all()).toEqual([
      { generated_by_model: 'writer-1', agent_id: 'agent-1', agent_type: 'research' },
    ]);
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event.provenance).toEqual({
        platformSource: 'codex', observedModel: 'host-1', provider: 'gemini', producer: 'observer',
        model: 'writer-1', agentId: 'agent-1', agentType: 'research',
      });
      expect(event).not.toHaveProperty('metadata');
    }
  } finally {
    await messages.return?.(undefined);
    session.abortController.abort();
    manager.removeSessionImmediate(sid);
    store.close();
    mode.activeMode = activeMode;
    mode.activeModeId = activeModeId;
    settings.mockRestore();
  }
});
