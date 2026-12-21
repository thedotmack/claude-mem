import { Database } from 'bun:sqlite';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { ContextCacheService } from '../../../../src/services/worker/ContextCacheService.js';

import { describe, it, expect, mock, beforeEach, afterEach, afterAll, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import * as realContextGenerator from '../../../../src/services/context-generator.js';
import * as realPaths from '../../../../src/shared/paths.js';

const realContextGeneratorSnapshot = { ...realContextGenerator };

const generateContextStub = mock(async () => ({ text: 'CONTEXT_FROM_GENERATOR', stats: null }));
mock.module('../../../../src/services/context-generator.js', () => ({
  generateContext: mock(async () => 'CONTEXT_FROM_GENERATOR'),
  generateContextWithStats: generateContextStub,
}));

import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import {
  OBSERVER_HEALTH_FILENAME,
  OBSERVER_UNHEALTHY_FAILURE_THRESHOLD,
} from '../../../../src/shared/observer-health.js';
import { resolveConfigDirProfileKey } from '../../../../src/shared/EnvManager.js';
import { getProjectContext } from '../../../../src/utils/project-name.js';
import { buildWorkStateContextSection } from '../../../../src/services/context/sections/WorkStateRenderer.js';
import { TEAM_BRIEF_RESERVE_CHARS } from '../../../../src/shared/teambrain.js';

// The route reads the ledger from paths.dataDir() (CLAUDE_MEM_DATA_DIR, set to a
// per-run temp dir by tests/preload.ts), so write it there for the health case.
const observerHealthPath = join(realPaths.paths.dataDir(), OBSERVER_HEALTH_FILENAME);

let loggerSpies: ReturnType<typeof spyOn>[] = [];

const workStateEntriesStub = mock((): any[] => []);

interface MockRes {
  setHeader: ReturnType<typeof mock>;
  send: ReturnType<typeof mock>;
  status: ReturnType<typeof mock>;
  json: ReturnType<typeof mock>;
  headersSent: boolean;
}

function createMockRes(): MockRes {
  const res: MockRes = {
    setHeader: mock(() => {}),
    send: mock(() => {}),
    status: mock(() => res as any),
    json: mock(() => {}),
    headersSent: false,
  };
  return res;
}

function captureContextInjectHandler(routes: SearchRoutes): (req: Request, res: Response) => void {
  let captured: ((req: Request, res: Response) => void) | undefined;
  const mockApp: any = {
    get: mock((path: string, handler: (req: Request, res: Response) => void) => {
      if (path === '/api/context/inject') {
        captured = handler;
      }
    }),
    post: mock(() => {}),
    delete: mock(() => {}),
    use: mock(() => {}),
  };
  routes.setupRoutes(mockApp);
  if (!captured) throw new Error('Failed to capture /api/context/inject handler');
  return captured;
}

describe('SearchRoutes Welcome Hint', () => {
  let presenceQueryStub: ReturnType<typeof mock>;
  let previousPlan: string | undefined;
  let mockSessionStore: any;
  let mockSearchManager: any;

  function withContextMemory(hasMemory: boolean): void {
    presenceQueryStub = mock(() => hasMemory ? { present: 1 } : null);
    const db = {
      transaction: (run: () => unknown) => run,
      prepare: () => ({ all: () => [], get: presenceQueryStub, finalize: () => {} }),
    };
    mockSessionStore = { db, getWorkStateEntries: workStateEntriesStub };
    mockSearchManager = { getSessionStore: () => mockSessionStore };
  }

  beforeEach(() => {
    // The real worker loads its mode at startup. Isolated route tests have no worker.
    ModeManager.getInstance().loadMode('code');
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];

    withContextMemory(false);

    generateContextStub.mockClear();
    workStateEntriesStub.mockClear();
    workStateEntriesStub.mockImplementation(() => []);
    previousPlan = process.env.CLAUDE_MEM_PRO_PLAN;
    process.env.CLAUDE_MEM_PRO_PLAN = 'none';
    delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    if (previousPlan === undefined) delete process.env.CLAUDE_MEM_PRO_PLAN;
    else process.env.CLAUDE_MEM_PRO_PLAN = previousPlan;
    delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
    delete process.env.CLAUDE_MEM_WORK_STATE_ENABLED;
    delete process.env.CLAUDE_MEM_WORKER_PORT;
    delete process.env.CLAUDE_MEM_RULES_INJECT_MODE;
    if (existsSync(observerHealthPath)) rmSync(observerHealthPath, { force: true });
  });

  it('keeps the full memory timeline but only loads rules for the requesting checkout', async () => {
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'false';
    process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
    process.env.CLAUDE_MEM_RULES_INJECT_MODE = 'smart';
    const db = new Database(':memory:');
    const cwd = mkdtempSync(join(tmpdir(), 'rules-checkout-'));
    try {
      db.exec('CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER)');
      const project = getProjectContext(cwd).primary;
      const projects = [project, 'unrelated'];
      for (const name of projects) {
        db.prepare("INSERT INTO work_state_entries(project,list_name,fields,created_at_epoch) VALUES ('home','my-rules',?,1)").run(JSON.stringify({
          task: 'Rule: own_' + name, rule_id: 'own_' + name, status: 'on', set_by: 'owner', scope_tier: 'project',
          scope_name: name, then: 'Use instructions for ' + name,
        }));
      }
      mockSessionStore.db = db;
      mockSessionStore.getLocalSyncDeviceId = () => '';
      const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
      await handler({ query: { projects: projects.join(','), cwd } } as any, createMockRes() as any);
      await new Promise(resolve => setImmediate(resolve));
      const input = (generateContextStub.mock.calls[0] as unknown[])[0] as { projects: string[]; standingRules: { lines: string[] } };
      expect(input.projects).toEqual(projects);
      expect(input.standingRules.lines).toEqual([`- [In ${project}] Use instructions for ${project}`]);

      const remote = join(cwd, 'missing', 'unrelated');
      for (const scope of [projects, [project]]) {
        generateContextStub.mockClear();
        await handler({ query: { projects: scope.join(','), cwd: remote } } as any, createMockRes() as any);
        await new Promise(resolve => setImmediate(resolve));
        const request = (generateContextStub.mock.calls[0] as unknown[])[0] as { standingRules?: { lines: string[] } };
        expect(request.standingRules?.lines).toEqual(scope.length === 1 ? [`- [In ${project}] Use instructions for ${project}`] : undefined);
      }
    } finally {
      db.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('passes dynamic notice reserves to whole-item rendering without overwriting the ordinary cache', async () => {
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'false';
    process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
    const recordLiveRender = mock(async () => {});
    const cache = {
      recordLiveRender,
      removalGenerationNow: () => 0,
      warmVariant: mock(async () => {}),
    };
    const routes = new SearchRoutes(mockSearchManager, cache as any);
    const handler = captureContextInjectHandler(routes);
    const invoke = async (reserveChars?: string) => {
      generateContextStub.mockClear();
      const res = createMockRes();
      await handler({ query: { projects: 'demo', ...(reserveChars === undefined ? {} : { reserveChars }) } } as any, res as any);
      await new Promise(resolve => setImmediate(resolve));
      return (generateContextStub.mock.calls[0] as unknown[])[0] as { reserveChars: number };
    };
    const baseline = (await invoke()).reserveChars;
    expect(recordLiveRender).toHaveBeenCalledTimes(1);
    expect((await invoke('251')).reserveChars).toBe(baseline + 251);
    expect(cache.warmVariant).toHaveBeenCalledTimes(1);
    expect(recordLiveRender).toHaveBeenCalledTimes(1);
    expect((await invoke('-1')).reserveChars).toBe(baseline);
    expect((await invoke('NaN')).reserveChars).toBe(baseline);
    expect((await invoke('100000')).reserveChars).toBe(baseline + 10_000);
  });

  afterAll(() => {
    mock.module('../../../../src/services/context-generator.js', () => realContextGeneratorSnapshot);
  });

  it('returns the welcome hint when the project has no timeline memory', async () => {
    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('# claude-mem status');
    expect(body).toContain('This session will seed it.');
    expect(body).toContain('Try Cloud Sync free');
    expect(body).toContain('/learn-codebase');
    expect(body).toContain('http://localhost:');
    expect(body).toContain('Memory injection starts on your second session in a project.');
    expect(body).toContain('disappears once the first observation or session summary lands');
    expect(body).not.toContain('Welcome');
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('keeps the welcome honest through a refusal, a later save and a working backup', async () => {
    const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
    const read = async (colors: boolean) => {
      const res = createMockRes();
      await handler({ query: { projects: 'empty', colors: String(colors) } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      return res.send.mock.calls[0][0] as string;
    };
    const now = Date.now();
    const refusal = {
      consecutiveFailures: 1, failingSinceAt: now, lastErrorAt: now, lastSuccessAt: null,
      lastErrorKind: 'auth_invalid', lastErrorProvider: 'claude',
      lastErrorMessage: 'Claude Code could not authenticate the observer',
      lastErrorAction: 'Run /login in Claude Code.',
    };
    mkdirSync(realPaths.paths.dataDir(), { recursive: true });
    writeFileSync(observerHealthPath, JSON.stringify(refusal));
    const model = await read(false);
    const human = await read(true);
    for (const text of [model, human]) {
      expect(text).toContain('This project has no memory yet.');
      expect(text).toContain('Run /login in Claude Code.');
      expect(text).not.toMatch(/will seed it|second session|builds passively|Try Cloud Sync|\$12\/month|from=welcome-hint/);
    }
    expect(model).toContain('(Assistant:');
    expect(human).not.toContain('(Assistant:');

    writeFileSync(observerHealthPath, JSON.stringify({ ...refusal, lastSuccessAt: now + 1 }));
    expect(await read(false)).toContain('This session will seed it.');
    writeFileSync(observerHealthPath, JSON.stringify({
      ...refusal, consecutiveFailures: 0, lastSuccessAt: now + 1,
      quotaCooldown: {
        active: true, provider: 'gemini', servingProvider: 'codex', armedAt: now,
        until: now + 60_000, window: 'five_hour', message: 'Limit reached',
      },
    }));
    const backup = await read(false);
    expect(backup).toContain('using Codex to save memories');
    expect(backup).toContain('This session will seed it.');

    rmSync(observerHealthPath);
    const syncPath = join(realPaths.paths.dataDir(), 'sync-health.json');
    writeFileSync(syncPath, JSON.stringify({ state: 'auth_paused', code: 'subscription_inactive' }));
    try {
      const syncOnly = await read(true);
      expect(syncOnly).toContain('Cloud sync is paused');
      expect(syncOnly).toContain('This session will seed it.');
      expect(syncOnly).toContain('Try Cloud Sync free');
    } finally {
      rmSync(syncPath, { force: true });
    }
  });

  it('appends the observer-health warning to the welcome hint when the observer is failing', async () => {
    // A user whose observer has failed since install has zero observations, so
    // the welcome-hint early return is the ONLY context they ever see. The
    // health warning must ride along with it, not wait for generateContext.
    mkdirSync(realPaths.paths.dataDir(), { recursive: true });
    writeFileSync(observerHealthPath, JSON.stringify({
      consecutiveFailures: OBSERVER_UNHEALTHY_FAILURE_THRESHOLD,
      failingSinceAt: 1_754_700_000_000,
      lastErrorAt: 1_754_700_100_000,
      lastErrorMessage: "You've used your $30 monthly allowance.",
      lastErrorProvider: 'cmem-pro',
      lastSuccessAt: null,
      lastErrorCode: 'allowance_exhausted',
      lastErrorAction: 'It resets on the 1st. Upgrade or add credits to keep going now.',
      lastErrorUrl: 'https://cmem.ai/dashboard',
    }));

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain("claude-mem can't save memories right now");
    expect(body).toContain('What to do: It resets on the 1st. Upgrade or add credits to keep going now.');
    expect(body).toContain('# claude-mem status');
    expect(body).toContain('disappears once the first observation or session summary lands');
    // Hint first, warning second, so the warning is the last thing on screen
    // rather than the first thing scrolled off.
    expect(body.indexOf('# claude-mem status')).toBeLessThan(body.indexOf('What to do:'));
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('appends the quota-cooldown pause notice to the welcome hint when the breaker is armed', async () => {
    mkdirSync(realPaths.paths.dataDir(), { recursive: true });
    writeFileSync(observerHealthPath, JSON.stringify({
      consecutiveFailures: 0,
      failingSinceAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      lastErrorProvider: null,
      lastSuccessAt: Date.now(),
      quotaCooldown: {
        active: true,
        provider: 'claude',
        profile: resolveConfigDirProfileKey(), // pauses the account selected now
        armedAt: Date.now() - 60_000,
        until: Date.now() + 20 * 60_000,
        window: 'five_hour',
        message: 'Weekly limit reached',
      },
    }));

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('claude-mem has paused saving memories');
    expect(body).not.toMatch(/will seed it|second session|builds passively|Try Cloud Sync/);
    expect(body).toContain("Activity during the pause isn't saved");
    expect(body).toContain('# claude-mem status');
    expect(body).not.toContain("can't save memories");
    expect(body.indexOf('# claude-mem status')).toBeLessThan(body.indexOf('has paused saving memories'));
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  it('skips the welcome hint when at least one observation exists', async () => {
    withContextMemory(true);

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/active-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(generateContextStub).toHaveBeenCalledTimes(1);
    expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
  });

  it('skips the welcome hint when CLAUDE_MEM_WELCOME_HINT_ENABLED=false', async () => {
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'false';

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(generateContextStub).toHaveBeenCalledTimes(1);
    expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
  });

  it('threads normalized platformSource into the presence check and context generation', async () => {
    withContextMemory(true);

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = {
      query: { projects: '/path/parent,/path/worktree', platform_source: 'Cursor' },
      body: { platformSource: 'codex' },
      get: (name: string) => name.toLowerCase() === 'x-platform-source' ? 'claude' : undefined,
    } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    expect(presenceQueryStub).toHaveBeenCalledWith(
      '/path/parent',
      '/path/worktree',
      'cursor',
    );
    expect(generateContextStub).toHaveBeenCalledWith(
      expect.objectContaining({
        projects: ['/path/parent', '/path/worktree'],
        platformSource: 'cursor',
      }),
      false,
      expect.objectContaining({ execution: 'inline' }),
    );
  });

  it('does not leak positive memory state across route instances', async () => {
    withContextMemory(true);

    const activeRoutes = new SearchRoutes(mockSearchManager);
    const activeHandler = captureContextInjectHandler(activeRoutes);
    const activeRes = createMockRes();
    const activeReq = { query: { projects: '/path/to/project' } } as unknown as Request;

    activeHandler(activeReq, activeRes as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));
    expect(generateContextStub).toHaveBeenCalledTimes(1);

    generateContextStub.mockClear();
    withContextMemory(false);

    const emptyRoutes = new SearchRoutes(mockSearchManager);
    const emptyHandler = captureContextInjectHandler(emptyRoutes);
    const emptyRes = createMockRes();
    const emptyReq = { query: { projects: '/path/to/project' } } as unknown as Request;

    emptyHandler(emptyReq, emptyRes as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    const body = (emptyRes.send as any).mock.calls[0][0] as string;
    expect(body).toContain('# claude-mem status');
    expect(generateContextStub).not.toHaveBeenCalled();
  });

  for (const count of [1, 2]) {
  it(`rechecks whether memory remains after deleting one of ${count} observations in the same worker`, async () => {
    const db = new Database(':memory:');
    const store = new SessionStore(db);
    db.prepare(`INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch)
      VALUES ('hint-delete-content', 'hint-delete-session', 'hint-delete-project', '2026-10-12T00:00:00Z', 1)`).run();
    db.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('hint-delete-session', 'hint-delete-project', 'discovery', 'one memory', '2026-10-12T00:00:00Z', 1)`).run();
    if (count === 2) db.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('hint-delete-session', 'hint-delete-project', 'discovery', 'other memory', '2026-10-12T00:00:01Z', 2)`).run();
    const previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    const fixtureDir = mkdtempSync(join(tmpdir(), 'welcome-delete-context-'));
    process.env.CLAUDE_MEM_DATA_DIR = fixtureDir;
    const cache = new ContextCacheService({
      debounceMs: 60_000,
      expandProjectReadKeys: projects => projects,
      renderVariant: async () => ({ body: '', cacheable: false }),
    });
    cache.start();
    try {
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => store } as any, cache));
      const request = { query: { projects: 'hint-delete-project' } } as unknown as Request;
      const first = createMockRes();
      handler(request, first as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      expect(generateContextStub).toHaveBeenCalledTimes(1);
      expect((first.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');

      let remove: ((req: Request, res: Response) => void) | undefined;
      const dataRoutes = new DataRoutes({} as any,
        { getSessionStore: () => store, getCloudSync: () => null } as any,
        {} as any, { broadcast: () => {} } as any, {} as any, Date.now());
      dataRoutes.setupRoutes({ get: () => {}, post: () => {}, delete: (path: string, fn: typeof remove) => {
        if (path === '/api/observation/:id') remove = fn;
      }} as any);
      const deleted = createMockRes();
      remove!({ params: { id: '1' } } as unknown as Request, deleted as unknown as Response);
      expect(deleted.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
      expect((db.prepare('SELECT COUNT(*) AS count FROM observations').get() as {count: number}).count).toBe(count - 1);
      expect(cache.removalGenerationNow()).toBe(1);
      generateContextStub.mockClear();
      const empty = createMockRes();
      handler(request, empty as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));
      if (count === 1) {
        expect((empty.send as any).mock.calls[0][0]).toContain('This project has no memory yet.');
        expect(generateContextStub).not.toHaveBeenCalled();
      } else {
        expect((empty.send as any).mock.calls[0][0]).toContain('CONTEXT_FROM_GENERATOR');
        expect(generateContextStub).toHaveBeenCalledTimes(1);
      }
    } finally {
      cache.stop();
      db.close();
      if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
  }

  it('uses the request-local account plan for the welcome hint trial promotion', async () => {
    const previousPlan = process.env.CLAUDE_MEM_PRO_PLAN;
    const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;
    try {
      for (const plan of ['none', 'trial', 'pro', 'cloud_sync', 'teambrain_seat']) {
        process.env.CLAUDE_MEM_PRO_PLAN = plan;
        const res = createMockRes();
        handler(req, res as unknown as Response);
        await new Promise(resolve => setImmediate(resolve));

        const body = (res.send as any).mock.calls[0][0] as string;
        expect(body).toContain('# claude-mem status');
        expect(body.includes('https://cmem.ai/cloud-sync?from=welcome-hint')).toBe(plan === 'none');
      }
    } finally {
      if (previousPlan === undefined) delete process.env.CLAUDE_MEM_PRO_PLAN;
      else process.env.CLAUDE_MEM_PRO_PLAN = previousPlan;
    }
  });

  it('uses the request-local worker port env override in the welcome hint URL', async () => {
    process.env.CLAUDE_MEM_WORKER_PORT = '43210';

    const routes = new SearchRoutes(mockSearchManager);
    const handler = captureContextInjectHandler(routes);

    const res = createMockRes();
    const req = { query: { projects: '/path/to/empty-project' } } as unknown as Request;

    handler(req, res as unknown as Response);
    await new Promise(resolve => setImmediate(resolve));

    const body = (res.send as any).mock.calls[0][0] as string;
    expect(body).toContain('http://localhost:43210');
  });

  describe('work state', () => {
    const releaseEntries = () => [
      { id: 1, project: '/path/parent', list_name: 'release', fields: { version: '13.25.3', status: 'active' }, created_at_epoch: Date.now() },
      { id: 2, project: '/path/worktree', list_name: 'release', fields: { task: 'publish', status: 'todo' }, created_at_epoch: Date.now() },
    ];
    it('hands what is still open to the renderer, which measures it with the block it places it in', async () => {
      withContextMemory(true);
      // Both request keys are checkout aliases. Match the scope annotation
      // supplied by SessionStore.getWorkStateEntries for those explicit keys.
      workStateEntriesStub.mockImplementation(() => releaseEntries().map(entry => ({
        ...entry, scope_project: '/path/worktree',
      })));
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/parent,/path/worktree' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).toHaveBeenCalledWith(['/path/parent', '/path/worktree']);
      // The renderer puts the section under its header, above the timeline, so
      // the route no longer glues it on top or reserves room for it.
      expect((res.send as any).mock.calls[0][0]).toBe('CONTEXT_FROM_GENERATOR');
      // The section goes in with its time placeholders (cacheable form), so the
      // fitter measures it at least as long as the filled text it becomes.
      const renderedEntries = (workStateEntriesStub.mock.results[0] as { value: any[] }).value;
      const section = buildWorkStateContextSection(renderedEntries, 'placeholders');
      expect(section).toStartWith('Work state, still open:\n- release: version=13.25.3, status=active, updated ');
      expect(section).toContain('\n  - [todo] publish, updated ');
      expect(section).not.toContain('# Work state: your to-do lists');
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ workStateSection: section, reserveChars: 0 }), false, expect.objectContaining({ execution: 'inline' }));
    });

    it('leads the welcome hint with what is still open', async () => {
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/empty-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      const body = (res.send as any).mock.calls[0][0] as string;
      expect(body).toStartWith('Work state, still open:\n- release');
      expect(body).toContain('  - [todo] publish');
      expect(body.indexOf('Work state, still open:')).toBeLessThan(body.indexOf('# claude-mem status'));
    });

    // #4606: a host that tracks work its own way can turn the section off, so
    // the agent is not told to use a to-do tool instead of the host's.
    it('leaves the work state out when CLAUDE_MEM_WORK_STATE_ENABLED=false', async () => {
      process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
      withContextMemory(true);
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/active-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: 0, workStateSection: '' }), false, expect.objectContaining({ execution: 'inline' }));
    });

    it('leaves room for the TeamBrain brief the hook puts ahead of the block once the install is in a team', async () => {
      process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
      withContextMemory(true);
      const render = async () => {
        generateContextStub.mockClear();
        const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
        handler({ query: { projects: '/path/to/active-project' } } as unknown as Request, createMockRes() as unknown as Response);
        await new Promise(resolve => setImmediate(resolve));
      };
      try {
        process.env.CLAUDE_MEM_TEAMBRAIN_URL = 'https://cmem.ai';
        await render();
        expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: TEAM_BRIEF_RESERVE_CHARS }), false, expect.objectContaining({ execution: 'inline' }));
      } finally {
        delete process.env.CLAUDE_MEM_TEAMBRAIN_URL;
      }
    });

    it('leaves the work state out of the welcome hint when CLAUDE_MEM_WORK_STATE_ENABLED=false', async () => {
      process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes(mockSearchManager));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/empty-project' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      const body = (res.send as any).mock.calls[0][0] as string;
      expect(body).toStartWith('# claude-mem status');
      expect(body).not.toContain('work_state_write');
    });

    it('leaves the work state out of the colored terminal preview, which is for the human', async () => {
      withContextMemory(true);
      workStateEntriesStub.mockImplementation(releaseEntries);
      const handler = captureContextInjectHandler(new SearchRoutes({ getSessionStore: () => mockSessionStore } as any));
      const res = createMockRes();

      handler({ query: { projects: '/path/to/active-project', colors: 'true' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(workStateEntriesStub).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith('CONTEXT_FROM_GENERATOR');
      expect(generateContextStub).toHaveBeenCalledWith(expect.objectContaining({ reserveChars: 0 }), true, expect.objectContaining({ execution: 'inline' }));
    });
  });

  // A host that cannot run the project resolver itself (the in-process OMP
  // hook, #3556) sends its cwd; the route reads the keys the CLI context hook
  // would send for that checkout.
  describe('from a host cwd (#3556)', () => {
    let checkout: string;

    const searchManagerWithObservations = () => ({
      getSessionStore: () => ({
        db: {
          transaction: (run: () => unknown) => run,
          prepare: () => ({ all: () => [], get: () => ({ present: 1 }), finalize: () => {} }),
        },
        getWorkStateEntries: workStateEntriesStub,
      }),
    });

    beforeEach(() => {
      checkout = mkdtempSync(join(tmpdir(), 'omp-inject-checkout-'));
    });

    afterEach(() => {
      delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      rmSync(checkout, { recursive: true, force: true });
    });

    it('reads the project keys of that checkout', async () => {
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(res.status).not.toHaveBeenCalledWith(400);
      expect(generateContextStub).toHaveBeenCalledTimes(1);
      const [injectRequest] = (generateContextStub as any).mock.calls[0];
      expect(injectRequest.projects).toEqual(getProjectContext(checkout).allProjects);
    });

    it('injects nothing for a checkout the user excluded', async () => {
      process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = basename(checkout);
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(res.send).toHaveBeenCalledWith('');
      expect(generateContextStub).not.toHaveBeenCalled();
    });

    it('injects nothing for an excluded checkout even when the host names another project', async () => {
      process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = basename(checkout);
      const handler = captureContextInjectHandler(new SearchRoutes(searchManagerWithObservations() as any));
      const res = createMockRes();

      handler({ query: { cwd: checkout, projects: 'project-override' } } as unknown as Request, res as unknown as Response);
      await new Promise(resolve => setImmediate(resolve));

      expect(res.send).toHaveBeenCalledWith('');
      expect(generateContextStub).not.toHaveBeenCalled();
    });
  });
});
