// Layer 3 and TITANS ride on the summary ingest path. A turn the user kept
// private, or a checkout they excluded, leaves no transcript and costs no
// conversation-observer call; a live turn keeps its reply and makes one call.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { setImmediate } from 'node:timers/promises';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { getTranscriptText, saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';
import { ingestSummarize, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { resetConversationObservationState } from '../../../src/services/worker/conversation-observation.js';
import { logger } from '../../../src/utils/logger.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

const CONTENT = 'layer3-ingest';
let store: SessionStore;
let sessionDbId: number;
let settings: SettingsDefaults;
let observer: ReturnType<typeof mock>;
let spies: Array<ReturnType<typeof spyOn>> = [];

beforeEach(() => {
  resetConversationObservationState();
  ModeManager.getInstance().loadMode('code');
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  spies = [
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  store = new SessionStore(new Database(':memory:'));
  sessionDbId = store.createSDKSession(CONTENT, 'layer3-project', 'Ship it');
  store.updateMemorySessionId(sessionDbId, 'mem-layer3-ingest');
  observer = mock(async () => ({ text: '' }));
  setIngestContext({
    sessionManager: {
      queueSummarize: mock(async () => 1),
      requestSessionWrapup: mock(async () => {}),
      getSession: () => undefined,
      getConversationObserver: () => observer,
    } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
    ensureGeneratorRunning: mock(async () => {}),
  });
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  store.close();
});

const summarize = (extra: Record<string, unknown> = {}) => ingestSummarize({
  contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Released and tagged.', ...extra,
} as any);

describe('summary ingest feeds Layer 3 and TITANS', () => {
  it('keeps the reply and asks the conversation observer once for a live turn', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });

    const outcome = await summarize();
    await setImmediate();

    expect(outcome.status).toBe('accepted');
    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('Released and tagged.');
    expect(observer).toHaveBeenCalledTimes(1);
  });

  it("asks the conversation observer with the session's own mode", async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });
    setIngestContext({
      sessionManager: {
        queueSummarize: mock(async () => 1),
        requestSessionWrapup: mock(async () => {}),
        getSession: () => ({ modeOverride: 'code--gstack' }),
        getConversationObserver: () => observer,
      } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });

    await summarize();
    await setImmediate();

    expect(observer).toHaveBeenCalledTimes(1);
    // A GStack-only concept: the global code mode has none of these.
    expect((observer.mock.calls[0][0] as { prompt: string }).prompt).toContain('narrowest-wedge');
  });

  it('keeps nothing and calls nothing for a private turn', async () => {
    store.saveUserPrompt(CONTENT, 1, '', sessionDbId);

    expect(await summarize()).toEqual({ status: 'skipped', reason: 'private' });
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('');
    expect(observer).not.toHaveBeenCalled();
  });

  it('keeps nothing and calls nothing for an excluded checkout', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    settings = { ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/secret' };

    expect(await summarize({ cwd: '/work/secret' })).toEqual({ status: 'skipped', reason: 'project_excluded' });
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('');
    expect(observer).not.toHaveBeenCalled();
  });

  it('makes no observer call for an expired turn', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });

    expect(await summarize({ enqueuedAtEpochMs: 1 })).toEqual({ status: 'skipped', reason: 'expired_live_capture' });
    await setImmediate();

    expect(observer).not.toHaveBeenCalled();
  });

  it('calls nothing when the conversation observer is off', async () => {
    store.saveUserPrompt(CONTENT, 1, 'Ship it', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Ship it' });
    settings = { ...settings, CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false' };

    expect((await summarize()).status).toBe('accepted');
    await setImmediate();

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('Released and tagged.');
    expect(observer).not.toHaveBeenCalled();
  });
});
