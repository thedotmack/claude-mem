import { describe, it, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA_DIR, paths } from '../../src/shared/paths.js';
import { captureProcessStartToken } from '../../src/shared/process-identity.js';
import { validateWorkerPidFile } from '../../src/supervisor/index.js';
import {
  parseNetstatListeningPids,
  parsePidLines,
  reclaimUnresponsiveWorkerPort,
  readWorkerHeartbeat,
  startWorkerHeartbeat,
  type WorkerPortReclaimDeps,
  type WorkerHeartbeat,
} from '../../src/shared/port-reclaim.js';
import type { PortOccupancy } from '../../src/services/infrastructure/HealthMonitor.js';

const SAMPLE_NETSTAT = [
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
  '  TCP    127.0.0.1:37777        0.0.0.0:0              LISTENING       57824',
  '  TCP    127.0.0.1:37777        127.0.0.1:54321        ESTABLISHED     9999',
  '  TCP    127.0.0.1:37778        0.0.0.0:0              LISTENING       22040',
  '  TCP    [::1]:37777            [::]:0                 LISTENING       57824',
  '  TCP    [::]:37001             [::]:0                 LISTENING       4',
  '  UDP    0.0.0.0:37777          *:*                                    57824',
].join('\r\n');

describe('parseNetstatListeningPids', () => {
  it('extracts every LISTENING owner for the exact port', () => {
    const owners = parseNetstatListeningPids(SAMPLE_NETSTAT, 37777);
    // IPv4 + IPv6 listeners dedupe to one owner PID.
    expect(owners).toEqual([57824]);
  });

  it('finds the owner when Windows prints the state in another language', () => {
    const german = [
      'Aktive Verbindungen',
      '',
      '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    127.0.0.1:37777        0.0.0.0:0              ABHÖREN         57824',
      '  TCP    127.0.0.1:37777        127.0.0.1:54321        HERGESTELLT     9999',
      '  TCP    127.0.0.1:54321        127.0.0.1:37777        HERGESTELLT     8888',
    ].join('\r\n');
    expect(parseNetstatListeningPids(german, 37777)).toEqual([57824]);
  });

  it('returns an empty list when nothing listens on the port', () => {
    expect(parseNetstatListeningPids(SAMPLE_NETSTAT, 39999)).toEqual([]);
    expect(parseNetstatListeningPids('', 37777)).toEqual([]);
  });
});

const NOW_MS = Date.parse('2026-09-30T12:00:00.000Z');
const WEDGED_WORKER_PID = 51000;
const WEDGED_WORKER_TOKEN = 'Wed Sep 30 11:00:00 2026';

describe('Windows legacy Chroma port ownership', () => {
  const deadOwner = 2 ** 31 - 1;
  const sidecar = {
    pid: 51002, ppid: 51001, name: 'python.exe', startToken: '20260930110000.000000',
    cmdline: `python.exe -m chroma_mcp --client-type persistent --data-dir "${join(DATA_DIR, 'chroma')}"`,
  };

  it('releases a dead owner’s inherited listener using legacy process identity', async () => {
    const killed: number[] = [];
    const remoteSidecar = {
      ...sidecar, pid: 51006, ppid: 51007,
      cmdline: 'python.exe -m chroma_mcp --client-type http --host localhost',
    };
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      isWin32: () => true,
      readOwnedWorker: () => null,
      listOwners: async () => killed.length ? [] : [deadOwner],
      readTable: async () => [
        sidecar,
        { ...sidecar, pid: 51003, cmdline: sidecar.cmdline.replace(/chroma"$/, 'chroma-other"') },
        { ...sidecar, pid: 51004, cmdline: sidecar.cmdline.replace('chroma_mcp', 'unrelated') },
        { ...sidecar, pid: 51005, startToken: null },
        remoteSidecar,
      ],
      killTree: async (pid, options) => {
        expect(options).toEqual({ expectedStartToken: sidecar.startToken, signalMode: 'immediate' });
        killed.push(pid);
      },
    });
    expect(result).toEqual({ reclaimed: true, killedPids: [sidecar.pid] });
    expect(killed).toEqual([sidecar.pid]);
  });

  it('releases the dead owner’s remote Chroma chain including a uvx wrapper with no Chroma arguments', async () => {
    const killed: number[] = [];
    const uvx = { pid: 51010, ppid: deadOwner, name: 'uvx.exe', cmdline: 'uvx.exe', startToken: '20260930100000.000000' };
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      isWin32: () => true,
      readOwnedWorker: () => null,
      listOwners: async () => killed.length ? [] : [deadOwner],
      readTable: async () => [
        uvx,
        { ...sidecar, ppid: uvx.pid, cmdline: 'python.exe -m chroma_mcp --client-type http --host localhost' },
        { ...uvx, pid: 51011, cmdline: 'uvx.exe unrelated-mcp' },
      ],
      killTree: async (pid, options) => {
        expect(options.expectedStartToken).toBe(uvx.startToken);
        killed.push(pid);
      },
    });
    expect(result).toEqual({ reclaimed: true, killedPids: [uvx.pid] });
  });

  it('leaves a reused uvx parent PID alone when it started after the Chroma sidecar', async () => {
    const killed: number[] = [];
    const reused = { pid: sidecar.ppid, ppid: deadOwner, name: 'uvx.exe', cmdline: 'uvx.exe unrelated-mcp',
      startToken: '20260930120000.000000' };
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      isWin32: () => true,
      readOwnedWorker: () => null,
      listOwners: async () => killed.length ? [] : [deadOwner],
      readTable: async () => [sidecar, reused],
      killTree: async pid => { killed.push(pid); },
    });
    expect(result).toEqual({ reclaimed: true, killedPids: [sidecar.pid] });
  });

  // netstat keeps listing the dead owner after the kill (#7276). Each test
  // answers the bind probe from a script, so no real port is ever bound.
  function deadOwnerAfterKill(probeAnswers: PortOccupancy[]) {
    const killed: number[] = [];
    const probes: Array<number | undefined> = [];
    const sleeps: number[] = [];
    let clockMs = NOW_MS;
    const deps: WorkerPortReclaimDeps = {
      isWin32: () => true,
      readOwnedWorker: () => null,
      listOwners: async () => [deadOwner],
      readTable: async () => [sidecar],
      killTree: async pid => { killed.push(pid); },
      now: () => clockMs,
      sleep: async ms => { sleeps.push(ms); clockMs += ms; },
      probeBind: async (_port, capMs) => {
        probes.push(capMs);
        return { occupancy: probeAnswers.shift() ?? 'occupied' };
      },
    };
    return { deps, killed, probes, sleeps };
  }

  it('reclaims after killing the legacy listener when netstat still lists only the dead owner and the port binds', async () => {
    const { deps, killed, probes } = deadOwnerAfterKill(['free']);
    const result = await reclaimUnresponsiveWorkerPort(37777, deps);
    expect(killed).toEqual([sidecar.pid]);
    expect(probes).toHaveLength(1);
    expect(result).toEqual({ reclaimed: true, killedPids: [sidecar.pid] });
  });

  it('waits for the asynchronous teardown: occupied, then free inside the wait, is reclaimed', async () => {
    const { deps, probes, sleeps } = deadOwnerAfterKill(['occupied', 'occupied', 'free']);
    const result = await reclaimUnresponsiveWorkerPort(37777, deps);
    expect(result).toEqual({ reclaimed: true, killedPids: [sidecar.pid] });
    expect(probes).toHaveLength(3);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1_000);
  });

  it('stays still-bound when only dead PIDs are listed but the port never binds (a live process holds an inherited handle)', async () => {
    const { deps, probes, sleeps } = deadOwnerAfterKill([]);
    const result = await reclaimUnresponsiveWorkerPort(37777, deps);
    expect(result).toEqual({ reclaimed: false, reason: 'still-bound', killedPids: [sidecar.pid] });
    // Bounded: it gives up once the 1 s release wait has passed.
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(1_000);
    expect(probes.length).toBeGreaterThan(1);
  });

  it('stops probing early when the caller\'s hook deadline runs out, and cuts each probe to what is left', async () => {
    const { deps, probes, sleeps } = deadOwnerAfterKill([]);
    let clockMs = NOW_MS;
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      ...deps,
      now: () => clockMs,
      sleep: async ms => { sleeps.push(ms); clockMs += ms; },
      // The kill itself uses up all but 50 ms of a 10 s hook deadline.
      killTree: async () => { clockMs = NOW_MS + 9_950; },
      deadlineAt: NOW_MS + 10_000,
    });
    expect(result).toEqual({ reclaimed: false, reason: 'still-bound', killedPids: [sidecar.pid] });
    expect(probes).toEqual([50]);
    expect(sleeps).toEqual([]);
  });

  it('still reports still-bound when a live listener remains after the legacy kill', async () => {
    const killed: number[] = [];
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      isWin32: () => true,
      readOwnedWorker: () => null,
      // The dead owner's legacy listener was killed, but another live process holds the port.
      listOwners: async () => killed.length ? [process.pid] : [deadOwner],
      readTable: async () => [sidecar],
      killTree: async pid => { killed.push(pid); },
    });
    expect(killed).toEqual([sidecar.pid]);
    expect(result).toEqual({ reclaimed: false, reason: 'still-bound', killedPids: [sidecar.pid] });
  });
});

interface WedgedOverrides {
  isWin32?: boolean;
  owned?: { pid: number; port: number; startedAt: string; startToken?: string } | null;
  ageSeconds?: number;
  healthAnswers?: boolean[];
  listenersBefore?: number[] | null;
  listenersAfter?: number[] | null;
  identity?: { startToken: string | null; cmdline: string | null };
  killFails?: boolean;
  /**
   * The worker's heartbeat, as ages relative to NOW_MS: `beatAgeMs` since the
   * timer last ran, `responseAgeMs` since it last finished a response (default
   * 30 s), `pid` of the writer (default the owned worker). null = none.
   */
  heartbeat?: { beatAgeMs: number; responseAgeMs?: number; pid?: number } | null;
  /** Replace the heartbeat reader outright (scenario tests reading a real file). */
  readHeartbeat?: () => WorkerHeartbeat | null;
  /** Clock override (scenario tests that move time between reclaims). */
  now?: () => number;
}

function wedgedDeps(overrides: WedgedOverrides = {}): {
  deps: WorkerPortReclaimDeps;
  killed: Array<{ pid: number; signalMode: string; expectedStartToken?: string | null; requireStartToken?: true }>;
  healthProbes: () => number;
  sleeps: number[];
} {
  const killed: Array<{ pid: number; signalMode: string; expectedStartToken?: string | null; requireStartToken?: true }> = [];
  const sleeps: number[] = [];
  const healthAnswers = [...(overrides.healthAnswers ?? [false, false])];
  let healthProbes = 0;
  let listOwnersCalls = 0;
  const startedAt = new Date(NOW_MS - (overrides.ageSeconds ?? 3_600) * 1000).toISOString();
  const heartbeat = overrides.heartbeat;
  return {
    killed,
    sleeps,
    healthProbes: () => healthProbes,
    deps: {
      isWin32: () => overrides.isWin32 ?? false,
      readOwnedWorker: () => (overrides.owned === undefined
        ? { pid: WEDGED_WORKER_PID, port: 37777, startedAt, startToken: WEDGED_WORKER_TOKEN }
        : overrides.owned),
      now: overrides.now ?? (() => NOW_MS),
      sleep: async (ms: number) => { sleeps.push(ms); },
      minOwnerAgeSeconds: 300,
      heartbeatStaleMs: 120_000,
      readHeartbeat: overrides.readHeartbeat ?? (() => (heartbeat == null ? null : {
        pid: heartbeat.pid ?? WEDGED_WORKER_PID,
        beatAtMs: NOW_MS - heartbeat.beatAgeMs,
        lastResponseAtMs: NOW_MS - (heartbeat.responseAgeMs ?? 30_000),
      })),
      maxSilentProtectionMs: 600_000,
      probeHealth: async () => {
        healthProbes += 1;
        return healthAnswers.shift() ?? false;
      },
      // First call: who LISTENs before the kill; second call: after it.
      listOwners: async () => {
        listOwnersCalls += 1;
        if (listOwnersCalls === 1) {
          return overrides.listenersBefore === undefined ? [WEDGED_WORKER_PID] : overrides.listenersBefore;
        }
        return overrides.listenersAfter === undefined ? [] : overrides.listenersAfter;
      },
      readIdentity: async () => overrides.identity ?? {
        startToken: WEDGED_WORKER_TOKEN,
        cmdline: '/Users/me/.bun/bin/bun /Users/me/.claude/plugins/claude-mem/scripts/worker-service.cjs --daemon',
      },
      // The ghost path must never be reached when the wedged path applies.
      readTable: async () => {
        throw new Error('ghost path must not run when the wedged path applies');
      },
      killTree: async (pid, options) => {
        if (overrides.killFails) throw new Error('kill failed');
        killed.push({ pid, signalMode: options.signalMode, expectedStartToken: options.expectedStartToken, ...(options.requireStartToken ? { requireStartToken: true as const } : {}) });
      },
    },
  };
}

describe('a slow worker is not a dead worker (heartbeat)', () => {
  // On a machine with on-access antivirus the worker's event loop was held in
  // file opens long enough for both health probes to fail, and the hooks
  // killed a worker that was still making progress. The restart then re-ran
  // the backfill: health came back about 9 minutes after the kill. The worker
  // now publishes a heartbeat from a timer, with the time it last finished an
  // HTTP response; a fresh beat plus a recent response means slow, not dead.
  it('never kills a silent worker whose heartbeat is fresh', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: { beatAgeMs: 10_000 } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'owner-progressing', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('still kills a silent worker that writes no heartbeat (an older worker)', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: null });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result.reclaimed).toBe(true);
    expect(killed.map(k => k.pid)).toEqual([WEDGED_WORKER_PID]);
  });

  it('ignores a fresh heartbeat written by a different process', async () => {
    // A heartbeat left by an earlier worker, or by another one sharing the data
    // dir, says nothing about the process that owns the port now.
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: { beatAgeMs: 1_000, responseAgeMs: 1_000, pid: WEDGED_WORKER_PID + 1 } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result.reclaimed).toBe(true);
    expect(killed.map(k => k.pid)).toEqual([WEDGED_WORKER_PID]);
  });

  it('stops protecting a worker that has finished no response for 10 minutes, even with a fresh heartbeat', async () => {
    // A loop that turns while every request hangs (an async deadlock) keeps the
    // heartbeat fresh; the window bounds how long that is forgiven.
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: { beatAgeMs: 10_000, responseAgeMs: 600_001 } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result.reclaimed).toBe(true);
    expect(killed.map(k => k.pid)).toEqual([WEDGED_WORKER_PID]);
  });

  it('still protects a worker that finished a response just inside the window', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: { beatAgeMs: 10_000, responseAgeMs: 599_000 } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'owner-progressing', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('a heartbeat cannot save a worker whose beat is older than the stale limit', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ heartbeat: { beatAgeMs: 120_001 } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result.reclaimed).toBe(true);
    expect(killed).toHaveLength(1);
  });
});

describe('a recovery between two stalls resets the protection window (heartbeat file round trip)', () => {
  // The worker writes the heartbeat file with the real writer; the reclaim
  // reads it with the real reader. Hooks keep no state of their own, so a
  // recovery that happens entirely outside reclaim (healthy checks return
  // before it) still resets the window: the worker answered, and says so.
  const MINUTE_MS = 60_000;

  async function publishHeartbeat(path: string, beatAtMs: number, lastResponseAtMs: number): Promise<void> {
    const stop = startWorkerHeartbeat({
      heartbeatPath: path,
      pid: WEDGED_WORKER_PID,
      now: () => beatAtMs,
      readLastResponseAtMs: () => lastResponseAtMs,
      intervalMs: 3_600_000,
    });
    stop();
    // The first beat is written asynchronously at start; wait for it to land.
    for (let attempt = 0; attempt < 200; attempt++) {
      if (readWorkerHeartbeat(path)?.beatAtMs === beatAtMs) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('heartbeat was never published');
  }

  async function silentReclaimAt(path: string, nowMs: number) {
    const harness = wedgedDeps({ now: () => nowMs, readHeartbeat: () => readWorkerHeartbeat(path) });
    const result = await reclaimUnresponsiveWorkerPort(37777, harness.deps);
    return { result, killed: harness.killed };
  }

  it('spares a second short stall more than 10 minutes after the first when the worker recovered in between', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-heartbeat-scenario-'));
    try {
      const path = join(dir, 'worker-heartbeat.json');
      // Minute 0: the worker stalls. Its last finished response was 30 s ago.
      await publishHeartbeat(path, NOW_MS - 2_000, NOW_MS - 30_000);
      const first = await silentReclaimAt(path, NOW_MS);
      expect(first.result).toEqual({ reclaimed: false, reason: 'owner-progressing', killedPids: [] });

      // Minutes 1-10: healthy. Hooks' health checks succeed and never enter
      // reclaim; the worker records the responses it finished.
      await publishHeartbeat(path, NOW_MS + 10 * MINUTE_MS, NOW_MS + 10 * MINUTE_MS);

      // Minute 11: a second, short stall.
      await publishHeartbeat(path, NOW_MS + 11 * MINUTE_MS - 2_000, NOW_MS + 10 * MINUTE_MS);
      const second = await silentReclaimAt(path, NOW_MS + 11 * MINUTE_MS);
      expect(second.result).toEqual({ reclaimed: false, reason: 'owner-progressing', killedPids: [] });
      expect(second.killed).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reclaims at minute 11 when the worker finished no response since the first stall', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-heartbeat-scenario-'));
    try {
      const path = join(dir, 'worker-heartbeat.json');
      await publishHeartbeat(path, NOW_MS - 2_000, NOW_MS - 30_000);
      expect((await silentReclaimAt(path, NOW_MS)).result.reclaimed).toBe(false);

      // The loop keeps turning (fresh beats), but nothing is ever answered.
      await publishHeartbeat(path, NOW_MS + 11 * MINUTE_MS - 2_000, NOW_MS - 30_000);
      const second = await silentReclaimAt(path, NOW_MS + 11 * MINUTE_MS);
      expect(second.result.reclaimed).toBe(true);
      expect(second.killed.map(k => k.pid)).toEqual([WEDGED_WORKER_PID]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reclaimWedgedOwnedWorker (via reclaimUnresponsiveWorkerPort)', () => {
  it('reclaims a wedged worker we own on POSIX: graceful tree-kill pinned to the recorded start token', async () => {
    const { deps: testDeps, killed, healthProbes, sleeps } = wedgedDeps({ isWin32: false });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: true, killedPids: [WEDGED_WORKER_PID] });
    expect(killed).toEqual([
      { pid: WEDGED_WORKER_PID, signalMode: 'graceful', expectedStartToken: WEDGED_WORKER_TOKEN },
    ]);
    // Two health re-probes, spaced apart, before any signal.
    expect(healthProbes()).toBe(2);
    expect(sleeps).toHaveLength(1);
  });

  // #8128: right after SIGKILL the PID can still read as alive with the same
  // start token. This process stands in for that worker, and the fake kill
  // leaves it alive.
  describe('the killed worker\'s PID file', () => {
    const pidFile = paths.workerPid();
    const record = (pid: number) => ({
      pid, port: 37777, startedAt: new Date(NOW_MS - 3_600_000).toISOString(),
      startToken: captureProcessStartToken(pid) ?? undefined,
    });
    async function reclaimStillAliveWorker(recordedPid: number, listenersAfter: number[]) {
      const owned = record(process.pid);
      writeFileSync(pidFile, JSON.stringify(record(recordedPid)));
      const { deps } = wedgedDeps({
        owned, listenersBefore: [process.pid], listenersAfter,
        identity: { startToken: owned.startToken ?? null, cmdline: 'bun /x/scripts/worker-service.cjs --daemon' },
      });
      return reclaimUnresponsiveWorkerPort(37777, deps);
    }

    it('is removed once the port is free, so the replacement is not refused as a duplicate', async () => {
      try {
        expect((await reclaimStillAliveWorker(process.pid, [])).reclaimed).toBe(true);
        expect(validateWorkerPidFile({ logAlive: false })).toBe('missing');
      } finally { rmSync(pidFile, { force: true }); }
    });

    it('stays when the port is still bound', async () => {
      try {
        expect((await reclaimStillAliveWorker(process.pid, [process.pid])).reclaimed).toBe(false);
        expect(existsSync(pidFile)).toBe(true);
      } finally { rmSync(pidFile, { force: true }); }
    });

    it('stays when a successor has already written its own', async () => {
      try {
        expect((await reclaimStillAliveWorker(process.ppid, [])).reclaimed).toBe(true);
        expect(existsSync(pidFile)).toBe(true);
      } finally { rmSync(pidFile, { force: true }); }
    });
  });

  it('reclaims a wedged worker we own on Windows too', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: true });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result.reclaimed).toBe(true);
    expect(killed.map(k => k.pid)).toEqual([WEDGED_WORKER_PID]);
  });

  it('never kills a young worker (boot / migration grace) and does not even probe it', async () => {
    const { deps: testDeps, killed, healthProbes } = wedgedDeps({ ageSeconds: 30 });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'owner-booting', killedPids: [] });
    expect(killed).toEqual([]);
    expect(healthProbes()).toBe(0);
  });

  it('never kills when the PID file has no parseable startedAt', async () => {
    const { deps: testDeps, killed } = wedgedDeps({
      owned: { pid: WEDGED_WORKER_PID, port: 37777, startedAt: 'not-a-date', startToken: WEDGED_WORKER_TOKEN },
    });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect((result as { reason: string }).reason).toBe('owner-booting');
    expect(killed).toEqual([]);
  });

  it('stands down when the worker answers the second health re-probe', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ healthAnswers: [false, true] });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'owner-responding', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('never kills on a start-token mismatch (PID reused since the PID file was written)', async () => {
    const { deps: testDeps, killed } = wedgedDeps({
      identity: { startToken: 'Thu Oct  1 09:00:00 2026', cmdline: 'bun worker-service.cjs --daemon' },
    });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'owner-identity-mismatch', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('tolerates a PID-file token from the pre-UTC-pin era and falls through to the command line (#5311)', async () => {
    // A record written before the TZ pin holds a local-time token; a pinned
    // read of the SAME live worker can never reproduce it. A strict ===
    // calls that PID reuse and refuses the reclaim forever — the exact
    // deadlock #5311 reports (pidFilePid=null on every version check). The
    // era-aware comparison declines to call it reuse, and the command-line
    // check vouches for the worker instead, so the stale worker is recycled.
    // The token is written as the literal 'utc:'-prefixed string (not a
    // helper import) so this file loads — and this test FAILS — against the
    // pre-fix sources too, pinning the regression itself.
    const pinnedRead = 'utc:Wed Sep 30 15:00:00 2026';
    const { deps: testDeps, killed } = wedgedDeps({
      identity: { startToken: pinnedRead, cmdline: 'bun worker-service.cjs --daemon' },
    });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: true, killedPids: [WEDGED_WORKER_PID] });
    // The kill pins to the FRESH read, the strongest identity on record.
    expect(killed).toEqual([
      { pid: WEDGED_WORKER_PID, signalMode: 'graceful', expectedStartToken: pinnedRead },
    ]);
  });

  it('never kills a process whose command line is not a claude-mem worker', async () => {
    const { deps: testDeps, killed } = wedgedDeps({
      identity: { startToken: WEDGED_WORKER_TOKEN, cmdline: '/usr/bin/python3 -m http.server 37777' },
    });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect((result as { reason: string }).reason).toBe('owner-identity-mismatch');
    expect(killed).toEqual([]);
  });

  it('never kills when the identity read came back empty (PID reissued mid-read)', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ identity: { startToken: null, cmdline: null } });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect((result as { reason: string }).reason).toBe('owner-identity-mismatch');
    expect(killed).toEqual([]);
  });

  it('leaves a foreign listener untouched: our worker is alive but does not own the port', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: false, listenersBefore: [4242] });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'no-owned-worker', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('leaves a live foreign listener untouched on Windows', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: true, listenersBefore: [process.pid] });
    testDeps.listOwners = async () => [process.pid];
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'no-owned-worker', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('refuses to kill when the port owner cannot be read (lsof / netstat unavailable)', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ listenersBefore: null });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'netstat-unreadable', killedPids: [] });
    expect(killed).toEqual([]);
  });

  it('reports kill-failed when the wedged worker cannot be killed', async () => {
    const { deps: testDeps } = wedgedDeps({ killFails: true });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'kill-failed', killedPids: [] });
  });

  it('reports still-bound when the port survives the kill', async () => {
    const { deps: testDeps } = wedgedDeps({ listenersAfter: [WEDGED_WORKER_PID] });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect(result).toEqual({ reclaimed: false, reason: 'still-bound', killedPids: [WEDGED_WORKER_PID] });
  });

  it('does not apply when our PID file claims a DIFFERENT port', async () => {
    // owned.port !== target: the wedged path declines, so POSIX resolves to
    // not-supported instead of killing a worker bound to another port.
    const { deps: testDeps, killed, healthProbes } = wedgedDeps({
      isWin32: false,
      owned: { pid: WEDGED_WORKER_PID, port: 40000, startedAt: '2026-09-30T00:00:00.000Z' },
    });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect((result as { reason: string }).reason).toBe('no-owned-worker');
    expect(killed).toEqual([]);
    expect(healthProbes()).toBe(0);
  });

  it('does not apply when no worker PID file is ours', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: false, owned: null });
    const result = await reclaimUnresponsiveWorkerPort(37777, testDeps);
    expect((result as { reason: string }).reason).toBe('no-owned-worker');
    expect(killed).toEqual([]);
  });
});

describe('reclaimUnresponsiveWorkerPort under a hook deadline (UserPromptSubmit, 15 s host cap)', () => {
  it('declines before probing or killing when the budget left cannot cover a reclaim', async () => {
    const { deps: testDeps, killed, healthProbes } = wedgedDeps({ isWin32: false });
    const result = await reclaimUnresponsiveWorkerPort(37777, { ...testDeps, deadlineAt: NOW_MS + 3_000 });
    expect(result).toEqual({ reclaimed: false, reason: 'out-of-budget', killedPids: [] });
    expect(healthProbes()).toBe(0);
    expect(killed).toEqual([]);
  });


  it('cuts every process read to what is left of the budget', async () => {
    const { deps: testDeps } = wedgedDeps({ isWin32: false });
    const caps: Array<number | undefined> = [];
    const result = await reclaimUnresponsiveWorkerPort(37777, {
      ...testDeps,
      deadlineAt: NOW_MS + 20_000,
      listOwners: async (port, capMs) => {
        caps.push(capMs);
        return caps.length === 1 ? [WEDGED_WORKER_PID] : [];
      },
      readIdentity: async (_pid, capMs) => {
        caps.push(capMs);
        return { startToken: WEDGED_WORKER_TOKEN, cmdline: 'bun /plugin/scripts/worker-service.cjs --daemon' };
      },
    });
    expect(result.reclaimed).toBe(true);
    expect(caps).toEqual([20_000, 20_000, 20_000]);
  });

  it('stops before the kill when the reads used up the budget a kill needs', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: false });
    let nowCalls = 0;
    // The budget check and the age read see the start; by the kill, 4 s are left.
    const now = () => (++nowCalls <= 2 ? NOW_MS : NOW_MS + 16_000);
    const result = await reclaimUnresponsiveWorkerPort(37777, { ...testDeps, now, deadlineAt: NOW_MS + 20_000 });
    expect(result).toEqual({ reclaimed: false, reason: 'out-of-budget', killedPids: [] });
    expect(killed).toEqual([]);
  });


  it('keeps the unbounded reclaim for callers without a deadline', async () => {
    const { deps: testDeps, killed } = wedgedDeps({ isWin32: false });
    const result = await reclaimUnresponsiveWorkerPort(37777, { ...testDeps, deadlineAt: null });
    expect(result.reclaimed).toBe(true);
    expect(killed.map((kill) => kill.pid)).toEqual([WEDGED_WORKER_PID]);
  });
});

describe('parsePidLines', () => {
  it('parses lsof -t output into unique PIDs', () => {
    expect(parsePidLines('51000\n51000\n4242\n\n')).toEqual([51000, 4242]);
    expect(parsePidLines('')).toEqual([]);
  });
});

describe('loss of worker.pid after bind', () => {
  const record = {
    pid: WEDGED_WORKER_PID, port: 37777, startToken: WEDGED_WORKER_TOKEN,
    startedAt: new Date(NOW_MS - 3_600_000).toISOString(),
    beatAtMs: NOW_MS - 180_000, lastResponseAtMs: NOW_MS - 180_000,
  };

  it('recovers a silent sole listener with matching heartbeat, OS birth token and daemon command', async () => {
    const { deps, killed, healthProbes } = wedgedDeps({ owned: null, readHeartbeat: () => record });
    expect((await reclaimUnresponsiveWorkerPort(37777, deps)).reclaimed).toBe(true);
    expect(healthProbes()).toBe(2);
    expect(killed).toEqual([{ pid: record.pid, signalMode: 'graceful', expectedStartToken: record.startToken, requireStartToken: true }]);
  });

  it('refuses a successor that replaces the heartbeat during identity validation', async () => {
    let beat = record;
    const { deps, killed } = wedgedDeps({ owned: null, readHeartbeat: () => beat });
    const readIdentity = deps.readIdentity!;
    deps.readIdentity = async pid => {
      beat = { ...record, pid: pid + 1 };
      return readIdentity(pid);
    };
    expect((await reclaimUnresponsiveWorkerPort(37777, deps)).reclaimed).toBe(false);
    expect(killed).toHaveLength(0);
  });

  for (const [name, changes] of Object.entries({
    'another port': { readHeartbeat: () => ({ ...record, port: 10001 }) },
    'a legacy beat': { heartbeat: { beatAgeMs: 180_000 }, readHeartbeat: undefined },
    'fresh progress': { readHeartbeat: () => ({ ...record, beatAtMs: NOW_MS }) },
    'startup grace': { readHeartbeat: () => ({ ...record, startedAt: new Date(NOW_MS - 1000).toISOString() }) },
    'healthy second probe': { healthAnswers: [false, true] },
    'two listeners': { listenersBefore: [record.pid, 991] },
    'unrelated owner': { listenersBefore: [991] },
    'unreadable token': { identity: { startToken: null, cmdline: 'bun worker-service.cjs --daemon' } },
    'reused pid': { identity: { startToken: 'different', cmdline: 'bun worker-service.cjs --daemon' } },
    'lookalike': { identity: { startToken: record.startToken, cmdline: 'node unrelated-worker-service.js' } },
    'successor': { owned: { ...record, port: 12345 } },
  })) {
    it('leaves the listener alone for ' + name, async () => {
      const { deps, killed } = wedgedDeps({ owned: null, readHeartbeat: () => record, ...changes });
      expect((await reclaimUnresponsiveWorkerPort(37777, deps)).reclaimed).toBe(false);
      expect(killed).toHaveLength(0);
    });
  }
});
