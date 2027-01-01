// After `claude -p`, SessionEnd reports the last reply because the Stop hook may have been cut off. When both report
// it, the observer must not be asked, and paid, twice.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ingestSummarize, type IngestContext } from '../../src/services/worker/http/shared.js';
import { logger } from '../../src/utils/logger.js';
import { LIVE_OBSERVER_MAX_SESSION_MESSAGES } from '../../src/shared/observer-work-policy.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

describe('one reply reported by Stop and by SessionEnd', () => {
  let store: SessionStore;
  let manager: SessionManager;
  let deps: IngestContext;
  let spies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    spies = [
      spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
        () => SettingsDefaultsManager.getAllDefaults()
      ),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
    store = new SessionStore(new Database(':memory:'));
    const dbManager = {
      getSessionStore: () => store,
      getSessionById: (id: number) => store.getSessionById(id),
      getCloudSync: () => null,
    } as unknown as DatabaseManager;
    manager = new SessionManager(dbManager);
    deps = {
      sessionManager: manager,
      dbManager,
      eventBroadcaster: { broadcastSummarizeQueued() {} } as never,
      ensureGeneratorRunning: async () => {},
    };
  });

  afterEach(() => {
    spies.forEach(spy => spy.mockRestore());
    store.close();
  });

  const SESSION = 'one-shot';
  const report = async (reply: string, fromSessionEnd = false) => (await ingestSummarize({
    contentSessionId: SESSION, platformSource: 'claude', lastAssistantMessage: reply, enqueuedAtEpochMs: Date.now(), fromSessionEnd,
  }, deps)).status;
  let sid: number;
  beforeEach(() => {
    sid = store.createSDKSession(SESSION, 'a-project', 'first', undefined, 'claude');
    store.saveUserPrompt(SESSION, 1, 'first', sid);
  });

  it('is queued when only SessionEnd reports it', async () => {
    expect(await report('Fixed the login.', true)).toBe('accepted');
  });

  it('is queued once, also after the observer has finished with it', async () => {
    expect(await report('Fixed it.\n\n\nAll tests pass.')).toBe('accepted');
    // The transcript reader folds blank lines that the Stop hook's copy keeps.
    expect(await report('Fixed it.\n\nAll tests pass.', true)).toBe('skipped');

    // The observer answered, or chose to write no summary.
    for await (const message of manager.getMessageIterator(sid)) {
      manager.getMessageBuffer().confirm(message._persistentId);
      break;
    }
    expect(await report('Fixed it.\n\nAll tests pass.', true)).toBe('skipped');
    expect(manager.getMessageBuffer().peekTypes(sid)).toEqual([]);
  });

  it('is queued when Stop reported an earlier turn only, even with the same words', async () => {
    await report('Done.');
    store.saveUserPrompt(SESSION, 2, 'next', sid);
    expect(await report('Done.', true)).toBe('accepted');
  });

  it('is queued when the full buffer turned the Stop away', async () => {
    const buffer = manager.getMessageBuffer();
    manager.initializeSession(sid);
    const ids = Array.from({ length: LIVE_OBSERVER_MAX_SESSION_MESSAGES }, (_, i) => buffer.enqueue(sid, { type: 'observation', toolUseId: `tool-${i}` }));
    expect(await report('Done.')).toBe('skipped');
    buffer.confirm(ids[0]);
    expect(await report('Done.', true)).toBe('accepted');
  });

  it('never drops what a Stop hook reports', async () => {
    await report('Done.');
    expect(await report('Done.')).toBe('accepted');
  });
});
