import { describe, it, expect, mock, afterAll, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HOOK_TIMEOUTS } from '../../src/shared/hook-constants.js';
import * as realProcessManager from '../../src/services/infrastructure/ProcessManager.js';
import * as realHealthMonitor from '../../src/services/infrastructure/HealthMonitor.js';
import * as realWorkerSpawnGate from '../../src/shared/worker-spawn-gate.js';
import * as realPortReclaim from '../../src/shared/port-reclaim.js';
import * as realCliTelemetry from '../../src/services/telemetry/cli-telemetry.js';

/**
 * The whole suite runs in one bun process and `mock.module` mutates the shared
 * module registry, so the stubs below leak into every test file that loads
 * after this one (tests/infrastructure/{health-monitor,process-manager}.test.ts
 * import the same modules via src/services/infrastructure/index.js and would
 * silently exercise these fakes). Snapshot the real namespaces before the mocks
 * are installed and put them back in afterAll — same pattern as
 * tests/shared/worker-utils-version-recycle.test.ts.
 */
const realProcessManagerSnapshot = { ...realProcessManager };
const realHealthMonitorSnapshot = { ...realHealthMonitor };
const realWorkerSpawnGateSnapshot = { ...realWorkerSpawnGate };
const realPortReclaimSnapshot = { ...realPortReclaim };

const processManager = {
  cleanStalePidFile: mock(() => 'dead' as 'alive' | 'dead'),
  getPlatformTimeout: mock((timeout: number) => timeout),
  spawnDaemon: mock((): number | undefined => 2147483647),
  getLastWorkerDaemonLaunchError: mock((): string | undefined => undefined),
  touchPidFile: mock(() => {}),
  readPidFile: mock((): { pid: number; port: number; startedAt: string } | null => null),
  removePidFileIfOwner: mock((_expectedOwnerPid: number | null) => {}),
  probeWorkerBootFailure: mock((): string | undefined => undefined),
};

const healthMonitor = {
  isPortInUse: mock(async () => false),
  probePortBind: mock(async (): Promise<{ occupancy: string; bindErrorCode?: string }> => ({ occupancy: 'free' })),
  waitForHealth: mock(async () => false),
  waitForReadiness: mock(async () => false),
};

const spawnGate = {
  acquireSpawnLock: mock(() => true),
  releaseSpawnLock: mock(() => {}),
};

// port-reclaim must be stubbed like the rest of the module graph: its
// production implementation shells out to netstat/Get-CimInstance/taskkill,
// which would run for real inside the "port in use" branch of every test
// below. The ghost-recovery behavior itself has dedicated unit coverage in
// tests/shared/port-reclaim.test.ts and a Windows integration gate.
const portReclaim = {
  reclaimUnresponsiveWorkerPort: mock(async () => ({
    reclaimed: false,
    reason: 'no-owned-worker',
    killedPids: [] as number[],
  })),
};

mock.module('../../src/services/infrastructure/ProcessManager.js', () => processManager);
mock.module('../../src/services/infrastructure/HealthMonitor.js', () => healthMonitor);
mock.module('../../src/shared/worker-spawn-gate.js', () => spawnGate);
mock.module('../../src/shared/port-reclaim.js', () => portReclaim);

// The boot-failure path (#3557) emits worker_start_failed; capture it instead
// of sending it, and keep its durable markers in a throwaway data dir.
const realCliTelemetrySnapshot = { ...realCliTelemetry };
const cliTelemetry = {
  captureCliEvent: mock(async (_event: string, _props?: Record<string, unknown>) => {}),
};
mock.module('../../src/services/telemetry/cli-telemetry.js', () => cliTelemetry);
const TEST_DATA_DIR = mkdtempSync(join(tmpdir(), 'cmem-spawner-'));
const ORIGINAL_DATA_DIR = process.env.CLAUDE_MEM_DATA_DIR;

afterAll(() => {
  mock.module('../../src/services/infrastructure/ProcessManager.js', () => realProcessManagerSnapshot);
  mock.module('../../src/services/infrastructure/HealthMonitor.js', () => realHealthMonitorSnapshot);
  mock.module('../../src/shared/worker-spawn-gate.js', () => realWorkerSpawnGateSnapshot);
  mock.module('../../src/shared/port-reclaim.js', () => realPortReclaimSnapshot);
  mock.module('../../src/services/telemetry/cli-telemetry.js', () => realCliTelemetrySnapshot);
  if (ORIGINAL_DATA_DIR === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = ORIGINAL_DATA_DIR;
  rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

const { ensureWorkerStarted, getLastWorkerBootFailure } = await import('../../src/services/worker-spawner.js');

type TimedProbe = (port: number, timeout: number) => Promise<boolean>;

function resetMocks(): void {
  processManager.cleanStalePidFile.mockReset();
  processManager.cleanStalePidFile.mockReturnValue('dead');
  processManager.getPlatformTimeout.mockClear();
  processManager.spawnDaemon.mockReset();
  processManager.spawnDaemon.mockReturnValue(2147483647);
  processManager.getLastWorkerDaemonLaunchError.mockReset();
  processManager.getLastWorkerDaemonLaunchError.mockReturnValue(undefined);
  processManager.touchPidFile.mockClear();
  processManager.readPidFile.mockReset();
  processManager.readPidFile.mockReturnValue(null);
  processManager.removePidFileIfOwner.mockClear();
  processManager.probeWorkerBootFailure.mockReset();
  processManager.probeWorkerBootFailure.mockReturnValue(undefined);
  healthMonitor.isPortInUse.mockReset();
  healthMonitor.isPortInUse.mockResolvedValue(false);
  healthMonitor.probePortBind.mockReset();
  healthMonitor.probePortBind.mockResolvedValue({ occupancy: 'free' });
  healthMonitor.waitForHealth.mockReset();
  healthMonitor.waitForHealth.mockResolvedValue(false);
  healthMonitor.waitForReadiness.mockReset();
  healthMonitor.waitForReadiness.mockResolvedValue(false);
  spawnGate.acquireSpawnLock.mockReset();
  spawnGate.acquireSpawnLock.mockReturnValue(true);
  spawnGate.releaseSpawnLock.mockReset();
  cliTelemetry.captureCliEvent.mockClear();
  // The spawner reads CLAUDE_MEM_DATA_DIR at call time, so point it at the
  // throwaway tree for every test (another suite file may have changed it).
  process.env.CLAUDE_MEM_DATA_DIR = TEST_DATA_DIR;
  // The previous synthetic launch failure may have armed Windows' two-minute
  // cooldown. Keep this test's marker separate from the next test's assertion.
  rmSync(join(TEST_DATA_DIR, '.worker-start-attempted'), { force: true });
  rmSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), { force: true });
}

describe('ensureWorkerStarted startup readiness', () => {
  it('never reclaims or launches from a discard-proxy context', async () => {
    resetMocks();
    const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'];
    const saved = keys.map(key => process.env[key]);
    try {
      for (const key of keys) process.env[key] = 'http://127.0.0.1:9';
      healthMonitor.waitForHealth.mockResolvedValue(false);
      healthMonitor.isPortInUse.mockResolvedValue(true);
      expect(await ensureWorkerStarted(39008, import.meta.filename)).toBe('dead');
      expect(getLastWorkerBootFailure()).toContain('discard proxies');
      expect(portReclaim.reclaimUnresponsiveWorkerPort).not.toHaveBeenCalled();
      expect(processManager.spawnDaemon).not.toHaveBeenCalled();
      expect(processManager.removePidFileIfOwner).not.toHaveBeenCalled();
      expect(existsSync(join(TEST_DATA_DIR, '.worker-start-attempted'))).toBe(false);
    } finally {
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  });

  it('waits for the full readiness budget for a live PID', async () => {
    resetMocks();
    const port = 39001;
    const becomesReadyOnlyAtReadinessBudget: TimedProbe = async (_port, timeout) =>
      timeout >= HOOK_TIMEOUTS.READINESS_WAIT;

    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.waitForHealth.mockImplementation(becomesReadyOnlyAtReadinessBudget);
    healthMonitor.waitForReadiness.mockImplementation(becomesReadyOnlyAtReadinessBudget);

    const result = await ensureWorkerStarted(port, import.meta.filename);

    expect(result).toBe('ready');
    expect(healthMonitor.waitForHealth).not.toHaveBeenCalled();
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(port, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('waits for the full readiness budget after spawn', async () => {
    resetMocks();
    const port = 39002;
    const becomesReadyOnlyAtReadinessBudget: TimedProbe = async (_port, timeout) =>
      timeout >= HOOK_TIMEOUTS.READINESS_WAIT;

    healthMonitor.waitForHealth.mockImplementation(becomesReadyOnlyAtReadinessBudget);
    healthMonitor.waitForReadiness.mockImplementation(becomesReadyOnlyAtReadinessBudget);

    const result = await ensureWorkerStarted(port, import.meta.filename);

    expect(result).toBe('ready');
    expect(healthMonitor.waitForHealth).toHaveBeenCalledWith(port, 1000);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(port, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledTimes(1);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(processManager.touchPidFile).toHaveBeenCalledTimes(1);
  });

  it('returns dead when a live PID disappears before readiness comes up', async () => {
    resetMocks();
    let cleanChecks = 0;
    processManager.cleanStalePidFile.mockImplementation(() => {
      cleanChecks += 1;
      return cleanChecks === 1 ? 'alive' : 'dead';
    });

    const result = await ensureWorkerStarted(39003, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39003, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('returns dead when the spawned worker never becomes ready and no live worker remains', async () => {
    resetMocks();

    const result = await ensureWorkerStarted(39004, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForHealth).toHaveBeenCalledWith(39004, 1000);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39004, HOOK_TIMEOUTS.READINESS_WAIT);
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
    // A worker we spawned that died after boot leaves a runner-errors.log entry
    // and a boot-failure event (#3557); no reproduced crash → the neutral
    // category. No CAPTURE_BROKEN marker: nothing ever read it (#6631).
    expect(readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8')).toContain('[worker-spawner]');
    expect(existsSync(join(TEST_DATA_DIR, 'CAPTURE_BROKEN'))).toBe(false);
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'unreachable_after_boot' }),
    );
  });

  it('records a reproduced boot crash in runner-errors.log and reports it as boot_crash', async () => {
    resetMocks();
    processManager.probeWorkerBootFailure.mockReturnValue('Error: Cannot find module "zod"');

    const result = await ensureWorkerStarted(39014, import.meta.filename);

    expect(result).toBe('dead');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('Cannot find module "zod"');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'boot_crash' }),
    );
  });

  it('reports a port the system will not bind as a boot failure with its errno, without spawning', async () => {
    // #3219 read EACCES / EADDRNOTAVAIL as "in use": this path waited for
    // health, tried a reclaim, and returned dead with no marker and no event.
    resetMocks();
    healthMonitor.probePortBind.mockResolvedValue({ occupancy: 'unbindable', bindErrorCode: 'EACCES' });

    const result = await ensureWorkerStarted(39016, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(getLastWorkerBootFailure()).toContain('EACCES');
    expect(getLastWorkerBootFailure()).toContain('CLAUDE_MEM_WORKER_PORT');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('cannot be bound');
    expect(marker).toContain('EACCES');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'port_unbindable' }),
    );
  });

  it('still returns dead when the boot-failure telemetry rejects', async () => {
    resetMocks();
    cliTelemetry.captureCliEvent.mockImplementationOnce(async () => {
      throw new Error('telemetry offline');
    });

    expect(await ensureWorkerStarted(39015, import.meta.filename)).toBe('dead');
  });

  it('returns dead when the spawn-lock loser never sees a live worker', async () => {
    resetMocks();
    spawnGate.acquireSpawnLock.mockReturnValue(false);

    const result = await ensureWorkerStarted(39005, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
    // The spawn-lock holder owns the failure record; the loser must not
    // double-write it.
    expect(cliTelemetry.captureCliEvent).not.toHaveBeenCalled();
    expect(existsSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'))).toBe(false);
  });

  it('keeps unknown occupied ports on the short health path', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);

    const result = await ensureWorkerStarted(39006, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForHealth).toHaveBeenNthCalledWith(1, 39006, 1000);
    expect(healthMonitor.waitForHealth).toHaveBeenNthCalledWith(2, 39006, HOOK_TIMEOUTS.PORT_IN_USE_WAIT);
    expect(healthMonitor.waitForReadiness).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('starts a worker after reclaiming a ghost listener from a dead worker', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({
      reclaimed: true,
      killedPids: [3001, 3002],
    });

    const result = await ensureWorkerStarted(39008, import.meta.filename);

    // The ghost is gone, so the launcher must NOT give up: it proceeds to the
    // spawn path like a free port would.
    expect(result).toBe('ready');
    expect(portReclaim.reclaimUnresponsiveWorkerPort).toHaveBeenCalledWith(39008);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(healthMonitor.waitForReadiness).toHaveBeenCalledWith(39008, HOOK_TIMEOUTS.READINESS_WAIT);
  });

  it('stays dead when the ghost port cannot be reclaimed', async () => {
    resetMocks();
    healthMonitor.isPortInUse.mockResolvedValue(true);
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({
      reclaimed: false,
      reason: 'no-owned-worker',
      killedPids: [],
    });

    const result = await ensureWorkerStarted(39009, import.meta.filename);

    expect(result).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('keeps a live PID whose worker answers health but is not ready yet (#3224)', async () => {
    resetMocks();
    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.waitForHealth.mockResolvedValue(true);

    const result = await ensureWorkerStarted(39010, import.meta.filename);

    expect(result).toBe('warming');
    expect(processManager.removePidFileIfOwner).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
  });

  it('clears a live PID that never answers health and spawns when nothing holds the port (#3224)', async () => {
    resetMocks();
    // A reused PID: the process is alive, but no worker answers and the port is free.
    processManager.cleanStalePidFile.mockReturnValue('alive');
    processManager.readPidFile.mockReturnValue({ pid: 4242, port: 39011, startedAt: '2026-09-30T00:00:00.000Z' });
    healthMonitor.waitForReadiness
      .mockResolvedValueOnce(false) // waiting on the live PID
      .mockResolvedValueOnce(true); // the freshly spawned worker

    const result = await ensureWorkerStarted(39011, import.meta.filename);

    // Before #3224 this returned 'warming' forever and never spawned.
    expect(result).toBe('ready');
    // Owner-checked: only the pid judged silent is cleared, so a PID file a
    // restart successor wrote after the port check survives.
    expect(processManager.removePidFileIfOwner).toHaveBeenCalledTimes(1);
    expect(processManager.removePidFileIfOwner).toHaveBeenCalledWith(4242);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps the PID file as reclaim evidence when a live-but-silent worker holds the port (#3224)', async () => {
    resetMocks();
    // A wedged worker of ours: alive, holding the port, never answering health.
    processManager.cleanStalePidFile.mockReturnValue('alive');
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({
      reclaimed: true,
      killedPids: [4242],
    });

    const result = await ensureWorkerStarted(39012, import.meta.filename);

    expect(result).toBe('ready');
    expect(portReclaim.reclaimUnresponsiveWorkerPort).toHaveBeenCalledWith(39012);
    // The reclaim proves ownership through the PID file, so it must still be
    // there when the reclaim runs.
    expect(processManager.removePidFileIfOwner).not.toHaveBeenCalled();
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('keeps spawn failures dead', async () => {
    resetMocks();
    processManager.spawnDaemon.mockReturnValue(undefined);

    const result = await ensureWorkerStarted(39007, import.meta.filename);

    expect(result).toBe('dead');
    expect(healthMonitor.waitForReadiness).not.toHaveBeenCalled();
    expect(processManager.touchPidFile).not.toHaveBeenCalled();
  });

  it('reports why the daemon launch failed and sends it as launch_failed', async () => {
    resetMocks();
    processManager.spawnDaemon.mockReturnValue(undefined);
    processManager.getLastWorkerDaemonLaunchError.mockReturnValue('C:\\bun\\bun.exe could not launch the worker: spawn ENOENT');

    expect(await ensureWorkerStarted(39008, import.meta.filename)).toBe('dead');
    expect(getLastWorkerBootFailure()).toBe('C:\\bun\\bun.exe could not launch the worker: spawn ENOENT');
    const marker = readFileSync(join(TEST_DATA_DIR, 'logs', 'runner-errors.log'), 'utf-8');
    expect(marker).toContain('could not be launched');
    expect(marker).toContain('spawn ENOENT');
    expect(cliTelemetry.captureCliEvent).toHaveBeenCalledWith(
      'worker_start_failed',
      expect.objectContaining({ outcome: 'dead', error_category: 'launch_failed' }),
    );
  });
});

describe('ensureWorkerStarted validation guards', () => {

  it('returns "dead" when workerScriptPath is empty string', async () => {
    const result = await ensureWorkerStarted(39001, '');
    expect(result).toBe('dead');
  });

  it('returns "dead" when workerScriptPath does not exist on disk', async () => {
    const bogusPath = '/tmp/__claude-mem-test-nonexistent-worker-script.cjs';
    const result = await ensureWorkerStarted(39002, bogusPath);
    expect(result).toBe('dead');
  });
});

/**
 * plan-15 step 7 (#2996): the Windows spawn cooldown is keyed to evidence, not
 * time. Only a worker this launcher started that provably crashed on boot (or
 * a launch that failed outright) cools later launchers down; a port-bound
 * failure, a lost spawn lock or an unexplained exit leaves the next launcher
 * free to retry at once. The marker is Windows-only, so the platform is faked.
 */
describe('Windows spawn cooldown keyed to a proven boot crash (plan-15 step 7)', () => {
  const originalPlatform = process.platform;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let dataDir: string;
  const marker = () => join(dataDir, '.worker-start-attempted');

  beforeEach(() => {
    resetMocks();
    portReclaim.reclaimUnresponsiveWorkerPort.mockReset();
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({ reclaimed: false, reason: 'no-owned-worker', killedPids: [] });
    dataDir = mkdtempSync(join(tmpdir(), 'cmem-spawn-cooldown-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('cools down after the spawned worker provably crashed, and reports the recorded crash', async () => {
    processManager.probeWorkerBootFailure.mockReturnValue('SyntaxError: bad bundle');

    expect(await ensureWorkerStarted(39101, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(true);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);

    // The next launcher inside the window stands down, and still says why.
    expect(await ensureWorkerStarted(39101, import.meta.filename)).toBe('dead');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(getLastWorkerBootFailure()).toBe('SyntaxError: bad bundle');
  });

  it('cools down after the daemon launch itself failed', async () => {
    processManager.spawnDaemon.mockReturnValue(undefined);

    expect(await ensureWorkerStarted(39102, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(true);
  });

  it('retries at once when the worker exited without a reproducible crash', async () => {
    processManager.probeWorkerBootFailure.mockReturnValue(undefined);

    expect(await ensureWorkerStarted(39103, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);

    await ensureWorkerStarted(39103, import.meta.filename);
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(2);
  });

  it('does not cool down after a port-bound failure: once the port is free it spawns at once', async () => {
    healthMonitor.isPortInUse.mockResolvedValue(true);
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({ reclaimed: false, reason: 'no-owned-worker', killedPids: [] });

    expect(await ensureWorkerStarted(39104, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);

    healthMonitor.isPortInUse.mockResolvedValue(false);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    expect(await ensureWorkerStarted(39104, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
  });

  it('does not cool down when another launcher held the spawn lock', async () => {
    spawnGate.acquireSpawnLock.mockReturnValue(false);

    expect(await ensureWorkerStarted(39105, import.meta.filename)).toBe('dead');
    expect(existsSync(marker())).toBe(false);
  });

  it('clears a recorded crash once a reclaim frees the port', async () => {
    writeFileSync(marker(), 'SyntaxError: bad bundle');
    healthMonitor.isPortInUse.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);
    portReclaim.reclaimUnresponsiveWorkerPort.mockResolvedValue({ reclaimed: true, killedPids: [3001] });

    expect(await ensureWorkerStarted(39106, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).toHaveBeenCalledTimes(1);
    expect(existsSync(marker())).toBe(false);
  });
});

/**
 * CLAUDE_MEM_WORKER_AUTOSTART=false (#2828): the MCP server and `start` report
 * on an externally managed worker but never launch, reclaim or clean up after
 * one. Read from settings.json at call time, so each test writes its own.
 */
describe('ensureWorkerStarted with CLAUDE_MEM_WORKER_AUTOSTART=false', () => {
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let dataDir: string;

  beforeEach(() => {
    resetMocks();
    portReclaim.reclaimUnresponsiveWorkerPort.mockReset();
    dataDir = mkdtempSync(join(tmpdir(), 'cmem-spawn-autostart-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_AUTOSTART: 'false' }));
  });

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('reports a running worker without touching its lifecycle', async () => {
    healthMonitor.waitForHealth.mockResolvedValue(true);
    healthMonitor.waitForReadiness.mockResolvedValue(true);

    expect(await ensureWorkerStarted(39201, import.meta.filename)).toBe('ready');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(processManager.cleanStalePidFile).not.toHaveBeenCalled();
  });

  it('never launches or reclaims when no worker is running', async () => {
    healthMonitor.isPortInUse.mockResolvedValue(true);

    expect(await ensureWorkerStarted(39202, import.meta.filename)).toBe('dead');
    expect(processManager.spawnDaemon).not.toHaveBeenCalled();
    expect(portReclaim.reclaimUnresponsiveWorkerPort).not.toHaveBeenCalled();
    expect(spawnGate.acquireSpawnLock).not.toHaveBeenCalled();
  });
});
