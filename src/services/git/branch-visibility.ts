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
import type { Database } from 'bun:sqlite';
import { readBranchHead, type BranchHead } from '../../utils/git-head.js';
import { logger } from '../../utils/logger.js';

export interface BranchScope {
  repoRoot: string;
  branch: string;
  headSha: string;
  /** Stamped commits made on other live branches; rows with these are left out. Never empty. */
  hiddenCommitShas: string[];
}

const GIT_TIMEOUT_MS = 5_000;
/** At most this many other branches (most recently committed first) are checked for having landed in HEAD. */
const MAX_LANDED_CHECKS = 16;
/** Above this many unmerged commits on other branches, show everything rather than bind a huge list. */
export const MAX_HIDDEN_COMMITS = 20_000;
const MAX_GIT_OUTPUT_BYTES = (MAX_HIDDEN_COMMITS + 2) * 65 + 1024 * 64;
/** Repeated reads in one burst (context, search, timeline) share one git pass. */
const RESULT_TTL_MS = 2_000;
const CACHE_LIMIT = 32;

interface GitResult { ok: boolean; stdout: string }

function runGit(cwd: string, args: string[], stdin?: string): Promise<GitResult> {
  return new Promise<GitResult>(resolve => {
    let settled = false;
    const settle = (result: GitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn('git', ['-C', cwd, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle({ ok: false, stdout: '' });
    }, GIT_TIMEOUT_MS);
    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      if (stdout.length > MAX_GIT_OUTPUT_BYTES) {
        child.kill('SIGKILL');
        settle({ ok: false, stdout: '' });
      }
    });
    child.on('error', () => settle({ ok: false, stdout: '' }));
    child.on('close', code => settle({ ok: code === 0, stdout }));
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdin ?? '');
  }).catch(() => ({ ok: false, stdout: '' }));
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
 * Tips whose changes are already in HEAD: merging one into HEAD would leave
 * HEAD's tree as it is. That is what a squash or rebase merge leaves behind,
 * since the branch's own commits never enter HEAD's history. A conflict, an
 * unrelated history, a git without `merge-tree --write-tree` (before 2.38), an
 * error or a timeout counts as not landed, so the branch stays hidden.
 * `merge-tree` stores the trees it builds; for a landed branch they already
 * exist, for any other they are unreachable objects that `git gc` prunes.
 */
async function landedTips(repoRoot: string, headSha: string, tips: string[]): Promise<string[]> {
  const checked = tips.slice(0, MAX_LANDED_CHECKS);
  if (checked.length === 0) return [];
  const [headTree, ...merges] = await Promise.all([
    runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${headSha}^{tree}`]),
    ...checked.map(tip => runGit(repoRoot, ['merge-tree', '--write-tree', '--no-messages', headSha, tip])),
  ]);
  const tree = headTree.stdout.trim();
  if (!headTree.ok || !tree) return [];
  return checked.filter((_, i) => merges[i].ok && merges[i].stdout.split('\n', 1)[0] === tree);
}

async function computeHiddenCommits(repoRoot: string, branch: string, headSha: string): Promise<string[] | null> {
  const shallow = await runGit(repoRoot, ['rev-parse', '--is-shallow-repository']);
  if (!shallow.ok || shallow.stdout.trim() !== 'false') return null;

  const refs = await runGit(repoRoot, [
    'for-each-ref', '--format=%(objectname)%09%(refname)%09%(upstream:track)',
    '--sort=-committerdate', `--no-merged=${headSha}`, 'refs/heads',
  ]);
  if (!refs.ok) return null;
  const tips = liveOtherBranchTips(refs.stdout, `refs/heads/${branch}`, headSha);
  if (tips.length === 0) return [];
  const landed = new Set(await landedTips(repoRoot, headSha, tips));
  const live = tips.filter(tip => !landed.has(tip));
  if (live.length === 0) return [];

  // Commits on the other live branches that neither this checkout's history
  // nor a landed branch has.
  const listed = await runGit(
    repoRoot,
    ['rev-list', `--max-count=${MAX_HIDDEN_COMMITS + 1}`, '--stdin'],
    [...live, `^${headSha}`, ...[...landed].map(tip => `^${tip}`)].join('\n') + '\n',
  );
  if (!listed.ok) return null;
  const hidden = listed.stdout.split('\n').filter(line => line.length > 0);
  if (hidden.length > MAX_HIDDEN_COMMITS) return null;
  return hidden;
}

interface CacheEntry { at: number; value: Promise<string[] | null> }
const cache = new Map<string, CacheEntry>();

function cachedHiddenCommits(repoRoot: string, branch: string, headSha: string, now: number): Promise<string[] | null> {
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
    const hidden = await cachedHiddenCommits(head.repoRoot, head.branch, head.headSha, options.now ?? Date.now());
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

/** Test seam: forget cached git results. */
export function resetBranchScopeCacheForTests(): void {
  cache.clear();
}
