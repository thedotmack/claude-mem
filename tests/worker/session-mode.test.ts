import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { resolveSessionMode } from '../../src/services/worker/session/session-mode.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

/**
 * #1468 / #2037: each session records in its project's mode, or GStack's once
 * it runs GStack. A change mid-session takes effect at the next message
 * boundary, keeping every queued message.
 */

function makeDbManager(): DatabaseManager {
  return {
    getSessionById: (id: number) => ({
      content_session_id: `content-${id}`,
      project: `proj-${id}`,
      platform_source: 'claude',
      user_prompt: 'do the thing',
      memory_session_id: null,
    }),
    getSessionStore: () => ({ getPromptNumberFromUserPrompts: () => 1 }),
  } as unknown as DatabaseManager;
}

function queue(sm: SessionManager, sessionDbId: number, toolUseId: string): void {
  sm.queueObservation(sessionDbId, { tool_name: 'Read', tool_input: {}, tool_response: {}, prompt_number: 1, toolUseId });
}

let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  spies = (['info', 'debug', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
});

describe('per-session modes', () => {
  it('records two projects in different modes at the same time', () => {
    const sm = new SessionManager(makeDbManager());
    const a = sm.initializeSession(101, 'a', 1);
    const b = sm.initializeSession(102, 'b', 1);
    const c = sm.initializeSession(103, 'c', 1);
    sm.setSessionMode(101, 'code--gstack', 'project');
    sm.setSessionMode(102, 'code--chill', 'project');

    expect(resolveSessionMode(a).id).toBe('code--gstack');
    expect(resolveSessionMode(b).id).toBe('code--chill');
    expect(resolveSessionMode(c).id).toBe('code');
    expect(ModeManager.getInstance().getActiveModeId()).toBe('code');
  });

  it('uses the global mode when the project mode does not exist', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(104, 'x', 1);
    sm.setSessionMode(104, 'not-a-real-mode-2037', 'project');
    expect(resolveSessionMode(session).id).toBe('code');
    expect(resolveSessionMode(null).id).toBe('code');
  });

  it('switches to GStack unless the project picked a mode', () => {
    const sm = new SessionManager(makeDbManager());
    const free = sm.initializeSession(105, 'x', 1);
    const pinned = sm.initializeSession(106, 'y', 1);
    sm.setSessionMode(106, 'code--chill', 'project');

    expect(sm.setSessionMode(105, 'code--gstack', 'gstack')).toBe(true);
    expect(sm.setSessionMode(106, 'code--gstack', 'gstack')).toBe(false);
    expect(free.modeOverride).toBe('code--gstack');
    expect(free.modeSource).toBe('gstack');
    expect(pinned.modeOverride).toBe('code--chill');
  });

  it('keeps the GStack mode when the project file picks nothing', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(107, 'x', 1);
    sm.setSessionMode(107, 'code--gstack', 'gstack');
    expect(sm.setSessionMode(107, undefined, 'project')).toBe(false);
    expect(session.modeOverride).toBe('code--gstack');
  });

  it('clears the project mode when the project file is removed', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(108, 'x', 1);
    sm.setSessionMode(108, 'code--chill', 'project');
    expect(sm.setSessionMode(108, undefined, 'project')).toBe(true);
    expect(session.modeOverride).toBeUndefined();
    expect(session.modeSource).toBeUndefined();
  });

  it('a project mode replaces a GStack switch', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(109, 'x', 1);
    sm.setSessionMode(109, 'code--gstack', 'gstack');
    sm.setSessionMode(109, 'gstack--chill', 'project');
    expect(session.modeOverride).toBe('gstack--chill');
    expect(session.modeSource).toBe('project');
  });

  it('returns false for an unknown session or an unchanged mode', () => {
    const sm = new SessionManager(makeDbManager());
    sm.initializeSession(110, 'x', 1);
    expect(sm.setSessionMode(999, 'gstack', 'project')).toBe(false);
    expect(sm.setSessionMode(110, 'gstack', 'project')).toBe(true);
    expect(sm.setSessionMode(110, 'gstack', 'project')).toBe(false);
  });

  it('starts a session created after its first prompt in the project mode (Cursor)', () => {
    const sm = new SessionManager(makeDbManager());
    expect(sm.setSessionMode(113, 'code--chill', 'project')).toBe(false);
    const session = sm.initializeSession(113, 'x', 1);
    expect(session.modeOverride).toBe('code--chill');
    expect(session.modeSource).toBe('project');
    expect(resolveSessionMode(session).id).toBe('code--chill');
  });

  it('keeps a session mode after the live session is removed and created again', () => {
    const sm = new SessionManager(makeDbManager());
    sm.initializeSession(114, 'x', 1);
    sm.setSessionMode(114, 'code--gstack', 'gstack');
    sm.removeSessionImmediate(114);
    const again = sm.initializeSession(114, 'x', 2);
    expect(again.modeOverride).toBe('code--gstack');
    expect(again.modeSource).toBe('gstack');
  });

  it('forgets a project mode whose file was removed before the session started', () => {
    const sm = new SessionManager(makeDbManager());
    sm.setSessionMode(115, 'code--chill', 'project');
    sm.setSessionMode(115, undefined, 'project');
    expect(sm.initializeSession(115, 'x', 1).modeOverride).toBeUndefined();
  });
});

describe('mode change while the observer runs', () => {
  it('waits for a running generator and ends it at the next message boundary, keeping the queue', async () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(111, 'x', 1);
    queue(sm, 111, 'tu-111-a');
    queue(sm, 111, 'tu-111-b');

    const iterator = sm.getMessageIterator(111);
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await sm.confirmClaimedMessages(111);

    session.generatorPromise = new Promise(() => {});
    sm.setSessionMode(111, 'code--gstack', 'gstack');
    expect(session.modeSwitchPending).toBe(true);

    const second = await iterator.next();
    expect(second.done).toBe(true);
    expect(session.abortController.signal.aborted).toBe(true);
    expect(session.claimedMessageIds).toEqual([]);
    expect(sm.getMessageBuffer().getPendingCount(111)).toBe(1);
  });

  it('adds no more observations to a batch once a mode switch is pending', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(116, 'x', 1);
    queue(sm, 116, 'tu-116-a');
    session.generatorPromise = new Promise(() => {});
    sm.setSessionMode(116, 'code--gstack', 'gstack');
    expect(sm.claimNextObservation(116, () => true)).toBeNull();
    expect(sm.getMessageBuffer().getPendingCount(116)).toBe(1);
  });

  it('needs no restart when no generator is running', () => {
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(112, 'x', 1);
    sm.setSessionMode(112, 'code--gstack', 'gstack');
    expect(session.modeSwitchPending).toBeFalsy();
  });
});
