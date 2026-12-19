import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { resolveSessionMode } from '../../src/services/worker/session/session-mode.js';
import {
  loadRememberedModes,
  rememberedModesFilePath,
  saveRememberedModes,
} from '../../src/services/worker/session/remembered-modes-file.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { RememberedModeEntries } from '../../src/services/worker/session/remembered-modes-file.js';

/**
 * A worker restart keeps each session's project or GStack mode: the next tool
 * event can create the session without a new session-init, and it must still
 * record in the session's mode.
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
    getSessionStore: () => ({ getPromptNumberFromUserPrompts: () => 1, getLatestPromptTextFromUserPrompts: () => 'do the thing' }),
  } as unknown as DatabaseManager;
}

function workerOn(file: string): SessionManager {
  const sm = new SessionManager(makeDbManager());
  sm.setRememberedModesPersistence(loadRememberedModes(file), entries => saveRememberedModes(file, entries));
  return sm;
}

let dir: string;
let file: string;
let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cmem-session-modes-'));
  file = rememberedModesFilePath(dir);
  spies = (['info', 'debug', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  rmSync(dir, { recursive: true, force: true });
});

describe('session modes across a worker restart', () => {
  it('a GStack session keeps GStack mode in the next worker', () => {
    const first = workerOn(file);
    first.initializeSession(201, 'plan it', 1);
    first.setSessionMode(201, 'code--gstack', 'gstack');

    const restarted = workerOn(file);
    const session = restarted.initializeSession(201, undefined, 2);
    expect(session.modeSource).toBe('gstack');
    expect(resolveSessionMode(session).id).toBe('code--gstack');
  });

  it("a project's mode survives, and GStack still never overrides it", () => {
    const first = workerOn(file);
    first.initializeSession(202, 'a', 1);
    first.setSessionMode(202, 'code--chill', 'project');

    const restarted = workerOn(file);
    const session = restarted.initializeSession(202, undefined, 2);
    expect(resolveSessionMode(session).id).toBe('code--chill');
    expect(restarted.setSessionMode(202, 'code--gstack', 'gstack')).toBe(false);
    expect(resolveSessionMode(session).id).toBe('code--chill');
  });

  it('a removed project mode stays removed after a restart', () => {
    const first = workerOn(file);
    first.initializeSession(203, 'a', 1);
    first.setSessionMode(203, 'code--chill', 'project');
    first.setSessionMode(203, undefined, 'project');

    const session = workerOn(file).initializeSession(203, undefined, 2);
    expect(session.modeSource).toBeUndefined();
    expect(resolveSessionMode(session).id).toBe('code');
  });

  it('writes only when a mode changes', () => {
    let writes = 0;
    const sm = new SessionManager(makeDbManager());
    sm.setRememberedModesPersistence([], () => { writes++; });
    sm.initializeSession(204, 'a', 1);
    sm.setSessionMode(204, 'code--chill', 'project');
    sm.setSessionMode(204, 'code--chill', 'project');
    sm.setSessionMode(204, 'code--chill', 'project');
    expect(writes).toBe(1);
  });

  it('keeps a recently used session when the remembered modes are full', () => {
    const sm = new SessionManager(makeDbManager());
    const saved: number[][] = [];
    const full: Array<[number, { modeId: string; source: 'project' }]> = [];
    for (let id = 1; id <= 1000; id++) full.push([id, { modeId: 'code--chill', source: 'project' }]);
    sm.setRememberedModesPersistence(full, entries => { saved.push(entries.map(([id]) => id)); });

    // The oldest session gets another prompt, then a new session picks a mode.
    sm.setSessionMode(1, 'code--chill', 'project');
    expect(saved).toHaveLength(0);
    sm.initializeSession(1001, 'new', 1);
    sm.setSessionMode(1001, 'code--gstack', 'gstack');

    const ids = saved.at(-1)!;
    expect(ids).toHaveLength(1000);
    expect(ids).toContain(1);
    expect(ids).not.toContain(2);
    expect(resolveSessionMode(sm.initializeSession(1, undefined, 3)).id).toBe('code--chill');
  });

  it('applies remembered modes to sessions already live when loaded', () => {
    saveRememberedModes(file, [[205, { modeId: 'code--gstack', source: 'gstack' }]]);
    const sm = new SessionManager(makeDbManager());
    const session = sm.initializeSession(205, 'a', 1);
    sm.setRememberedModesPersistence(loadRememberedModes(file), () => {});
    expect(resolveSessionMode(session).id).toBe('code--gstack');
  });

  it('a failed save keeps the mode in memory', () => {
    const sm = new SessionManager(makeDbManager());
    sm.setRememberedModesPersistence([], () => { throw new Error('disk full'); });
    const session = sm.initializeSession(206, 'a', 1);
    expect(() => sm.setSessionMode(206, 'code--chill', 'project')).not.toThrow();
    expect(resolveSessionMode(session).id).toBe('code--chill');
  });

  it('after a failed save, setting the same mode again saves it', () => {
    const sm = new SessionManager(makeDbManager());
    let fail = true;
    const saved: RememberedModeEntries[] = [];
    sm.setRememberedModesPersistence([], (entries) => {
      if (fail) throw new Error('disk full');
      saved.push(entries);
    });
    sm.initializeSession(207, 'a', 1);
    sm.setSessionMode(207, 'code--chill', 'project');
    fail = false;
    sm.setSessionMode(207, 'code--chill', 'project');
    expect(saved).toEqual([[[207, { modeId: 'code--chill', source: 'project' }]]]);
    // Once saved, an unchanged set writes nothing more.
    sm.setSessionMode(207, 'code--chill', 'project');
    expect(saved.length).toBe(1);
  });

  it('after a failed removal, clearing again saves it, with or without a live session', () => {
    for (const live of [true, false]) {
      const sm = new SessionManager(makeDbManager());
      let fail = false;
      const saved: RememberedModeEntries[] = [];
      sm.setRememberedModesPersistence([], (entries) => {
        if (fail) throw new Error('disk full');
        saved.push(entries);
      });
      if (live) sm.initializeSession(208, 'a', 1);
      sm.setSessionMode(208, 'code--chill', 'project');
      fail = true;
      sm.setSessionMode(208, undefined, 'project');
      fail = false;
      sm.setSessionMode(208, undefined, 'project');
      expect(saved.at(-1)).toEqual([]);
      const writes = saved.length;
      // Once saved, clearing again writes nothing more.
      sm.setSessionMode(208, undefined, 'project');
      expect(saved.length).toBe(writes);
    }
  });
});

describe('session modes file', () => {
  it('reads nothing from a missing file', () => {
    expect(loadRememberedModes(file)).toEqual([]);
  });

  it('reads nothing from broken JSON', () => {
    writeFileSync(file, '{not json');
    expect(loadRememberedModes(file)).toEqual([]);
  });

  it('skips malformed entries and keeps good ones in order', () => {
    writeFileSync(file, JSON.stringify({
      schemaVersion: 1,
      sessions: [
        [1, { modeId: 'code--chill', source: 'project' }],
        ['2', { modeId: 'code', source: 'project' }],
        [3, { modeId: '', source: 'project' }],
        [4, { modeId: 'code', source: 'elsewhere' }],
        [-5, { modeId: 'code', source: 'project' }],
        [6, { modeId: 'code--gstack', source: 'gstack' }],
      ],
    }));
    expect(loadRememberedModes(file)).toEqual([
      [1, { modeId: 'code--chill', source: 'project' }],
      [6, { modeId: 'code--gstack', source: 'gstack' }],
    ]);
  });

  it('round-trips what it saves', () => {
    saveRememberedModes(file, [[7, { modeId: 'gstack', source: 'project' }]]);
    expect(JSON.parse(readFileSync(file, 'utf-8')).schemaVersion).toBe(1);
    expect(loadRememberedModes(file)).toEqual([[7, { modeId: 'gstack', source: 'project' }]]);
  });
});
