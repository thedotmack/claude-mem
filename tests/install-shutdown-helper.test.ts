import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  forceStopUnresponsiveWorker,
  probeLoopbackPort,
  shutdownWorkerAndWait,
  WORKER_EXIT_WAIT_MS,
  type ForceStopDeps,
  type ForceStopOutcome,
  type PortProbeResult,
  type ShutdownProbes,
  type ShutdownResult,
} from '../src/services/install/shutdown-helper';
import { getPlatformTimeout } from '../src/services/infrastructure/ProcessManager';
import { TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS } from '../src/services/telemetry/common';
import { WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS } from '../src/services/worker-shutdown';
import type { PidInfo } from '../src/supervisor/process-registry';
import { TERMINATE_THEN_FORCE_KILL_WAIT_MS } from '../src/supervisor/shutdown';
import {
  overwriteWithWorkerStopped,
  requireWorkerStopped,
  shouldSkipWorkerAutostart,
  workerShutdownFailure,
} from '../src/npx-cli/commands/install';
import { uninstallShutdownNotice } from '../src/npx-cli/commands/uninstall';
import { createInstallSummary, InstallAbortError } from '../src/npx-cli/install/error-reporter';
import { ErrorSeverity } from '../src/npx-cli/install/error-taxonomy';
import { acquireSpawnLock } from '../src/shared/worker-spawn-gate';

// Every case injects the PID-file and port evidence, so no test touches a real
// worker, PID file, or port (the old refused-port test raced other processes
// for the released port).

const PORT = 37777;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function ownedWorker(overrides: Partial<PidInfo> = {}): PidInfo {
  return { pid: 4242, port: PORT, startedAt: '2026-09-30T00:00:00.000Z', ...overrides };
}

interface FakeEvidence {
  /** The PID file's verified owner; an array answers successive reads, the last one repeating. */
  owned?: PidInfo | null | (PidInfo | null)[];
  /** Answers for successive liveness checks of the owned worker; the last one repeats. */
  alive?: boolean[];
  /** Answers for successive port probes; the last one repeats. */
  port?: PortProbeResult[];
  /** Pids the worker reports from /api/health on successive reads; the last one repeats. */
  healthPids?: (number | null)[];
}

function probes(evidence: FakeEvidence = {}): ShutdownProbes & { probeTimeouts: number[] } {
  const owned = Array.isArray(evidence.owned) ? [...evidence.owned] : [evidence.owned ?? null];
  const alive = [...(evidence.alive ?? [false])];
  const port = [...(evidence.port ?? ['refused'])];
  const healthPids = [...(evidence.healthPids ?? [null])];
  const probeTimeouts: number[] = [];
  return {
    probeTimeouts,
    readAnsweringWorkerPid: async () => (healthPids.length > 1 ? healthPids.shift()! : healthPids[0]),
    readOwnedWorker: () => (owned.length > 1 ? owned.shift()! : owned[0]),
    isOwnedWorkerAlive: () => (alive.length > 1 ? alive.shift()! : alive[0]),
    probePort: async (_port, timeoutMs) => {
      probeTimeouts.push(timeoutMs);
      return port.length > 1 ? port.shift()! : port[0];
    },
  };
}

function fetchRejects(error: unknown): void {
  globalThis.fetch = (async () => {
    throw error;
  }) as unknown as typeof fetch;
}

function fetchResponds(status: number): void {
  globalThis.fetch = (async () => new Response(null, { status })) as unknown as typeof fetch;
}

const refused = () => new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) });
const timedOut = () => new DOMException('The operation timed out.', 'TimeoutError');

describe('installer worker shutdown — explicit refusal', () => {
  it('treats a refused shutdown connection as no running worker', async () => {
    fetchRejects(refused());
    await expect(shutdownWorkerAndWait(PORT, 0, probes())).resolves.toEqual({ workerWasRunning: false, stopped: true });
  });

  it("treats Bun's ConnectionRefused shape as no running worker", async () => {
    // Bun's fetch rejects a refused connect with code 'ConnectionRefused' and an
    // "Unable to connect" message: no ECONNREFUSED anywhere on the error.
    fetchRejects(Object.assign(new Error('Unable to connect. Is the computer able to access the url?'), { code: 'ConnectionRefused' }));
    await expect(shutdownWorkerAndWait(PORT, 0, probes())).resolves.toEqual({ workerWasRunning: false, stopped: true });
  });

  it('accepts a slow refusal as a refusal, with no second probe that could time out (#4107)', async () => {
    // WSL2 mirrored networking can take seconds to refuse a loopback connect.
    // The old code re-probed /api/health with a 1s timeout, so a slow refusal
    // timed out there and aborted the install on a machine with no worker.
    globalThis.fetch = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw refused();
    }) as unknown as typeof fetch;
    const evidence = probes({ port: ['no-answer'] });
    await expect(shutdownWorkerAndWait(PORT, 0, evidence)).resolves.toEqual({ workerWasRunning: false, stopped: true });
    expect(evidence.probeTimeouts).toEqual([]);
  });
});

describe('installer worker shutdown — ambiguous HTTP result, decided by the PID file', () => {
  it('treats a timeout with dropped SYNs and no PID file as no running worker (#4107)', async () => {
    fetchRejects(timedOut());
    const evidence = probes({ owned: null, port: ['no-answer'] });
    await expect(shutdownWorkerAndWait(PORT, 0, evidence)).resolves.toEqual({ workerWasRunning: false, stopped: true });
    // One generous TCP attempt, not the old 1s probe.
    expect(evidence.probeTimeouts.every((timeoutMs) => timeoutMs >= 3000)).toBe(true);
  });

  it('fails closed, naming the PID, when the owned worker is alive after a timeout', async () => {
    fetchRejects(timedOut());
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: ownedWorker(), alive: [true] }))).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: 4242 },
    });
  });

  it('reports a foreign listener, not a stuck worker, when no claude-mem worker owns the open port', async () => {
    fetchRejects(timedOut());
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['open'] }))).resolves.toEqual({
      workerWasRunning: false,
      stopped: false,
      blocker: { kind: 'port-held-by-other-process' },
    });
  });

  it('accepts a reset shutdown socket once the port stops accepting connections', async () => {
    fetchRejects(new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }));
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['refused'] }))).resolves.toEqual({
      workerWasRunning: false,
      stopped: true,
    });
  });

  it('waits for an owned worker that exits after an ambiguous failure', async () => {
    fetchRejects(new TypeError('fetch failed'));
    await expect(
      shutdownWorkerAndWait(PORT, 2000, probes({ owned: ownedWorker(), alive: [true, false], port: ['refused'] })),
    ).resolves.toEqual({ workerWasRunning: true, stopped: true });
  });

  it('ignores a PID file that places the worker on another port', async () => {
    fetchRejects(timedOut());
    await expect(
      shutdownWorkerAndWait(PORT, 0, probes({ owned: ownedWorker({ port: 38888 }), alive: [true], port: ['no-answer'] })),
    ).resolves.toEqual({ workerWasRunning: false, stopped: true });
  });
});

describe('installer worker shutdown — HTTP answers', () => {
  it('fails closed, naming the PID, when the owned worker rejects shutdown', async () => {
    fetchResponds(503);
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: ownedWorker(), alive: [true] }))).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: 4242 },
    });
  });

  it('reports a foreign HTTP server that does not know the shutdown route', async () => {
    fetchResponds(404);
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['open'] }))).resolves.toEqual({
      workerWasRunning: false,
      stopped: false,
      blocker: { kind: 'port-held-by-other-process' },
    });
  });

  it('reports the port as taken again, naming no PID, when a worker with no PID file accepted shutdown but the port stays open', async () => {
    fetchResponds(200);
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['open'] }))).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'port-rebound', ownerPid: null },
    });
  });
});

describe('installer worker shutdown — the port is taken again after the worker exits', () => {
  it('reports a rebind, not a stuck worker, when the owned worker exits and something rebinds the port', async () => {
    // A hook's lazy spawn or a process manager bound the port between polls.
    // The old code re-checked only the PID it read at the start, found the port
    // open at the deadline, and aborted naming that dead PID.
    fetchResponds(200);
    await expect(
      shutdownWorkerAndWait(PORT, 0, probes({ owned: ownedWorker(), alive: [true, false], port: ['open'] })),
    ).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'port-rebound', ownerPid: null },
    });
  });

  it('names the new owner only when the PID file verifies a respawned worker on the port', async () => {
    fetchRejects(timedOut());
    const respawned = ownedWorker({ pid: 5151, startedAt: '2026-09-30T00:00:09.000Z' });
    await expect(
      shutdownWorkerAndWait(PORT, 0, probes({ owned: [ownedWorker(), respawned], alive: [false], port: ['open'] })),
    ).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'port-rebound', ownerPid: 5151 },
    });
  });

  it('with no PID file, a worker still answering as the same process did not stop: it is not a rebind', async () => {
    // A worker that never wrote its PID file (a read-only data dir, a container)
    // accepted the shutdown but still serves at the deadline.
    fetchResponds(200);
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['open'], healthPids: [7070] }))).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: null },
    });
  });

  it('with no PID file, a different process answering at the deadline is a rebind', async () => {
    fetchResponds(200);
    await expect(shutdownWorkerAndWait(PORT, 0, probes({ owned: null, port: ['open'], healthPids: [7070, 8080] }))).resolves.toEqual({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'port-rebound', ownerPid: null },
    });
  });
});

describe('probeLoopbackPort', () => {
  it('reports open for a live listener', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('test server did not expose a port');
    try {
      await expect(probeLoopbackPort(address.port, 3000)).resolves.toBe('open');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });
});

describe('installer reaction to a port that is not free', () => {
  it('aborts on a claude-mem worker that will not stop, naming its PID', () => {
    const failure = workerShutdownFailure({ kind: 'worker-still-running', pid: 4242 }, PORT);
    expect(failure.severity).toBe(ErrorSeverity.ABORT);
    expect(failure.cause).toContain('PID 4242');
    expect(failure.remediation).toContain('npx claude-mem stop');
    expect(failure.remediation).toContain('4242');
  });

  it('only warns when the port was taken again after the worker stopped, and prints no kill command', () => {
    const failure = workerShutdownFailure({ kind: 'port-rebound', ownerPid: null }, PORT);
    expect(failure.severity).toBe(ErrorSeverity.WARN_CONTINUE);
    expect(failure.remediation).toContain('npx claude-mem restart');
    expect(failure.remediation).not.toMatch(/taskkill|\bkill\b/);
  });

  it('aborts without a kill command for a worker identified only by its HTTP answers', () => {
    const failure = workerShutdownFailure({ kind: 'worker-still-running', pid: null }, PORT);
    expect(failure.severity).toBe(ErrorSeverity.ABORT);
    expect(failure.remediation).toContain('npx claude-mem stop');
    expect(failure.remediation).not.toMatch(/taskkill|\bkill\b/);
  });

  it('names a verified respawned worker in the warning without telling the user to kill it', () => {
    const failure = workerShutdownFailure({ kind: 'port-rebound', ownerPid: 5151 }, PORT);
    expect(failure.severity).toBe(ErrorSeverity.WARN_CONTINUE);
    expect(failure.cause).toContain('PID 5151');
    expect(failure.remediation).not.toMatch(/taskkill|\bkill\b/);
  });

  it('only warns for a foreign process, so the install still reaches sign-in', () => {
    const failure = workerShutdownFailure({ kind: 'port-held-by-other-process' }, PORT);
    expect(failure.severity).toBe(ErrorSeverity.WARN_CONTINUE);
    expect(failure.cause).toContain(`Port ${PORT}`);
    expect(failure.remediation).toContain('CLAUDE_MEM_WORKER_PORT');
  });
});

function fakeStop(result: ShutdownResult | Error) {
  const calls: Array<number | string> = [];
  const stop = async (port: number | string): Promise<ShutdownResult> => {
    calls.push(port);
    if (result instanceof Error) throw result;
    return result;
  };
  return { stop, calls };
}

/** A force stop that records its calls and answers `outcomes` in turn (the last one repeats). */
function fakeForceStop(...outcomes: ForceStopOutcome[]) {
  const calls: Array<{ port: number | string; pid: number; expectedStartToken?: string }> = [];
  const queue = outcomes.length > 0 ? [...outcomes] : [{ stopped: false, reason: 'worker-answers-health' } as ForceStopOutcome];
  const forceStop = async (
    port: number | string,
    worker: { pid: number; startToken?: string },
  ): Promise<ForceStopOutcome> => {
    calls.push({ port, pid: worker.pid, expectedStartToken: worker.startToken });
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return next;
  };
  return { forceStop, calls };
}

/** A force stop spy for paths that must never reach one. */
function forceStopMustNotRun() {
  const forceStop = async (): Promise<ForceStopOutcome> => {
    throw new Error('force stop must not run in this case');
  };
  return { forceStop };
}

/** A fake stop that answers `results` in turn (the last one repeats) and records each call's port and wait. */
function sequentialFakeStop(results: Array<ShutdownResult | Error>) {
  const calls: Array<number | string> = [];
  const waits: Array<number | undefined> = [];
  const queue = [...results];
  const stop = async (port: number | string, timeoutMs?: number): Promise<ShutdownResult> => {
    calls.push(port);
    waits.push(timeoutMs);
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    if (next instanceof Error) throw next;
    return next;
  };
  return { stop, calls, waits };
}

describe('installer worker autostart — an update never ends with no worker', () => {
  it('starts the new worker after a non-interactive update, which already stopped the old one', () => {
    expect(shouldSkipWorkerAutostart({ interactive: false, runtime: 'worker', alreadyInstalled: true })).toBe(false);
  });

  it('still leaves a fresh non-interactive install for the user to start', () => {
    expect(shouldSkipWorkerAutostart({ interactive: false, runtime: 'worker', alreadyInstalled: false })).toBe(true);
  });

  it('starts the worker for an interactive install', () => {
    expect(shouldSkipWorkerAutostart({ interactive: true, runtime: 'worker', alreadyInstalled: false })).toBe(false);
  });

  it('skips when asked with --no-auto-start or for the server runtime', () => {
    expect(shouldSkipWorkerAutostart({ interactive: true, noAutoStart: true, runtime: 'worker', alreadyInstalled: true })).toBe(true);
    expect(shouldSkipWorkerAutostart({ interactive: true, runtime: 'server', alreadyInstalled: true })).toBe(true);
  });
});

describe('installer pre-overwrite stop — never aborts before sign-in without a live worker', () => {
  const originalAutostart = process.env.CLAUDE_MEM_WORKER_AUTOSTART;
  afterEach(() => {
    if (originalAutostart === undefined) delete process.env.CLAUDE_MEM_WORKER_AUTOSTART;
    else process.env.CLAUDE_MEM_WORKER_AUTOSTART = originalAutostart;
  });

  it('leaves an externally managed worker running (CLAUDE_MEM_WORKER_AUTOSTART=false) and warns once', async () => {
    process.env.CLAUDE_MEM_WORKER_AUTOSTART = 'false';
    const { stop, calls } = fakeStop({ workerWasRunning: true, stopped: true });
    const summary = createInstallSummary();

    await requireWorkerStopped(PORT, 'pre-overwrite', summary, { stopWorker: stop });
    await requireWorkerStopped(PORT, 'provider-cutover', summary, { stopWorker: stop });

    expect(calls).toEqual([]);
    expect(summary.warnings).toHaveLength(1);
    expect(summary.warnings[0].message).toContain('CLAUDE_MEM_WORKER_AUTOSTART=false');
  });

  it('warns and continues when the port was taken again after the worker stopped', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: { kind: 'port-rebound', ownerPid: null } });
    const summary = createInstallSummary();

    await expect(requireWorkerStopped(PORT, 'pre-overwrite', summary, { stopWorker: stop })).resolves.toBeUndefined();
    expect(summary.warnings).toHaveLength(1);
  });

  it('warns and continues when the stop itself fails and no live worker owns the port', async () => {
    const { stop } = fakeStop(new Error('probe exploded'));
    const summary = createInstallSummary();

    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', summary, { stopWorker: stop, readOwnedWorker: () => null }),
    ).resolves.toBeUndefined();
    expect(summary.warnings[0].message).toContain('probe exploded');
  });

  it('still aborts when the stop fails but the PID file shows a live worker on the port', async () => {
    const { stop } = fakeStop(new Error('probe exploded'));
    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker() }),
    ).rejects.toBeInstanceOf(InstallAbortError);
  });

  it('aborts only for the verified live worker that did not stop', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: 4242 } });
    // The worker still answers health, so the #8129 force stop leaves it alone and today's abort stands.
    const { forceStop, calls } = fakeForceStop({ stopped: false, reason: 'worker-answers-health' });
    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop }),
    ).rejects.toBeInstanceOf(InstallAbortError);
    expect(calls).toHaveLength(1);
  });
});

describe('installer holds the spawn lock from the stop through the overwrite', () => {
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-install-lock-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps every launcher from spawning while the worker stops and the files are overwritten', async () => {
    // acquireSpawnLock() is what a hook, the MCP server or `start` calls before
    // a lazy spawn; false means it must skip the spawn.
    const launcherCouldSpawn: boolean[] = [];
    const stop = async (): Promise<ShutdownResult> => {
      launcherCouldSpawn.push(acquireSpawnLock());
      return { workerWasRunning: true, stopped: true };
    };

    await overwriteWithWorkerStopped(PORT, createInstallSummary(), async () => {
      launcherCouldSpawn.push(acquireSpawnLock());
    }, { stopWorker: stop });

    expect(launcherCouldSpawn).toEqual([false, false]);
    expect(existsSync(join(dataDir, 'spawn.lock'))).toBe(false);
  });

  it('releases the lock when the stop aborts the install', async () => {
    const stop = async (): Promise<ShutdownResult> => ({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: 4242 },
    });
    await expect(overwriteWithWorkerStopped(PORT, createInstallSummary(), async () => {}, { stopWorker: stop, readOwnedWorker: () => null })).rejects.toBeInstanceOf(InstallAbortError);
    expect(existsSync(join(dataDir, 'spawn.lock'))).toBe(false);
  });

  it('when another process keeps the lock, still overwrites but warns how to recover', async () => {
    // A live holder that keeps its lock fresh (another install running now).
    const holderPayload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
    writeFileSync(join(dataDir, 'spawn.lock'), holderPayload);
    const summary = createInstallSummary();
    let overwritten = false;

    await overwriteWithWorkerStopped(PORT, summary, async () => {
      overwritten = true;
    }, { stopWorker: async () => ({ workerWasRunning: false, stopped: true }), spawnLockWaitMs: 0 });

    expect(overwritten).toBe(true);
    expect(summary.warnings.map((warning) => warning.message).join('\n')).toContain('spawn lock');
    expect(readFileSync(join(dataDir, 'spawn.lock'), 'utf-8')).toBe(holderPayload);
  });
});

describe('uninstall reaction to the worker stop (shares the helper)', () => {
  it('names a worker that did not stop and keeps cleaning up', () => {
    expect(uninstallShutdownNotice({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'worker-still-running', pid: 4242 },
    })).toEqual({ level: 'warn', message: 'Worker service (PID 4242) did not confirm shutdown; continuing uninstall cleanup.' });
  });

  it('does not blame claude-mem for a foreign listener', () => {
    expect(uninstallShutdownNotice({
      workerWasRunning: false,
      stopped: false,
      blocker: { kind: 'port-held-by-other-process' },
    })?.level).toBe('info');
  });

  it('stays quiet when no worker was running', () => {
    expect(uninstallShutdownNotice({ workerWasRunning: false, stopped: true })).toBeNull();
  });

  it('says the worker stopped when the port was taken again, without a kill hint', () => {
    expect(uninstallShutdownNotice({
      workerWasRunning: true,
      stopped: false,
      blocker: { kind: 'port-rebound', ownerPid: 5151 },
    })).toEqual({
      level: 'warn',
      message: 'Worker service stopped, but another claude-mem worker (PID 5151) took its port again; continuing uninstall cleanup.',
    });
  });
});

describe('installer stop — one request, waited out for as long as the worker may take to shut down', () => {
  const STILL_RUNNING: ShutdownResult = { workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: 4242 } };
  // What a second request would answer: a slow worker closes its listener first, so the request is refused at once.
  const SECOND_REQUEST_REFUSED: ShutdownResult = { workerWasRunning: false, stopped: true };

  it("passes a stop wait that covers the worker's own shutdown bound", async () => {
    const { stop, waits } = sequentialFakeStop([{ workerWasRunning: true, stopped: true }]);

    await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => null });
    await requireWorkerStopped(PORT, 'provider-cutover', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => null });

    expect(waits).toEqual([WORKER_EXIT_WAIT_MS, WORKER_EXIT_WAIT_MS]);
    // The worker's graceful deadline, then its force stop and the supervisor's cascade (5 s + 1 s each): a worker
    // that reaches its deadline is still inside its own shutdown until then. The flat 10 s was shorter than this.
    const gracefulDeadlineMs = getPlatformTimeout(WORKER_GRACEFUL_SHUTDOWN_DEADLINE_BASE_MS);
    expect(WORKER_EXIT_WAIT_MS).toBeGreaterThanOrEqual(gracefulDeadlineMs + 12_000);
    expect(WORKER_EXIT_WAIT_MS).toBeGreaterThanOrEqual(
      TELEMETRY_SHUTDOWN_FLUSH_TIMEOUT_MS + gracefulDeadlineMs + 2 * TERMINATE_THEN_FORCE_KILL_WAIT_MS,
    );
  });

  it('sends one shutdown request to a verified worker that is slow to exit, then aborts', async () => {
    const { stop, calls } = sequentialFakeStop([STILL_RUNNING, SECOND_REQUEST_REFUSED]);
    // A worker still answering health keeps today's abort; the fake force stop never signals one.
    const { forceStop } = fakeForceStop({ stopped: false, reason: 'worker-answers-health' });

    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop }),
    ).rejects.toBeInstanceOf(InstallAbortError);

    expect(calls).toHaveLength(1);
  });

  it('aborts after one request for a health-only worker (pid: null)', async () => {
    const { stop, calls } = sequentialFakeStop([
      { workerWasRunning: true, stopped: false, blocker: { kind: 'worker-still-running', pid: null } },
      SECOND_REQUEST_REFUSED,
    ]);
    const { forceStop, calls: forceStopCalls } = fakeForceStop();

    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop }),
    ).rejects.toBeInstanceOf(InstallAbortError);
    // A health-only worker (pid: null) is never signalled: an HTTP answer does not verify a PID.
    expect(forceStopCalls).toEqual([]);

    expect(calls).toHaveLength(1);
  });

  it('sends one request on port-rebound, port-held-by-other-process, or no running worker', async () => {
    const cases: ShutdownResult[] = [
      { workerWasRunning: true, stopped: false, blocker: { kind: 'port-rebound', ownerPid: null } },
      { workerWasRunning: false, stopped: false, blocker: { kind: 'port-held-by-other-process' } },
      { workerWasRunning: false, stopped: true },
    ];

    for (const result of cases) {
      const { stop, calls } = sequentialFakeStop([result, { workerWasRunning: true, stopped: true }]);

      await expect(
        requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker() }),
      ).resolves.toBeUndefined();

      expect(calls).toHaveLength(1);
    }
  });

  it('aborts after one request when stopWorker throws and a verified worker owns the port', async () => {
    const { stop, calls } = sequentialFakeStop([new Error('probe exploded')]);

    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker() }),
    ).rejects.toBeInstanceOf(InstallAbortError);

    expect(calls).toHaveLength(1);
  });

  it('states the real wait, and orders stop, update example, and start in error.remediation, when a verified worker did not stop', async () => {
    const { stop } = sequentialFakeStop([STILL_RUNNING]);
    const { forceStop } = fakeForceStop({ stopped: false, reason: 'worker-answers-health' });

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop,
      readOwnedWorker: () => ownedWorker(),
      forceStop,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(InstallAbortError);
    expect((error as Error).message).toContain(`did not stop within ${WORKER_EXIT_WAIT_MS / 1000} seconds`);
    const remediation = (error as Error & { remediation: string }).remediation;
    const ordered = ['npx claude-mem stop', 'npx claude-mem update', 'npx claude-mem start']
      .map((command) => remediation.indexOf(command));
    expect(ordered.every((index) => index >= 0)).toBe(true);
    expect(ordered).toEqual([...ordered].sort((a, b) => a - b));
  });

  it('states the real wait, and orders stop, update example, and start, in workerShutdownFailure for both worker-still-running sub-branches', () => {
    for (const pid of [4242, null] as const) {
      const failure = workerShutdownFailure({ kind: 'worker-still-running', pid }, PORT);
      expect(failure.cause).toContain(`${WORKER_EXIT_WAIT_MS / 1000} seconds`);
      const ordered = ['npx claude-mem stop', 'npx claude-mem update', 'npx claude-mem start']
        .map((command) => failure.remediation.indexOf(command));
      expect(ordered.every((index) => index >= 0)).toBe(true);
      expect(ordered).toEqual([...ordered].sort((a, b) => a - b));
    }
  });
});

describe('installer force stop — a wedged verified worker cannot block its own fix (#8129)', () => {
  const STILL_RUNNING_PID = { kind: 'worker-still-running', pid: 4242 } as const;

  it('force-stops a verified worker that no longer answers health, and proceeds', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop, calls } = fakeForceStop({ stopped: true });
    const summary = createInstallSummary();

    await expect(
      requireWorkerStopped(PORT, 'pre-overwrite', summary, { stopWorker: stop, readOwnedWorker: () => ownedWorker({ startToken: 'tok-1' }), forceStop }),
    ).resolves.toBeUndefined();

    expect(calls).toEqual([{ port: PORT, pid: 4242, expectedStartToken: 'tok-1' }]);
    expect(summary.warnings).toEqual([]);
  });

  it('force-stops the same wedged worker at the provider-cutover gate', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop, calls } = fakeForceStop({ stopped: true });

    await expect(
      requireWorkerStopped(PORT, 'provider-cutover', createInstallSummary(), { stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop }),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('keeps the abort for a verified worker that still answers health', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop, calls } = fakeForceStop({ stopped: false, reason: 'worker-answers-health' });

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(InstallAbortError);
    expect((error as Error).message).not.toContain('forced stop');
    expect(calls).toHaveLength(1);
  });

  it('aborts when the forced stop fails, naming the attempt', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop, calls } = fakeForceStop({ stopped: false, reason: 'kill-failed', detail: 'taskkill failed for PID 4242 (exit 5)' });

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(InstallAbortError);
    expect((error as Error).message).toContain('did not stop within 25.5 seconds');
    expect((error as Error).message).toContain('A forced stop of PID 4242 was attempted and did not succeed: taskkill failed for PID 4242 (exit 5)');
    expect(calls).toHaveLength(1);
  });

  it('aborts when the forced stop leaves the worker running', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop } = fakeForceStop({ stopped: false, reason: 'worker-still-running' });

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(InstallAbortError);
    expect((error as Error).message).toContain('A forced stop of PID 4242 was attempted and it kept running');
  });

  it('does not force-stop when the PID file no longer verifies that worker', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop } = forceStopMustNotRun();

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop, readOwnedWorker: () => null, forceStop,
    }).catch((e) => e);

    // The verified owner is gone (or belongs to someone else): today's abort stands.
    expect(error).toBeInstanceOf(InstallAbortError);
    expect((error as Error).message).toContain('did not stop within 25.5 seconds');
  });

  it('does not force-stop a different PID than the one the blocker named', async () => {
    const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker: STILL_RUNNING_PID });
    const { forceStop } = forceStopMustNotRun();

    const error = await requireWorkerStopped(PORT, 'pre-overwrite', createInstallSummary(), {
      stopWorker: stop, readOwnedWorker: () => ownedWorker({ pid: 5151 }), forceStop,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(InstallAbortError);
  });

  it('never force-stops a port-rebound or foreign-port port (warnings stay warnings)', async () => {
    for (const blocker of [
      { kind: 'port-rebound', ownerPid: null },
      { kind: 'port-held-by-other-process' },
    ] as const) {
      const { stop } = fakeStop({ workerWasRunning: true, stopped: false, blocker });
      const { forceStop } = forceStopMustNotRun();
      const summary = createInstallSummary();

      await expect(
        requireWorkerStopped(PORT, 'pre-overwrite', summary, { stopWorker: stop, readOwnedWorker: () => ownedWorker(), forceStop }),
      ).resolves.toBeUndefined();
      expect(summary.warnings).toHaveLength(1);
    }
  });
});

describe('forceStopUnresponsiveWorker — evidence, then SIGTERM/SIGKILL by start token (#8129)', () => {
  function baseDeps(overrides: Partial<ForceStopDeps> = {}): ForceStopDeps & {
    killCalls: Array<{ pid: number; options?: { expectedStartToken?: string | null; signalMode?: string } }>;
  } {
    const killCalls: Array<{ pid: number; options?: { expectedStartToken?: string | null; signalMode?: string } }> = [];
    return {
      killCalls,
      isOwnedWorkerAlive: () => true,
      readHealthPid: async () => null,
      probePort: async () => 'refused',
      killTree: async (pid, options) => { killCalls.push({ pid, options }); },
      ...overrides,
    };
  }

  it('kills a health-silent verified worker with its start token and reports stopped', async () => {
    // The fake liveness flips to false once the kill runs; settleMs 0 pins the kill call, not the settle (covered below).
    const deps = baseDeps({
      settleMs: 0,
      isOwnedWorkerAlive: () => deps.killCalls.length === 0,
    });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker({ startToken: 'tok-1' }), deps);
    expect(outcome).toEqual({ stopped: true });
    expect(deps.killCalls).toEqual([{ pid: 4242, options: { expectedStartToken: 'tok-1', signalMode: 'graceful' } }]);
  });

  it('lets killProcessTree self-capture when the record carries no start token', async () => {
    const deps = baseDeps({ settleMs: 0 });
    await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(deps.killCalls[0]?.options).toEqual({ expectedStartToken: undefined, signalMode: 'graceful' });
  });

  it('never signals a worker that answers health', async () => {
    const deps = baseDeps({ readHealthPid: async () => 4242 });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker({ startToken: 'tok-1' }), deps);
    expect(outcome).toEqual({ stopped: false, reason: 'worker-answers-health' });
    expect(deps.killCalls).toEqual([]);
  });

  it('treats a verified worker that already exited as stopped when the port is free', async () => {
    const deps = baseDeps({ isOwnedWorkerAlive: () => false });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(outcome).toEqual({ stopped: true });
    expect(deps.killCalls).toEqual([]);
  });

  it('does not claim a stop when the worker exited but something still holds the port', async () => {
    const deps = baseDeps({ isOwnedWorkerAlive: () => false, probePort: async () => 'open' });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(outcome).toEqual({ stopped: false, reason: 'worker-still-running' });
    expect(deps.killCalls).toEqual([]);
  });

  it('reports a failed kill instead of claiming success', async () => {
    const deps = baseDeps({ killTree: async () => { throw new Error('pgrep exploded'); } });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(outcome).toEqual({ stopped: false, reason: 'kill-failed', detail: 'pgrep exploded' });
  });

  it('reports a worker the kill did not end', async () => {
    const deps = baseDeps({ settleMs: 0 });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(outcome).toEqual({ stopped: false, reason: 'worker-still-running' });
  });

  it('reports a worker the kill ended while its port is still bound', async () => {
    const deps = baseDeps({ settleMs: 0, isOwnedWorkerAlive: () => false, probePort: async () => 'open' });
    const outcome = await forceStopUnresponsiveWorker(PORT, ownedWorker(), deps);
    expect(outcome).toEqual({ stopped: false, reason: 'worker-still-running' });
  });
});
