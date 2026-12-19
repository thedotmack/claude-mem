// A memory that reaches an open viewer live carries the branch of its saved
// row, so the viewer labels it at once instead of after a reload.
import { describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { processAgentResponse } from '../../src/services/worker/agents/ResponseProcessor.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { SSEEventPayload } from '../../src/services/worker/agents/types.js';

describe('live viewer broadcasts', () => {
  for (const kind of ['observation', 'summary'] as const) for (const stamped of [true, false]) {
    it(`${stamped ? 'carry' : 'leave out'} the saved ${kind}'s branch${stamped ? '' : ' when it has none'}`, async () => {
      const cleanup: Array<() => void | Promise<unknown>> = [];
      try {
        const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
          ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
        }));
        cleanup.push(() => settings.mockRestore());
        const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
        const priorMode = mode.activeMode;
        const priorModeId = mode.activeModeId;
        cleanup.push(() => { mode.activeMode = priorMode; mode.activeModeId = priorModeId; });
        mode.loadMode('code');
        const store = new SessionStore(':memory:');
        cleanup.push(() => store.close());
        if (stamped) {
          // Stands in for the head a live hook stamps on the saved row.
          for (const table of ['observations', 'session_summaries']) {
            store.db.run(`CREATE TRIGGER stamp_${table} AFTER INSERT ON ${table} BEGIN
              UPDATE ${table} SET branch = 'feature/live', commit_sha = '${'b'.repeat(40)}' WHERE id = NEW.id; END`);
          }
        }
        const dbManager = {
          getSessionById: (id: number) => store.getSessionById(id),
          getSessionStore: () => store, getCloudSync: () => null,
        } as unknown as DatabaseManager;
        const manager = new SessionManager(dbManager);
        const sid = store.createSDKSession('live-content', 'live-project', 'Read the example');
        store.ensureMemorySessionIdRegistered(sid, 'live-memory');
        const session = manager.initializeSession(sid, undefined, 1);
        cleanup.push(() => { session.abortController.abort(); manager.removeSessionImmediate(sid); });
        session.memorySessionId = 'live-memory';
        if (kind === 'summary') manager.queueSummarize(sid, 'Read example');
        else manager.queueObservation(sid, { tool_name: 'Read', tool_input: { file_path: 'src/example.ts' }, tool_response: 'Read file', toolUseId: 'live-tool' });
        const messages = manager.getMessageIterator(sid);
        cleanup.push(() => messages.return(undefined));
        await messages.next();
        const events: SSEEventPayload[] = [];
        const xml = kind === 'summary' ? '<summary><request>Read example</request><investigated>Read the example file</investigated></summary>'
          : '<observation><type>discovery</type><title>Read example</title></observation>';
        await processAgentResponse(xml, session, dbManager, manager, { sseBroadcaster: { broadcast: event => events.push(event) } }, 10, null, 'SDK');
        const event = events.find(event => event.type === (kind === 'summary' ? 'new_summary' : 'new_observation'));
        expect(event).toBeDefined();
        const payload = event!.type === 'new_summary' ? event!.summary : (event as Extract<SSEEventPayload, { type: 'new_observation' }>).observation;
        if (stamped) expect(payload.branch).toBe('feature/live');
        else expect('branch' in payload).toBe(false);
      } finally {
        for (const release of cleanup.reverse()) await release();
      }
    });
  }
});
