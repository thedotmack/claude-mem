import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as realInfrastructure from '../../src/services/infrastructure/index.js';
import * as realSupervisor from '../../src/supervisor/index.js';
import * as processTree from '../../src/shared/kill-process-tree.js';
import * as oauthToken from '../../src/shared/oauth-token.js';
import {
  CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE,
  CLAUDE_KEYCHAIN_LOOKUP_FAILED_CODE,
  CLAUDE_LOGIN_UNREADABLE_CODE,
  recordObserverFailure,
  recordObserverSuccess,
} from '../../src/shared/observer-health.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';

const realInfrastructureSnapshot = { ...realInfrastructure };
const realSupervisorSnapshot = { ...realSupervisor };
const realProcessManagerSnapshot = { ...realProcessManager };
const realHealthMonitorSnapshot = { ...realHealthMonitor };

// On version mismatch the hook must NOT delegate the recycle to the running
// worker (the old design POSTed /api/admin/restart and the dying worker
// spawned its own successor — but that handoff runs the STALE install's
// resolver, so a ≤13.11.0 worker respawns its own version forever, #3378).
// The hook SIGKILLs the stale worker itself and lazy-spawns the resolved
// script.

const PLUGIN_VERSION = '13.4.0';
const STALE_VERSION = '13.3.0';
const STALE_PID = 4242;

// Record every HTTP call so we can assert no /api/admin/restart is issued.
const fetchLog: Array<{ url: string; method: string }> = [];

// Controls what checkVersionMatch reports for a given test.
let versionMatchResult: { matches: boolean; pluginVersion: string; workerVersion: string | null } = {
  matches: true,
  pluginVersion: PLUGIN_VERSION,
  workerVersion: PLUGIN_VERSION,
};

// What the supervisor's PID-file reader reports (null = unidentifiable).
let ownedPidInfo: { pid: number; port: number; startedAt: string } | null = null;

// Simulated process states driving the fetch mock: the stale worker serves
// the port until it is killed; the successor serves it after spawn.
let staleWorkerAlive = true;
let successorUp = false;
let successorVersion: string | null = null;
let incumbentReadiness: 'ready' | 'failed' = 'ready';

// Records every spawn attempt (lazy-spawn seam: spawnDetachedWorkerDaemon).
const spawnCalls: Array<{ command: string; args: string[] }> = [];

// Every checkVersionMatch call, so the hook budget plumbing can be asserted:
// the version probe must inherit the caller's remaining budget (#3434).
const versionMatchCalls: Array<{ timeoutMs?: number }> = [];

// Shared by the barrel mock and the HealthMonitor mock below, so the call is
// recorded whichever module binding worker-utils ends up using.
const recordingCheckVersionMatch = (_port: number, _expectedVersion: string | null, timeoutMs?: number) => {
  versionMatchCalls.push({ timeoutMs });
  return Promise.resolve(versionMatchResult);
};

mock.module('../../src/services/infrastructure/index.js', () => ({
  checkVersionMatch: recordingCheckVersionMatch,
  isPortInUse: () => Promise.resolve(false),
}));

mock.module('../../src/supervisor/index.js', () => ({
  validateWorkerPidFile: () => 'alive',
  readOwnedWorkerPidInfo: () => ownedPidInfo,
}));

mock.module('../../src/services/infrastructure/ProcessManager.js', () => ({
  ...realProcessManagerSnapshot,
  spawnDetachedWorkerDaemon: (runtimePath: string, scriptPath: string) => {
    spawnCalls.push({ command: runtimePath, args: [scriptPath, '--daemon'] });
    successorUp = true;
    return 0;
  },
}));

// Port release is decided by a bind probe (classifyPortOccupancy), not by a
// refused HTTP connect — a connect probe cannot tell "free" from "orphaned
// listener still holding the port", which is what wedged Windows on
// 2026-07-26 (#3416). Stubbed so these tests never bind the real worker port;
// the killed stale worker's port reports free.
// The infrastructure barrel re-exports HealthMonitor's bindings, so the
// barrel's stubs are repeated here or this mock would put the real ones back.
mock.module('../../src/services/infrastructure/HealthMonitor.js', () => ({
  ...realHealthMonitorSnapshot,
  checkVersionMatch: recordingCheckVersionMatch,
  isPortInUse: () => Promise.resolve(false),
  classifyPortOccupancy: () => Promise.resolve('free'),
}));

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-version-recycle=${Date.now()}-${Math.random()}`);
}

function okResponse(body: Record<string, unknown>): Promise<Response> {
  return Promise.resolve({
    ok: true,
    status: 200,
    text: () => Promise.resolve(JSON.stringify(body)),
    json: () => Promise.resolve(body),
  } as unknown as Response);
}

function installFetchMock(): void {
  fetchLog.length = 0;
  global.fetch = mock((url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchLog.push({ url: u, method });

    const portServed = staleWorkerAlive || successorUp;
    if (!portServed) {
      return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1'));
    }
    if (u.includes('/api/health')) {
      return okResponse({
        version: staleWorkerAlive ? versionMatchResult.workerVersion : (successorVersion ?? versionMatchResult.pluginVersion),
      });
    }
    if (u.endsWith('/api/ready') && staleWorkerAlive && incumbentReadiness === 'failed') {
      return Promise.resolve(new Response('event: phase\ndata: {"phase":"failed"}\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      }));
    }
    return okResponse({});
  }) as unknown as typeof fetch;
}

describe('ensureWorkerRunning — stale-worker recycle on version mismatch', () => {
  const originalFetch = global.fetch;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  const originalScriptPath = process.env.CLAUDE_MEM_WORKER_SCRIPT_PATH;
  let scriptPath: string;
  let tempDataDir: string;
  let killSpy: ReturnType<typeof spyOn>;
  let killTreeSpy: ReturnType<typeof spyOn>;
  let killCalls: Array<{ pid: number; signal: string | number | undefined }>;
  let killError: NodeJS.ErrnoException | null;

  beforeEach(() => {
    // The lazy-spawn goes through the spawn gate (worker-spawn-gate.ts),
    // which writes <DATA_DIR>/spawn.lock — point DATA_DIR at a temp dir so
    // the test never touches the real ~/.claude-mem lock.
    tempDataDir = mkdtempSync(join(tmpdir(), 'claude-mem-version-recycle-'));
    process.env.CLAUDE_MEM_DATA_DIR = tempDataDir;
    scriptPath = join(tempDataDir, 'worker-service.cjs');
    writeFileSync(scriptPath, '// stale worker bundle\n');
    process.env.CLAUDE_MEM_WORKER_SCRIPT_PATH = scriptPath;
    installFetchMock();
    spawnCalls.length = 0;
    versionMatchCalls.length = 0;
    staleWorkerAlive = true;
    successorUp = false;
    successorVersion = null;
    incumbentReadiness = 'ready';
    ownedPidInfo = null;
    killCalls = [];
    killError = null;
    killSpy = spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      killCalls.push({ pid, signal });
      staleWorkerAlive = false;
      successorUp = false;
      if (killError !== null) throw killError;
      return true;
    }) as typeof process.kill);
    // STALE_PID is a fixture, not a process this test owns. The real tree kill
    // runs `taskkill /T /F` on Windows, which the process.kill spy cannot see.
    killTreeSpy = spyOn(processTree, 'killProcessTree').mockImplementation(async (pid, options) => {
      try {
        process.kill(pid, options?.signalMode === 'immediate' ? 'SIGKILL' : 'SIGTERM');
      } catch {
        // Like the real one, treat an already exited process as killed.
      }
    });
  });

  afterEach(() => {
    killTreeSpy.mockRestore();
    killSpy.mockRestore();
    global.fetch = originalFetch;
    if (originalDataDir === undefined) {
      delete process.env.CLAUDE_MEM_DATA_DIR;
    } else {
      process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    }
    if (originalScriptPath === undefined) delete process.env.CLAUDE_MEM_WORKER_SCRIPT_PATH;
    else process.env.CLAUDE_MEM_WORKER_SCRIPT_PATH = originalScriptPath;
    rmSync(tempDataDir, { recursive: true, force: true });
    mock.restore();
  });

  afterAll(() => {
    mock.module('../../src/services/infrastructure/index.js', () => realInfrastructureSnapshot);
    mock.module('../../src/supervisor/index.js', () => realSupervisorSnapshot);
    mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManagerSnapshot);
    mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
  });

  it('SIGKILLs the stale worker and lazy-spawns the resolved script — never POSTs /api/admin/restart', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    expect(spawnCalls.length).toBe(1);
    expect(spawnCalls[0].args).toContain('--daemon');
    const restartCalls = fetchLog.filter(c => c.url.includes('/api/admin/restart'));
    expect(restartCalls.length).toBe(0);
  });

  it.each([
    ['17.2.1', '17.2.2'],
    ['17.2.9', '17.2.10'],
  ])('keeps a ready worker at %s → %s instead of downgrading it', async (pluginVersion, workerVersion) => {
    versionMatchResult = { matches: false, pluginVersion, workerVersion };
    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

    expect(await workerUtils.ensureWorkerRunning()).toBe(true);
    expect(killCalls).toEqual([]);
    expect(spawnCalls).toEqual([]);
  });

  it('does not launch an older bundle if the newer worker reports failed readiness', async () => {
    versionMatchResult = { matches: false, pluginVersion: '17.2.1', workerVersion: '17.2.2' };
    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    incumbentReadiness = 'failed';

    expect(await workerUtils.ensureWorkerRunning()).toBe(false);
    expect(killCalls).toEqual([]);
    expect(spawnCalls).toEqual([]);
  });

  it('keeps existing recycle behavior for a prerelease mismatch', async () => {
    versionMatchResult = { matches: false, pluginVersion: '17.2.2', workerVersion: '17.2.2-beta.10' };
    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };

    expect(await workerUtils.ensureWorkerRunning()).toBe(true);
    expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
    expect(spawnCalls.length).toBe(1);
  });

  it('does not recycle the same stale bundle again in a later hook, but retries after the bundle changes', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    successorVersion = STALE_VERSION;
    const firstHook = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: firstHook.getWorkerPort(), startedAt: new Date().toISOString() };

    expect(await firstHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);

    // A new hook has no module-local memory of the unsuccessful restart.
    const nextHook = await importWorkerUtilsFresh();
    expect(await nextHook.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(1);
    expect(killCalls.length).toBe(1);

    // Rebuilding the install must let the next hook replace the stale worker.
    writeFileSync(scriptPath, '// rebuilt worker bundle with corrected version\n');
    successorVersion = PLUGIN_VERSION;
    const afterRebuild = await importWorkerUtilsFresh();
    expect(await afterRebuild.ensureWorkerRunning()).toBe(true);
    expect(spawnCalls.length).toBe(2);
  });

  it('does NOT kill or spawn when versions match', async () => {
    versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(killCalls.length).toBe(0);
    expect(spawnCalls.length).toBe(0);
    const restartCalls = fetchLog.filter(c => c.url.includes('/api/admin/restart'));
    expect(restartCalls.length).toBe(0);
  });

  it('returns false without killing anything when the PID file does not identify the stale worker', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    ownedPidInfo = null;

    const workerUtils = await importWorkerUtilsFresh();
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(false);
    expect(killCalls.length).toBe(0);
    expect(spawnCalls.length).toBe(0);
  });

  it('proceeds to lazy-spawn when the stale worker already exited (ESRCH on kill)', async () => {
    versionMatchResult = { matches: false, pluginVersion: PLUGIN_VERSION, workerVersion: STALE_VERSION };
    const esrch: NodeJS.ErrnoException = new Error('kill ESRCH');
    esrch.code = 'ESRCH';
    killError = esrch;

    const workerUtils = await importWorkerUtilsFresh();
    ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: new Date().toISOString() };
    const result = await workerUtils.ensureWorkerRunning();

    expect(result).toBe(true);
    expect(spawnCalls.length).toBe(1);
  });

  it('sends session init once when a redundant post-ready health read would exhaust the hook budget', async () => {
    versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };
    const workerUtils = await importWorkerUtilsFresh();
    const serve = global.fetch;
    let healthReads = 0;
    global.fetch = mock((url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/health') && ++healthReads > 1) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('late diagnostic')));
        });
      }
      return serve(url, init);
    }) as unknown as typeof fetch;
    const result = await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: 400 });
    expect(workerUtils.isWorkerFallback(result)).toBe(false);
    expect(fetchLog.filter(r => r.url.endsWith('/api/sessions/init') && r.method === 'POST')).toHaveLength(1);
    expect(versionMatchCalls).toHaveLength(1);
    expect(spawnCalls).toHaveLength(0);
  });

  it('spends the caller budget on the version probe, not the standalone health timeout (#3434)', async () => {
    versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };
    const sessionInitBudgetMs = 400;
    const workerUtils = await importWorkerUtilsFresh();

    await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: sessionInitBudgetMs });

    expect(versionMatchCalls.length).toBe(1);
    expect(versionMatchCalls[0].timeoutMs).toBeLessThanOrEqual(sessionInitBudgetMs);
  });

  it('returns the fallback within the budget when every worker request stalls (#3434)', async () => {
    // A bound-but-wedged worker: connections open, nothing ever answers. Each
    // request only ends when its AbortSignal fires.
    global.fetch = mock((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')));
    })) as unknown as typeof fetch;
    const workerUtils = await importWorkerUtilsFresh();

    const startedAt = Date.now();
    const result = await workerUtils.executeWithWorkerFallback('/api/sessions/init', 'POST', {}, { timeoutMs: 400 });
    const elapsedMs = Date.now() - startedAt;

    expect(workerUtils.isWorkerFallback(result)).toBe(true);
    // Unbudgeted, this path spends one full health timeout and then the
    // ~15 s cold-boot port wait before giving up.
    expect(elapsedMs).toBeLessThan(2_000);
  });

  describe('a worker that lost its connection to macOS (#5250)', () => {
    const originalPlatform = process.platform;
    const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const signedOut = (code: string) => recordObserverFailure('claude', { message: 'signed out', kind: 'auth_invalid', code });
    let connectionSpy: ReturnType<typeof spyOn>;

    async function runHook(workerStartedAt: string): Promise<boolean> {
      const workerUtils = await importWorkerUtilsFresh();
      ownedPidInfo = { pid: STALE_PID, port: workerUtils.getWorkerPort(), startedAt: workerStartedAt };
      return workerUtils.ensureWorkerRunning();
    }

    beforeEach(() => {
      recordObserverSuccess();
      versionMatchResult = { matches: true, pluginVersion: PLUGIN_VERSION, workerVersion: PLUGIN_VERSION };
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      connectionSpy = spyOn(oauthToken, 'hasLostMacOsConnection').mockResolvedValue(false);
    });

    afterEach(() => {
      connectionSpy.mockRestore();
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    });

    it('is replaced by the hook, not asked to restart itself', async () => {
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(minutesFromNow(-60))).toBe(true);
      expect(killCalls).toEqual([{ pid: STALE_PID, signal: 'SIGKILL' }]);
      expect(spawnCalls).toHaveLength(1);
      expect(fetchLog.filter(call => call.method !== 'GET')).toEqual([]);
    });

    it.each([
      ['started after the failure', 1],
      ['has an earlier start time because the clock went back', -10],
    ])('is replaced once per outage when the new worker fails too and %s', async (_when, startedIn) => {
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);
      await runHook(minutesFromNow(-60));
      recordObserverFailure('claude', { message: 'usage limit reached', kind: 'quota_exhausted' });
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(minutesFromNow(startedIn))).toBe(true);
      expect(killCalls).toHaveLength(1);
      expect(spawnCalls).toHaveLength(1);
    });

    it('is replaced when it started during the outage but no hook replaced it yet', async () => {
      recordObserverFailure('claude', { message: 'usage limit reached', kind: 'quota_exhausted' });
      await Bun.sleep(5);
      const startedAt = new Date().toISOString();
      await Bun.sleep(5);
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(startedAt)).toBe(true);
      expect(spawnCalls).toHaveLength(1);
    });

    it('is replaced again when a later outage follows a save', async () => {
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);
      await runHook(minutesFromNow(-60));
      recordObserverSuccess();
      expect(await runHook(minutesFromNow(-30))).toBe(true);
      expect(spawnCalls).toHaveLength(1);

      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);
      await runHook(minutesFromNow(-30));
      expect(spawnCalls).toHaveLength(2);
    });

    it.each([CLAUDE_LOGIN_UNREADABLE_CODE, CLAUDE_KEYCHAIN_LOOKUP_FAILED_CODE])('is left alone when the failure is %s', async (code) => {
      signedOut(code);

      expect(await runHook(minutesFromNow(-60))).toBe(true);
      expect(killCalls).toEqual([]);
      expect(spawnCalls).toEqual([]);
    });

    it.each([
      ['has no connection to give the new worker', true],
      ['cannot tell whether it has one', null],
    ])('is left alone by a process that %s', async (_why, lost) => {
      connectionSpy.mockResolvedValue(lost);
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(minutesFromNow(-60))).toBe(true);
      expect(killCalls).toEqual([]);
      expect(spawnCalls).toEqual([]);
    });

    it('is left alone when another hook replaced it during the check', async () => {
      connectionSpy.mockImplementation(async () => {
        ownedPidInfo = { ...ownedPidInfo!, startedAt: minutesFromNow(1) };
        return false;
      });
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(minutesFromNow(-60))).toBe(true);
      expect(killCalls).toEqual([]);
    });

    it('is not looked for on another platform', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      signedOut(CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE);

      expect(await runHook(minutesFromNow(-60))).toBe(true);
      expect(connectionSpy).not.toHaveBeenCalled();
      expect(killCalls).toEqual([]);
    });
  });
});
