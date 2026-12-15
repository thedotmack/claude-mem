import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionCompletionHandler } from '../../src/services/worker/session/SessionCompletionHandler.js';
import { SessionRoutes } from '../../src/services/worker/http/routes/SessionRoutes.js';
import { ingestSessionEnd, setIngestContext } from '../../src/services/worker/http/shared.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { SessionEventBroadcaster } from '../../src/services/worker/events/SessionEventBroadcaster.js';
import { getSupervisor } from '../../src/supervisor/index.js';
import * as processRegistry from '../../src/supervisor/process-registry.js';
import { logger } from '../../src/utils/logger.js';

type SessionRow = {
  status: string;
  completed_at: string | null;
  completed_at_epoch: number | null;
};

function readSessionRow(store: SessionStore, id: number): SessionRow {
  return store.db.prepare(
    'SELECT status, completed_at, completed_at_epoch FROM sdk_sessions WHERE id = ?'
  ).get(id) as SessionRow;
}

function makeReq(path: string, body: Record<string, unknown>): Request {
  return {
    path,
    body,
    query: {},
    get: () => undefined,
  } as unknown as Request;
}

function makeRes(): { res: Response; done: Promise<Record<string, unknown>> } {
  let resolve!: (payload: Record<string, unknown>) => void;
  const done = new Promise<Record<string, unknown>>(r => {
    resolve = r;
  });
  const res = {
    headersSent: false,
    json: (payload: Record<string, unknown>) => {
      resolve(payload);
      return res;
    },
    status: () => res,
  } as unknown as Response;
  return { res, done };
}

function buildHarness(store: SessionStore) {
  const dbManager = {
    getSessionStore: () => store,
    getSessionById: (id: number) => store.getSessionById(id),
    getCloudSync: () => undefined,
  } as unknown as DatabaseManager;

  const sessionManager = new SessionManager(dbManager);
  const broadcastSessionCompleted = mock(() => {});
  const eventBroadcaster = {
    broadcastNewPrompt: mock(() => {}),
    broadcastSessionStarted: mock(() => {}),
    broadcastObservationQueued: mock(() => {}),
    broadcastSessionCompleted,
    broadcastSummarizeQueued: mock(() => {}),
  } as unknown as SessionEventBroadcaster;

  const completionHandler = new SessionCompletionHandler(sessionManager, eventBroadcaster, dbManager);
  sessionManager.setCompletionHandler(completionHandler);

  const routes = new SessionRoutes(
    sessionManager,
    dbManager,
    {} as any,
    {} as any,
    {} as any,
    eventBroadcaster,
    {} as any,
    completionHandler,
  );

  return { dbManager, sessionManager, completionHandler, eventBroadcaster, broadcastSessionCompleted, routes };
}

describe('Session completion lifecycle (#6892)', () => {
  let store: SessionStore;
  let spies: Array<ReturnType<typeof spyOn>> = [];

  beforeEach(() => {
    store = new SessionStore(':memory:');
    spies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(getSupervisor().getRegistry(), 'reapSession').mockResolvedValue(0),
      spyOn(processRegistry, 'getSdkProcessForSession').mockReturnValue(undefined),
      spyOn(processRegistry, 'ensureSdkProcessExit').mockResolvedValue(undefined),
    ];
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    store.close();
    mock.restore();
  });

  it('finalizes an existing session with no in-memory state and no generator on session-end without queueing work', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const ensureSpy = spyOn(routes, 'ensureGeneratorRunning');
    const id = store.createSDKSession('no-tools-cold', 'proj', 'hello', undefined, 'claude');

    const { res, done } = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'no-tools-cold',
      platformSource: 'claude',
    }), res);
    expect(await done).toEqual({ status: 'accepted' });

    const row = readSessionRow(store, id);
    expect(row.status).toBe('completed');
    expect(row.completed_at).not.toBeNull();
    expect(row.completed_at_epoch).toEqual(expect.any(Number));
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
    expect(broadcastSessionCompleted).toHaveBeenCalledWith(id);
    expect(sessionManager.getTotalQueueDepth()).toBe(0);
    expect(ensureSpy).not.toHaveBeenCalled();
  });

  it('finalizes a prompt-only in-memory session with no running generator on session-end without queueing work', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);

    const init = makeRes();
    (routes as any).handleSessionInitByClaudeId(makeReq('/api/sessions/init', {
      contentSessionId: 'prompt-only-in-memory',
      project: 'proj',
      prompt: 'just a question that never ran a tool',
      platform_source: 'claude',
    }), init.res);
    const initPayload = await init.done;
    const id = initPayload.sessionDbId as number;

    expect(sessionManager.getSession(id)).toBeDefined();
    expect(sessionManager.getSession(id)?.generatorPromise).toBeNull();
    expect(readSessionRow(store, id).status).toBe('active');

    const ensureSpy = spyOn(routes, 'ensureGeneratorRunning');
    const end = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'prompt-only-in-memory',
      platformSource: 'claude',
    }), end.res);
    expect(await end.done).toEqual({ status: 'accepted' });

    const row = readSessionRow(store, id);
    expect(row.status).toBe('completed');
    expect(row.completed_at_epoch).toEqual(expect.any(Number));
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
    expect(broadcastSessionCompleted).toHaveBeenCalledWith(id);
    expect(sessionManager.getTotalQueueDepth()).toBe(0);
    expect(ensureSpy).not.toHaveBeenCalled();
  });

  it('does not prematurely finalize on session-end while a generator is still running', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const id = store.createSDKSession('running-gen', 'proj', 'prompt', undefined, 'claude');
    const session = sessionManager.initializeSession(id, 'prompt', 1, 'proj');
    session.generatorPromise = new Promise<void>(() => {});

    const end = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'running-gen',
      platformSource: 'claude',
    }), end.res);
    expect(await end.done).toEqual({ status: 'accepted' });

    expect(readSessionRow(store, id).status).toBe('active');
    expect(broadcastSessionCompleted).not.toHaveBeenCalled();

    // Prevent handleSessionEnd/shutdown timers from keeping an unresolved promise around.
    session.generatorPromise = null;
  });

  it('does not prematurely finalize on session-end when paused with buffered messages', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const id = store.createSDKSession('paused-buffered', 'proj', 'prompt', undefined, 'claude');
    const session = sessionManager.initializeSession(id, 'prompt', 1, 'proj');
    session.pausedReason = 'rate_limit';
    sessionManager.getMessageBuffer().enqueue(id, {
      type: 'observation',
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/a.ts' },
      tool_response: 'ok',
      cwd: '/tmp',
      prompt_number: 1,
    });

    const end = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'paused-buffered',
      platformSource: 'claude',
    }), end.res);
    expect(await end.done).toEqual({ status: 'accepted' });

    expect(readSessionRow(store, id).status).toBe('active');
    expect(broadcastSessionCompleted).not.toHaveBeenCalled();
  });

  it('does not prematurely finalize on session-end while a resume timer or generator start is pending', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const idTimer = store.createSDKSession('paused-timer', 'proj', 'prompt', undefined, 'claude');
    const timerSession = sessionManager.initializeSession(idTimer, 'prompt', 1, 'proj');
    const timer = setTimeout(() => {}, 60_000);
    timer.unref?.();
    timerSession.scheduledResumeTimer = timer;

    const idStart = store.createSDKSession('pending-start', 'proj', 'prompt', undefined, 'claude');
    sessionManager.initializeSession(idStart, 'prompt', 1, 'proj');
    (routes as any).ensureGeneratorLocks.set(idStart, new Promise<void>(() => {}));

    try {
      const endTimer = makeRes();
      (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
        contentSessionId: 'paused-timer',
        platformSource: 'claude',
      }), endTimer.res);
      expect(await endTimer.done).toEqual({ status: 'accepted' });

      const endStart = makeRes();
      (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
        contentSessionId: 'pending-start',
        platformSource: 'claude',
      }), endStart.res);
      expect(await endStart.done).toEqual({ status: 'accepted' });

      expect(readSessionRow(store, idTimer).status).toBe('active');
      expect(readSessionRow(store, idStart).status).toBe('active');
      expect(broadcastSessionCompleted).not.toHaveBeenCalled();
    } finally {
      clearTimeout(timer);
      timerSession.scheduledResumeTimer = undefined;
      (routes as any).ensureGeneratorLocks.delete(idStart);
    }
  });

  it('completes a session whose SessionEnd waited on a retry that then finds nothing to send, without starting a provider', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const init = makeRes();
    (routes as any).handleSessionInitByClaudeId(makeReq('/api/sessions/init', {
      contentSessionId: 'retry-finds-empty',
      project: 'proj',
      prompt: 'prompt',
      platform_source: 'claude',
    }), init.res);
    const id = (await init.done).sessionDbId as number;
    const session = sessionManager.getSession(id)!;
    // A rate-limit retry is scheduled when SessionEnd arrives.
    const timer = setTimeout(() => {}, 60_000);
    timer.unref?.();
    session.scheduledResumeTimer = timer;

    const end = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'retry-finds-empty',
      platformSource: 'claude',
    }), end.res);
    expect(await end.done).toEqual({ status: 'accepted' });
    expect(readSessionRow(store, id).status).toBe('active');

    // The retry fires (the timer clears its own handle first) and the buffer is empty.
    clearTimeout(timer);
    session.scheduledResumeTimer = undefined;
    await routes.ensureGeneratorRunning(id, 'rate-limit');

    expect(readSessionRow(store, id).status).toBe('completed');
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
    expect(session.generatorPromise).toBeNull();
    expect(sessionManager.getTotalQueueDepth()).toBe(0);

    // A second empty retry does not complete it again.
    await routes.ensureGeneratorRunning(id, 'rate-limit');
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
  });

  it('leaves a session open when a new prompt arrived after the deferred SessionEnd', async () => {
    const { sessionManager, broadcastSessionCompleted, routes } = buildHarness(store);
    const first = makeRes();
    (routes as any).handleSessionInitByClaudeId(makeReq('/api/sessions/init', {
      contentSessionId: 'reopened-before-retry',
      project: 'proj',
      prompt: 'first prompt',
      platform_source: 'claude',
    }), first.res);
    const id = (await first.done).sessionDbId as number;
    const session = sessionManager.getSession(id)!;
    const timer = setTimeout(() => {}, 60_000);
    timer.unref?.();
    session.scheduledResumeTimer = timer;

    const end = makeRes();
    (routes as any).handleSessionEnd(makeReq('/api/sessions/session-end', {
      contentSessionId: 'reopened-before-retry',
      platformSource: 'claude',
    }), end.res);
    await end.done;

    const second = makeRes();
    (routes as any).handleSessionInitByClaudeId(makeReq('/api/sessions/init', {
      contentSessionId: 'reopened-before-retry',
      project: 'proj',
      prompt: 'the user kept going',
      platform_source: 'claude',
    }), second.res);
    await second.done;

    clearTimeout(timer);
    session.scheduledResumeTimer = undefined;
    await routes.ensureGeneratorRunning(id, 'rate-limit');

    expect(readSessionRow(store, id).status).toBe('active');
    expect(broadcastSessionCompleted).not.toHaveBeenCalled();
  });

  it('finalizes an idle session via ingestSessionEnd (hook spool path) with setIngestContext', async () => {
    const { dbManager, sessionManager, completionHandler, eventBroadcaster, broadcastSessionCompleted } = buildHarness(store);
    const id = store.createSDKSession('spooled-end', 'proj', 'prompt', undefined, 'codex');
    const markHandedOff = mock(() => {});

    setIngestContext({
      sessionManager,
      dbManager,
      eventBroadcaster,
      completionHandler,
    });

    const outcome = await ingestSessionEnd(
      { contentSessionId: 'spooled-end', platformSource: 'codex' },
      undefined,
      { markHandedOff },
    );

    expect(outcome).toEqual({ status: 'accepted' });
    expect(markHandedOff).toHaveBeenCalledTimes(1);
    expect(readSessionRow(store, id).status).toBe('completed');
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
    expect(sessionManager.getTotalQueueDepth()).toBe(0);
  });

  it('does not mark spool hand-off when finalization throws in ingestSessionEnd', async () => {
    const { dbManager, sessionManager, completionHandler, eventBroadcaster } = buildHarness(store);
    store.createSDKSession('spooled-end-fail', 'proj', 'prompt', undefined, 'codex');
    const markHandedOff = mock(() => {});
    spyOn(completionHandler, 'finalizeSession').mockRejectedValueOnce(new Error('sqlite busy'));

    setIngestContext({
      sessionManager,
      dbManager,
      eventBroadcaster,
      completionHandler,
    });

    await expect(ingestSessionEnd(
      { contentSessionId: 'spooled-end-fail', platformSource: 'codex' },
      undefined,
      { markHandedOff },
    )).rejects.toThrow('sqlite busy');

    expect(markHandedOff).not.toHaveBeenCalled();
  });

  it('shutdownAll finalizes dropped in-memory sessions without queueing work, and a later prompt reopens them', async () => {
    const firstWorker = buildHarness(store);
    const idA = store.createSDKSession('in-memory-a', 'proj', 'first prompt', undefined, 'claude');
    const idB = store.createSDKSession('in-memory-b', 'proj', 'second prompt', undefined, 'devin');
    firstWorker.sessionManager.initializeSession(idA, 'first prompt', 1, 'proj');
    const paused = firstWorker.sessionManager.initializeSession(idB, 'second prompt', 1, 'proj');
    paused.pausedReason = 'quota';

    await firstWorker.sessionManager.shutdownAll({ drainTimeoutMs: 0 });

    expect(firstWorker.sessionManager.getActiveSessionCount()).toBe(0);
    expect(firstWorker.sessionManager.getTotalQueueDepth()).toBe(0);
    expect(readSessionRow(store, idA).status).toBe('completed');
    expect(readSessionRow(store, idA).completed_at_epoch).toEqual(expect.any(Number));
    expect(readSessionRow(store, idB).status).toBe('completed');
    expect(readSessionRow(store, idB).completed_at_epoch).toEqual(expect.any(Number));
    expect(firstWorker.broadcastSessionCompleted).toHaveBeenCalledTimes(2);

    // Next worker accepts a new prompt for idA and reopens it back to active (#4080).
    const nextWorker = buildHarness(store);
    const resume = makeRes();
    (nextWorker.routes as any).handleSessionInitByClaudeId(makeReq('/api/sessions/init', {
      contentSessionId: 'in-memory-a',
      project: 'proj',
      prompt: 'follow-up prompt after restart',
      platform_source: 'claude',
    }), resume.res);
    await resume.done;

    const reopened = readSessionRow(store, idA);
    expect(reopened.status).toBe('active');
    expect(reopened.completed_at).toBeNull();
    expect(reopened.completed_at_epoch).toBeNull();
    expect(nextWorker.sessionManager.getTotalQueueDepth()).toBe(0);
  });

  it('shutdownAll does not re-broadcast for sessions already finalized before shutdown', async () => {
    const { sessionManager, completionHandler, broadcastSessionCompleted } = buildHarness(store);
    const id = store.createSDKSession('already-completed', 'proj', 'prompt', undefined, 'claude');
    sessionManager.initializeSession(id, 'prompt', 1, 'proj');
    await completionHandler.finalizeSession(id);
    const initialCompletedEpoch = readSessionRow(store, id).completed_at_epoch;
    broadcastSessionCompleted.mockClear();

    await sessionManager.shutdownAll({ drainTimeoutMs: 0 });

    expect(sessionManager.getActiveSessionCount()).toBe(0);
    expect(readSessionRow(store, id).status).toBe('completed');
    expect(readSessionRow(store, id).completed_at_epoch).toBe(initialCompletedEpoch);
    expect(broadcastSessionCompleted).not.toHaveBeenCalled();
  });

  it('shutdownAll continues finalizing remaining sessions and flushes loss ledger if one finalization fails', async () => {
    const { sessionManager, completionHandler, broadcastSessionCompleted } = buildHarness(store);
    const id1 = store.createSDKSession('fail-first', 'proj', 'p1', undefined, 'claude');
    const id2 = store.createSDKSession('succeed-second', 'proj', 'p2', undefined, 'claude');
    sessionManager.initializeSession(id1, 'p1', 1, 'proj');
    sessionManager.initializeSession(id2, 'p2', 1, 'proj');
    sessionManager.getMessageBuffer().enqueue(id1, {
      type: 'observation',
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/b.ts' },
      tool_response: 'ok',
      cwd: '/tmp',
      prompt_number: 1,
    });

    const recordLoss = mock(() => true);
    sessionManager.setLossLedgerRecorder(recordLoss);
    const origFinalize = completionHandler.finalizeSession.bind(completionHandler);
    spyOn(completionHandler, 'finalizeSession').mockImplementation(async (sessionDbId: number) => {
      if (sessionDbId === id1) throw new Error('db write failed');
      return origFinalize(sessionDbId);
    });

    await expect(sessionManager.shutdownAll({ drainTimeoutMs: 0 })).rejects.toThrow('db write failed');

    expect(sessionManager.getActiveSessionCount()).toBe(0);
    expect(readSessionRow(store, id1).status).toBe('active');
    expect(readSessionRow(store, id2).status).toBe('completed');
    expect(broadcastSessionCompleted).toHaveBeenCalledTimes(1);
    expect(broadcastSessionCompleted).toHaveBeenCalledWith(id2);
    expect(recordLoss).toHaveBeenCalledTimes(1);
    expect(recordLoss).toHaveBeenCalledWith(
      { expired: 0, evicted_parked: 0, full_buffer: 0, discarded: 1 },
      { kind: 'discarded', at: expect.any(Number) },
    );
  });
});
