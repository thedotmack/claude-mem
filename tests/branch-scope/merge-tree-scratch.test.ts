// #7531: merge-tree scratch directories in the temp directory must not outlive
// the read that made them, and an unjudgeable merge must not be re-run on
// every read.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { resolveBranchScope, sweepStaleMergeTreeScratch, resetBranchScopeCacheForTests } from '../../src/services/git/branch-visibility.js';
import { readBranchHead } from '../../src/utils/git-head.js';

const SCRATCH_PREFIX = 'claude-mem-merge-tree-';
const RESULT_TTL_MS = 2_000;

let root: string;
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env }).trim();
}
const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
function commit(cwd: string, name: string): string {
  writeFileSync(path.join(cwd, `${name}.txt`), name);
  git(cwd, 'add', '.');
  git(cwd, ...id, 'commit', '-q', '-m', name);
  return git(cwd, 'rev-parse', 'HEAD');
}
function repo(): { dir: string; feature: string } {
  const dir = path.join(root, 'repo');
  execFileSync('mkdir', ['-p', dir]);
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commit(dir, 'feature-work');
  git(dir, 'checkout', '-q', 'main');
  commit(dir, 'main-work');
  return { dir, feature };
}
/** A repository whose only other branch conflicts with main, so merge-tree writes objects. */
function conflictingRepo(): { dir: string; feature: string } {
  const dir = path.join(root, 'conflict');
  execFileSync('mkdir', ['-p', dir]);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'shared.txt'), 'base');
  git(dir, 'add', '.');
  git(dir, ...id, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(dir, 'shared.txt'), 'feature change');
  git(dir, 'add', '.');
  git(dir, ...id, 'commit', '-q', '-m', 'feature change');
  const feature = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');
  writeFileSync(path.join(dir, 'shared.txt'), 'main change');
  git(dir, 'add', '.');
  git(dir, ...id, 'commit', '-q', '-m', 'main change');
  return { dir, feature };
}
function scratchDirs(base = tmpdir()): string[] {
  return readdirSync(base).filter(name => name.startsWith(SCRATCH_PREFIX)).sort();
}
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cm-merge-tree-scratch-'));
  resetBranchScopeCacheForTests();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('sweepStaleMergeTreeScratch', () => {
  it('removes a stale scratch directory and keeps fresh, live and foreign ones', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'cm-scratch-sweep-'));
    const old = new Date(Date.now() - 30 * 60_000);
    const make = (name: string) => {
      const dir = path.join(base, name);
      mkdirSync(dir, { recursive: true });
      return dir;
    };
    const stale = make(`${SCRATCH_PREFIX}stale`);
    utimesSync(stale, old, old);
    const fresh = make(`${SCRATCH_PREFIX}fresh`);
    const live = make(`${SCRATCH_PREFIX}live`);
    utimesSync(live, old, old);
    const foreign = make('someone-elses');
    utimesSync(foreign, old, old);
    try {
      const removed = await sweepStaleMergeTreeScratch({ baseDir: base, now: Date.now(), live: new Set([live]) });
      expect(removed).toEqual([stale]);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(live)).toBe(true);
      expect(existsSync(foreign)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('returns nothing when the base directory cannot be read', async () => {
    expect(await sweepStaleMergeTreeScratch({ baseDir: path.join(tmpdir(), 'cm-no-such-dir-7531') })).toEqual([]);
  });
});

describe('checkLanded scratch cleanup', () => {
  it('leaves no scratch directory behind after a read', async () => {
    const r = conflictingRepo();
    const before = scratchDirs();
    const scope = await resolveBranchScope(r.dir);
    expect(scope?.hiddenCommitShas).toEqual([r.feature]);
    expect(scratchDirs()).toEqual(before);
  });

  it('a read sweeps a scratch directory a terminated reader left behind', async () => {
    const stale = mkdtempSync(path.join(tmpdir(), SCRATCH_PREFIX));
    const old = new Date(Date.now() - 30 * 60_000);
    utimesSync(stale, old, old);
    try {
      const r = repo();
      await resolveBranchScope(r.dir);
      const deadline = Date.now() + 5_000;
      while (existsSync(stale) && Date.now() < deadline) await sleep(50);
      expect(existsSync(stale)).toBe(false);
    } finally {
      rmSync(stale, { recursive: true, force: true });
    }
  });
});

describe('unjudgeable merge back-off (#7531)', () => {
  /** A conflicting repo whose feature tree object is corrupt, so merge-tree fails with an error. */
  function corruptedRepo(): { dir: string; feature: string } {
    const r = conflictingRepo();
    // Only the tree object is corrupt: rev-list still walks the intact commit,
    // while every merge-tree that needs the branch's tree fails (exit 128).
    const treeSha = git(r.dir, 'rev-parse', `${r.feature}^{tree}`);
    const object = path.join(r.dir, '.git', 'objects', treeSha.slice(0, 2), treeSha.slice(2));
    rmSync(object);
    writeFileSync(object, 'corrupted');
    return r;
  }
  /** merge-tree invocations git itself recorded in the trace file. */
  function mergeTreeCalls(file: string): number {
    try {
      return readFileSync(file, 'utf8').split('\n').filter(line => line.includes('merge-tree')).length;
    } catch {
      return 0;
    }
  }

  it('does not re-run a merge git could not judge within the back-off, and asks again at a new HEAD', async () => {
    const r = corruptedRepo();
    const trace = path.join(root, 'git-trace');
    rmSync(trace, { force: true });
    const savedTrace = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    try {
      // A merge that errors leaves no verdict, so the branch hides (fail-safe)…
      const scope = await resolveBranchScope(r.dir);
      expect(scope?.hiddenCommitShas).toEqual([r.feature]);
      expect(mergeTreeCalls(trace)).toBe(1);
      // …and the next read inside the back-off does not pay for the merge again.
      await sleep(RESULT_TTL_MS + 100);
      // Touch the checkout before the next read: bun 1.4's runner can miss a
      // child process's exit when the spawn starts directly in a timer
      // callback's continuation, which left the check hanging (suite-only).
      expect(readBranchHead(r.dir)?.headSha).toBe(git(r.dir, 'rev-parse', 'HEAD'));
      const afterBackoff = await resolveBranchScope(r.dir);
      expect(afterBackoff?.hiddenCommitShas).toEqual([r.feature]);
      expect(mergeTreeCalls(trace)).toBe(1);
      // A new HEAD rotates the key, so the check is asked again.
      const headSha = commit(r.dir, 'more-main-work');
      await sleep(RESULT_TTL_MS + 100);
      expect(readBranchHead(r.dir)?.headSha).toBe(headSha);
      const atNewHead = await resolveBranchScope(r.dir);
      expect(atNewHead?.hiddenCommitShas).toEqual([r.feature]);
      expect(mergeTreeCalls(trace)).toBe(2);
    } finally {
      if (savedTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = savedTrace;
    }
  }, 30_000);
});