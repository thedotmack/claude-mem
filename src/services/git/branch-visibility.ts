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
import { mkdtemp, readdir, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type { Database } from 'bun:sqlite';
import { readBranchHead, type BranchHead } from '../../utils/git-head.js';
import { logger } from '../../utils/logger.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';

export interface BranchScope {
  repoRoot: string;
  branch: string;
  headSha: string;
  /** Stamped commits made on other live branches; rows with these are left out. Never empty. */
  hiddenCommitShas: string[];
}

const GIT_TIMEOUT_MS = 5_000;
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
 * A tip git could not judge (error, timeout) hides for now and is asked again
 * only after this back-off (#7531): a conflicting merge on a large repository
 * can outlast GIT_TIMEOUT_MS, and re-asking on every read rewrote thousands of
 * objects each time.
 */
const LANDED_RETRY_BACKOFF_MS = 60_000;
/** Keys whose check failed and may not be retried before this time. */
const landedRetryAfter = new Map<string, number>();

/** Every merge-tree scratch directory starts with this prefix in the temp directory. */
const SCRATCH_PREFIX = 'claude-mem-merge-tree-';
/** A scratch directory this old belongs to a dead or terminated reader (#7531); reclaim it. */
const SCRATCH_STALE_MS = 10 * 60_000;
/** Minimum time between the background sweeps of leftover scratch directories. */
const SCRATCH_SWEEP_INTERVAL_MS = 60_000;
/** Retry transient EBUSY/EPERM removals (Windows antivirus, indexer, search). */
const SCRATCH_RM_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
/** Scratch directories of checks still running in this process; the sweep never touches them. */
const liveScratch = new Set<string>();

export interface SweepStaleMergeTreeScratchOptions {
  baseDir?: string;
  now?: number;
  maxAgeMs?: number;
  /** Directories to leave alone even when stale; defaults to the ones in use here. */
  live?: ReadonlySet<string>;
}

/**
 * Remove scratch directories a terminated reader thread or a killed hook
 * process left behind (#7531): their `finally` cleanup never runs, and each
 * directory can hold thousands of merge objects. A directory is removed when
 * it is old enough that no live check could still own it. Never rejects; a
 * directory that cannot be removed is left for the next sweep.
 */
export async function sweepStaleMergeTreeScratch(options: SweepStaleMergeTreeScratchOptions = {}): Promise<string[]> {
  const { baseDir = tmpdir(), now = Date.now(), maxAgeMs = SCRATCH_STALE_MS, live = liveScratch } = options;
  let names: string[];
  try {
    names = await readdir(baseDir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!name.startsWith(SCRATCH_PREFIX)) continue;
    const dir = path.join(baseDir, name);
    if (live.has(dir)) continue;
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory() || now - info.mtimeMs < maxAgeMs) continue;
    try {
      await rm(dir, SCRATCH_RM_OPTIONS);
      removed.push(dir);
    } catch (error) {
      logger.warn('GIT', 'Could not remove a stale merge-tree scratch directory', { dir, error: String(error) });
    }
  }
  return removed;
}

let sweptScratchOnce = false;
let lastScratchSweepAt = 0;

/** Sweep leftovers once per module instance, then at most once a minute. */
function sweepScratchSoon(): void {
  const now = Date.now();
  if (sweptScratchOnce && now - lastScratchSweepAt < SCRATCH_SWEEP_INTERVAL_MS) return;
  sweptScratchOnce = true;
  lastScratchSweepAt = now;
  // Not awaited: reclaiming leftovers must not delay the read that triggered it.
  void sweepStaleMergeTreeScratch({ now }).then(removed => {
    if (removed.length > 0) logger.debug('GIT', 'Removed stale merge-tree scratch directories', { count: removed.length });
  });
}

/** `code` is git's exit code, null when it could not run, was killed or overflowed. */
interface GitResult { ok: boolean; stdout: string; code: number | null }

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
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle({ ok: false, stdout: '', code: null });
    }, GIT_TIMEOUT_MS);
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_GIT_OUTPUT_BYTES) {
        child.kill('SIGKILL');
        settle({ ok: false, stdout: '', code: null });
      }
    });
    child.on('error', () => settle({ ok: false, stdout: '', code: null }));
    child.on('close', code => settle({ ok: code === 0, stdout, code }));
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
 * timeout counts as not landed, so the branch stays hidden.
 *
 * This runs on every read, so it must leave the repository alone. `merge-tree`
 * stores the files and trees it builds (18 MB for 16 old branches, measured,
 * and again for every new HEAD), so they go to a throwaway object directory.
 * A reader thread killed past its timeout never runs the cleanup, so whatever
 * survives it is reclaimed by sweeping stale scratch directories (#7531).
 * It also runs the user's own merge drivers; those are replaced by `false`,
 * which is a conflict. Nothing is fetched into a partial clone.
 */
async function landedTips(repoRoot: string, headSha: string, tips: string[]): Promise<string[]> {
  const checked = tips.slice(0, MAX_LANDED_CHECKS);
  const verdictKey = (tip: string) => `${repoRoot}\0${headSha}\0${tip}`;
  const now = Date.now();
  const unknown = checked.filter(tip => {
    const key = verdictKey(tip);
    return !landedVerdicts.has(key) && (landedRetryAfter.get(key) ?? 0) <= now;
  });
  if (unknown.length > 0) {
    for (const [tip, landed] of await checkLanded(repoRoot, headSha, unknown)) {
      landedVerdicts.set(verdictKey(tip), landed);
    }
    for (const tip of unknown) {
      const key = verdictKey(tip);
      if (!landedVerdicts.has(key)) landedRetryAfter.set(key, Date.now() + LANDED_RETRY_BACKOFF_MS);
    }
  }
  const landed = checked.filter(tip => landedVerdicts.get(verdictKey(tip)));
  for (const key of landedVerdicts.keys()) {
    if (landedVerdicts.size <= LANDED_VERDICT_LIMIT) break;
    landedVerdicts.delete(key);
  }
  for (const [key, at] of landedRetryAfter) {
    if (at <= now) landedRetryAfter.delete(key);
  }
  for (const key of landedRetryAfter.keys()) {
    if (landedRetryAfter.size <= LANDED_VERDICT_LIMIT) break;
    landedRetryAfter.delete(key);
  }
  return landed;
}

/** A verdict for each tip git could judge; a tip it could not (an error, a timeout) is asked again after a back-off. */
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
  sweepScratchSoon();
  const scratchObjects = await mkdtemp(path.join(tmpdir(), SCRATCH_PREFIX));
  liveScratch.add(scratchObjects);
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
      if (merge.code === 1 || (merge.ok && merge.stdout.split('\n', 1)[0] !== tree)) {
        verdicts.set(tip, false);
      } else if (merge.ok) {
        // `diff --quiet` exits 1 when the branch changed something since its fork point.
        const changed = await runGit(repoRoot, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', `${headSha}...${tip}`], undefined, env);
        if (changed.code === 0 || changed.code === 1) verdicts.set(tip, changed.code === 1);
      }
    }));
  } finally {
    try {
      await rm(scratchObjects, SCRATCH_RM_OPTIONS);
    } catch (error) {
      logger.warn('GIT', 'merge-tree scratch directory cleanup failed', { scratchObjects, error: String(error) });
    } finally {
      liveScratch.delete(scratchObjects);
    }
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

interface CacheEntry { at: number; value: Promise<HiddenCommits | null> }
const cache = new Map<string, CacheEntry>();

function cachedHiddenCommits(repoRoot: string, branch: string, headSha: string, now: number): Promise<HiddenCommits | null> {
  const key = `${repoRoot}\0${branch}\0${headSha}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < RESULT_TTL_MS) return hit.value;
  const value = computeHiddenCommits(repoRoot, branch, headSha).catch(() => null);
  cache.delete(key);
  cache.set(key, { at: now, value });
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return value;
}

/** Distinct commits stamped on any observation or summary; the hidden list is cut to these. */
export function stampedCommitShas(db: Database): Set<string> {
  const rows = db.query(
    `SELECT commit_sha FROM observations WHERE commit_sha IS NOT NULL
     UNION SELECT commit_sha FROM session_summaries WHERE commit_sha IS NOT NULL`,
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
    const hidden = (await cachedHiddenCommits(head.repoRoot, head.branch, head.headSha, options.now ?? Date.now()))?.hidden;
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
    const result = await cachedHiddenCommits(head.repoRoot, head.branch, head.headSha, Date.now());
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

/** Test seam: forget cached git results and reset the scratch sweep gating. */
export function resetBranchScopeCacheForTests(): void {
  cache.clear();
  landedVerdicts.clear();
  landedRetryAfter.clear();
  sweptScratchOnce = false;
  lastScratchSweepAt = 0;
}
