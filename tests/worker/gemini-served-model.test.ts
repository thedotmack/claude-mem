import { describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { GeminiProvider } from '../../src/services/worker/GeminiProvider.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { formatMcpPayload } from '../../src/servers/mcp-text-format.js';
import type { ObservationSSEPayload } from '../../src/services/worker/agents/types.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

describe('Gemini served-model attribution', () => {
  for (const modelVersion of ['gemini-3.5-flash-001', undefined]) {
    it(`preserves ${modelVersion ?? 'an unknown model'} in storage, live events, reads and MCP details`, async () => {
      const cleanup: Array<() => void> = [];
      try {
        const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
          ...SettingsDefaultsManager.getAllDefaults(),
          CLAUDE_MEM_GEMINI_API_KEY: 'fixture-key',
          CLAUDE_MEM_GEMINI_MODEL: 'gemini-flash-latest',
          CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: 'false',
          CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
          CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
        }));
        cleanup.push(() => settings.mockRestore());
        const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
        const priorMode = mode.activeMode;
        const priorModeId = mode.activeModeId;
        cleanup.push(() => { mode.activeMode = priorMode; mode.activeModeId = priorModeId; });
        mode.loadMode('code');
        const store = new SessionStore(':memory:');
        cleanup.push(() => store.close());
        const dbManager = {
          getSessionById: (id: number) => store.getSessionById(id),
          getSessionStore: () => store, getCloudSync: () => null,
        } as unknown as DatabaseManager;
        const manager = new SessionManager(dbManager);
        const sid = store.createSDKSession(`gemini-version-${modelVersion}`, 'version-project', 'Record the edit');
        const session = manager.initializeSession(sid, undefined, 1);
        cleanup.push(() => { session.abortController.abort(); manager.removeSessionImmediate(sid); });
        session.memorySessionId = `memory-${sid}`;
        store.ensureMemorySessionIdRegistered(sid, session.memorySessionId);
        manager.queueObservation(sid, { tool_name: 'Write', tool_input: { file_path: 'src/file.ts' }, tool_response: 'Written' });
        const realFetch = globalThis.fetch;
        let requestUrl = '';
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
          return Response.json({ modelVersion, candidates: [{ content: { parts: [{
            text: '<observation><type>change</type><title>Updated the file</title></observation>',
          }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } });
        } });
        cleanup.push(() => server.stop(true));
        const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
          requestUrl = String(input);
          return realFetch(`http://127.0.0.1:${server.port}/v1`, init);
        });
        cleanup.push(() => fetchSpy.mockRestore());
        const events: ObservationSSEPayload[] = [];
        await new GeminiProvider(dbManager, manager).startSession(session, {
          sseBroadcaster: { broadcast(event) {
            if (event.type === 'new_observation') events.push(event.observation);
          } },
          broadcastProcessingStatus() {
            if (manager.getTotalQueueDepth() === 0) session.abortController.abort();
          },
        });
        expect(requestUrl).toContain('/models/gemini-flash-latest:generateContent');
        const rows = store.db.query('SELECT id, generated_by_model FROM observations').all() as Array<{
          id: number; generated_by_model: string | null;
        }>;
        expect(rows).toHaveLength(1);
        expect(rows[0].generated_by_model).toBe(modelVersion ?? null);
        const read = store.getObservationsByIds([rows[0].id]);
        expect(read).toHaveLength(1);
        expect(events).toHaveLength(1);
        expect(read[0].provenance).toMatchObject({ producer: 'observer', provider: 'gemini' });
        expect(events[0].provenance).toEqual(read[0].provenance);
        expect(read[0].provenance?.model).toBe(modelVersion);
        const details = formatMcpPayload('observations', read).content[0].text;
        expect(details).toContain('Provider gemini');
        if (modelVersion) expect(details).toContain(`Model ${modelVersion}`);
        else expect(details).not.toContain('Model ');
        expect(JSON.stringify({ events, read, details })).not.toContain('gemini-flash-latest');
        expect(manager.getTotalQueueDepth()).toBe(0);
      } finally {
        for (const release of cleanup.reverse()) release();
      }
    });
  }
});
