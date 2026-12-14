import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';

/**
 * The checkout a memory was made in: its branch (null when HEAD is detached)
 * and the commit HEAD points at. Branch-scoped memory (#1246, #2038) stamps
 * both on every observation and summary so reads can show only memories made
 * on commits in the current branch's history.
 */
export interface GitHead {
  /** Working-tree root (the directory holding `.git`). */
  repoRoot: string;
  /** Branch short name, e.g. `feature/x`; null for a detached HEAD. */
  branch: string | null;
  /** Full commit SHA (40 hex, or 64 for SHA-256 repositories). */
  commitSha: string;
}

/** Fields a hook adds to a spooled payload; empty when the cwd is not a readable checkout. */
export interface GitHeadFields {
  branch?: string | null;
  commitSha?: string;
}

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_PARENT_WALK = 64;
const MAX_SYMREF_HOPS = 5;

function readTrimmed(file: string): string | null {
  try {
    return readFileSync(file, 'utf-8').trim();
  } catch {
    return null;
  }
}

/** Find the directory holding `.git` at or above `start`, and the git dir it points at. */
function findGitDir(start: string): { repoRoot: string; gitDir: string } | null {
  let dir = path.resolve(start);
  for (let i = 0; i < MAX_PARENT_WALK; i++) {
    const dotGit = path.join(dir, '.git');
    let stat;
    try {
      stat = statSync(dotGit);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) return { repoRoot: dir, gitDir: dotGit };
    if (stat?.isFile()) {
      const content = readTrimmed(dotGit);
      // Git paths may contain line terminators; keep the capture single-path.
      const match = content?.match(/^gitdir:\s*(.+)$/s);
      if (!match) return null;
      return { repoRoot: dir, gitDir: path.resolve(dir, match[1]) };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function readPackedRef(commonDir: string, ref: string): string | null {
  const packed = readTrimmed(path.join(commonDir, 'packed-refs'));
  if (!packed) return null;
  for (const line of packed.split('\n')) {
    if (line.startsWith('#') || line.startsWith('^')) continue;
    const space = line.indexOf(' ');
    if (space > 0 && line.slice(space + 1) === ref) {
      const sha = line.slice(0, space);
      return SHA_RE.test(sha) ? sha : null;
    }
  }
  return null;
}

/** Resolve a ref name to a SHA; per-worktree refs live in gitDir, shared refs in commonDir. */
function resolveRef(gitDir: string, commonDir: string, ref: string): string | null {
  let current = ref;
  for (let hop = 0; hop < MAX_SYMREF_HOPS; hop++) {
    if (!current.startsWith('refs/') || current.includes('..')) return null;
    const loose = readTrimmed(path.join(gitDir, current)) ?? readTrimmed(path.join(commonDir, current));
    if (loose === null) return readPackedRef(commonDir, current);
    if (SHA_RE.test(loose)) return loose;
    const symref = loose.match(/^ref:\s*(\S+)$/);
    if (!symref) return null;
    current = symref[1];
  }
  return null;
}

/**
 * Read the checkout's branch and HEAD commit straight from the `.git` files,
 * with no subprocess, so hooks stay inside their latency budget. Returns null
 * for anything it can't read with certainty: no repository, an unborn branch,
 * reftable storage, or unexpected file contents. Null means "don't stamp",
 * and unstamped memories stay visible on every branch.
 */
export function readGitHead(cwd: string | undefined | null): GitHead | null {
  if (!cwd) return null;
  try {
    const found = findGitDir(cwd);
    if (!found) return null;
    const { repoRoot, gitDir } = found;
    const commonRel = readTrimmed(path.join(gitDir, 'commondir'));
    const commonDir = commonRel ? path.resolve(gitDir, commonRel) : gitDir;
    // Reftable repositories keep refs in binary tables; don't guess.
    if (existsSync(path.join(commonDir, 'reftable'))) return null;

    const head = readTrimmed(path.join(gitDir, 'HEAD'));
    if (!head) return null;
    if (SHA_RE.test(head)) return { repoRoot, branch: null, commitSha: head };

    const symref = head.match(/^ref:\s*(\S+)$/);
    if (!symref) return null;
    const ref = symref[1];
    const commitSha = resolveRef(gitDir, commonDir, ref);
    if (!commitSha) return null;
    const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
    return { repoRoot, branch, commitSha };
  } catch {
    return null;
  }
}

/** Branch fields for a hook payload; `{}` when the cwd isn't a readable checkout, so old payload shapes stay unchanged. */
export function gitHeadFields(cwd: string | undefined | null): GitHeadFields {
  const head = readGitHead(cwd);
  return head ? { branch: head.branch, commitSha: head.commitSha } : {};
}

const MAX_BRANCH_LENGTH = 255;

/**
 * Validate branch fields arriving over HTTP or from a spool file. A commit
 * that isn't a full lowercase SHA drops both fields (the memory stays visible
 * everywhere); a malformed branch name is kept as null next to a good commit.
 */
export function sanitizeGitHeadFields(branch: unknown, commitSha: unknown): { branch: string | null; commitSha: string } | null {
  if (typeof commitSha !== 'string' || !SHA_RE.test(commitSha)) return null;
  const cleanBranch = typeof branch === 'string'
    && branch.length > 0
    && branch.length <= MAX_BRANCH_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(branch)
    ? branch
    : null;
  return { branch: cleanBranch, commitSha };
}

/** The checkout a branch-scoped read is made from: a branch tip, never a detached HEAD. */
export interface BranchHead {
  repoRoot: string;
  branch: string;
  headSha: string;
}

const MAX_REPO_ROOT_LENGTH = 4096;

/** This cwd's branch head, or null when there is none to scope by (not a checkout, or detached). */
export function readBranchHead(cwd: string | undefined | null): BranchHead | null {
  const head = readGitHead(cwd);
  if (!head || head.branch === null) return null;
  return parseBranchHead(head.repoRoot, head.branch, head.commitSha);
}

/** Validate a branch head that arrived over HTTP or from a cache file; null when any part is off. */
export function parseBranchHead(repoRoot: unknown, branch: unknown, headSha: unknown): BranchHead | null {
  const fields = sanitizeGitHeadFields(branch, headSha);
  if (!fields || fields.branch === null) return null;
  if (typeof repoRoot !== 'string' || repoRoot.length === 0 || repoRoot.length > MAX_REPO_ROOT_LENGTH
    || /[\u0000-\u001f\u007f]/.test(repoRoot)) return null;
  return { repoRoot, branch: fields.branch, headSha: fields.commitSha };
}

/** Query parameters that carry a branch head to the worker's context route; '' for none. */
export function branchHeadQuery(head: BranchHead | null | undefined): string {
  if (!head) return '';
  return `&headRepo=${encodeURIComponent(head.repoRoot)}&headBranch=${encodeURIComponent(head.branch)}&headSha=${head.headSha}`;
}

/** The same head as JSON body fields; {} for none, so old body shapes stay unchanged. */
export function branchHeadBody(head: BranchHead | null | undefined): { headRepo?: string; headBranch?: string; headSha?: string } {
  return head ? { headRepo: head.repoRoot, headBranch: head.branch, headSha: head.headSha } : {};
}
