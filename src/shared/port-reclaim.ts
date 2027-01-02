/**
 * Reclaim the worker port from a live, unresponsive worker owned by this install.
 * Before signalling, check the PID file (or, when it is missing, the heartbeat
 * that carries the worker's start token), both health probes, the socket owner,
 * the heartbeat and the process identity.
 * A dead Windows listener can also be left by a pre-upgrade Chroma sidecar.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, readdirSync, readFileSync, readlinkSync, promises as fsPromises } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { logger } from '../utils/logger.js';
import { killProcessTree } from './kill-process-tree.js';
import { isPidAlive, type PidInfo } from '../supervisor/process-registry.js';
import { readOwnedWorkerPidInfo } from '../supervisor/index.js';
import { removeOwnedPidFile } from '../supervisor/shutdown.js';
import { probePortBind, waitForHealth, type PortBindProbe } from '../services/infrastructure/HealthMonitor.js';
import { captureProcessStartToken, isSameProcess, isSameProcessStartToken } from './process-identity.js';
import { readWedgedWorkerUptimeSeconds } from './hook-constants.js';
import { DATA_DIR, USER_SETTINGS_PATH, paths } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';

const execFileAsync = promisify(execFile);

export interface WindowsProcessRow {
  pid: number;
  ppid: number;
  name: string;
  startToken: string | null;
  /** Full command line; null when the OS did not expose it. */
  cmdline: string | null;
  /** Owning uid (POSIX readers only; Windows rows leave it undefined). */
  uid?: number | null;
}

/** A read's own timeout, cut to `capMs` (what is left of a caller's deadline) when there is one. */
function cappedTimeoutMs(ownTimeoutMs: number, capMs: number | undefined): number {
  return capMs === undefined ? ownTimeoutMs : Math.max(1, Math.min(ownTimeoutMs, capMs));
}

/**
 * One CIM query returning pid, parent pid, executable name, command line and
 * creation token per row. Identity and ancestry come from the SAME
 * observation, so the discovery-to-kill gap never revalidates a target
 * against a different read (same atomicity rule as readProcessTable in
 * kill-process-tree.ts). Command lines may contain commas and quotes, so the
 * rows are transported as JSON rather than CSV.
 */
export async function readWindowsProcessTableWithNames(capMs?: number): Promise<WindowsProcessRow[] | null> {
  try {
    const result = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{Name='StartToken';Expression={$_.CreationDate.ToString('yyyyMMddHHmmss.ffffff')}} | ConvertTo-Json -Compress",
      ],
      { timeout: cappedTimeoutMs(30_000, capMs), windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
    );
    const parsed = JSON.parse(result.stdout) as unknown;
    const rawRows = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed];
    const rows: WindowsProcessRow[] = [];
    for (const row of rawRows as Array<Record<string, unknown>>) {
      const name = typeof row.Name === 'string' ? row.Name.trim() : '';
      if (!name) continue;
      const pid = typeof row.ProcessId === 'number' ? row.ProcessId : Number.parseInt(String(row.ProcessId), 10);
      const ppid = typeof row.ParentProcessId === 'number' ? row.ParentProcessId : Number.parseInt(String(row.ParentProcessId), 10);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
      rows.push({
        pid,
        ppid,
        name,
        cmdline: typeof row.CommandLine === 'string' ? row.CommandLine : null,
        startToken: typeof row.StartToken === 'string' && row.StartToken.length > 0 ? row.StartToken : null,
      });
    }
    return rows;
  } catch (error) {
    logger.warn(
      'PROCESS',
      'Cannot enumerate the Windows process table with names — the calling feature is disabled for this attempt',
      { error: error instanceof Error ? error.message : String(error) }
    );
    return null;
  }
}

/** Owner PIDs currently LISTENING on `port`, or null when netstat failed. */
async function listListeningOwnerPids(port: number, capMs?: number): Promise<number[] | null> {
  try {
    const result = await execFileAsync('netstat', ['-ano'], {
      timeout: cappedTimeoutMs(15_000, capMs),
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseNetstatListeningPids(result.stdout, port);
  } catch (error) {
    logger.warn(
      'PROCESS',
      'netstat failed — worker port reclaim disabled for this attempt',
      { port, error: error instanceof Error ? error.message : String(error) }
    );
    return null;
  }
}

/**
 * POSIX counterpart of listListeningOwnerPids: `lsof -t` prints one PID per
 * LISTEN socket owner. lsof exits 1 with no output when nothing matches, which
 * is an answer ("no listener"), not a failure. Null when lsof is unavailable or
 * failed — callers must then refuse to kill, never guess.
 */
async function listListeningOwnerPidsPosix(port: number, capMs?: number): Promise<number[] | null> {
  try {
    const result = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      timeout: cappedTimeoutMs(10_000, capMs),
      maxBuffer: 1024 * 1024,
    });
    return parsePidLines(result.stdout);
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: unknown };
    if (failure.code === 1 && typeof failure.stdout === 'string' && failure.stdout.trim() === '') {
      return [];
    }
    logger.warn('PROCESS', 'lsof failed — cannot verify the worker port owner', {
      port,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Parse one-PID-per-line output (lsof -t). Pure and exported for tests. */
export function parsePidLines(output: string): number[] {
  const pids = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const pid = Number.parseInt(line.trim(), 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

/**
 * Linux counterpart of listListeningOwnerPidsPosix, read from /proc like this
 * module's other Linux reads: the LISTEN sockets on `port` from
 * /proc/net/tcp{,6}, then the processes holding one of those inodes. BusyBox
 * `lsof` ignores `-iTCP -sTCP:LISTEN -t` and lists every open file of every
 * process, so every PID it printed looked like an owner (#5098). As with `lsof`
 * run as the user, only the user's own processes' fds are readable. Null when
 * /proc/net/tcp cannot be read. Exported for tests.
 */
export function listListeningOwnerPidsLinux(port: number): number[] | null {
  const inodes = new Set<string>();
  let readAnyTable = false;
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try {
      text = readFileSync(table, 'utf-8');
    } catch {
      continue; // tcp6 is absent on a kernel without IPv6
    }
    readAnyTable = true;
    for (const inode of parseProcNetTcpListenInodes(text, port)) inodes.add(inode);
  }
  if (!readAnyTable) {
    logger.warn('PROCESS', 'Cannot read /proc/net/tcp, so the worker port owner cannot be verified', { port });
    return null;
  }
  if (inodes.size === 0) return [];
  const owners = new Set<number>();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue; // another user's process, or exited
    }
    for (const fd of fds) {
      let target: string;
      try {
        target = readlinkSync(`/proc/${entry}/fd/${fd}`);
      } catch {
        continue;
      }
      const socket = /^socket:\[(\d+)\]$/.exec(target);
      if (socket && inodes.has(socket[1])) {
        owners.add(Number.parseInt(entry, 10));
        break;
      }
    }
  }
  return [...owners];
}

/** Inodes of the LISTEN (state 0A) sockets on `port` in a /proc/net/tcp or tcp6 table. Pure and exported for tests. */
export function parseProcNetTcpListenInodes(table: string, port: number): string[] {
  const portHex = port.toString(16).toUpperCase().padStart(4, '0');
  const inodes: string[] = [];
  // Columns: sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid timeout inode
  for (const line of table.split(/\r?\n/).slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10) continue;
    const localPort = fields[1].split(':').pop()?.toUpperCase();
    if (localPort === portHex && fields[3] === '0A' && fields[9] !== '0') inodes.push(fields[9]);
  }
  return inodes;
}

/**
 * Full command line of a POSIX process, or null when it cannot be read. Linux
 * reads /proc/<pid>/cmdline, joined as readLinuxProcessTableWithNames does:
 * BusyBox `ps` has no `-p` and no `command` field, so the `ps` read always
 * failed there and no wedged worker was ever reclaimed (#5098). Exported for tests.
 */
export async function readPosixCommandLine(pid: number, capMs?: number): Promise<string | null> {
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf-8').split('\0').filter(Boolean).join(' ') || null;
    } catch {
      return null;
    }
  }
  try {
    const result = await execFileAsync('ps', ['-p', String(pid), '-o', 'command='], { timeout: cappedTimeoutMs(5_000, capMs) });
    const cmdline = result.stdout.trim();
    return cmdline.length > 0 ? cmdline : null;
  } catch {
    return null;
  }
}

/**
 * Parse `netstat -ano` output for every process LISTENING on `port`.
 *
 * Pure and exported for tests: feed it a captured netstat transcript and
 * assert on the parsed owners without touching the real process table.
 */
export function parseNetstatListeningPids(netstatOutput: string, port: number): number[] {
  const pids = new Set<number>();
  const addressSuffix = `:${port}`;
  for (const rawLine of netstatOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    // Proto LocalAddress ForeignAddress State PID
    if (!/^TCP\b/i.test(line)) continue;
    const fields = line.split(/\s+/);
    const localAddress = fields[1];
    if (!localAddress?.endsWith(addressSuffix)) continue;
    // Windows translates the state (ABHÖREN in German). Only a listener has no peer, port 0.
    if (!fields[2]?.endsWith(':0')) continue;
    const pid = Number.parseInt(fields[4] ?? '', 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(pid);
  }
  return [...pids];
}

export type WorkerPortReclaimResult =
  | { reclaimed: true; killedPids: number[] }
  | {
      reclaimed: false;
      reason:
        | 'no-owned-worker'
        | 'netstat-unreadable'
        | 'kill-failed' // a tree-kill genuinely failed
        | 'still-bound' // everything reclaimable was killed, port stayed bound
        // Wedged-worker path refusals — our worker is alive but not provably wedged:
        | 'owner-booting' // inside its boot/migration grace (pid-file age)
        | 'owner-responding' // answered a health re-probe
        | 'owner-progressing' // silent, but its heartbeat is fresh: slow, not dead
        | 'owner-identity-mismatch' // start token or command line is not our worker
        | 'out-of-budget'; // a caller's hook deadline leaves too little to finish (RECLAIM_MIN_BUDGET_MS)
      killedPids?: number[];
    };

interface KillTreeOptions {
  requireStartToken?: boolean;
  expectedStartToken?: string | null;
  signalMode: 'immediate' | 'graceful';
}

/** Start token and command line of one live PID, read as a single observation. */
export interface ProcessIdentity {
  startToken: string | null;
  cmdline: string | null;
}

/** A claude-mem worker daemon's command line names its bundle. */
const WORKER_CMDLINE_PATTERN = /worker-service/i;
// A heartbeat fallback must identify the actual daemon, never a hook or
// another process with "worker-service" somewhere in an argument.
const DAEMON_COMMAND = /(?:^|[\\/\s"])worker-service\.cjs"?\s+--daemon(?:\s|$)/i;

/** Health re-probes before a wedged verdict: two probes, spaced apart. */
const WEDGED_HEALTH_PROBE_TIMEOUT_MS = 1_500;
const WEDGED_HEALTH_PROBE_SPACING_MS = 1_000;

/**
 * A caller spending a hook deadline (the UserPromptSubmit session-init, whose
 * host kills it at 15 s) gets a reclaim only when one can finish in time:
 * - before anything runs, RECLAIM_MIN_BUDGET_MS must be left: the two spaced
 *   health probes at full length (a probe cut short would read a slow but
 *   healthy worker as wedged) plus a tree-kill;
 * - before any kill, RECLAIM_KILL_BUDGET_MS must still be left (taskkill /T /F
 *   allows itself 5 s; a POSIX graceful kill settles 500 ms);
 * - every process read is cut to what is left, and a read cut short refuses
 *   to kill, like any unreadable owner list or process table.
 * Otherwise the reclaim declines with 'out-of-budget' and the next launcher
 * without a deadline (the MCP server, SessionStart, the daemon gate) does it.
 */
const RECLAIM_KILL_BUDGET_MS = 5_500;

/**
 * After the legacy Chroma kills, netstat can keep listing the dead owner PID
 * for a moment: `taskkill /F` ends processes with TerminateProcess, which is
 * asynchronous, so the socket is released after taskkill returns (#7276). A
 * dead PID in netstat is not proof the port is free, because reclaim runs only
 * after a bind already failed with EADDRINUSE, and a live process that
 * inherited the socket still holds it. So the port counts as reclaimed only
 * when a real bind succeeds within this wait. It reuses the 1 s bound of
 * TASKKILL_PARTIAL_FAILURE_SETTLE_MS in kill-process-tree.ts, which exists to
 * outlast the same asynchronous teardown; no measurement backs either number.
 */
const DEAD_OWNER_SOCKET_RELEASE_WAIT_MS = 1_000;
/** Spacing between bind probes in that wait: each probe is one local bind and close. */
const DEAD_OWNER_SOCKET_RELEASE_POLL_MS = 100;
const RECLAIM_MIN_BUDGET_MS = 2 * WEDGED_HEALTH_PROBE_TIMEOUT_MS + WEDGED_HEALTH_PROBE_SPACING_MS + RECLAIM_KILL_BUDGET_MS;

/**
 * Injectable seams for tests. Defaults are the real Windows implementations;
 * the suite injects fakes to exercise every decision branch on every CI
 * platform (the real netstat/CIM/taskkill path is covered by the Windows
 * integration gate). `capMs` on a read is what is left of the caller's
 * deadline (see RECLAIM_MIN_BUDGET_MS), or undefined without one.
 */
export interface WorkerPortReclaimDeps {
  isWin32?: () => boolean;
  listOwners?: (port: number, capMs?: number) => Promise<number[] | null>;
  readTable?: (capMs?: number) => Promise<WindowsProcessRow[] | null>;
  killTree?: (pid: number, options: KillTreeOptions) => Promise<void>;
  /** The live worker our PID file claims (start-token verified), or null. */
  readOwnedWorker?: () => PidInfo | null;
  /** One bounded /api/health probe; true when the worker answered. */
  probeHealth?: (port: number) => Promise<boolean>;
  /** Start token + command line of `pid`, read together. */
  readIdentity?: (pid: number, capMs?: number) => Promise<ProcessIdentity>;
  /** Minimum worker age (seconds) before a silent worker may count as wedged. */
  minOwnerAgeSeconds?: number;
  /** The worker's own liveness heartbeat, or null when it has written none (or it is unreadable). */
  readHeartbeat?: () => WorkerHeartbeat | null;
  /** A heartbeat younger than this (ms) means the worker's event loop still turns. */
  heartbeatStaleMs?: number;
  /** A fresh heartbeat spares the worker only if it finished an HTTP response within this long (ms). */
  maxSilentProtectionMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Deadline (read with `now`) of a caller spending a hook budget; absent or null for none. */
  deadlineAt?: number | null;
  /** One bounded bind probe of `port` (probePortBind by default). */
  probeBind?: (port: number, capMs?: number) => Promise<PortBindProbe>;
}

interface WedgedReclaimDeps {
  listOwners: (port: number) => Promise<number[] | null>;
  killTree: (pid: number, options: KillTreeOptions) => Promise<void>;
  readOwnedWorker: () => PidInfo | null;
  probeHealth: (port: number) => Promise<boolean>;
  readIdentity: (pid: number) => Promise<ProcessIdentity>;
  minOwnerAgeSeconds: number;
  readHeartbeat: () => WorkerHeartbeat | null;
  heartbeatStaleMs: number;
  maxSilentProtectionMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** False when a kill could no longer finish inside the caller's deadline. */
  hasKillBudget: () => boolean;
}

/**
 * Reclaim a worker of OURS that has wedged: the PID file names a live process
 * meant to own `port`, but /health has been unreachable for the caller's whole
 * wait (both launchers reach reclaim only after waitForHealth timed out). A
 * worker spinning at 100% CPU — e.g. stuck in a provider quota cooldown
 * (#4127) — stops answering /health while it still holds the port and its PID
 * file, and ignores SIGTERM. Returns null if this install has no live worker
 * that owns the port.
 *
 * Killing a live process from a spawn path needs evidence, all of it gathered
 * before anything is signalled:
 *   1. Age: the PID file's startedAt is older than the wedged-uptime grace
 *      (CLAUDE_MEM_WEDGED_WORKER_UPTIME_S). A booting or migrating worker can
 *      block its event loop for seconds; the daemon duplicate gate waits only
 *      ~3s, so without this a slow boot would be killed, and killed again.
 *   2. Silence: two /api/health re-probes, spaced apart, both fail. The
 *      verdict never rests on a single timeout or on how long a caller waited.
 *   3. Identity: the PID is a LISTEN owner of this port, it still carries the
 *      start token our PID file recorded, and its command line is a
 *      claude-mem worker (the command-line check comes from quinnmacro's
 *      #3408). That token is handed to killProcessTree, which revalidates it
 *      before every signal, so a PID reissued mid-reclaim is never signalled.
 */
async function reclaimWedgedOwnedWorker(
  port: number,
  deps: WedgedReclaimDeps,
): Promise<WorkerPortReclaimResult | null> {
  const primary = deps.readOwnedWorker();
  // Only reclaim uses the secondary record. It never grants authority to
  // installers, version switching, cache pruning or an unconditional stop.
  const fallback = primary === null ? heartbeatOwner(deps.readHeartbeat()) : null;
  const owned = primary ?? fallback;
  if (owned === null || owned.port !== port) return null;
  const refuse = (
    reason: 'owner-booting' | 'owner-responding' | 'owner-progressing' | 'owner-identity-mismatch' | 'netstat-unreadable' | 'out-of-budget',
    details: Record<string, unknown> = {},
  ): WorkerPortReclaimResult => {
    logger.info('PROCESS', 'Wedged-worker reclaim declined', { port, pid: owned.pid, reason, ...details });
    return { reclaimed: false, reason, killedPids: [] };
  };

  const ageSeconds = (deps.now() - Date.parse(owned.startedAt)) / 1000;
  if (!Number.isFinite(ageSeconds) || ageSeconds < deps.minOwnerAgeSeconds) {
    return refuse('owner-booting', { ageSeconds, minOwnerAgeSeconds: deps.minOwnerAgeSeconds });
  }

  for (let probe = 0; probe < 2; probe++) {
    if (probe > 0) await deps.sleep(WEDGED_HEALTH_PROBE_SPACING_MS);
    if (await deps.probeHealth(port)) return refuse('owner-responding');
  }

  const listeners = await deps.listOwners(port);
  if (listeners === null) return refuse('netstat-unreadable');
  if (!listeners.includes(owned.pid)) {
    logger.info('PROCESS', 'Wedged-worker reclaim declined: our worker does not own the port', {
      port,
      pid: owned.pid,
      listeners,
    });
    return null;
  }

  // Silence is not death. Under on-access antivirus a worker's event loop can
  // be held in slow synchronous file opens (traced up to 2 s each), and a held
  // loop misses health probes. After one such reclaim the restart re-ran the
  // backfill, and health came back about 9 minutes after the kill. The worker
  // publishes its own heartbeat: a timer (which runs only when the loop turns)
  // stamps beatAtMs, and lastResponseAtMs is when it last finished any HTTP
  // response. A fresh beat alone cannot tell a slow worker from one whose loop
  // turns while every request hangs, so it spares the worker only while that
  // worker has finished a response within maxSilentProtectionMs. The worker
  // writes both fields, so a recovery resets the window by itself and no hook
  // keeps state of its own. A heartbeat from another pid (an earlier run), or
  // none at all (an older worker), keeps the previous verdict.
  const heartbeat = deps.readHeartbeat();
  if (heartbeat !== null && heartbeat.pid === owned.pid) {
    const nowMs = deps.now();
    const heartbeatAgeMs = Math.max(0, nowMs - heartbeat.beatAtMs);
    const sinceLastResponseMs = Math.max(0, nowMs - heartbeat.lastResponseAtMs);
    if (heartbeatAgeMs < deps.heartbeatStaleMs) {
      if (sinceLastResponseMs < deps.maxSilentProtectionMs) {
        return refuse('owner-progressing', {
          heartbeatAgeMs: Math.round(heartbeatAgeMs),
          sinceLastResponseMs: Math.round(sinceLastResponseMs),
        });
      }
      logger.warn('PROCESS', 'Worker finished no response within the protection window despite a fresh liveness heartbeat', {
        port,
        pid: owned.pid,
        sinceLastResponseMs: Math.round(sinceLastResponseMs),
        maxSilentProtectionMs: deps.maxSilentProtectionMs,
      });
    }
  }

  const identity = await deps.readIdentity(owned.pid);
  if (fallback) {
    // The first heartbeat may be stale. A successor or another listener
    // appearing during the probes invalidates that observation. No legacy
    // token tolerance or missing-token exception on this path.
    const lastBeat = deps.readHeartbeat();
    const latest = heartbeatOwner(lastBeat);
    if (listeners.length !== 1 || !identity.cmdline || !DAEMON_COMMAND.test(identity.cmdline)
      || identity.startToken !== fallback.startToken || latest?.startToken !== fallback.startToken
      || latest?.pid !== fallback.pid || latest?.port !== port || latest.startedAt !== fallback.startedAt
      || lastBeat?.beatAtMs !== heartbeat?.beatAtMs || deps.readOwnedWorker() !== null) return refuse('owner-identity-mismatch');
  }
  // isSameProcessStartToken, not ===: a PID file written before the UTC pin
  // (#5311) holds a local-time token no pinned read can reproduce. A skew of a
  // possible UTC offset must fall through to the command-line check below
  // instead of refusing as owner-identity-mismatch — which is exactly the
  // recycle deadlock this module exists to break.
  const tokenMismatch = owned.startToken !== undefined
    && identity.startToken !== null
    && !isSameProcessStartToken(identity.startToken, owned.startToken);
  if (tokenMismatch || identity.cmdline === null || !WORKER_CMDLINE_PATTERN.test(identity.cmdline)) {
    return refuse('owner-identity-mismatch', { tokenMismatch, hasCmdline: identity.cmdline !== null });
  }
  if (!deps.hasKillBudget()) return refuse('out-of-budget');

  logger.warn('PROCESS', 'Reclaiming wedged worker: past its boot grace, silent on two health probes, and still holding the port', {
    port,
    pid: owned.pid,
    ageSeconds: Math.round(ageSeconds),
  });

  try {
    // Graceful: SIGTERM, a settle, then SIGKILL. A worker that ignores SIGTERM
    // (the 100% CPU wedge) still dies on the uncatchable SIGKILL, and the
    // tree-kill also reaps its children.
    // A signal shutdown never spawns a successor (worker-shutdown.ts), so this
    // runs no restart handoff.
    await deps.killTree(owned.pid, {
      // No token at all → undefined, so killProcessTree self-captures at entry
      // and still revalidates across its own awaits.
      expectedStartToken: identity.startToken ?? owned.startToken ?? undefined,
      ...(fallback ? { requireStartToken: true } : {}),
      signalMode: 'graceful',
    });
  } catch (error) {
    logger.error(
      'PROCESS',
      'Wedged-worker reclaim tree-kill failed',
      { port, pid: owned.pid },
      error instanceof Error ? error : new Error(String(error))
    );
    return { reclaimed: false, reason: 'kill-failed', killedPids: [] };
  }

  const after = await deps.listOwners(port);
  if (after !== null && after.length === 0) {
    // A SIGKILLed worker never deletes its own PID file, and until the system
    // has reaped it the PID still reads as alive with the same start token. The
    // replacement would take that record for a running worker and refuse to
    // start (#8128). Only the killed worker's record goes, never a successor's.
    removeOwnedPidFile(paths.workerPid(), owned.pid);
    logger.info('PROCESS', 'Wedged worker reclaimed — port is free again', { port, killedPids: [owned.pid] });
    return { reclaimed: true, killedPids: [owned.pid] };
  }
  logger.warn('PROCESS', 'Wedged-worker reclaim killed the worker but the port is still bound', {
    port,
    pid: owned.pid,
    stillOwnedBy: after,
  });
  return { reclaimed: false, reason: 'still-bound', killedPids: [owned.pid] };
}

/**
 * Default identity read: the start token, then the command line, then the
 * token again. If the PID was reissued while the command line was being read,
 * that command line belongs to another process and must not vouch for this
 * one, so both fields come back null.
 */
async function readProcessIdentity(
  pid: number,
  isWin32: boolean,
  readTable: (capMs?: number) => Promise<WindowsProcessRow[] | null>,
  capMs?: number,
): Promise<ProcessIdentity> {
  const startToken = captureProcessStartToken(pid);
  const cmdline = isWin32
    ? (await readTable(capMs))?.find(row => row.pid === pid)?.cmdline ?? null
    : await readPosixCommandLine(pid, capMs);
  if (!isSameProcess(pid, startToken)) return { startToken: null, cmdline: null };
  return { startToken, cmdline };
}

const LEGACY_CHROMA_PROCESS = /^(?:uvx?|python[\d.]*|chroma[-_]mcp)(?:\.exe)?$/i;

function isLegacyChromaSidecar(row: WindowsProcessRow): boolean {
  return Boolean(row.startToken && row.cmdline && LEGACY_CHROMA_PROCESS.test(row.name)
    && /\bchroma[-_]mcp\b/i.test(row.cmdline));
}

export function namesLocalChromaStore(row: WindowsProcessRow): boolean {
  // The former local sidecar put its store path last in the command line.
  const dataDir = /(?:^|\s)--data-dir\s+(?:"([^"]+)"|(\S+))\s*$/i.exec(row.cmdline ?? '');
  const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return dataDir !== null && normalize(dataDir[1] ?? dataDir[2]) === normalize(join(DATA_DIR, 'chroma'));
}

function legacyChromaListenerTargets(table: WindowsProcessRow[], owners: number[]): WindowsProcessRow[] {
  const rows = new Map(table.map(row => [row.pid, row]));
  const deadOwners = new Set(owners);
  const targets = new Map<number, WindowsProcessRow>();
  for (const row of table) {
    if (!isLegacyChromaSidecar(row)) continue;
    const local = namesLocalChromaStore(row);
    if (!local && !/(?:^|\s)--client-type\s+http(?:\s|$)/i.test(row.cmdline ?? '')) continue;
    // A surviving uv/uvx chain identifies its dead socket owner and the
    // highest process to terminate. A remote sidecar needs this chain.
    let root = row;
    const seen = new Set([root.pid]);
    while (!deadOwners.has(root.ppid)) {
      const parent = rows.get(root.ppid);
      // CIM creation tokens sort chronologically. A newer process reused the PPID.
      if (!parent?.startToken || parent.startToken > root.startToken! ||
          !/^uvx?(?:\.exe)?$/i.test(parent.name) || seen.has(parent.pid)) break;
      root = parent;
      seen.add(root.pid);
    }
    if (deadOwners.has(root.ppid)) targets.set(root.pid, root);
    else if (local) targets.set(row.pid, row);
  }
  return [...targets.values()];
}

/** Reclaim a proven worker listener within the launcher's remaining budget. */
export async function reclaimUnresponsiveWorkerPort(
  port: number,
  deps: WorkerPortReclaimDeps = {}
): Promise<WorkerPortReclaimResult> {
  const isWin32 = deps.isWin32 ?? (() => process.platform === 'win32');
  const now = deps.now ?? Date.now;
  const deadlineAt = deps.deadlineAt ?? null;
  const lacksBudget = (needMs: number): boolean => deadlineAt !== null && deadlineAt - now() < needMs;
  // What is left of the caller's deadline caps every process read (see RECLAIM_MIN_BUDGET_MS).
  const readCapMs = (): number | undefined => (deadlineAt === null ? undefined : Math.max(1, deadlineAt - now()));
  if (lacksBudget(RECLAIM_MIN_BUDGET_MS)) {
    logger.info('PROCESS', 'Port reclaim skipped: not enough of the hook budget is left to finish one', {
      port,
      remainingMs: readCapMs(),
      neededMs: RECLAIM_MIN_BUDGET_MS,
    });
    return { reclaimed: false, reason: 'out-of-budget', killedPids: [] };
  }

  const readOwners = deps.listOwners
    ?? ((p: number, capMs?: number) => (isWin32()
      ? listListeningOwnerPids(p, capMs)
      : process.platform === 'linux'
        ? Promise.resolve(listListeningOwnerPidsLinux(p))
        : listListeningOwnerPidsPosix(p, capMs)));
  const listOwners = (p: number) => readOwners(p, readCapMs());
  const readProcessTable = deps.readTable ?? readWindowsProcessTableWithNames;
  const killTree = deps.killTree ?? ((pid, options) => killProcessTree(pid, options));
  const readIdentity = deps.readIdentity
    ?? ((pid: number, capMs?: number) => readProcessIdentity(pid, isWin32(), readProcessTable, capMs));

  const wedged = await reclaimWedgedOwnedWorker(port, {
    listOwners,
    killTree,
    readOwnedWorker: deps.readOwnedWorker ?? readOwnedWorkerPidInfo,
    probeHealth: deps.probeHealth ?? ((p: number) => waitForHealth(p, WEDGED_HEALTH_PROBE_TIMEOUT_MS)),
    readIdentity: (pid: number) => readIdentity(pid, readCapMs()),
    minOwnerAgeSeconds: deps.minOwnerAgeSeconds ?? readWedgedWorkerUptimeSeconds(),
    readHeartbeat: deps.readHeartbeat ?? (() => readWorkerHeartbeat()),
    heartbeatStaleMs: deps.heartbeatStaleMs ?? readWorkerHeartbeatStaleMs(),
    maxSilentProtectionMs: deps.maxSilentProtectionMs ?? MAX_SILENT_PROTECTION_MS,
    now,
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))),
    hasKillBudget: () => !lacksBudget(RECLAIM_KILL_BUDGET_MS),
  });
  if (wedged !== null) return wedged;

  const noOwnedWorker: WorkerPortReclaimResult = { reclaimed: false, reason: 'no-owned-worker', killedPids: [] };
  if (!isWin32()) return noOwnedWorker;
  const owners = await listOwners(port);
  if (owners === null) return { reclaimed: false, reason: 'netstat-unreadable', killedPids: [] };
  if (owners.length === 0 || owners.some(isPidAlive)) return noOwnedWorker;

  // Windows can still report the dead PID while a legacy child holds the
  // inherited socket. Match the local store or a surviving remote Chroma chain.
  const table = await readProcessTable(readCapMs());
  const targets = table ? legacyChromaListenerTargets(table, owners) : [];
  if (!targets.length || owners.some(isPidAlive)) return noOwnedWorker;

  const killedPids: number[] = [];
  for (const target of targets) {
    if (lacksBudget(RECLAIM_KILL_BUDGET_MS)) return { reclaimed: false, reason: 'out-of-budget', killedPids };
    try {
      logger.warn('PROCESS', 'Reclaiming a legacy Chroma listener', { port, pid: target.pid });
      await killTree(target.pid, { expectedStartToken: target.startToken, signalMode: 'immediate' });
      killedPids.push(target.pid);
    } catch (error) {
      logger.error('PROCESS', 'Legacy Chroma listener reclaim failed', { port, pid: target.pid },
        error instanceof Error ? error : undefined);
      return { reclaimed: false, reason: 'kill-failed', killedPids };
    }
  }
  const remaining = await listOwners(port);
  if (remaining === null || remaining.some(isPidAlive)) {
    logger.warn('PROCESS', 'Legacy Chroma reclaim killed its targets but a live process still holds the port', {
      port, killedPids, stillOwnedBy: remaining,
    });
    return { reclaimed: false, reason: 'still-bound', killedPids };
  }
  if (remaining.length === 0) return { reclaimed: true, killedPids };

  // Windows can keep listing the dead owner after the kill. Only dead PIDs are
  // listed, so trust a real bind, not process liveness.
  const probeBind = deps.probeBind ?? ((p: number, capMs?: number) => probePortBind(p, capMs));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const waitUntil = now() + DEAD_OWNER_SOCKET_RELEASE_WAIT_MS;
  for (;;) {
    const probe = await probeBind(port, readCapMs());
    if (probe.occupancy === 'free') {
      logger.info('PROCESS', 'Legacy Chroma listener reclaimed: the port binds again', { port, killedPids });
      return { reclaimed: true, killedPids };
    }
    if (now() >= waitUntil || lacksBudget(DEAD_OWNER_SOCKET_RELEASE_POLL_MS)) {
      logger.warn('PROCESS', 'Port is still bound after the legacy Chroma reclaim, although netstat lists only dead owners. '
        + 'A live process that inherited the socket handle (for example a child of the old worker) still owns it. '
        + 'Run `npx claude-mem doctor` to see which process owns the port.', {
        port, killedPids, deadOwners: remaining, lastProbe: probe.occupancy,
      });
      return { reclaimed: false, reason: 'still-bound', killedPids };
    }
    await sleep(DEAD_OWNER_SOCKET_RELEASE_POLL_MS);
  }
}

export const WORKER_HEARTBEAT_INTERVAL_MS = 5_000;
export const WORKER_HEARTBEAT_STALE_DEFAULT_MS = 120_000;
const WORKER_HEARTBEAT_STALE_BOUNDS_MS = { min: 10_000, max: 3_600_000 } as const;

/**
 * CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS from the environment, else settings.json,
 * else the default. Hooks are short processes, so each reclaim reads it afresh.
 */
export function readWorkerHeartbeatStaleMs(
  env: NodeJS.ProcessEnv = process.env,
  settingsPath: string = USER_SETTINGS_PATH,
): number {
  const raw = env.CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS
    ?? SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true }).CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value)
    && value >= WORKER_HEARTBEAT_STALE_BOUNDS_MS.min
    && value <= WORKER_HEARTBEAT_STALE_BOUNDS_MS.max
    ? value
    : WORKER_HEARTBEAT_STALE_DEFAULT_MS;
}

/**
 * A fresh liveness heartbeat spares a silent worker only while it has finished
 * an HTTP response within this long: a worker with no completed response for
 * 10 minutes is judged as before, whatever its heartbeat says.
 */
export const MAX_SILENT_PROTECTION_MS = 600_000;

/** What the worker publishes about itself. Only the worker ever writes it. */
export interface WorkerHeartbeat extends Partial<Pick<PidInfo, 'port' | 'startedAt' | 'startToken'>> {
  /** The worker process that wrote it; a heartbeat from any other pid is ignored. */
  pid: number;
  /** When the heartbeat timer last ran (ms epoch). Fresh means the event loop turns. */
  beatAtMs: number;
  /** When the worker last finished an HTTP response (ms epoch), or when it started if it has finished none. */
  lastResponseAtMs: number;
}

// Legacy beats continue to protect slow workers but confer no kill authority.
function heartbeatOwner(beat: WorkerHeartbeat | null): PidInfo | null {
  if (!beat || !Number.isSafeInteger(beat.pid) || beat.pid <= 0
    || typeof beat.port !== 'number' || !Number.isInteger(beat.port) || beat.port < 1 || beat.port > 65535
    || typeof beat.startToken !== 'string' || !beat.startToken.trim()
    || typeof beat.startedAt !== 'string' || !(Date.parse(beat.startedAt) <= beat.beatAtMs)) return null;
  return { pid: beat.pid, port: beat.port, startToken: beat.startToken, startedAt: beat.startedAt };
}

/** The worker's heartbeat, or null when there is none or it does not parse as one. */
export function readWorkerHeartbeat(heartbeatPath: string = paths.workerHeartbeat()): WorkerHeartbeat | null {
  try {
    const parsed = JSON.parse(readFileSync(heartbeatPath, 'utf8')) as Partial<WorkerHeartbeat> | null;
    if (parsed
      && Number.isSafeInteger(parsed.pid)
      && Number.isFinite(parsed.beatAtMs)
      && Number.isFinite(parsed.lastResponseAtMs)) {
      return { ...heartbeatOwner(parsed as WorkerHeartbeat), pid: parsed.pid!, beatAtMs: parsed.beatAtMs!, lastResponseAtMs: parsed.lastResponseAtMs! };
    }
  } catch {
    // No heartbeat yet (an older worker, or before the first beat).
  }
  return null;
}

export interface WorkerHeartbeatOptions {
  owner?: PidInfo;
  /** Only the listening worker may replace its missing record. */
  pidFilePath?: string;
  isShuttingDown?: () => boolean;
  /** When the worker last finished an HTTP response (ms epoch), or null if it has finished none. */
  readLastResponseAtMs: () => number | null;
  heartbeatPath?: string;
  intervalMs?: number;
  pid?: number;
  now?: () => number;
}

/**
 * Publish the heartbeat from an unref'd timer. The timer fires only when the
 * event loop turns, so beatAtMs measures progress. Each beat writes a temp
 * file and renames it over the heartbeat, so a hook never reads a torn one.
 * The write is async (a thread-pool thread waits on a slow filesystem, not
 * the loop), and a failed write is ignored: a missing or stale heartbeat only
 * restores the old verdict.
 */
export function startWorkerHeartbeat(options: WorkerHeartbeatOptions): () => void {
  const heartbeatPath = options.heartbeatPath ?? paths.workerHeartbeat();
  const pid = options.pid ?? process.pid;
  const now = options.now ?? Date.now;
  const startedAtMs = now();
  // Keep writes ordered even on a slow filesystem.
  let writing = false;
  let stopped = false;
  const beat = () => {
    if (writing) return;
    writing = true;
    const owner = options.owner;
    const heartbeat: WorkerHeartbeat = {
      ...(owner?.pid === pid && owner.startToken ? { port: owner.port, startedAt: owner.startedAt, startToken: owner.startToken } : {}),
      pid,
      beatAtMs: now(),
      lastResponseAtMs: options.readLastResponseAtMs() ?? startedAtMs,
    };
    // Never reopen a previous temp file. It may have been linked to
    // worker.pid just before a failed heartbeat rename or a crash.
    const tmpPath = `${heartbeatPath}.${pid}.${randomUUID()}.tmp`;
    void fsPromises.writeFile(tmpPath, JSON.stringify(heartbeat), { flag: 'wx', mode: 0o600 })
      .then(async () => {
        // Old launchers can mistake a UTC-prefixed token for PID reuse and
        // unlink a healthy daemon's record. Publish only into an empty name.
        // linkSync is exclusive and exposes a complete record in one step.
        // The heartbeat is replaced by rename, never modified in place.
        const pidFile = options.pidFilePath;
        if (pidFile && pid === process.pid && heartbeat.startToken && options.isShuttingDown) {
          try {
            await fsPromises.lstat(pidFile);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !stopped && !options.isShuttingDown()) {
              try {
                linkSync(tmpPath, pidFile);
              } catch {
                // A successor won, or hard links are unavailable. Keep the beat.
              }
            }
          }
        }
        await fsPromises.rename(tmpPath, heartbeatPath);
      })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') return fsPromises.unlink(tmpPath).catch(() => {});
      })
      .finally(() => { writing = false; });
  };
  beat();
  const timer = setInterval(beat, options.intervalMs ?? WORKER_HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); };
}
