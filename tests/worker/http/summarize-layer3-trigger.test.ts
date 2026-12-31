// SPDX-License-Identifier: Apache-2.0
// Top of mind's layer 3 is triggered from the summary ingest, right after the
// turn's reply is archived: never on the prompt path, never awaited. A private
// turn, a subagent, an excluded checkout or an unknown session never reaches
// it. The miss the prompt hook's ask wrote and the Stop's turn name the same
// prompt number, so the delayed run finds it.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { Server } from 'node:http';
import { join } from 'node:path';
import express from 'express';
import { DATA_DIR } from '../../../src/shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { readArchivedTurn } from '../../../src/services/sqlite/transcript-archive.js';
import { saveTranscriptText } from '../../../src/services/sqlite/transcript-segments.js';
import { ingestSummarize, requireIngestContext, setIngestContext, type IngestContext } from '../../../src/services/worker/http/shared.js';
import { resetConversationObservationState } from '../../../src/services/worker/conversation-observation.js';
import { SessionRoutes } from '../../../src/services/worker/http/routes/SessionRoutes.js';
import { TopOfMindRoutes } from '../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { WorkerService } from '../../../src/services/worker-service.js';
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
    settings = { ...settings, CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES: 'false' };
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

  it('hands nothing to the observer for a turn whose prompt wrote no miss ("ok thanks")', async () => {
    const reobserve = mock(async () => ({ queued: true as const }));
    const layer3 = new TopOfMindLayer3Service({
      store: () => store, settings: () => settings, reobserve,
      hasActiveOrPendingWork: () => false, isShuttingDown: () => false,
      capture: () => {}, delayMs: 5,
    });
    context(turn => layer3.onTurnArchived(turn));
    prompt(1, 'ok thanks');
    await summarize();
    expect(layer3.pendingCount()).toBe(1);
    await layer3.runNow();
    expect(reobserve).not.toHaveBeenCalled();
  });
});

async function withServer(app: express.Application, run: (base: string) => Promise<void>): Promise<void> {
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try { await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`); }
  finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

function mountSessionRoutes(onTurnArchived?: IngestContext['onTurnArchived']): express.Application {
  const routes = new SessionRoutes(
    { getSession: () => undefined, queueSummarize: mock(() => 1), getConversationObserver: () => null } as any,
    { getSessionStore: () => store, getCloudSync: () => null } as any,
    {} as any, {} as any, {} as any, { broadcastSummarizeQueued: mock(() => {}) } as any, {} as any, {} as any,
  );
  if (onTurnArchived) routes.setOnTurnArchived(onTurnArchived);
  const app = express().use(express.json()); routes.setupRoutes(app); return app;
}

const postSummarize = (base: string, body: Record<string, unknown> = {}) => fetch(`${base}/api/sessions/summarize`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ contentSessionId: CONTENT, platformSource: 'claude', last_assistant_message: 'Rotated it with scripts/rotate-key.sh.', ...body }),
}).then(r => r.json());

describe('POST /api/sessions/summarize triggers layer 3', () => {
  it('invokes the wired onTurnArchived listener after archiving the reply', async () => {
    const routeArchived: typeof archived = [];
    const app = mountSessionRoutes(turn => { routeArchived.push({ turn, events: readArchivedTurn(store.db, { projects: ['layer3-project'], sessionDbId: turn.sessionDbId, promptNumber: turn.promptNumber }).events.length }); });
    prompt(1);
    await withServer(app, async base => { expect(await postSummarize(base)).toEqual({ status: 'queued' }); });
    expect(routeArchived).toEqual([{ turn: { sessionDbId, contentSessionId: CONTENT, promptNumber: 1, platformSource: 'claude' }, events: expect.any(Number) }]);
    expect(routeArchived[0].events).toBeGreaterThan(0);
    expect(archived).toEqual([]);
  });

  it('wires SessionRoutes to topOfMindLayer3 in WorkerService.registerRoutes', async () => {
    spies.push(spyOn(WorkerService.prototype as any, 'registerSignalHandlers').mockImplementation(() => {}));
    prompt(1);
    const prevCtx = requireIngestContext();
    settings = { ...settings, CLAUDE_MEM_PERSONAL_AI_DIR: join(DATA_DIR, 'personal-ai-unused') };
    const worker: any = new WorkerService();
    try {
      worker.initializationCompleteFlag = true;
      worker.dbManager.getSessionStore = () => store; worker.dbManager.getCloudSync = () => null;
      spies.push(spyOn(worker.sessionManager, 'queueSummarize').mockReturnValue(1), spyOn(worker.sessionManager, 'getSession').mockReturnValue(undefined));
      await withServer(worker.server.app, async base => { expect(await postSummarize(base)).toEqual({ status: 'queued' }); });
      expect(worker.topOfMindLayer3.pendingCount()).toBe(1);
    } finally {
      worker.isShuttingDown = true;
      worker.topOfMindLayer3?.stop(); worker.topOfMindRoutes?.corpus()?.stop();
      worker.memoryFeedInvalidation.close(); worker.viewerSync.close(); worker.viewerActivity.close();
      worker.logsRoutes?.close(); worker.stopPendingSessionResume();
      await worker.personalAiRoutes?.close(); await worker.deepSearchClient.close();
      setIngestContext(prevCtx);
    }
  });

  it('preserves skip gates on HTTP summarize without invoking onTurnArchived', async () => {
    const routeArchived: typeof archived = [];
    await withServer(mountSessionRoutes(turn => { routeArchived.push({ turn, events: 0 }); }), async base => {
      store.saveUserPrompt(CONTENT, 1, '', sessionDbId);
      expect(await postSummarize(base)).toEqual({ status: 'skipped', reason: 'private' });
      prompt(2);
      settings = { ...settings, CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES: 'false' };
      expect(await postSummarize(base, { agentId: 'helper-1' })).toEqual({ status: 'skipped', reason: 'subagent_context' });
      expect(await postSummarize(base, { last_assistant_message: '' })).toEqual({ status: 'queued' });
      expect(await postSummarize(base, { last_assistant_message: '<private>secret</private>' })).toEqual({ status: 'queued' });
      expect(await postSummarize(base, { contentSessionId: 'someone-else' })).toEqual({ status: 'skipped', reason: 'unknown_session' });
      store.markSessionDeleted('claude', 'deleted-session');
      expect(await postSummarize(base, { contentSessionId: 'deleted-session' })).toEqual({ status: 'skipped', reason: 'session_deleted' });
      settings = { ...settings, CLAUDE_MEM_EXCLUDED_PROJECTS: '/work/secret' };
      expect(await postSummarize(base, { cwd: '/work/secret' })).toEqual({ status: 'skipped', reason: 'project_excluded' });
      settings = { ...settings, CLAUDE_MEM_OBSERVER_ENABLED: 'false' };
      expect(await postSummarize(base)).toEqual({ status: 'skipped', reason: 'observer_disabled' });
    });
    expect(routeArchived).toEqual([]);
  });

  it('does not leak module-global onTurnArchived when SessionRoutes is unwired', async () => {
    prompt(1);
    await withServer(mountSessionRoutes(), async base => { expect(await postSummarize(base)).toEqual({ status: 'queued' }); });
    expect(archived).toEqual([]);
  });
});
