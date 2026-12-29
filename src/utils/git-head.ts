import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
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

function readGitFile(file: string): string | null {
  try {
    // Git permits Unicode whitespace in refs. trim() can select a different branch.
    return readFileSync(file, 'utf-8').replace(/[\r\n]+$/, '');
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
      const content = readGitFile(dotGit);
      // Git paths may contain line terminators; keep the capture single-path.
      const match = content?.match(/^gitdir:\s*(.+)$/s);
      if (!match) return null;
      return { repoRoot: dir, gitDir: path.resolve(dir, match[1]) };
    }
    // A removed nested worktree must not inherit the enclosing checkout's HEAD.
    if (i === 0 && !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function readPackedRef(commonDir: string, ref: string): string | null {
  const packed = readGitFile(path.join(commonDir, 'packed-refs'));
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
    const loose = readGitFile(path.join(gitDir, current)) ?? readGitFile(path.join(commonDir, current));
    if (loose === null) return readPackedRef(commonDir, current);
    if (SHA_RE.test(loose)) return loose;
    const symref = loose.match(/^ref:[ \t]*([^\x00-\x20\x7f]+)$/);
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
  const located = locateGitHead(cwd);
  return located ? located.head : null;
}

// A checkout can have a shared config even before it has a first commit.
export function locateGitRepository(cwd: string) {
  const found = findGitDir(cwd);
  if (!found) return null;
  const commonRel = readGitFile(path.join(found.gitDir, 'commondir'));
  const commonDir = commonRel ? path.resolve(found.gitDir, commonRel) : found.gitDir;
  return { ...found, commonDir };
}

function locateGitHead(cwd: string | undefined | null): { head: GitHead; commonDir: string } | null {
  if (!cwd) return null;
  try {
    const found = locateGitRepository(cwd);
    if (!found) return null;
    const { repoRoot, gitDir, commonDir } = found;
    // Reftable repositories keep refs in binary tables; don't guess.
    if (existsSync(path.join(commonDir, 'reftable'))) return null;

    const head = readGitFile(path.join(gitDir, 'HEAD'));
    if (!head) return null;
    if (SHA_RE.test(head)) return { head: { repoRoot, branch: null, commitSha: head }, commonDir };

    const symref = head.match(/^ref:[ \t]*([^\x00-\x20\x7f]+)$/);
    if (!symref) return null;
    const ref = symref[1];
    const commitSha = resolveRef(gitDir, commonDir, ref);
    if (!commitSha) return null;
    const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
    return { head: { repoRoot, branch, commitSha }, commonDir };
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
  /**
   * A fingerprint of the repository's local and remote-tracking branch refs.
   * Which memories are hidden depends on the other branches too, so a cached
   * startup block keyed on it is refreshed when a branch is deleted, moves or
   * loses its upstream. Absent when it couldn't be read.
   */
  refsDigest?: string;
}

/** A packed-refs file larger than this is not read; the per-minute value stands in. */
const MAX_PACKED_REFS_BYTES = 512 * 1024;
const MAX_REF_FILES = 2000;
const REFS_DIGEST_RE = /^(?:[0-9a-f]{16}|t[0-9]{1,15})$/;

/**
 * Fingerprint `refs/heads` and `refs/remotes` (loose files and packed-refs)
 * from files alone, so the hook stays inside its latency budget. A repository
 * with more refs than we read gets a per-minute value instead, so its cached
 * block is refreshed at least once a minute.
 */
export function readRefsDigest(commonDir: string, nowMs: number = Date.now()): string | undefined {
  try {
    const entries: string[] = [];
    let count = 0;
    const walk = (dir: string, rel: string): boolean => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return true;
      }
      for (const name of names) {
        if (++count > MAX_REF_FILES) return false;
        const full = path.join(dir, name);
        const relName = `${rel}/${name}`;
        let stat;
        try {
          stat = statSync(full);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          if (!walk(full, relName)) return false;
        } else {
          entries.push(`${relName} ${readGitFile(full) ?? ''}`);
        }
      }
      return true;
    };
    for (const top of ['refs/heads', 'refs/remotes']) {
      if (!walk(path.join(commonDir, top), top)) return `t${Math.floor(nowMs / 60_000)}`;
    }
    // packed-refs shares the same budget, and a file too large to hold that
    // many refs is not read at all.
    const minuteValue = `t${Math.floor(nowMs / 60_000)}`;
    const packedPath = path.join(commonDir, 'packed-refs');
    let packedSize = 0;
    try {
      packedSize = statSync(packedPath).size;
    } catch {
      packedSize = 0;
    }
    if (packedSize > MAX_PACKED_REFS_BYTES) return minuteValue;
    const packed = packedSize > 0 ? readGitFile(packedPath) ?? '' : '';
    for (const line of packed.split('\n')) {
      if (!/ refs\/(?:heads|remotes)\//.test(line)) continue;
      if (++count > MAX_REF_FILES) return minuteValue;
      entries.push(`packed ${line}`);
    }
    entries.sort();
    return createHash('sha256').update(entries.join('\n')).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

const MAX_REPO_ROOT_LENGTH = 4096;

/** This cwd's branch head, or null when there is none to scope by (not a checkout, or detached). */
export function readBranchHead(cwd: string | undefined | null): BranchHead | null {
  const located = locateGitHead(cwd);
  if (!located || located.head.branch === null) return null;
  const { head, commonDir } = located;
  return parseBranchHead(head.repoRoot, head.branch, head.commitSha, readRefsDigest(commonDir));
}

/** Validate a branch head that arrived over HTTP or from a cache file; null when any part is off. */
export function parseBranchHead(repoRoot: unknown, branch: unknown, headSha: unknown, refsDigest?: unknown): BranchHead | null {
  const fields = sanitizeGitHeadFields(branch, headSha);
  if (!fields || fields.branch === null) return null;
  if (typeof repoRoot !== 'string' || repoRoot.length === 0 || repoRoot.length > MAX_REPO_ROOT_LENGTH
    || /[\u0000-\u001f\u007f]/.test(repoRoot)) return null;
  // A malformed fingerprint is dropped, not fatal: the head still scopes reads.
  const digest = typeof refsDigest === 'string' && REFS_DIGEST_RE.test(refsDigest) ? refsDigest : undefined;
  return { repoRoot, branch: fields.branch, headSha: fields.commitSha, ...(digest ? { refsDigest: digest } : {}) };
}

/** Query parameters that carry a branch head to the worker's context route; '' for none. */
export function branchHeadQuery(head: BranchHead | null | undefined): string {
  if (!head) return '';
  return `&headRepo=${encodeURIComponent(head.repoRoot)}&headBranch=${encodeURIComponent(head.branch)}&headSha=${head.headSha}`
    + (head.refsDigest ? `&headRefs=${head.refsDigest}` : '');
}

/** The same head as JSON body fields; {} for none, so old body shapes stay unchanged. */
export function branchHeadBody(head: BranchHead | null | undefined): { headRepo?: string; headBranch?: string; headSha?: string } {
  return head ? { headRepo: head.repoRoot, headBranch: head.branch, headSha: head.headSha } : {};
}
