import { describe, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { GeminiProvider } from '../../src/services/worker/GeminiProvider.js';
import { ingestSummarize } from '../../src/services/worker/http/shared.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { getProjectContext } from '../../src/utils/project-name.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

describe('queued summary origin', () => {
  for (const kind of ['next-prompt', 'older-observation', 'spooled-stop']) {
    it.each(['claude', 'codex'])(`stores the prompt and project that produced the Stop: ${kind} (%s)`, async platformSource => {
      const cleanup: Array<() => void> = [];
      try {
        const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
          ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_GEMINI_API_KEY: 'owned-fixture-key',
          CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: 'false', CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
          CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
        }));
        cleanup.push(() => settings.mockRestore());
        const mode = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown; loadMode(id: string): unknown };
        const priorMode = mode.activeMode, priorId = mode.activeModeId;
        cleanup.push(() => { mode.activeMode = priorMode; mode.activeModeId = priorId; });
        mode.loadMode('code');
        const store = new SessionStore(':memory:');
        cleanup.push(() => store.close());
        const db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id),
          getCloudSync: () => null } as unknown as DatabaseManager;
        const manager = new SessionManager(db);
        const contentId = `owned-summary-${kind}`;
        // A spooled Stop carries the old checkout. A live Stop can be queued
        // without a cwd while the first project is still active.
        const cwd = kind === 'spooled-stop' ? process.cwd() : undefined;
        const firstProject = platformSource === 'codex' && cwd ? getProjectContext(cwd).primary : 'owned-project';
        const nextProject = platformSource === 'codex' ? 'next-project' : firstProject;
        const sid = store.createSDKSession(contentId, firstProject, 'First request', undefined, platformSource);
        store.saveUserPrompt(contentId, 1, 'First request', sid);
        const firstAt = (store.db.query('SELECT created_at_epoch FROM user_prompts WHERE session_db_id = ?').get(sid) as { created_at_epoch: number }).created_at_epoch;
        const session = manager.initializeSession(sid, 'First request', 1);
        cleanup.push(() => { session.abortController.abort(); manager.removeSessionImmediate(sid); });
        const advance = () => {
          store.saveUserPrompt(contentId, 2, 'Second request', sid);
          store.db.query('UPDATE user_prompts SET created_at_epoch = ? WHERE session_db_id = ? AND prompt_number = 2').run(firstAt + 100, sid);
          manager.initializeSession(sid, 'Second request', 2, nextProject);
        };
        if (kind === 'older-observation') {
          manager.queueObservation(sid, { tool_name: 'Read', tool_input: { file_path: 'owned.ts' }, tool_response: 'contents', prompt_number: 1 });
          advance();
        }
        if (kind === 'spooled-stop') advance();
        const outcome = await ingestSummarize({ contentSessionId: contentId, platformSource, cwd,
          lastAssistantMessage: 'Completed the owned task',
          ...(kind === 'spooled-stop' ? { enqueuedAtEpochMs: firstAt + 50 } : {}),
        }, { sessionManager: manager, dbManager: db,
          eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
          ensureGeneratorRunning: async () => {},
        });
        expect(outcome.status).toBe('accepted');
        if (kind === 'next-prompt') advance();
        const expected = kind === 'older-observation' ? 2 : 1;
        const realFetch = globalThis.fetch;
        const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
          const body = await req.json() as { contents: Array<{ parts: Array<{ text: string }> }> };
          const text = body.contents.at(-1)!.parts.map(p => p.text).join('');
          const summary = text.includes('MODE SWITCH: PROGRESS SUMMARY');
          return Response.json({ candidates: [{ content: { parts: [{ text: summary
            ? '<summary><request>Owned summary</request><completed>Completed the owned task</completed></summary>'
            : '<observation><type>discovery</type><title>Owned file</title></observation>' }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 } });
        } });
        cleanup.push(() => server.stop(true));
        const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((_input, init) => realFetch(`http://127.0.0.1:${server.port}/generate`, init));
        cleanup.push(() => fetchSpy.mockRestore());
        const provider = new GeminiProvider(db, manager);
        await provider.startSession(session, { broadcastProcessingStatus() {
          if (manager.getTotalQueueDepth() === 0) session.abortController.abort();
        } });
        const rows = store.db.query('SELECT request, prompt_number, project FROM session_summaries').all();
        expect(rows).toEqual([{ request: 'Owned summary', prompt_number: expected, project: expected === 1 ? firstProject : nextProject }]);
        expect(session.project).toBe(nextProject);
        if (kind === 'next-prompt' || kind === 'spooled-stop') expect(session.lastPromptNumber).toBe(2);
        expect(manager.getTotalQueueDepth()).toBe(0);
        if (kind === 'older-observation') {
          const retainedPromptNumber = session.lastPromptNumber;
          const observations = store.db.query('SELECT title, prompt_number FROM observations').all();
          expect(observations).toEqual([{ title: 'Owned file', prompt_number: 1 }]);
          manager.queueObservation(sid, { tool_name: 'Read', tool_input: { file_path: 'next.ts' }, tool_response: 'next contents', prompt_number: 2 });
          session.abortController = new AbortController();
          await provider.startSession(session, { broadcastProcessingStatus() {
            if (manager.getTotalQueueDepth() === 0) session.abortController.abort();
          } });
          const continued = session.conversationHistory[0].content.includes((mode as any).getActiveMode().prompts.continuation_greeting);
          expect(continued).toBe(true);
          expect(retainedPromptNumber).toBe(2);
          expect(session.lastPromptNumber).toBe(2);
        }
      } finally {
        for (const release of cleanup.reverse()) release();
      }
    }, 10000);
  }
});
