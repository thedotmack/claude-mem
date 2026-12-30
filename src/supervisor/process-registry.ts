import { ChildProcess, spawnSync } from 'child_process';
import { commandInvocation, spawnHidden } from '../shared/spawn.js';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { logger } from '../utils/logger.js';
import { writeJsonFileAtomic } from '../shared/atomic-json.js';
import { sanitizeEnv } from './env-sanitizer.js';
import { ensureDir, OBSERVER_SESSIONS_DIR, paths } from '../shared/paths.js';
// Moved to shared/ so kill-process-tree.ts can use it without closing an
// import cycle (process-registry already imports kill-process-tree). Re-exported
// here so every existing caller keeps its import path.
import { captureProcessName, captureProcessStartTimeMs, captureProcessStartToken, isSameProcess, isSameProcessName, isSameProcessStartToken, normalizeProcessName } from '../shared/process-identity.js';
export { captureProcessName, captureProcessStartToken, isSameProcess, isSameProcessName, isSameProcessStartToken, normalizeProcessName };
import { collectProcessGroupMembers, killProcessTree, type ProcessGroupMember } from '../shared/kill-process-tree.js';

const REAP_SESSION_SIGTERM_TIMEOUT_MS = 5_000;
const REAP_SESSION_SIGKILL_TIMEOUT_MS = 1_000;

const DEFAULT_REGISTRY_PATH = paths.supervisorRegistry();

// Linux gives the boot time that start times count from in whole seconds, so a start time read there can be off by one.
// The second is doubled for a clock corrected between the two reads.
const START_TIME_TOLERANCE_MS = 2_000;

export interface ManagedProcessInfo {
  pid: number;
  type: string;
  sessionId?: string | number;
  startedAt: string;
  pgid?: number;
}

export interface ManagedProcessRecord extends ManagedProcessInfo {
  id: string;
}

interface PersistedRegistry {
  processes: Record<string, ManagedProcessInfo>;
}

/**
 * Optional reporter for a supervisor-registry persist failure. process-registry
 * lives under src/supervisor/, which must not import src/services/ (telemetry) —
 * so, exactly like logger.setErrorSink, the worker injects a reporter at startup
 * that forwards to captureEvent. Absent (tests, CLI, telemetry off) it is a
 * no-op, so a persist failure still degrades cleanly without telemetry.
 */
export type RegistryDegradedReporter = (info: { errorCategory: string }) => void;
let degradedReporter: RegistryDegradedReporter | null = null;

/** Installs (or clears, with null) the persist-failure reporter. Never throws. */
export function setRegistryDegradedReporter(reporter: RegistryDegradedReporter | null): void {
  degradedReporter = reporter;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid < 0) return false;
  if (pid === 0) return false;

  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM') return true;
      logger.debug('SYSTEM', 'PID check failed', { pid, code });
      return false;
    }
    logger.warn('SYSTEM', 'PID check threw non-Error', { pid, error: String(error) });
    return false;
  }
}

/**
 * Whether the process group `processGroupId` still has a process in it that has not exited.
 *
 * kill(2) with signal 0 to the group answers first: ESRCH, no process at all is left in it. Any other answer can come
 * from zombies alone: processes that have exited and that their parent has not collected. Linux counts them as
 * processes it may signal, and macOS answers EPERM for a group left with nothing else (both seen with real processes).
 * A zombie runs nothing and writes nothing, and no signal ends it. Its parent may never collect it: a container's PID 1
 * that does not reap the orphans it adopts (a worker run as PID 1 with no init, under Bun or Node, does not). So the
 * process table decides (collectProcessGroupMembers): the group has processes while it lists one of them that has not
 * exited. When it lists none of them, kill(2)'s answer stands: they exited between the two reads, which the next look
 * sees, or the table could not be read, which its reader logs at WARN. EPERM from a group with processes that have not
 * exited means some are left that this process may not signal.
 *
 * Only a look that kill(2) does not answer with ESRCH reads the table, and that read is the whole table: one ps(1) run on
 * macOS, about 25 ms with 710 processes, and a /proc scan on Linux, about 4 to 6 ms with 600 (measured under Bun and
 * Node). Its callers look again every PROCESS_EXIT_POLL_INTERVAL_MS while processes are left in a group they watch.
 *
 * A read that lists only processes that have exited is read once more before it is believed. On Linux the table is read
 * as a list of process ids and then one process at a time, so a process can start a child after the list was taken and
 * exit before its own line is read: that read shows the parent as exited and does not list the child, which may still be
 * running. Every process the first read listed had exited before the second read began, and a process that has exited
 * starts nothing, so a second read that lists no process the first did not, and none that has not exited, means none is
 * left. A second read that lists nothing at all is not believed either: the next look asks kill(2) again.
 *
 * While any process is left in a group, a zombie too, the system gives its id to no new process or group (POSIX), so a
 * group a caller has watched since it was made is still that group.
 *
 * `readGroupMembers` reads the table; tests pass their own reads in its place.
 */
export async function processGroupHasProcessesThatHaveNotExited(
  processGroupId: number,
  readGroupMembers: (processGroupId: number) => Promise<ProcessGroupMember[]> = collectProcessGroupMembers,
): Promise<boolean> {
  try {
    process.kill(-processGroupId, 0);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
  }
  const members = await readGroupMembers(processGroupId);
  if (members.length === 0 || members.some(member => !member.hasExited)) return true;
  const idsOfMembersThatHadExited = new Set(members.map(member => member.pid));
  const membersReadAgain = await readGroupMembers(processGroupId);
  return membersReadAgain.length === 0
    || membersReadAgain.some(member => !member.hasExited || !idsOfMembersThatHadExited.has(member.pid));
}

/**
 * How often waitForExit, and the waits like it, look again for the processes they wait on. 100 ms has been the
 * supervisor's interval since it was added (#1370); no measurement behind it is recorded.
 */
export const PROCESS_EXIT_POLL_INTERVAL_MS = 100;

// Poll until no record is running or the timeout elapses: by default a record runs while its pid is alive. Shared by the
// reapSession wait phase and shutdown.ts's SIGTERM grace period.
export async function waitForExit<RecordWaitedOn extends ManagedProcessRecord>(
  records: RecordWaitedOn[],
  timeoutMs: number,
  isRunning: (record: RecordWaitedOn) => boolean | Promise<boolean> = record => isPidAlive(record.pid),
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await Promise.all(records.map(record => isRunning(record)))).includes(true)) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, PROCESS_EXIT_POLL_INTERVAL_MS));
  }
}

export interface PidInfo {
  pid: number;
  port: number;
  startedAt: string;
  startToken?: string;
}

export function verifyPidFileOwnership(info: PidInfo | null): info is PidInfo {
  if (!info) return false;
  if (!isPidAlive(info.pid)) return false;

  if (!info.startToken) return true;

  const currentToken = captureProcessStartToken(info.pid);
  if (currentToken === null) return true;

  const match = isSameProcessStartToken(currentToken, info.startToken);
  if (!match) {
    logger.debug('SYSTEM', 'verifyPidFileOwnership: start-token mismatch (PID reused)', {
      pid: info.pid,
      stored: info.startToken,
      current: currentToken
    });
  } else if (currentToken !== info.startToken) {
    // The record carries a pre-UTC-pin local-time token (#5311) that differs
    // from the pinned read by a possible UTC offset, so both name one start
    // instant. One-time migration only — this record is rewritten with a
    // pinned token on the next worker start.
    logger.debug('SYSTEM', 'verifyPidFileOwnership: pre-UTC-pin start token accepted (differs by a UTC offset)', {
      pid: info.pid,
      stored: info.startToken,
      current: currentToken
    });
  }
  return match;
}

/**
 * How a token-less worker PID record is checked against the live process.
 * Injectable so the Linux branch can be tested on every platform.
 */
export interface WorkerCommandLineProbe {
  platform: NodeJS.Platform;
  readCommandLine(pid: number): string;
}

const LIVE_WORKER_COMMAND_LINE_PROBE: WorkerCommandLineProbe = {
  platform: process.platform,
  readCommandLine: pid => readFileSync(`/proc/${pid}/cmdline`, 'utf-8'),
};

/**
 * verifyPidFileOwnership, plus an identity check for a worker PID record that
 * carries no start token. Every worker since v12.3.8 writes a token, so a
 * reused PID in a tokened record already fails the token comparison. A record
 * written without one (an older worker, or a token capture that failed) used
 * to pass for whatever live process inherited the PID, which refused every
 * later worker start (#4270). On Linux such a record must now also name
 * `worker-service.cjs` in /proc/<pid>/cmdline.
 *
 * A command line that cannot be read keeps the old trust, the same rule
 * verifyPidFileOwnership applies to a start token it cannot capture: only a
 * command line that was read and names another program proves the PID was
 * reused. Answering "not the worker" on a failed read would delete a live
 * worker's PID file and lose the PID that shutdown needs.
 */
export function verifyWorkerPidFileOwnership(
  info: PidInfo | null,
  probe: WorkerCommandLineProbe = LIVE_WORKER_COMMAND_LINE_PROBE
): info is PidInfo {
  if (!verifyPidFileOwnership(info)) return false;
  if (info.startToken || probe.platform !== 'linux') return true;

  let commandLine: string;
  try {
    commandLine = probe.readCommandLine(info.pid);
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Could not read the command line of a token-less worker PID; trusting the live PID', {
      pid: info.pid,
      error: error instanceof Error ? error.message : String(error)
    });
    return true;
  }

  const namesWorker = commandLine.split('\0').some(argument => path.basename(argument) === 'worker-service.cjs');
  if (!namesWorker) {
    logger.debug('SYSTEM', 'Token-less worker PID now belongs to another program (PID reused)', { pid: info.pid });
  }
  return namesWorker;
}

/**
 * The verified-owner PID info from the worker PID file, or null when the file
 * is missing, unparseable, or names a process that is not a live claude-mem
 * worker. Read-only sibling of validateWorkerPidFile for callers that need
 * the pid itself (the hook's stale-worker kill in shared/worker-utils.ts, the
 * installer's cache prune and pre-overwrite stop). Lives here, beside
 * verifyPidFileOwnership, so npx-cli callers need not import the supervisor.
 */
export function readOwnedWorkerPidInfo(pidFilePath: string = paths.workerPid()): PidInfo | null {
  if (!existsSync(pidFilePath)) return null;
  let pidInfo: PidInfo | null;
  try {
    pidInfo = JSON.parse(readFileSync(pidFilePath, 'utf-8')) as PidInfo | null;
  } catch {
    return null;
  }
  return pidInfo !== null && verifyWorkerPidFileOwnership(pidInfo) ? pidInfo : null;
}

export class ProcessRegistry {
  private readonly registryPath: string;
  private readonly entries = new Map<string, ManagedProcessInfo>();
  private readonly runtimeProcesses = new Map<string, ChildProcess>();
  private initialized = false;
  private persistDegraded = false;

  constructor(registryPath: string = DEFAULT_REGISTRY_PATH) {
    this.registryPath = registryPath;
  }

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;

    // No mkdir here: persist() writes through writeJsonFileAtomic, which
    // creates the parent directory itself and — unlike a bare mkdirSync — never
    // propagates an EACCES/EROFS out of initialize() into worker/session start.

    if (!existsSync(this.registryPath)) {
      this.persist();
      return;
    }

    try {
      const raw = JSON.parse(readFileSync(this.registryPath, 'utf-8')) as PersistedRegistry;
      const processes = raw.processes ?? {};
      for (const [id, info] of Object.entries(processes)) {
        this.entries.set(id, info);
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        logger.warn('SYSTEM', 'Failed to parse supervisor registry, rebuilding', {
          path: this.registryPath
        }, error);
      } else {
        logger.warn('SYSTEM', 'Failed to parse supervisor registry, rebuilding', {
          path: this.registryPath,
          error: String(error)
        });
      }
      this.entries.clear();
    }

    this.dropEntriesWhosePidWasReused();
    const removed = this.pruneDeadEntries();
    if (removed > 0) {
      logger.info('SYSTEM', 'Removed dead processes from supervisor registry', { removed });
    }
    this.persist();
  }

  /**
   * Drop the records an earlier worker left on disk whose PID now belongs to another program (#8075).
   *
   * After a reboot or a crash the system gives those PIDs to unrelated processes. Everything that signals a registry
   * record takes its start token at that time, so it would compare the unrelated process with itself and kill it, on
   * Windows with all its children. A process is registered after it starts, so one that started after its record was
   * written is not the one recorded. When the start time cannot be read the record is dropped too: a child left running
   * is better than another program killed.
   */
  private dropEntriesWhosePidWasReused(): void {
    for (const [id, info] of this.entries) {
      if (!isPidAlive(info.pid)) continue;
      const startedAtMs = captureProcessStartTimeMs(info.pid);
      if (startedAtMs !== null && startedAtMs <= Date.parse(info.startedAt) + START_TIME_TOLERANCE_MS) continue;
      this.entries.delete(id);
      logger.warn('SYSTEM', 'Dropped a leftover process record: its PID now belongs to another program, or its start time could not be read', {
        id,
        pid: info.pid,
        type: info.type,
        recordedAt: info.startedAt,
      });
    }
  }

  /**
   * Keep a still-running process that is about to lose its registry id.
   *
   * Ids are caller-supplied and some are fixed for the life of the product —
   * a fixed process key can be reused — so a new generation's
   * `register()` replaced the previous generation's record while that
   * process was still running. Nothing signals a pid that is not in the map:
   * `runShutdownCascade` walks `getAll()` and `pruneDeadEntries` only visits
   * entries, so the process went unreachable by every reaper at once. That is
   * the cross-generation orphan of #3301.
   *
   * It is re-keyed rather than killed here. `register()` is synchronous and
   * `killProcessTree()` is not, and a setter is the wrong place to start a
   * kill nobody awaits. Under an id of its own the process stays visible to
   * the reapers that already exist: shutdown verifies identity with
   * `isSameProcess` before it signals anything, and `pruneDeadEntries` drops
   * the record as soon as it exits.
   */
  private retainSupersededEntry(id: string, incomingPid: number): void {
    const superseded = this.entries.get(id);
    if (!superseded || superseded.pid === incomingPid || !isPidAlive(superseded.pid)) return;

    // Keyed by pid, so re-registering over the same survivor twice records it
    // once rather than growing the registry.
    const supersededId = `${id}#superseded:${superseded.pid}`;
    this.entries.set(supersededId, superseded);

    const runtimeRef = this.runtimeProcesses.get(id);
    if (runtimeRef) {
      this.runtimeProcesses.set(supersededId, runtimeRef);
      this.runtimeProcesses.delete(id);
    }

    logger.warn('SYSTEM', 'Registry id reused while the previous process was still alive; kept it for reaping', {
      id,
      supersededId,
      supersededPid: superseded.pid,
      incomingPid,
    });
  }

  register(id: string, processInfo: ManagedProcessInfo, processRef?: ChildProcess): void {
    this.initialize();
    this.retainSupersededEntry(id, processInfo.pid);
    this.entries.set(id, processInfo);
    if (processRef) {
      this.runtimeProcesses.set(id, processRef);
    }
    this.persist();
  }

  /** Remove only the process that exited, even if its fixed id was reused. */
  unregister(id: string, expectedPid?: number): void {
    this.initialize();
    let targetId = id;
    let existing = this.entries.get(targetId);
    if (expectedPid !== undefined && existing?.pid !== expectedPid) {
      targetId = `${id}#superseded:${expectedPid}`;
      existing = this.entries.get(targetId);
      if (existing?.pid !== expectedPid) return;
    }
    if (!existing) return;
    this.entries.delete(targetId);
    this.runtimeProcesses.delete(targetId);
    this.persist();
    if (existing?.type === 'sdk') notifySlotAvailable();
  }

  clear(): void {
    this.entries.clear();
    this.runtimeProcesses.clear();
    this.persist();
  }

  getAll(): ManagedProcessRecord[] {
    this.initialize();
    return Array.from(this.entries.entries())
      .map(([id, info]) => ({ id, ...info }))
      .sort((a, b) => {
        const left = Date.parse(a.startedAt);
        const right = Date.parse(b.startedAt);
        return (Number.isNaN(left) ? 0 : left) - (Number.isNaN(right) ? 0 : right);
      });
  }

  getBySession(sessionId: string | number): ManagedProcessRecord[] {
    const normalized = String(sessionId);
    return this.getAll().filter(record => record.sessionId !== undefined && String(record.sessionId) === normalized);
  }

  getRuntimeProcess(id: string): ChildProcess | undefined {
    return this.runtimeProcesses.get(id);
  }

  pruneDeadEntries(): number {
    this.initialize();

    let removed = 0;
    let removedSdk = 0;
    for (const [id, info] of this.entries) {
      if (isPidAlive(info.pid)) continue;
      this.entries.delete(id);
      this.runtimeProcesses.delete(id);
      removed += 1;
      if (info.type === 'sdk') removedSdk += 1;
    }

    if (removed > 0) {
      this.persist();
    }
    for (let i = 0; i < removedSdk; i += 1) notifySlotAvailable();

    return removed;
  }

  async reapSession(sessionId: string | number): Promise<number> {
    this.initialize();

    const sessionRecords = this.getBySession(sessionId);
    if (sessionRecords.length === 0) {
      return 0;
    }

    const sessionIdNum = typeof sessionId === 'number' ? sessionId : Number(sessionId) || undefined;
    logger.info('SYSTEM', `Reaping ${sessionRecords.length} process(es) for session ${sessionId}`, {
      sessionId: sessionIdNum,
      pids: sessionRecords.map(r => r.pid)
    });

    const aliveRecords = sessionRecords.filter(r => isPidAlive(r.pid));
    // Identities captured up front. The SIGKILL phase below runs after a 5s
    // waitForExit, and a record whose process exits during that window can
    // have its PID reissued — force-killing it would hit a stranger, and the
    // tree-kill form would take that stranger's children too.
    const startTokens = new Map<number, string | null>(
      aliveRecords.map(r => [r.pid, captureProcessStartToken(r.pid)])
    );
    for (const record of aliveRecords) {
      try {
        if (process.platform === 'win32') {
          // Windows has no process groups, and process.kill() force-terminates
          // exactly one PID — a `.cmd` shim dies while the real child it wraps
          // survives. taskkill /T is the only teardown that reaches descendants.
          //
          // The token is passed rather than left to killProcessTree's own
          // self-capture because this loop captured it EARLIER (before the
          // preceding iterations' awaits), which is the stronger guarantee.
          await killProcessTree(record.pid, {
            expectedStartToken: startTokens.get(record.pid) ?? null,
          });
        } else if (typeof record.pgid === 'number') {
          process.kill(-record.pgid, 'SIGTERM');
        } else {
          process.kill(record.pid, 'SIGTERM');
        }
      } catch (error: unknown) {
        if (error instanceof Error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ESRCH') {
            logger.debug('SYSTEM', `Failed to SIGTERM session process PID ${record.pid}`, {
              pid: record.pid,
              pgid: record.pgid
            }, error);
          }
        } else {
          logger.warn('SYSTEM', `Failed to SIGTERM session process PID ${record.pid} (non-Error)`, {
            pid: record.pid,
            pgid: record.pgid,
            error: String(error)
          });
        }
      }
    }

    await waitForExit(aliveRecords, REAP_SESSION_SIGTERM_TIMEOUT_MS);

    const survivors = aliveRecords.filter(r => isPidAlive(r.pid));
    for (const record of survivors) {
      logger.warn('SYSTEM', `Session process PID ${record.pid} did not exit after SIGTERM, sending SIGKILL`, {
        pid: record.pid,
        pgid: record.pgid,
        sessionId: sessionIdNum
      });
      const expectedStartToken = startTokens.get(record.pid) ?? null;
      if (!isSameProcess(record.pid, expectedStartToken)) {
        logger.warn('SYSTEM', 'Skipping SIGKILL: session process PID was reused during the grace window', {
          pid: record.pid,
          sessionId: sessionIdNum,
        });
        continue;
      }

      try {
        if (process.platform === 'win32') {
          await killProcessTree(record.pid, { expectedStartToken });
        } else if (typeof record.pgid === 'number') {
          process.kill(-record.pgid, 'SIGKILL');
        } else {
          process.kill(record.pid, 'SIGKILL');
        }
      } catch (error: unknown) {
        if (error instanceof Error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'ESRCH') {
            logger.debug('SYSTEM', `Failed to SIGKILL session process PID ${record.pid}`, {
              pid: record.pid,
              pgid: record.pgid
            }, error);
          }
        } else {
          logger.warn('SYSTEM', `Failed to SIGKILL session process PID ${record.pid} (non-Error)`, {
            pid: record.pid,
            pgid: record.pgid,
            error: String(error)
          });
        }
      }
    }

    if (survivors.length > 0) {
      const sigkillDeadline = Date.now() + REAP_SESSION_SIGKILL_TIMEOUT_MS;
      while (Date.now() < sigkillDeadline) {
        const remaining = survivors.filter(r => isPidAlive(r.pid));
        if (remaining.length === 0) break;
        await new Promise(resolve => setTimeout(resolve, PROCESS_EXIT_POLL_INTERVAL_MS));
      }
    }

    for (const record of sessionRecords) {
      this.entries.delete(record.id);
      this.runtimeProcesses.delete(record.id);
    }
    this.persist();
    for (const record of sessionRecords) {
      if (record.type === 'sdk') notifySlotAvailable();
    }

    logger.info('SYSTEM', `Reaped ${sessionRecords.length} process(es) for session ${sessionId}`, {
      sessionId: sessionIdNum,
      reaped: sessionRecords.length
    });

    return sessionRecords.length;
  }

  private persist(): void {
    const payload: PersistedRegistry = {
      processes: Object.fromEntries(this.entries.entries())
    };

    try {
      writeJsonFileAtomic(this.registryPath, payload);
      this.persistDegraded = false;
    } catch (error: unknown) {
      // An unwritable data directory (EACCES/EROFS/ENOSPC) must degrade, not
      // crash. this.entries stays the source of truth in memory, so the worker
      // still starts and the 30s health-check timer keeps pruning. Before this
      // guard the throw propagated out of persist() into worker/session start
      // and, every 30s, out of the health-check timer callback.
      this.reportPersistFailure(error);
    }
  }

  private reportPersistFailure(error: unknown): void {
    // Log and report only on the transition INTO a degraded episode. A
    // persistent permission failure is hit by every register/unregister/reap
    // and by the 30s health-check timer, so logging (and rebuilding an Error
    // for the stack) on each one would storm the warn log while only the first
    // occurrence is worth surfacing. Reset again on the next successful persist.
    if (this.persistDegraded) return;
    this.persistDegraded = true;

    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Failed to persist supervisor registry; keeping it in memory', {
      path: this.registryPath,
    }, err);
    try {
      degradedReporter?.({ errorCategory: (err as NodeJS.ErrnoException).code ?? 'unknown' });
    } catch {
      // Reporting is best-effort: never let it turn a degraded-but-running
      // supervisor back into a crash.
    }
  }
}

let registrySingleton: ProcessRegistry | null = null;

export function getProcessRegistry(): ProcessRegistry {
  if (!registrySingleton) {
    registrySingleton = new ProcessRegistry();
  }
  return registrySingleton;
}

export function createProcessRegistry(registryPath: string): ProcessRegistry {
  return new ProcessRegistry(registryPath);
}

export interface TrackedSdkProcess {
  pid: number;
  pgid: number | undefined;
  sessionDbId: number;
  process: ChildProcess;
}

export function getSdkProcessForSession(sessionDbId: number): TrackedSdkProcess | undefined {
  const registry = getProcessRegistry();
  const matches = registry.getBySession(sessionDbId).filter(r => r.type === 'sdk');

  if (matches.length > 1) {
    logger.warn('PROCESS', `Multiple SDK processes found for session ${sessionDbId}`, {
      count: matches.length,
      pids: matches.map(m => m.pid),
    });
  }

  const record = matches[0];
  if (!record) return undefined;

  const processRef = registry.getRuntimeProcess(record.id);
  if (!processRef) return undefined;

  return {
    pid: record.pid,
    pgid: record.pgid,
    sessionDbId,
    process: processRef,
  };
}

function hasChildExited(proc: Pick<ChildProcess, 'exitCode' | 'signalCode'>): boolean {
  return proc.exitCode !== null || proc.signalCode != null;
}

function waitForChildExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (hasChildExited(proc)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      proc.off('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    proc.once('exit', finish);
  });
}

export async function ensureSdkProcessExit(
  tracked: TrackedSdkProcess,
  timeoutMs: number = 5000
): Promise<void> {
  const { pid, pgid, process: proc } = tracked;

  if (hasChildExited(proc)) return;

  // Captured BEFORE the exit race below. That race waits up to timeoutMs, and
  // a PID that exits inside it can be reissued before the force-kill runs.
  const expectedStartToken = captureProcessStartToken(pid);

  await waitForChildExit(proc, timeoutMs);

  if (hasChildExited(proc)) return;

  logger.warn('PROCESS', `PID ${pid} did not exit after ${timeoutMs}ms, sending SIGKILL to process group`, {
    pid, pgid, timeoutMs,
  });
  if (!isSameProcess(pid, expectedStartToken)) {
    logger.warn('PROCESS', 'Skipping force-kill: SDK process PID was reused while awaiting exit', {
      pid,
      pgid,
    });
    return;
  }

  try {
    if (process.platform === 'win32') {
      // proc.kill() only reaches the direct child — on Windows that is often a
      // `.cmd`/`.exe` shim whose real payload keeps running (and keeps the
      // inherited socket open). Tree-kill the whole chain instead.
      await killProcessTree(pid, { expectedStartToken });
    } else if (typeof pgid === 'number') {
      process.kill(-pgid, 'SIGKILL');
    } else {
      proc.kill('SIGKILL');
    }
  } catch (error: unknown) {
    // A bare swallow here used to be accurate — process.kill()/proc.kill()
    // only ever raised ESRCH ("already dead — fine"). killProcessTree() also
    // raises ProcessTreeKillError for a genuine failure (Windows taskkill
    // access-denied), and silently discarding that would hide a live SDK tree
    // behind a clean-looking teardown. ESRCH stays tolerated; anything else is
    // surfaced.
    const errno = (error as NodeJS.ErrnoException).code;
    if (errno !== 'ESRCH') {
      logger.warn('PROCESS', `Force-kill of SDK process PID ${pid} failed`, {
        pid,
        pgid,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await waitForChildExit(proc, 1000);
}

export const TOTAL_PROCESS_HARD_CAP = 10;
const SLOT_RECHECK_INTERVAL_MS = 5_000;

// #2756: a session parked here for longer than this gets one WARN log line
// via the recheck timer below. Deliberately duplicated from
// SessionMessageBuffer's IDLE_TIMEOUT_MS (180_000ms) rather than imported —
// no file under src/supervisor/ imports from src/services/, and importing it
// here would create that layering violation. If IDLE_TIMEOUT_MS ever
// changes, update this twin constant too.
const PARKED_WARN_THRESHOLD_MS = 3 * 60 * 1000;

interface SlotWaiterRecord {
  sessionId?: number | string;
  parkedSince: number;
  warnedParked: boolean;
  notify: () => void;
}

const slotWaiters: SlotWaiterRecord[] = [];

/**
 * Slots granted by waitForSlot() that are not yet visible as registry
 * records. Registration only happens after spawn() returns a PID, and the
 * caller has a wide await gap (OAuth refresh) between the grant and the
 * spawn. Without a reservation, every concurrent caller observes the same
 * stale count and all of them spawn (#3287: 9 agents against a max of 2).
 */
let reservedSlots = 0;

export interface SlotReservation {
  /** Frees the reserved slot. Idempotent: calls after the first are no-ops. */
  release(): void;
}

function takeSlotReservation(): SlotReservation {
  reservedSlots += 1;
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      reservedSlots -= 1;
      notifySlotAvailable();
    },
  };
}

function getActiveSdkCount(): number {
  return getProcessRegistry().getAll().filter(record => record.type === 'sdk').length + reservedSlots;
}

function notifySlotAvailable(): void {
  const waiter = slotWaiters.shift();
  if (waiter) waiter.notify();
}

/** Number of sessions currently parked waiting for a concurrency slot — exposed on GET /api/processing-status (#2756). */
export function getParkedSlotWaiterCount(): number {
  return slotWaiters.length;
}

/**
 * Slots granted by waitForSlot() but not yet visible as a registry 'sdk'
 * record (or already released). Exported so tests that share this
 * module-level singleton across files in the same `bun test` process (see
 * tests/supervisor/process-registry-singleton-guard.ts) can assert this
 * back to zero between tests too — a leaked reservation is invisible to
 * getParkedSlotWaiterCount() and to a registry.getAll() scan, but still
 * inflates getActiveSdkCount() for every later test in the same process.
 */
export function getReservedSlotCount(): number {
  return reservedSlots;
}

/** Whether `sessionId` currently has a generator parked in waitForSlot (never acquired a slot / never spawned) (#2756). */
export function isSessionParkedForSlot(sessionId: number | string): boolean {
  const normalized = String(sessionId);
  return slotWaiters.some(w => w.sessionId !== undefined && String(w.sessionId) === normalized);
}

/**
 * Waits until an SDK agent slot is free, then reserves it. The count check
 * and the reservation happen in the same synchronous block, so no concurrent
 * caller can be granted the same slot. The caller must release the returned
 * reservation once the spawned process is registered (the registry record
 * takes over the accounting) or when the spawn fails or never happens:
 * a leaked reservation would occupy the slot until the worker restarts.
 *
 * `maxConcurrent` may be a plain number (frozen for this call) or a thunk
 * that is re-read on every recheck — pass a thunk so a mid-wait settings
 * change (raising CLAUDE_MEM_MAX_CONCURRENT_AGENTS) can release an
 * already-parked waiter without a worker restart (#2756). `sessionId`, when
 * provided, lets callers (SessionRoutes) detect via isSessionParkedForSlot()
 * whether this specific session is currently parked here, to distinguish a
 * provider-switch onto a parked generator from one that is already
 * mid-response.
 */
export async function waitForSlot(
  maxConcurrent: number | (() => number),
  signal?: AbortSignal,
  sessionId?: number | string
): Promise<SlotReservation> {
  const getConfiguredMax = typeof maxConcurrent === 'function' ? maxConcurrent : () => maxConcurrent;
  // #5376: a limit at or above the hard cap behaves like a limit AT the cap.
  // A full pool parks the session; only a registry already OVER the cap
  // (processes that never went through this gate) is refused.
  const getMax = () => Math.min(getConfiguredMax(), TOTAL_PROCESS_HARD_CAP);

  getProcessRegistry().pruneDeadEntries();
  const activeCount = getActiveSdkCount();
  if (activeCount > TOTAL_PROCESS_HARD_CAP) {
    throw new Error(`Hard cap exceeded: ${activeCount} processes in registry (cap=${TOTAL_PROCESS_HARD_CAP}). Refusing to spawn more.`);
  }

  if (activeCount < getMax()) return takeSlotReservation();

  if (signal?.aborted) {
    throw new Error('waitForSlot aborted before queuing');
  }

  logger.info('PROCESS', `Pool limit reached (${activeCount}/${getMax()}), waiting for slot...`);

  return new Promise<SlotReservation>((resolve, reject) => {
    let recheckTimer: ReturnType<typeof setInterval> | null = null;
    let abortHandler: (() => void) | null = null;
    const record: SlotWaiterRecord = {
      sessionId,
      parkedSince: Date.now(),
      warnedParked: false,
      notify: () => {},
    };
    const cleanup = () => {
      if (recheckTimer) clearInterval(recheckTimer);
      if (abortHandler && signal) signal.removeEventListener('abort', abortHandler);
      const idx = slotWaiters.indexOf(record);
      if (idx >= 0) slotWaiters.splice(idx, 1);
    };
    const onSlot = () => {
      // Re-read getMax() here (not a frozen value) so a settings raise
      // reaches an already-parked waiter the next time it's poked — either
      // by this recheck timer or by another slot freeing up via unregister().
      const count = getActiveSdkCount();
      if (count > TOTAL_PROCESS_HARD_CAP) {
        cleanup();
        reject(new Error(`Hard cap exceeded: ${count} processes in registry (cap=${TOTAL_PROCESS_HARD_CAP}). Refusing to spawn more.`));
        return;
      }

      if (count < getMax()) {
        cleanup();
        resolve(takeSlotReservation());
      } else {
        slotWaiters.push(record);
      }
    };
    record.notify = onSlot;

    if (signal) {
      abortHandler = () => {
        cleanup();
        reject(new Error('waitForSlot aborted'));
      };
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    slotWaiters.push(record);
    recheckTimer = setInterval(() => {
      const removed = getProcessRegistry().pruneDeadEntries();
      if (removed > 0) {
        logger.info('PROCESS', 'Pruned stale process registry entries while waiting for agent slot', { removed });
      } else {
        notifySlotAvailable();
      }

      if (!record.warnedParked && Date.now() - record.parkedSince >= PARKED_WARN_THRESHOLD_MS) {
        record.warnedParked = true;
        logger.warn('PROCESS', `Session parked waiting for an agent slot for over ${Math.round(PARKED_WARN_THRESHOLD_MS / 1000)}s`, {
          sessionId: record.sessionId,
          parkedForMs: Date.now() - record.parkedSince,
        });
      }
    }, SLOT_RECHECK_INTERVAL_MS);
    recheckTimer.unref?.();
  });
}

export interface SpawnedSdkProcess {
  stdin: NonNullable<ChildProcess['stdin']>;
  stdout: NonNullable<ChildProcess['stdout']>;
  stderr: NonNullable<ChildProcess['stderr']>;
  readonly killed: boolean;
  readonly exitCode: number | null;
  kill: ChildProcess['kill'];
  on: ChildProcess['on'];
  once: ChildProcess['once'];
  off: ChildProcess['off'];
}

export interface SpawnSdkOptions {
  command: string;
  args: string[];
  extraArgs?: string[];
  // Part of the Claude SDK callback contract. Accepted at this trust boundary
  // so callers remain compatible, but deliberately ignored for isolation.
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export function normalizeSpawnSdkArgs(args: string[], extraArgs: string[] = []): string[] {
  const filteredArgs: string[] = [];
  for (const arg of args) {
    if (arg === '') {
      // The SDK encodes an explicitly empty value as the pair `--flag ''`:
      // `tools: []` becomes `--tools ''`, which tells the CLI "no built-in
      // tools". cmd.exe drops empty arguments (#3317), but stripping the pair
      // changed its meaning: without `--tools` the CLI loads its full default
      // tool set. Fold the pair into the single token `--flag=` instead, which
      // carries the same empty value and survives cmd.exe. An empty positional
      // argument is still dropped.
      const previousIndex = filteredArgs.length - 1;
      const previousArg = filteredArgs[previousIndex];
      if (previousArg !== undefined && previousArg.startsWith('--') && !previousArg.includes('=')) {
        filteredArgs[previousIndex] = `${previousArg}=`;
      }
      continue;
    }
    filteredArgs.push(arg);
  }

  for (const extraArg of extraArgs) {
    if (extraArg !== '') {
      filteredArgs.push(extraArg);
    }
  }

  return filteredArgs;
}

export function normalizeSpawnSdkCwd(sessionDbId: number): string {
  return path.join(OBSERVER_SESSIONS_DIR, String(sessionDbId));
}

/**
 * Registry record type of an SDK child that no generation owns: a standalone
 * observer call (field compression, the Telegram wrap-up). The shutdown
 * cascade still reaches it, because it walks every record. The slot count
 * (getActiveSdkCount) and the duplicate-SDK kill in createSdkSpawnFactory only
 * look at 'sdk' records, so a standalone child never takes a generation slot
 * and never stops, or is stopped by, another SDK child of the same session.
 */
export const STANDALONE_SDK_PROCESS_TYPE = 'sdk-standalone';

/**
 * How to start an SDK child. A `.cmd`/`.bat` shim cannot be spawned directly on
 * Windows, so it runs through cmd.exe with every argument quoted; a native
 * executable is spawned directly. Extracted so the quoting policy is testable.
 */
export function buildSdkSpawnInvocation(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; windowsVerbatimArguments: boolean } {
  return commandInvocation(command, args, platform);
}

export function spawnSdkProcess(
  sessionDbId: number,
  options: SpawnSdkOptions,
  recordType: 'sdk' | typeof STANDALONE_SDK_PROCESS_TYPE = 'sdk',
): { process: SpawnedSdkProcess; pid: number; pgid: number } | null {
  const registry = getProcessRegistry();

  const env = sanitizeEnv(options.env ?? process.env);
  const filteredArgs = normalizeSpawnSdkArgs(options.args, options.extraArgs);
  const cwd = normalizeSpawnSdkCwd(sessionDbId);
  try {
    ensureDir(cwd);
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.error('SDK_SPAWN', `[session-${sessionDbId}] failed to create observer session directory`, {
      sessionDbId,
      cwd,
    }, cause);
    return null;
  }

  const isWin = process.platform === 'win32';
  // commandInvocation() routes a .cmd/.bat shim through cmd.exe with per-arg
  // quoting (and windowsVerbatimArguments); a native binary spawns directly.
  const invocation = buildSdkSpawnInvocation(options.command, filteredArgs);
  const child = spawnHidden(invocation.command, invocation.args, {
    cwd,
    env,
    detached: !isWin,
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: options.signal,
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });

  child.on('error', (err: Error) => {
    logger.warn('SDK_SPAWN', `[session-${sessionDbId}] child emitted error event`, {
      sessionDbId,
      pid: child.pid,
      errorName: err.name,
      errorCode: (err as NodeJS.ErrnoException).code,
    }, err);
  });

  if (!child.pid) {
    logger.error('PROCESS', 'Spawn succeeded but produced no PID', { sessionDbId });
    return null;
  }

  const pid = child.pid;
  const pgid = pid; 

  // Keep the tail of stderr so a non-zero exit can say WHY at WARN level.
  // Without this, a CLI that dies at flag parsing ("error: unknown option…")
  // logs only an opaque {code=1} and the real cause is invisible unless the
  // worker happens to run at DEBUG.
  const STDERR_TAIL_MAX_CHARS = 2048;
  let stderrTail = '';
  if (child.stderr) {
    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      stderrTail = (stderrTail + text).slice(-STDERR_TAIL_MAX_CHARS);
      logger.debug('SDK_SPAWN', `[session-${sessionDbId}] stderr: ${text.trim()}`);
    });
  }

  const recordId = `${recordType}:${sessionDbId}:${pid}`;
  registry.register(recordId, {
    pid,
    type: recordType,
    sessionId: sessionDbId,
    startedAt: new Date().toISOString(),
    pgid,
  }, child);

  child.on('exit', () => {
    registry.unregister(recordId);
  });

  // 'close', not 'exit': 'exit' can fire while piped stderr still holds
  // buffered data, truncating the tail. 'close' waits for all stdio to drain.
  child.on('close', (code: number | null, signal: string | null) => {
    if (code !== 0) {
      const tail = stderrTail.trim();
      logger.warn('SDK_SPAWN', `[session-${sessionDbId}] Claude process exited`, {
        code,
        signal,
        pid,
        ...(tail ? { stderrTail: tail } : {}),
      });
    }
  });

  if (!child.stdin || !child.stdout || !child.stderr) {
    logger.error('PROCESS', 'Spawned SDK child missing required stdio streams', {
      sessionDbId,
      pid,
      hasStdin: Boolean(child.stdin),
      hasStdout: Boolean(child.stdout),
      hasStderr: Boolean(child.stderr),
    });
    try { child.kill('SIGKILL'); } catch { /* already dead */ }
    return null;
  }

  const spawned: SpawnedSdkProcess = {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    get killed() { return child.killed; },
    get exitCode() { return child.exitCode; },
    kill: child.kill.bind(child),
    on: child.on.bind(child),
    once: child.once.bind(child),
    off: child.off.bind(child),
  };

  return { process: spawned, pid, pgid };
}

function sigtermDuplicateSdkProcess(record: ManagedProcessRecord, sessionDbId: number): void {
  if (process.platform === 'win32') {
    // The SDK spawn factory is synchronous (it must return SpawnedSdkProcess
    // to its caller), so the tree-kill cannot be awaited here. That matches
    // the pre-existing contract: this function only *starts* the teardown —
    // process.kill() never waited for the duplicate to exit either. taskkill
    // /T is what makes the teardown reach the duplicate's descendants instead
    // of orphaning them.
    //
    // killProcessTree now REJECTS on a genuine kill failure, so this
    // fire-and-forget call must terminate its own promise chain — an
    // unhandled rejection here would take the worker down on a duplicate that
    // merely failed to die.
    killProcessTree(record.pid).catch((error: unknown) => {
      logger.warn('PROCESS', `Tree-kill of duplicate SDK process PID ${record.pid} failed`, {
        sessionDbId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } else if (typeof record.pgid === 'number') {
    process.kill(-record.pgid, 'SIGTERM');
  } else {
    process.kill(record.pid, 'SIGTERM');
  }
  logger.warn('PROCESS', `Killing duplicate SDK process PID ${record.pid} before spawning new one for session ${sessionDbId}`, {
    existingPid: record.pid,
    sessionDbId,
  });
}

export function createSdkSpawnFactory(sessionDbId: number, slotReservation?: SlotReservation, extraArgs: string[] = []) {
  return (spawnOptions: SpawnSdkOptions): SpawnedSdkProcess => {
    const registry = getProcessRegistry();

    const existing = registry.getBySession(sessionDbId).filter(r => r.type === 'sdk');
    for (const record of existing) {
      if (!isPidAlive(record.pid)) continue;
      try {
        sigtermDuplicateSdkProcess(record, sessionDbId);
      } catch (error: unknown) {
        const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
        if (code !== 'ESRCH') {
          if (error instanceof Error) {
            logger.warn('PROCESS', `Failed to SIGTERM duplicate SDK process PID ${record.pid}`, { sessionDbId }, error);
          } else {
            logger.warn('PROCESS', `Failed to SIGTERM duplicate SDK process PID ${record.pid} (non-Error)`, {
              sessionDbId, error: String(error),
            });
          }
        }
      }
    }

    let result: ReturnType<typeof spawnSdkProcess>;
    try {
      result = spawnSdkProcess(sessionDbId, {
        ...spawnOptions,
        extraArgs: [...(spawnOptions.extraArgs ?? []), ...extraArgs],
      });
    } finally {
      // The waitForSlot() reservation is consumed here: on success the
      // process is now a registry record (registered inside spawnSdkProcess)
      // and takes over the slot accounting; on failure the slot goes back to
      // the pool. Both statements above are synchronous, so no other caller
      // can observe the reservation and the record at the same time.
      slotReservation?.release();
    }
    if (!result) {
      throw new Error(`Failed to spawn SDK subprocess for session ${sessionDbId}`);
    }

    return result.process;
  };
}

/**
 * Spawn factory for a standalone observer SDK call. The child is registered as
 * a STANDALONE_SDK_PROCESS_TYPE record, so the shutdown cascade reaches it.
 * It stops no other process before it starts: the two field compressions of
 * one observation run at once, and both must finish. It takes no waitForSlot
 * reservation and does not count toward CLAUDE_MEM_MAX_CONCURRENT_AGENTS, as
 * before it was registered: compression runs inside a generation that already
 * holds a slot, and the wrap-up is one bounded turn after a stored summary.
 */
export function createStandaloneSdkSpawnFactory(registrySessionId: number) {
  return (spawnOptions: SpawnSdkOptions): SpawnedSdkProcess => {
    const result = spawnSdkProcess(registrySessionId, spawnOptions, STANDALONE_SDK_PROCESS_TYPE);
    if (!result) {
      throw new Error(`Failed to spawn standalone SDK subprocess for registry session ${registrySessionId}`);
    }
    return result.process;
  };
}
