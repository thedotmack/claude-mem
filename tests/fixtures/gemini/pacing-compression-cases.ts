import { strict as assert } from 'node:assert';
import { spyOn } from 'bun:test';
import { settleWithFakeClock } from '../../helpers/fake-clock.js';
import * as contextGenerator from '../../../src/services/context-generator.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.ts';
import { SessionManager } from '../../../src/services/worker/SessionManager.ts';
import { GeminiProvider, GEMINI_RPM_LIMITS } from '../../../src/services/worker/GeminiProvider.ts';
import { ModeManager } from '../../../src/services/domain/ModeManager.ts';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.ts';

for (const scenario of ['normal-control', 'expired-compression', 'active-compression-control']) {
  const oldRpm = GEMINI_RPM_LIMITS['gemini-flash-lite-latest'];
  GEMINI_RPM_LIMITS['gemini-flash-lite-latest'] = 60;
  const minimumDelayMs = Math.ceil(60000 / 60) + 100;
  const oversized = scenario !== 'normal-control';
  const enabled = scenario !== 'active-compression-control';
  const store = new SessionStore(':memory:');
  const db: any = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id), getCloudSync: () => null };
  const manager = new SessionManager(db);
  const id = store.createSDKSession('owned-pacing-compression', 'owned-project', 'Inspect owned file');
  const session = manager.initializeSession(id);
  for (let index = 0; index < 2; index++) manager.queueObservation(id, { tool_name: 'Read', tool_input: { file_path: `owned-${index}.ts` }, tool_response: index === 1 && oversized ? 'owned payload '.repeat(2500) : 'owned text', prompt_number: 1, cwd: process.env.CLAUDE_MEM_DATA_DIR! });
  const mode = ModeManager.getInstance() as any;
  const oldMode = mode.activeMode, oldModeId = mode.activeModeId;
  mode.loadMode('code');
  const observations: number[] = [];
  let compressionRequests = 0;
  const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_GEMINI_API_KEY: 'owned-key', CLAUDE_MEM_GEMINI_MODEL: 'gemini-flash-lite-latest', CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: String(enabled), CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS: '500', CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false', CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false' }));
  const contextSpy = spyOn(contextGenerator, 'generateContext').mockResolvedValue('');
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    assert.ok(String(input).startsWith('https://generativelanguage.googleapis.com/'));
    const body = JSON.parse(String(init?.body));
    const text = body.contents?.[0]?.parts?.[0]?.text ?? '';
    if (text.startsWith('Condense the tool payload')) {
      compressionRequests++;
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => { clearTimeout(timer); timers.delete(timer); reject(signal?.reason); };
        const timer = setTimeout(() => {
          timers.delete(timer); signal?.removeEventListener('abort', onAbort); resolve();
        }, 1200);
        timers.add(timer);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
      });
      return Response.json({ candidates: [{ content: { parts: [{ text: '<condensed_payload>owned condensed text</condensed_payload>' }] } }] });
    }
    observations.push(Date.now());
    return Response.json({ candidates: [{ content: { parts: [{ text: `<observation><type>discovery</type><title>Owned pacing ${observations.length}</title></observation>` }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 } });
  });
  try {
    await settleWithFakeClock(() => new GeminiProvider(db, manager).startSession(session, {
      broadcastProcessingStatus() { if (manager.getTotalQueueDepth() === 0) session.abortController.abort(); },
    } as any));
    const rows = (store.db.query('SELECT COUNT(*) AS count FROM observations').get() as any).count;
    const gap = observations[1] - observations[0];
    assert.equal(observations.length, 2); assert.equal(rows, 2); assert.equal(manager.getTotalQueueDepth(), 0);
    if (enabled) {
      assert.equal(compressionRequests, 0, 'expired compression must not send a request');
      assert.equal(gap, minimumDelayMs, 'Unused compression must not consume a pacing slot');
    } else {
      assert.equal(compressionRequests, 1, 'disabled pacing must allow the active compression attempt');
      assert.equal(gap, 500, 'Active compression stops at its deadline');
    }
  } finally {
    session.abortController.abort(); fetchSpy.mockRestore(); settings.mockRestore(); contextSpy.mockRestore();
    for (const timer of timers) clearTimeout(timer);
    GEMINI_RPM_LIMITS['gemini-flash-lite-latest'] = oldRpm;
    manager.removeSessionImmediate(id); store.close(); mode.activeMode = oldMode; mode.activeModeId = oldModeId;
  }
}
