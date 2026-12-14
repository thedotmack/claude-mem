import express from 'express';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { logger } from '../../../src/utils/logger.js';
import { SettingsRoutes } from '../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SessionRoutes } from '../../../src/services/worker/http/routes/SessionRoutes.js';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

/**
 * #1468 / #2037: the prompt hook sends the project's mode, the worker applies
 * it, and /api/modes lists what a project can pick.
 */

const dirs: string[] = [];
let spies: ReturnType<typeof spyOn>[] = [];

function projectWith(contents?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'claude-mem-project-mode-route-'));
  dirs.push(dir);
  mkdirSync(path.join(dir, '.git'));
  if (contents !== undefined) writeFileSync(path.join(dir, '.claude-mem.json'), contents);
  return dir;
}

beforeEach(() => {
  spies = (['info', 'debug', 'warn'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  setSessionInitDependenciesForTesting();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/modes', () => {
  it('lists the modes a project can pick and the global mode', async () => {
    ModeManager.getInstance().loadMode('code');
    const app = express();
    new SettingsRoutes({} as any).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/modes`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = await response.json() as { active: string; modes: Array<{ id: string }> };
      expect(body.active).toBe('code');
      expect(body.modes.map(mode => mode.id)).toEqual(expect.arrayContaining(['code', 'code--gstack', 'gstack']));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('SessionRoutes project mode from the init request', () => {
  const fromBody = (body: Record<string, unknown>) => (SessionRoutes as any).projectModeFromBody(body) as string | undefined;

  it('uses the mode the hook sent', () => {
    expect(fromBody({ projectMode: 'code--gstack' })).toBe('code--gstack');
  });

  it('treats null as "this project picked no mode"', () => {
    const cwd = projectWith(JSON.stringify({ mode: 'gstack' }));
    expect(fromBody({ projectMode: null, cwd })).toBeUndefined();
  });

  it('ignores an invalid mode id', () => {
    expect(fromBody({ projectMode: '../code' })).toBeUndefined();
  });

  it('reads the project file itself for an older hook that sends no mode', () => {
    const cwd = projectWith(JSON.stringify({ mode: 'gstack' }));
    expect(fromBody({ cwd })).toBe('gstack');
    expect(fromBody({})).toBeUndefined();
  });
});

describe('session-init hook', () => {
  async function initBody(cwd: string): Promise<Record<string, unknown>> {
    const bodies: Record<string, unknown>[] = [];
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => true,
      loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: 'false' }) as any,
      resolveRuntimeContext: () => ({ runtime: 'worker' }) as any,
      isWorkerFallback: () => false,
      executeWithWorkerFallback: (async (route: string, _method: string, body: Record<string, unknown>) => {
        if (route === '/api/sessions/init') bodies.push(body);
        return { sessionDbId: 1, promptNumber: 1, skipped: false };
      }) as any,
    });
    await sessionInitHandler.execute({ sessionId: 'project-mode-hook', cwd, platform: 'claude-code', prompt: 'hello there' } as any);
    expect(bodies).toHaveLength(1);
    return bodies[0];
  }

  it('sends the mode the project picked', async () => {
    expect((await initBody(projectWith(JSON.stringify({ mode: 'code--gstack' })))).projectMode).toBe('code--gstack');
  });

  it('sends null when the project picked no mode or the file is broken', async () => {
    expect((await initBody(projectWith())).projectMode).toBeNull();
    expect((await initBody(projectWith('{ nope'))).projectMode).toBeNull();
  });
});

describe('POST /api/sessions/init', () => {
  async function initWith(platformSource: string, projectMode: string | null): Promise<unknown[][]> {
    const { Database } = await import('bun:sqlite');
    const { SessionStore } = await import('../../../src/services/sqlite/SessionStore.js');
    const store = new SessionStore(new Database(':memory:'));
    const modeCalls: unknown[][] = [];
    const routes = new SessionRoutes(
      {
        getSession: () => undefined,
        initializeSession: () => ({ project: 'project-mode-route' }),
        setSessionMode: (...args: unknown[]) => { modeCalls.push(args); return false; },
      } as any,
      { getSessionStore: () => store, getCloudSync: () => null } as any,
      {} as any, {} as any, {} as any,
      { broadcastNewPrompt: () => {}, broadcastSessionStarted: () => {} } as any,
      {} as any, {} as any,
    );
    (routes as any).ensureGeneratorRunning = async () => {};
    const app = express();
    app.use(express.json());
    routes.setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentSessionId: `route-mode-${platformSource}`, project: 'project-mode-route', prompt: 'hi', platformSource, projectMode }),
      });
      expect(response.status).toBe(200);
      return modeCalls;
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      store.close();
    }
  }

  it("hands Cursor's project mode to the manager before its observer exists", async () => {
    const calls = await initWith('cursor', 'gstack');
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(1)).toEqual(['gstack', 'project']);
  });

  it('tells the manager when a Cursor project dropped its mode, so an old one is not restored', async () => {
    const calls = await initWith('cursor', null);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(1)).toEqual([undefined, 'project']);
  });

  it('applies the project mode to the session', async () => {
    const { Database } = await import('bun:sqlite');
    const { SessionStore } = await import('../../../src/services/sqlite/SessionStore.js');
    const store = new SessionStore(new Database(':memory:'));
    const modeCalls: unknown[][] = [];
    const routes = new SessionRoutes(
      {
        getSession: () => undefined,
        initializeSession: () => ({ project: 'project-mode-route' }),
        setSessionMode: (...args: unknown[]) => { modeCalls.push(args); return true; },
      } as any,
      { getSessionStore: () => store, getCloudSync: () => null } as any,
      {} as any, {} as any, {} as any,
      { broadcastNewPrompt: () => {}, broadcastSessionStarted: () => {} } as any,
      {} as any, {} as any,
    );
    (routes as any).ensureGeneratorRunning = async () => {};
    const app = express();
    app.use(express.json());
    routes.setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentSessionId: 'route-mode', project: 'project-mode-route', prompt: 'hi', platformSource: 'claude', projectMode: 'code--gstack' }),
      });
      expect(response.status).toBe(200);
      expect(modeCalls).toHaveLength(1);
      expect(modeCalls[0][1]).toBe('code--gstack');
      expect(modeCalls[0][2]).toBe('project');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      store.close();
    }
  });
});
