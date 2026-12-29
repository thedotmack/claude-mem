/**
 * Branch-scoped memory (#1246, #2038): which stamped commits a checkout should
 * not see.
 *
 * A memory is hidden when the commit it was made on belongs to another live
 * local branch and is not in the current branch's history: the work is still
 * an unmerged experiment somewhere else. Everything else stays visible:
 * unstamped rows, work merged into this branch (its commits are ancestors of
 * HEAD), work on branches that were deleted or whose upstream is gone (the
 * usual end of a squash-merged pull request), a kept branch whose changes are
 * already in HEAD (squash- or rebase-merged, upstream still there), and
 * commits from other repositories (git never lists them).
 *
 * Any doubt shows everything: the setting off, no readable checkout (also a
 * worker on another machine), a detached HEAD, a shallow clone, a git error or
 * timeout, or more hidden commits than the cap.
 *
 * Git runs async with a timeout: a synchronous git call on the worker once
 * froze /api/health for the whole timeout (#4741).
 */
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { lstat, mkdir, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type { Database } from 'bun:sqlite';
import { readBranchHead, type BranchHead } from '../../utils/git-head.js';
import { logger } from '../../utils/logger.js';
import { killProcessTree } from '../../shared/kill-process-tree.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';

export interface BranchScope {
  repoRoot: string;
  branch: string;
  headSha: string;
  /** Stamped commits made on other live branches; rows with these are left out. Never empty. */
  hiddenCommitShas: string[];
}

const GIT_TIMEOUT_MS = 5_000;
let gitTimeoutMs = GIT_TIMEOUT_MS;
/**
 * At most this many other branches (most recently committed first) are checked
 * for having landed in HEAD. Cost cap: each check is a git process, and 16 of
 * them took 1.3 s together on a repository with 1,380 unmerged branches.
 */
const MAX_LANDED_CHECKS = 16;
/** Above this many unmerged commits on other branches, show everything rather than bind a huge list. */
export const MAX_HIDDEN_COMMITS = 20_000;
/** Each listed commit comes with its parents: room for a commit and two parents per line. */
const MAX_GIT_OUTPUT_BYTES = (MAX_HIDDEN_COMMITS + 2) * 65 * 3 + 1024 * 64;
/** Repeated reads in one burst (context, search, timeline) share one git pass. */
const RESULT_TTL_MS = 2_000;
const CACHE_LIMIT = 32;
/** Whether a tip's changes are in a HEAD. Both are commits, so an answer never goes stale. */
const landedVerdicts = new Map<string, boolean>();
/** Memory bound: the verdicts of as many HEADs as `cache` holds. */
const LANDED_VERDICT_LIMIT = CACHE_LIMIT * MAX_LANDED_CHECKS;
/**
 * A tip git could not judge (an error, such as a damaged object or a full disk)
 * is asked again only after this long. Asking on every read ran the failing
 * merge, and rewrote its objects, each time (#7531). A minute, because the
 * cause can be temporary and the branch stays hidden meanwhile.
 */
const LANDED_RETRY_BACKOFF_MS = 60_000;
/** Keys whose check failed, and when each may be asked again. */
const landedRetryAfter = new Map<string, number>();

const SCRATCH_PREFIX = 'claude-mem-merge-tree-';
/** A check ends within a few GIT_TIMEOUT_MS; a folder this old belongs to one that was cut off. */
const SCRATCH_MAX_AGE_MS = 60 * 60_000;
/** Windows refuses to delete a file that an antivirus scan or a git just killed still holds open, usually for well under a second. */
const SCRATCH_REMOVE_ATTEMPTS = 3;
const SCRATCH_REMOVE_RETRY_MS = 200;
/** A live check is two git calls and the delete, so a folder untouched for this long was cut off. */
const SCRATCH_BUSY_MS = 3 * GIT_TIMEOUT_MS;

/** `code` is git's exit code, null when it could not run, was killed or overflowed. */
interface GitResult {
  ok: boolean;
  stdout: string;
  code: number | null;
  /** We ended it: it ran too long or printed too much, and would again. */
  stopped?: boolean;
}

function runGit(cwd: string, args: string[], stdin?: string, env?: Record<string, string>): Promise<GitResult> {
  return new Promise<GitResult>(resolve => {
    let settled = false;
    const settle = (result: GitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn('git', ['-C', cwd, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      ...(env ? { env: { ...sanitizeEnv(process.env), ...env } } : {}),
    });
    // Git for Windows puts a launcher on PATH. Killing only that leaves the real
    // git writing, and its files cannot be deleted (#7531). The PID is safe to
    // use without an identity check: this process still holds the child's handle.
    // taskkill makes git exit with 1, which is an answer here (a conflict, a
    // landed branch, no merge driver), so a stopped git always reports null.
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      logger.info('GIT', 'Stopping a git command that ran too long or printed too much', { command: args.find(arg => /^[a-z][a-z-]+$/.test(arg)) });
      if (process.platform === 'win32' && child.pid) {
        await killProcessTree(child.pid, { expectedStartToken: null }).catch(error => {
          logger.warn('GIT', 'Could not stop a git process that ran too long', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
      child.kill('SIGKILL');
      settle({ ok: false, stdout: '', code: null, stopped });
    };
    const timer = setTimeout(() => void stop(), gitTimeoutMs);
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_GIT_OUTPUT_BYTES) void stop();
    });
    child.on('error', () => settle({ ok: false, stdout: '', code: null }));
    child.on('close', code => settle(stopped ? { ok: false, stdout: '', code: null, stopped } : { ok: code === 0, stdout, code }));
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdin ?? '');
  }).catch(() => ({ ok: false, stdout: '', code: null }));
}

/** Tips of live local branches other than HEAD's. A branch whose upstream is gone was usually merged and deleted. */
function liveOtherBranchTips(forEachRef: string, currentRef: string, headSha: string): string[] {
  const tips = new Set<string>();
  for (const line of forEachRef.split('\n')) {
    const [sha, ref, track] = line.split('\t');
    if (!sha || !ref || ref === currentRef || sha === headSha) continue;
    if (track?.includes('gone')) continue;
    if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) tips.add(sha);
  }
  return [...tips];
}

/**
 * Tips whose changes are already in HEAD: the branch has a net change against
 * its merge base with HEAD, and merging it into HEAD would leave HEAD's tree as
 * it is. That is what a squash or rebase merge leaves behind, since the
 * branch's own commits never enter HEAD's history. A branch with no net change
 * against that merge base (empty commits, or a change and its revert) is not
 * landed. Judged per branch: an experiment and its revert stacked on a
 * squash-merged branch still net to the landed work, so that branch counts as
 * landed and the experiment's memories show. A conflict, an unrelated
 * history, a git without `merge-tree --write-tree` (before 2.38), an error or a
 * timeout counts as not landed, so the branch stays hidden. A timeout is
 * remembered like any answer: asking again would repeat the slow merge, and the
 * objects it writes, on every read (#7531).
 *
 * This runs on every read, so it must leave the repository alone. `merge-tree`
 * stores the files and trees it builds (18 MB for 16 old branches, measured,
 * and again for every new HEAD), so they go to a throwaway object directory.
 * It also runs the user's own merge drivers; those are replaced by `false`,
 * which is a conflict. Nothing is fetched into a partial clone.
 */
async function landedTips(repoRoot: string, headSha: string, tips: string[]): Promise<string[]> {
  const checked = tips.slice(0, MAX_LANDED_CHECKS);
  const verdictKey = (tip: string) => `${repoRoot}\0${headSha}\0${tip}`;
  const now = Date.now();
  const unknown = checked.filter(tip => !landedVerdicts.has(verdictKey(tip)) && (landedRetryAfter.get(verdictKey(tip)) ?? 0) <= now);
  if (unknown.length > 0) {
    for (const [tip, landed] of await checkLanded(repoRoot, headSha, unknown)) {
      landedVerdicts.set(verdictKey(tip), landed);
    }
    for (const tip of unknown) {
      if (!landedVerdicts.has(verdictKey(tip))) landedRetryAfter.set(verdictKey(tip), Date.now() + LANDED_RETRY_BACKOFF_MS);
    }
  }
  const landed = checked.filter(tip => landedVerdicts.get(verdictKey(tip)));
  for (const key of landedVerdicts.keys()) {
    if (landedVerdicts.size <= LANDED_VERDICT_LIMIT) break;
    landedVerdicts.delete(key);
  }
  for (const [key, retryAt] of landedRetryAfter) {
    if (retryAt <= now || landedRetryAfter.size > LANDED_VERDICT_LIMIT) landedRetryAfter.delete(key);
  }
  return landed;
}

/**
 * The throwaway object directory for one question. Another thread on the same
 * question is waited for. Null when a check was cut off and left its folder (a
 * worker thread or a process that ended mid-merge runs no `finally`). Naming
 * the folder after the question keeps a cut-off check from being repeated, with
 * a new folder, on every read: that once left 4,417 folders and 96 GB in 22
 * hours (#7531). The sweep deletes the folder, and the question is asked again.
 */
async function claimScratch(repoRoot: string, headSha: string, tips: string[]): Promise<string | null> {
  const question = createHash('sha256').update([repoRoot, headSha, ...[...tips].sort()].join('\0')).digest('hex').slice(0, 32);
  const scratch = path.join(tmpdir(), `${SCRATCH_PREFIX}${question}`);
  const giveUpAt = Date.now() + SCRATCH_BUSY_MS;
  for (;;) {
    try {
      await mkdir(scratch, { mode: 0o700 });
      return scratch;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(scratch).catch(() => null);
    if (Date.now() > giveUpAt || (info && Date.now() - info.mtimeMs > SCRATCH_BUSY_MS)) return null;
    await new Promise(resolve => setTimeout(resolve, SCRATCH_REMOVE_RETRY_MS));
  }
}

/** Never rejects: a folder that cannot be deleted now must not cost the answers; the sweep retries it. */
async function removeScratch(scratch: string): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rm(scratch, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (attempt >= SCRATCH_REMOVE_ATTEMPTS) {
        logger.warn('GIT', 'Could not delete a temporary merge folder; the next cleanup retries it', {
          scratch, error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
      await new Promise(resolve => setTimeout(resolve, SCRATCH_REMOVE_RETRY_MS));
    }
  }
}

let sweeping = false;

/**
 * Delete the merge folders that cut-off checks left in the temp directory,
 * including the ones from 17.14.0 to 17.15.0 (#7531). One at a time: a folder
 * holds thousands of files, and a backlog of them can take hours, so a sweep
 * already running is left to finish. Never rejects. Returns how many were deleted.
 */
export async function sweepStaleMergeTreeScratch(now = Date.now()): Promise<number> {
  if (sweeping) return 0;
  sweeping = true;
  let removed = 0;
  const entries = await readdir(tmpdir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.name.startsWith(SCRATCH_PREFIX) || !entry.isDirectory()) continue;
    const scratch = path.join(tmpdir(), entry.name);
    const info = await lstat(scratch).catch(() => null);
    if (info && now - info.mtimeMs > SCRATCH_MAX_AGE_MS && await removeScratch(scratch)) removed++;
  }
  sweeping = false;
  return removed;
}

/** A verdict for each tip git could judge; a tip it could not (an error, or another check holds the question) is left out, and asked again after a back-off. */
async function checkLanded(repoRoot: string, headSha: string, tips: string[]): Promise<Map<string, boolean>> {
  const verdicts = new Map<string, boolean>();
  const [headTree, objects, drivers] = await Promise.all([
    runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${headSha}^{tree}`]),
    runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
    runGit(repoRoot, ['config', '--name-only', '--get-regexp', '^merge\\..*\\.driver$']),
  ]);
  const tree = headTree.stdout.trim();
  // `config` exits 1 when no driver is set.
  if (!headTree.ok || !tree || !objects.ok || (drivers.code !== 0 && drivers.code !== 1)) return verdicts;
  const noDrivers = drivers.stdout.split('\n').filter(name => name.length > 0).flatMap(name => ['-c', `${name}=false`]);
  const scratchObjects = await claimScratch(repoRoot, headSha, tips);
  if (!scratchObjects) return verdicts;
  try {
    const env = {
      GIT_OBJECT_DIRECTORY: scratchObjects,
      // Quoted, so a path that holds the list separator stays one path.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: `"${objects.stdout.trim().replace(/["\\]/g, '\\$&')}"`,
      GIT_NO_LAZY_FETCH: '1',
    };
    await Promise.all(tips.map(async tip => {
      const merge = await runGit(repoRoot, [...noDrivers, 'merge-tree', '--write-tree', '--no-messages', headSha, tip], undefined, env);
      // Exit 1 is a conflict; anything else but 0 is an error.
      if (merge.code === 1 || merge.stopped || (merge.ok && merge.stdout.split('\n', 1)[0] !== tree)) {
        verdicts.set(tip, false);
      } else if (merge.ok) {
        // `diff --quiet` exits 1 when the branch changed something since its fork point.
        const changed = await runGit(repoRoot, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', `${headSha}...${tip}`], undefined, env);
        if (changed.code === 0 || changed.code === 1 || changed.stopped) verdicts.set(tip, changed.code === 1);
      }
    }));
  } finally {
    await removeScratch(scratchObjects);
  }
  return verdicts;
}

/**
 * Commits reachable from a live tip in the listed graph (`rev-list --parents`
 * output: commits outside HEAD's history with their parents). The walk does
 * not go through a landed tip, so a branch built on a landed one keeps only
 * its own commits hidden; a landed tip never uncovers the commits of a branch
 * that does not reach it.
 */
function reachableFromLive(listed: string, live: string[], landed: Set<string>): string[] {
  const parents = new Map<string, string[]>();
  for (const line of listed.split('\n')) {
    const [sha, ...rest] = line.split(' ').filter(part => part.length > 0);
    if (sha) parents.set(sha, rest);
  }
  const seen = new Set<string>();
  const stack = [...live];
  while (stack.length > 0) {
    const sha = stack.pop()!;
    if (seen.has(sha) || landed.has(sha) || !parents.has(sha)) continue;
    seen.add(sha);
    stack.push(...parents.get(sha)!);
  }
  return [...seen];
}

interface HiddenCommits {
  /** Commits whose memories stay hidden. */
  hidden: string[];
  /** Some other live branch has commits outside HEAD's history, landed or not. */
  outsideHistory: boolean;
}

async function computeHiddenCommits(repoRoot: string, branch: string, headSha: string): Promise<HiddenCommits | null> {
  const shallow = await runGit(repoRoot, ['rev-parse', '--is-shallow-repository']);
  if (!shallow.ok || shallow.stdout.trim() !== 'false') return null;

  const refs = await runGit(repoRoot, [
    'for-each-ref', '--format=%(objectname)%09%(refname)%09%(upstream:track)',
    '--sort=-committerdate', `--no-merged=${headSha}`, 'refs/heads',
  ]);
  if (!refs.ok) return null;
  const tips = liveOtherBranchTips(refs.stdout, `refs/heads/${branch}`, headSha);
  if (tips.length === 0) return { hidden: [], outsideHistory: false };
  // A failed check must hide, as before; only the steps around it may show everything.
  const landed = new Set(await landedTips(repoRoot, headSha, tips).catch(() => []));
  const live = tips.filter(tip => !landed.has(tip));
  if (live.length === 0) return { hidden: [], outsideHistory: true };

  // Commits on the other live branches that this checkout's history lacks.
  const listed = await runGit(
    repoRoot,
    ['rev-list', '--parents', `--max-count=${MAX_HIDDEN_COMMITS + 1}`, '--stdin'],
    [...live, `^${headSha}`].join('\n') + '\n',
  );
  if (!listed.ok) return null;
  if (listed.stdout.split('\n').filter(line => line.length > 0).length > MAX_HIDDEN_COMMITS) return null;
  return { hidden: reachableFromLive(listed.stdout, live, landed).sort(), outsideHistory: true };
}

/** `running` until the git pass ends: reads that arrive meanwhile share it, however long it takes. */
interface CacheEntry { at: number; refsDigest?: string; running: boolean; value: Promise<HiddenCommits | null> }
const cache = new Map<string, CacheEntry>();

function cachedHiddenCommits(head: BranchHead, now: number): Promise<HiddenCommits | null> {
  const { repoRoot, branch, headSha, refsDigest } = head;
  const key = `${repoRoot}\0${branch}\0${headSha}`;
  const hit = cache.get(key);
  // Other branches can move without changing HEAD. Reads without a fingerprint
  // can still share the latest pass for this checkout.
  if (hit && (!refsDigest || refsDigest === hit.refsDigest) && (hit.running || now - hit.at < RESULT_TTL_MS)) return hit.value;
  const entry: CacheEntry = {
    at: now,
    refsDigest,
    running: true,
    value: computeHiddenCommits(repoRoot, branch, headSha).catch(() => null).finally(() => { entry.running = false; }),
  };
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return entry.value;
}

/** Distinct commits stamped on any observation or summary; the hidden list is cut to these. */
export function stampedCommitShas(db: Database): Set<string> {
  // DISTINCT in every arm, as in projectReadKeys (#7090): the compound UNION
  // can be evaluated by merge, which sorts each arm's output first. Without
  // it each arm hands the merge one row per stamped observation or summary,
  // and that sort spills to SQLite temp files every time the context cache
  // re-renders (#7942).
  const rows = db.query(
    `SELECT DISTINCT commit_sha FROM observations WHERE commit_sha IS NOT NULL
     UNION SELECT DISTINCT commit_sha FROM session_summaries WHERE commit_sha IS NOT NULL`,
  ).all() as Array<{ commit_sha: string }>;
  return new Set(rows.map(row => row.commit_sha));
}

export interface ResolveBranchScopeOptions {
  /** CLAUDE_MEM_BRANCH_SCOPED_MEMORY; anything but 'false' is on. */
  setting?: string;
  /** Stamped commits in the store; when given, the hidden list keeps only these. */
  stamped?: () => Set<string>;
  /**
   * The checkout's head, as the asking hook read it. Given (even null), it is
   * used instead of reading HEAD from `cwd`, so a cached block re-rendered
   * later is scoped to the head it is keyed on.
   */
  head?: BranchHead | null;
  now?: number;
}

/**
 * The scope for reads made from `cwd`, or null to show everything. Never
 * throws: a failure shows everything, as if the feature were off.
 */
export async function resolveBranchScope(
  cwd: string | null | undefined,
  options: ResolveBranchScopeOptions = {},
): Promise<BranchScope | null> {
  if (options.setting === 'false') return null;
  if (options.head === undefined && !cwd) return null;
  try {
    const head = options.head !== undefined ? options.head : readBranchHead(cwd);
    if (!head) return null;
    const hidden = (await cachedHiddenCommits(head, options.now ?? Date.now()))?.hidden;
    if (!hidden || hidden.length === 0) return null;
    const stamped = options.stamped?.();
    const relevant = stamped ? hidden.filter(sha => stamped.has(sha)) : hidden;
    if (relevant.length === 0) return null;
    return { repoRoot: head.repoRoot, branch: head.branch, headSha: head.headSha, hiddenCommitShas: relevant };
  } catch (error) {
    logger.debug('GIT', 'Branch scope unavailable; showing all memories', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * True when another live local branch has commits outside HEAD's history,
 * whether or not its changes already landed. For reads that carry no commit
 * stamp (archived transcript events): they cannot be cut to the hidden
 * commits, and a content check must not open them. False whenever
 * resolveBranchScope would show everything without looking at branches.
 */
export async function otherBranchesOutsideHistory(head: BranchHead, setting?: string): Promise<boolean> {
  if (setting === 'false') return false;
  try {
    const result = await cachedHiddenCommits(head, Date.now());
    return result?.outsideHistory === true;
  } catch {
    return false;
  }
}

/**
 * SQL that keeps a row unless it was made on a hidden commit. Bind the
 * returned param once; `json_each` keeps the statement shape fixed.
 */
export function branchScopeSql(column: string, scope: BranchScope | null | undefined): { sql: string; params: string[] } | null {
  if (!scope || scope.hiddenCommitShas.length === 0) return null;
  return {
    sql: `(${column} IS NULL OR ${column} NOT IN (SELECT value FROM json_each(?)))`,
    params: [JSON.stringify(scope.hiddenCommitShas)],
  };
}

/** Keep only hidden commits that some stored row was made on; null when none is left. */
export function cutBranchScopeToStamped(scope: BranchScope | null | undefined, stamped: () => Set<string>): BranchScope | null {
  if (!scope || scope.hiddenCommitShas.length === 0) return null;
  const known = stamped();
  const relevant = scope.hiddenCommitShas.filter(sha => known.has(sha));
  return relevant.length > 0 ? { ...scope, hiddenCommitShas: relevant } : null;
}

/** Test seam: a limit that a real merge outlasts on any machine. No argument restores the real one. */
export function setGitTimeoutForTests(timeoutMs = GIT_TIMEOUT_MS): void {
  gitTimeoutMs = timeoutMs;
}

/** Test seam: forget cached git results. */
export function resetBranchScopeCacheForTests(): void {
  cache.clear();
  landedVerdicts.clear();
  landedRetryAfter.clear();
}
