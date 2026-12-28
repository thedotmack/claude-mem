import { execFile } from 'child_process';
import { readdirSync, readFileSync } from 'fs';
import { promisify } from 'util';
import { logger } from '../utils/logger.js';
import { captureProcessStartToken, hasMatchingProcessStartToken, isSameProcess, startTokenProbeEnv, withUtcStartTokenPrefix } from './process-identity.js';

const execFileAsync = promisify(execFile);

/**
 * `taskkill` exits 128 when the target PID does not exist. That is the ONLY
 * non-zero status that means "already dead" — everything else (access denied,
 * timeout, a wedged /T walk) is a real failure the caller must hear about.
 */
const TASKKILL_NOT_FOUND_EXIT = 128;

/**
 * Phrasings that specifically mean "the target does not exist".
 *
 * Deliberately does NOT include the bare "could not be terminated" prefix:
 * taskkill emits that for BOTH outcomes —
 *   ERROR: ... could not be terminated. Reason: There is no running instance of the task.
 *   ERROR: ... could not be terminated. Reason: Access is denied.
 * — so matching the prefix would swallow access-denied as success, which is
 * the exact failure this classification exists to surface. Match the REASON.
 */
const TASKKILL_NOT_FOUND_PATTERN = /not found|no running instance|no tasks/i;

/**
 * `taskkill /T` exits 255 when one or more members of the tree could not be
 * terminated. The reason ("no running instance" or "access denied") is in the
 * Windows display language, so the pattern above misses it on most installs.
 * The PIDs in each line are ASCII digits in every console code page, so the
 * tree is checked by liveness instead of by wording.
 */
const TASKKILL_PARTIAL_FAILURE_EXIT = 255;

/**
 * Longest wait for the named PIDs to exit after a partial taskkill failure.
 * `taskkill /F` ends each process with TerminateProcess, which is asynchronous,
 * so a PID it just terminated can still answer `process.kill(pid, 0)` briefly.
 * The wait returns as soon as every named PID is gone. No measurement backs the
 * 1 s bound; it only has to outlast that asynchronous teardown. Hitting it
 * throws ProcessTreeKillError, so a tree that is still running fails loudly.
 */
const TASKKILL_PARTIAL_FAILURE_SETTLE_MS = 1_000;

/** Longest graceful-mode wait between SIGTERM and SIGKILL. */
const GRACEFUL_SETTLE_MS = 500;
const GRACEFUL_SETTLE_POLL_MS = 10;

function isAlive(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Wait up to `maxWaitMs` for every signalled PID to be gone, returning as soon
 * as they all are. A tree that honours SIGTERM promptly no longer pays the full
 * settle. Liveness uses signal 0, so a reused or not-yet-reaped PID reads as
 * alive and simply keeps the full wait — never a shorter one than intended.
 */
async function waitForSignalledProcessesToExit(pids: number[], maxWaitMs: number): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (pids.some(isAlive)) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(GRACEFUL_SETTLE_POLL_MS, remainingMs)));
  }
}

/** Raised when a tree-kill genuinely failed and the process may still be alive. */
export class ProcessTreeKillError extends Error {
  readonly pid: number;
  constructor(pid: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessTreeKillError';
    this.pid = pid;
  }
}

export interface KillProcessTreeOptions {
  /**
   * 'graceful' (default) — POSIX gets SIGTERM, a settle of up to 500ms (ending early once every
   * signalled process is gone), then SIGKILL.
   *
   * 'immediate' — POSIX goes straight to SIGKILL with no SIGTERM and no
   * settle. Required by the stale-worker recycle (#3378): that path must run
   * ZERO stale-version shutdown code, and SIGTERM is catchable — a stale
   * worker handling it would execute the dying install's shutdown/handoff
   * logic, which is the exact restart storm the invariant exists to prevent.
   * SIGKILL is uncatchable, so tree-SIGKILL reaps descendants without ever
   * letting stale code run.
   *
   * No effect on Windows: `taskkill /T /F` is unconditionally immediate there.
   */
  signalMode?: 'graceful' | 'immediate';

  /**
   * The root's start token, captured when the caller first learned the PID.
   *
   * OPTIONAL, and omitting it is safe: when it is absent this function
   * captures the root's token itself at entry and revalidates before every
   * signal it sends. Root-identity checking is therefore the DEFAULT, not
   * something a call site can lose by forgetting an argument.
   *
   * Supplying it buys a strictly stronger guarantee, and only callers who
   * captured the PID before their OWN await can offer it:
   *
   *   - self-captured (default): detects reuse happening DURING this
   *     function's awaits — descendant enumeration and the graceful settle.
   *   - caller-supplied: additionally detects reuse that happened BEFORE
   *     entry, which self-capture cannot see because by then it would be
   *     reading the replacement's token.
   *
   * On mismatch this function does nothing at all — it does not signal the
   * root, and it does not enumerate descendants from it either (they would be
   * the replacement's children, and on Windows `taskkill /T` would take that
   * whole subtree down).
   *
   * Callers holding their own pre-captured descendant snapshot should reap it
   * themselves after this returns — that snapshot is still valid even when the
   * root's identity is not.
   */
  expectedStartToken?: string | null;
  /** Secondary ownership evidence needs a positive birth-token check before each signal. */
  requireStartToken?: boolean;
}

/**
 * Return when a failed `taskkill /T /F` only means the tree was already gone;
 * throw ProcessTreeKillError when it may still be running. Exported for tests.
 */
export async function handleTaskkillFailure(pid: number, error: unknown): Promise<void> {
  const code = (error as { code?: number | string }).code;
  const stderr = String((error as { stderr?: unknown }).stderr ?? '');
  const message = error instanceof Error ? error.message : String(error);

  // A partial failure is classified by liveness, never by wording: taskkill
  // names every member it could not end, so an already-gone child ("no running
  // instance") can sit beside a live, access-denied one in the same stderr.
  // Checking the English phrase first would swallow that live member and
  // report success while it is still running.
  if (code === TASKKILL_PARTIAL_FAILURE_EXIT) {
    const namedPids = [pid, ...pidsNamedByTaskkill(stderr)];
    await waitForSignalledProcessesToExit(namedPids, TASKKILL_PARTIAL_FAILURE_SETTLE_MS);
    if (!namedPids.some(isAlive)) {
      logger.debug('PROCESS', 'taskkill exited 255, but every PID it named is gone', { pid, namedPids });
      return;
    }
    // A named PID is still alive: fall through to the error below. The
    // not-found pattern must not decide this case, whichever language it is in.
  } else if (code === TASKKILL_NOT_FOUND_EXIT || TASKKILL_NOT_FOUND_PATTERN.test(`${stderr} ${message}`)) {
    // Already gone is the expected, tolerated case.
    logger.debug('PROCESS', 'taskkill reported the process was already gone', { pid });
    return;
  }

  // Anything else — access denied, a timeout, a wedged /T walk — means the
  // tree may still be running. Surfacing it is the whole point: callers
  // like `server stop` must not report success over a failed kill.
  throw new ProcessTreeKillError(
    pid,
    `taskkill failed for PID ${pid} (exit ${String(code)}): ${stderr.trim() || message}`,
    { cause: error }
  );
}

/**
 * Kill a process and all its descendants (tree-kill).
 *
 * POSIX: collects the descendant set with `pgrep -P` walks and signals leaves
 * before their ancestors. In 'graceful' mode that is SIGTERM, a settle of up to 500ms (ending early once the signalled processes exit),
 * then SIGKILL of the union of the pre- and post-settle descendant sets; in
 * 'immediate' mode it is SIGKILL throughout.
 *
 * Windows: `taskkill /T /F /PID` for full subtree teardown.
 *
 * Throws ProcessTreeKillError when the kill genuinely failed (the tree may
 * still be alive). A target that was already gone is NOT an error.
 */
export async function killProcessTree(
  pid: number,
  options: KillProcessTreeOptions = {}
): Promise<void> {
  const immediate = options.signalMode === 'immediate';

  // Root identity, self-captured when the caller did not supply one. Making
  // this the default is deliberate: when it was opt-in, every call site that
  // omitted the option silently reopened the reuse hole, and each review round
  // found another one. Safe by construction now — a call site can only weaken
  // this by passing an explicitly wrong token, not by forgetting an argument.
  const rootStartToken = options.expectedStartToken !== undefined
    ? options.expectedStartToken
    : captureProcessStartToken(pid);

  /** Re-read before every signal: each await below reopens the reuse window. */
  const matches = (target: number, token: string | null): boolean => options.requireStartToken
    ? !!token && hasMatchingProcessStartToken(target, token)
    : isSameProcess(target, token);
  const rootIsIntact = (): boolean => matches(pid, rootStartToken);

  if (!rootIsIntact()) {
    logger.warn('PROCESS', 'Skipping tree-kill: root PID was reused since it was captured', { pid });
    return;
  }

  logger.debug('PROCESS', `Killing process tree rooted at PID ${pid}`, { immediate });

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        timeout: 5_000,
        windowsHide: true
      });
    } catch (error) {
      await handleTaskkillFailure(pid, error);
    }
    return;
  }

  // POSIX: walk descendants recursively (bottom-up) and signal each.
  // `pkill -P <pid>` only reaches direct children. Snapshot all descendants before
  // signaling, so the SIGTERM phase reaches every layer
  // (CodeRabbit review on PR #2282).
  try {
    const firstSignal: NodeJS.Signals = immediate ? 'SIGKILL' : 'SIGTERM';
    const descendantsBeforeTerm = await collectDescendantIdentities(pid);
    if (options.requireStartToken && !rootIsIntact()) return;
    // Signal leaves first, then the root.
    //
    // Revalidated even though the tokens were captured moments ago: capturing
    // them is not free (a `ps` spawn per PID on macOS, a PowerShell CIM query
    // on Windows), so with a multi-level chain there is real elapsed time
    // between enumerating the first descendant and signalling it. Long enough
    // for that PID to exit and be reissued — after which this loop would
    // SIGTERM, or in immediate mode SIGKILL, an unrelated process.
    for (const child of descendantsBeforeTerm) {
      if (!matches(child.pid, child.startToken)) {
        logger.debug('PROCESS', `Skipping ${firstSignal}: descendant PID was reused since enumeration`, {
          pid: child.pid,
          rootPid: pid,
        });
        continue;
      }
      try {
        process.kill(child.pid, firstSignal);
      } catch {
        // Already gone — fine.
      }
    }
    // Descendant enumeration above is an await, so the root may have exited
    // and had its PID reissued while it ran. Its descendants stay valid
    // targets (they were the real root's children and must still be reaped),
    // but the root itself must not be signalled if the number now names
    // something else — so this SKIPS the root signal without returning.
    if (rootIsIntact()) {
      try {
        process.kill(pid, firstSignal);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH') {
          logger.debug('PROCESS', `Failed to ${firstSignal} PID ${pid}`, { code }, err);
        }
      }
    } else {
      logger.warn('PROCESS', 'Skipping root signal: PID was reused during descendant enumeration', {
        pid,
        signal: firstSignal,
      });
    }

    // Graceful mode waits for SIGTERM to propagate before escalating. Immediate
    // mode already sent SIGKILL, so there is nothing to wait for — but it still
    // re-collects below, to catch descendants that re-parented as the tree died.
    if (!immediate) {
      await waitForSignalledProcessesToExit(
        [pid, ...descendantsBeforeTerm.map(child => child.pid)],
        GRACEFUL_SETTLE_MS,
      );
    }

    // Re-collect descendants — some layers may have re-parented during the
    // SIGTERM grace window.
    //
    // SIGKILL targets the UNION of pre-TERM and post-wait descendant sets:
    // when the root exits between snapshots, children get re-parented to
    // init and drop out of `pgrep -P <root>`. Without the union, those
    // re-parented descendants would never receive SIGKILL even though they
    // were definitely children before SIGTERM (CodeRabbit review on PR
    // #2282). Dedupe via Map since `descendantsBeforeKill` typically
    // overlaps with `descendantsBeforeTerm`.
    //
    // The union is also the ONLY place a stale PID can be signalled, which is
    // why identity is revalidated below. Members of the post-wait scan were
    // enumerated microseconds ago; members present ONLY in the pre-TERM scan
    // are absent from it for one of two reasons — they re-parented after the
    // root died (still alive, and exactly what the union exists to reap), or
    // they exited during the grace window (in which case the OS may have
    // reissued the number to an unrelated process). A start token separates
    // those two cases; without it the second one gets SIGKILLed.
    // Never walk a reused root: those children belong to the replacement.
    const descendantsBeforeKill = rootIsIntact() ? await collectDescendantIdentities(pid) : [];
    const killTargets = new Map<number, string | null>();
    // Pre-TERM first, then let the fresher post-wait token win on collision.
    for (const child of descendantsBeforeTerm) killTargets.set(child.pid, child.startToken);
    for (const child of descendantsBeforeKill) killTargets.set(child.pid, child.startToken);

    for (const [childPid, startToken] of killTargets) {
      if (!matches(childPid, startToken)) {
        logger.debug('PROCESS', 'Skipping SIGKILL: descendant PID was reused since the scan', {
          pid: childPid,
          rootPid: pid,
        });
        continue;
      }
      try {
        process.kill(childPid, 'SIGKILL');
      } catch {
        // Already dead — fine.
      }
    }
    // In immediate mode the root already received SIGKILL in the pass above,
    // and SIGKILL is not survivable — re-sending it would be pure noise (and
    // would misrepresent the signal sequence to anything observing it).
    if (!immediate && rootIsIntact()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already dead — fine.
      }
    }
  } catch (error) {
    // The individual signal calls above already tolerate ESRCH themselves, so
    // anything surfacing here is a genuine failure of the teardown. Swallowing
    // it would contradict this function's documented contract (and let
    // `server stop` claim success over a kill that did not happen).
    throw new ProcessTreeKillError(
      pid,
      `tree-kill failed for PID ${pid}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

/**
 * The PID each taskkill stderr line says could not be terminated: the line's
 * first number. The second number, in "(child process of PID N)", is that
 * process's parent. For the root it is the root's own parent, outside the tree
 * and often the worker itself, which is alive, so reading it as a tree member
 * made a harmless teardown throw.
 */
function pidsNamedByTaskkill(stderr: string): number[] {
  const firstNumbers = stderr.split(/\r?\n/).map(line => line.match(/\d+/)?.[0]).filter((digits): digits is string => digits !== undefined);
  return [...new Set(firstNumbers.map(digits => Number.parseInt(digits, 10)))]
    .filter(namedPid => Number.isSafeInteger(namedPid) && namedPid > 0);
}

/** Descendant PID paired with the start token that proves its identity. */
export interface DescendantIdentity {
  pid: number;
  startToken: string | null;
}

/** One process-table row: discovery and identity from a SINGLE observation. */
interface ProcessTableRow {
  pid: number;
  ppid: number;
  startToken: string | null;
  /**
   * Creation time in UTC, as 100 ns ticks, to order a process against its parent. Read on Windows only, where a
   * parent link can be stale (see isStaleParentLink); null elsewhere. The start token cannot stand in for it: it is
   * local time, which runs backwards when daylight saving time ends.
   */
  createdAtUtcTicks: bigint | null;
  /** The process group it is in: on macOS and Linux. Windows has no process groups, so there it is null. */
  processGroupId: number | null;
  /**
   * It has exited, and its parent has not yet collected its exit status (a zombie): state Z, or on Linux X while it is
   * being collected. It runs no code and writes nothing, and no signal ends it. Windows lists no such process.
   */
  hasExited: boolean;
}

/**
 * Read the whole process table once, with each row's identity taken from the
 * SAME observation that discovered it.
 *
 * This atomicity is the point, not an optimisation. Enumerating PIDs first and
 * probing each one for its token afterwards is worse than having no check at
 * all: if a discovered PID exits and the number is reissued in between, the
 * probe captures the REPLACEMENT's token, and the later isSameProcess() call
 * then compares that replacement against itself, matches, and certifies an
 * unrelated process as a legitimate kill target.
 *
 * Token formats deliberately match captureProcessStartToken() on every
 * platform, because that is what the later revalidation re-reads. A mismatch
 * would make every comparison fail and silently skip every descendant —
 * resurrecting the orphan bug (#2313) instead of fixing it. That agreement is
 * asserted by test rather than assumed.
 */
async function readProcessTable(): Promise<ProcessTableRow[]> {
  if (process.platform === 'win32') return readProcessTableWindows();
  if (process.platform === 'linux') return readProcessTableLinux();
  return readProcessTablePosix();
}

/**
 * Linux: one read of /proc/<pid>/stat yields ppid (field 4) and starttime
 * (field 22) together — genuinely atomic per process, and starttime is exactly
 * what captureProcessStartToken() returns on this platform. The same read
 * yields the state (field 3) and the process group (field 5).
 */
function readProcessTableLinux(): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch (error) {
    logger.warn('PROCESS', 'Cannot read /proc — tree-kill degrades to a single-PID kill, and a process group left with only zombies counts as still running', {
      error: error instanceof Error ? error.message : String(error),
    });
    return rows;
  }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: string;
    try {
      raw = readFileSync(`/proc/${entry}/stat`, 'utf-8');
    } catch {
      // Exited between readdir and read. Safe: a row we never observed simply
      // is not a target.
      continue;
    }
    // comm (field 2) is parenthesised and may contain spaces, so split after it.
    const tailStart = raw.lastIndexOf(') ');
    if (tailStart < 0) continue;
    const fields = raw.slice(tailStart + 2).split(' ');
    const ppid = Number.parseInt(fields[1] ?? '', 10);
    const processGroupId = Number.parseInt(fields[2] ?? '', 10);
    const starttime = fields[19];
    if (!Number.isFinite(ppid)) continue;
    rows.push({
      pid: Number.parseInt(entry, 10),
      ppid,
      startToken: starttime && /^\d+$/.test(starttime) ? starttime : null,
      createdAtUtcTicks: null,
      processGroupId: Number.isFinite(processGroupId) ? processGroupId : null,
      // proc(5): Z zombie, X dead; x is X on kernels 2.6.33 to 3.13.
      hasExited: /^[ZXx]$/.test(fields[0] ?? ''),
    });
  }
  return rows;
}

/**
 * macOS/BSD: `ps -eo pid=,ppid=,pgid=,stat=,lstart=` is one snapshot carrying
 * them all. Its lstart is byte-identical to `ps -p <pid> -o lstart=`, which is what
 * captureProcessStartToken() uses here. LC_ALL/LANG are pinned for the same
 * reason they are pinned there — a locale-formatted date would not compare
 * equal on the revalidation — and TZ is pinned with them (#5311), because a
 * token that shifts with the calling process's zone turns every zone change
 * into a false PID-reuse verdict. The rows carry the same utc: prefix the
 * single-PID reader stamps, so the byte-identical agreement survives.
 */
async function readProcessTablePosix(): Promise<ProcessTableRow[]> {
  let stdout: string;
  try {
    const result = await execFileAsync('ps', ['-eo', 'pid=,ppid=,pgid=,stat=,lstart='], {
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
      env: startTokenProbeEnv(process.env),
    });
    stdout = result.stdout;
  } catch (error) {
    logger.warn('PROCESS', 'Cannot enumerate the process table — tree-kill degrades to a single-PID kill, and a process group left with only zombies counts as still running', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  return parsePosixProcessTable(stdout);
}

/**
 * Rows from `ps -eo pid=,ppid=,pgid=,stat=,lstart=` output. A stat that starts with Z is a zombie (ps(1)). Pure and
 * exported for tests.
 */
export function parsePosixProcessTable(stdout: string): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;
    const startToken = match[5]!.trim();
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      startToken: startToken.length > 0 ? withUtcStartTokenPrefix(startToken) : null,
      createdAtUtcTicks: null,
      processGroupId: Number.parseInt(match[3]!, 10),
      hasExited: match[4]!.startsWith('Z'),
    });
  }
  return rows;
}

/**
 * Windows: the CIM query already returned the parent link, so asking for
 * CreationDate in the same row makes identity part of that one observation
 * instead of N follow-up PowerShell probes — which were both the race above
 * and, at ~100-300ms each, the dominant cost of enumeration.
 *
 * The ToString format matches captureProcessStartToken()'s exactly.
 */
async function readProcessTableWindows(): Promise<ProcessTableRow[]> {
  let stdout: string;
  try {
    const result = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{Name='StartToken';Expression={$_.CreationDate.ToString('yyyyMMddHHmmss.ffffff')}},@{Name='CreatedAtUtcTicks';Expression={$_.CreationDate.ToFileTimeUtc()}} | ConvertTo-Csv -NoTypeInformation",
      ],
      { timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }
    );
    stdout = result.stdout;
  } catch (error) {
    logger.warn('PROCESS', 'Cannot enumerate the Windows process table — tree-kill degrades to a single-PID kill', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  return parseWindowsProcessTable(stdout);
}

/** Rows from the CSV that readProcessTableWindows() asks for. Pure and exported for tests. */
export function parseWindowsProcessTable(stdout: string): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  for (const line of stdout.split(/\r?\n/).slice(1)) {
    const match = line.match(/^"(\d+)","(\d+)","([^"]*)","(\d*)"$/);
    if (!match) continue;
    const startToken = match[3]!.trim();
    rows.push({
      pid: Number.parseInt(match[1]!, 10),
      ppid: Number.parseInt(match[2]!, 10),
      startToken: startToken.length > 0 ? startToken : null,
      createdAtUtcTicks: match[4] ? BigInt(match[4]) : null,
      processGroupId: null,
      hasExited: false,
    });
  }
  return rows;
}

/**
 * Whether `child` only looks like a child of `parent`. Windows never clears a process's ParentProcessId when the
 * parent exits, and it reuses PIDs. So when a new process gets a dead parent's PID, the dead parent's children seem to
 * be its own. They are older than it, which a real child never is. Their start tokens are genuine, so the identity
 * checks before each kill do not catch this. A creation time that could not be read proves nothing, and the link stands.
 */
function isStaleParentLink(parent: ProcessTableRow | undefined, child: ProcessTableRow): boolean {
  if (parent?.createdAtUtcTicks == null || child.createdAtUtcTicks === null) return false;
  return child.createdAtUtcTicks < parent.createdAtUtcTicks;
}

/**
 * Every transitive descendant of `rootPid`, each carrying the identity it had
 * in the same table read that discovered it. Bottom-up (leaves first) so
 * callers can signal leaves before their ancestors.
 *
 * Works on Windows and POSIX. Snapshot before the root exits, when its
 * descendants can still be found from it.
 *
 * Returns [] both when the tree genuinely has no descendants and when the
 * table could not be read; the latter logs a warning first, because it
 * silently degrades tree-kill to a single-PID kill.
 */
export async function collectDescendantIdentities(rootPid: number): Promise<DescendantIdentity[]> {
  return findDescendants(await readProcessTable(), rootPid);
}

/** The walk behind collectDescendantIdentities(). Pure and exported for tests. */
export function findDescendants(rows: ProcessTableRow[], rootPid: number): DescendantIdentity[] {
  const rowByPid = new Map(rows.map(row => [row.pid, row]));
  const childrenByParent = new Map<number, ProcessTableRow[]>();
  for (const row of rows) {
    const siblings = childrenByParent.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenByParent.set(row.ppid, [row]);
  }

  const seen = new Set<number>([rootPid]);
  const collected: DescendantIdentity[] = [];

  const walk = (pid: number): void => {
    for (const child of childrenByParent.get(pid) ?? []) {
      if (seen.has(child.pid) || isStaleParentLink(rowByPid.get(pid), child)) continue;
      seen.add(child.pid);
      walk(child.pid);
      // Push after recursion so leaves come first.
      collected.push({ pid: child.pid, startToken: child.startToken });
    }
  };
  walk(rootPid);

  return collected;
}

/** PID-only view, for callers that do not signal what they enumerate. */
export async function collectDescendantPids(rootPid: number): Promise<number[]> {
  return (await collectDescendantIdentities(rootPid)).map(entry => entry.pid);
}

/** A process of a process group, and whether it has exited but not been collected by its parent (a zombie). */
export interface ProcessGroupMember {
  pid: number;
  hasExited: boolean;
}

/**
 * Each process of the process group `processGroupId` that one read of the process table lists, zombies too, on macOS
 * and Linux. Returns [] when it lists none, and on Windows, which has no process groups. Also [] when the table could
 * not be read, which the reader logs at WARN.
 */
export async function collectProcessGroupMembers(processGroupId: number): Promise<ProcessGroupMember[]> {
  return (await readProcessTable())
    .filter(row => row.processGroupId === processGroupId)
    .map(row => ({ pid: row.pid, hasExited: row.hasExited }));
}
