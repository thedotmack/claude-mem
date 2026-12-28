// SPDX-License-Identifier: Apache-2.0
// Top of mind's layer 3 is triggered from the summary ingest, right after the
// turn's reply is archived: never on the prompt path, never awaited. A private
// turn, a subagent, an excluded checkout or an unknown session never reaches
// it. The miss the prompt hook's ask wrote and the Stop's turn name the same
// prompt number, so the delayed run finds it.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { readArchivedTurn } from '../../../src/services/sqlite/transcript-archive.js';
import { saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';
import { ingestSummarize, setIngestContext, type IngestContext } from '../../../src/services/worker/http/shared.js';
import { resetConversationObservationState } from '../../../src/services/worker/conversation-observation.js';
import { TopOfMindRoutes } from '../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';
import { findTurnMiss } from '../../../src/services/top-of-mind/layer3-store.js';
import { TopOfMindLayer3Service } from '../../../src/services/top-of-mind/layer3.js';
import { logger } from '../../../src/utils/logger.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

const CONTENT = 'layer3-trigger';
let store: SessionStore;
let sessionDbId: number;
let settings: SettingsDefaults;
let archived: Array<{ turn: Parameters<NonNullable<IngestContext['onTurnArchived']>>[0]; events: number }>;
let spies: Array<ReturnType<typeof spyOn>> = [];

function context(onTurnArchived: IngestContext['onTurnArchived']): void {
  setIngestContext({
    sessionManager: {
      queueSummarize: mock(() => 1),
      requestSessionWrapup: mock(async () => {}),
      getSession: () => undefined,
      getConversationObserver: () => null,
    } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued: mock(() => {}), broadcastObservationQueued: mock(() => {}) } as any,
    ensureGeneratorRunning: mock(async () => {}),
    onTurnArchived,
  });
}

beforeEach(() => {
  resetConversationObservationState();
  ModeManager.getInstance().loadMode('code');
  settings = { ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'false' };
  spies = [
    spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  store = new SessionStore(new Database(':memory:'));
  store.setLocalSyncDeviceId('device-a');
  sessionDbId = store.createSDKSession(CONTENT, 'layer3-project', 'Rotate the signing key', undefined, 'claude');
  store.updateMemorySessionId(sessionDbId, 'mem-layer3-trigger');
  archived = [];
  context(turn => {
    archived.push({ turn, events: readArchivedTurn(store.db, { projects: ['layer3-project'], sessionDbId: turn.sessionDbId, promptNumber: turn.promptNumber }).events.length });
  });
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  store.close();
});

const summarize = (extra: Record<string, unknown> = {}) => ingestSummarize({
  contentSessionId: CONTENT, platformSource: 'claude', lastAssistantMessage: 'Rotated it with scripts/rotate-key.sh.', ...extra,
} as any);

function prompt(promptNumber: number, text = 'Rotate the signing key'): void {
  store.saveUserPrompt(CONTENT, promptNumber, text, sessionDbId);
  saveTranscriptText(store.db, { sessionDbId, promptNumber, role: 'user', text });
}

describe('summary ingest triggers layer 3', () => {
  it('calls onTurnArchived once the reply is archived, with the turn the Stop belongs to', async () => {
    prompt(1);
    expect((await summarize()).status).toBe('accepted');
    expect(archived).toEqual([{ turn: { sessionDbId, contentSessionId: CONTENT, promptNumber: 1, platformSource: 'claude' }, events: expect.any(Number) }]);
    expect(archived[0].events).toBeGreaterThan(0);
  });

  it('never calls it for a private turn, a subagent, an excluded checkout or an unknown session', async () => {
    store.saveUserPrompt(CONTENT, 1, '', sessionDbId);
    expect(await summarize()).toEqual({ status: 'skipped', reason: 'private' });
    prompt(2);
    expect((await summarize({ agentId: 'helper-1' })).status).toBe('skipped');
    settings = { ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/secret' };
    expect(await summarize({ cwd: '/work/secret' })).toEqual({ status: 'skipped', reason: 'project_excluded' });
    expect((await summarize({ contentSessionId: 'someone-else' })).status).toBe('unknown_session');
    expect(archived).toEqual([]);
  });

  it('finds the miss the prompt hook\'s ask wrote for the same turn', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan a feature', setBy: 'owner' });
    const routes = new TopOfMindRoutes(
      { getSessionStore: () => store },
      async () => '{"matches":[],"miss":"rotate the signing key"}',
      () => true,
      null,
    );
    prompt(1, 'Rotate the signing key for prod');
    // What the UserPromptSubmit hook sends: the prompt number /api/sessions/init returned for this prompt.
    await routes.answer({ prompt: 'Rotate the signing key for prod', contentSessionId: CONTENT, promptNumber: 1, project: 'layer3-project', platformSource: 'claude', budgetMs: 5_000 });
    await summarize();
    expect(archived).toHaveLength(1);
    const { turn } = archived[0];
    expect(findTurnMiss(store.db, turn.contentSessionId, turn.promptNumber)).toMatchObject({ job: 'rotate the signing key', promptNumber: 1 });
  });

  it('makes no model call for a turn whose prompt wrote no miss ("ok thanks")', async () => {
    const observe = mock(async () => '{"findings":[]}');
    const layer3 = new TopOfMindLayer3Service({
      store: () => store, settings: () => settings,
      localObserver: async () => ({ model: 'local-test', observe }),
      configured: () => null, readHealth: () => null, hasActiveOrPendingWork: () => false, isShuttingDown: () => false,
      capture: () => {}, delayMs: 5,
    });
    context(turn => layer3.onTurnArchived(turn));
    prompt(1, 'ok thanks');
    await summarize();
    expect(layer3.pendingCount()).toBe(1);
    await layer3.runNow();
    expect(observe).not.toHaveBeenCalled();
  });
});
