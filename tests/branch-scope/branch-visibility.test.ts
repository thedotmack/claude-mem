// Branch-scoped memory (#1246, #2038): a checkout hides memories made on
// commits of other live local branches that its own history lacks, and shows
// everything whenever it can't tell.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { Database } from 'bun:sqlite';
import { resolveBranchScope, branchScopeSql, cutBranchScopeToStamped, otherBranchesOutsideHistory, resetBranchScopeCacheForTests } from '../../src/services/git/branch-visibility.js';
import { parseBranchHead, readBranchHead } from '../../src/utils/git-head.js';

let root: string;
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env }).trim();
}
function commit(cwd: string, name: string): string {
  writeFileSync(path.join(cwd, `${name}.txt`), name);
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', name);
  return git(cwd, 'rev-parse', 'HEAD');
}
function repo(): { dir: string; base: string; feature: string; mainOnly: string } {
  const dir = path.join(root, 'repo');
  execFileSync('mkdir', ['-p', dir]);
  git(dir, 'init', '-q', '-b', 'main');
  const base = commit(dir, 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  const feature = commit(dir, 'feature-work');
  git(dir, 'checkout', '-q', 'main');
  const mainOnly = commit(dir, 'main-work');
  return { dir, base, feature, mainOnly };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cm-branch-vis-'));
  resetBranchScopeCacheForTests();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveBranchScope', () => {
  it('hides the other live branch and shows this branch and shared history', async () => {
    const r = repo();
    const onMain = await resolveBranchScope(r.dir);
    expect(onMain?.branch).toBe('main');
    expect(onMain?.hiddenCommitShas).toEqual([r.feature]);

    git(r.dir, 'checkout', '-q', 'feature');
    resetBranchScopeCacheForTests();
    const onFeature = await resolveBranchScope(r.dir);
    // main's newer commit is not in feature's history; the shared base is.
    expect(onFeature?.hiddenCommitShas).toEqual([r.mainOnly]);
  });

  it('shows a branch once it is merged into this one', async () => {
    const r = repo();
    git(r.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-edit', 'feature');
    expect(await resolveBranchScope(r.dir)).toBeNull();
  });

  it('shows a deleted branch (the usual end of a squash merge)', async () => {
    const r = repo();
    git(r.dir, 'branch', '-q', '-D', 'feature');
    expect(await resolveBranchScope(r.dir)).toBeNull();
  });

  it('shows a kept local branch whose upstream was deleted after a merge', async () => {
    const r = repo();
    const remote = path.join(root, 'remote.git');
    git(root, 'init', '-q', '--bare', remote);
    git(r.dir, 'remote', 'add', 'origin', remote);
    git(r.dir, 'push', '-q', '-u', 'origin', 'feature');
    expect((await resolveBranchScope(r.dir))?.hiddenCommitShas).toEqual([r.feature]);

    git(remote, 'branch', '-q', '-D', 'feature');
    git(r.dir, 'fetch', '-q', '--prune', 'origin');
    resetBranchScopeCacheForTests();
    expect(await resolveBranchScope(r.dir)).toBeNull();
  });

  describe('a kept local branch with its upstream still present', () => {
    // GitHub's "Squash and merge" / "Rebase and merge" leave the branch's own
    // commits out of main's history; the local branch and its upstream stay.
    function published(): { dir: string; other: string; base: string; first: string; second: string } {
      const dir = path.join(root, 'repo');
      const remote = path.join(root, 'remote.git');
      const other = path.join(root, 'other');
      execFileSync('mkdir', ['-p', dir]);
      git(root, 'init', '-q', '--bare', '-b', 'main', remote);
      git(dir, 'init', '-q', '-b', 'main');
      const base = commit(dir, 'base');
      git(dir, 'remote', 'add', 'origin', remote);
      git(dir, 'push', '-q', '-u', 'origin', 'main');
      git(dir, 'checkout', '-q', '-b', 'feature');
      const first = commit(dir, 'feature-one');
      const second = commit(dir, 'feature-two');
      git(dir, 'push', '-q', '-u', 'origin', 'feature');
      git(root, 'clone', '-q', remote, other);
      commit(other, 'main-work');
      return { dir, other, base, first, second };
    }
    function landOnMain(r: { dir: string; other: string }, how: (other: string) => void): void {
      how(r.other);
      git(r.other, 'push', '-q', 'origin', 'main');
      git(r.dir, 'checkout', '-q', 'main');
      git(r.dir, 'pull', '-q', '--ff-only');
      expect(git(r.dir, 'branch', '-vv', '--list', 'feature')).not.toContain('gone');
      resetBranchScopeCacheForTests();
    }
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];

    it('shows it once its pull request was squash-merged', async () => {
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
      });
      expect(await resolveBranchScope(r.dir)).toBeNull();
    });

    it('shows it once its pull request was rebase-merged', async () => {
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'cherry-pick', `${r.base}..origin/feature`);
      });
      expect(git(r.dir, 'branch', '--contains', r.second, '--list', 'main')).toBe('');
      expect(await resolveBranchScope(r.dir)).toBeNull();
    });

    it('keeps an unmerged one hidden', async () => {
      const r = published();
      landOnMain(r, () => {});
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas.sort()).toEqual([r.first, r.second].sort());
    });

    it('keeps one hidden when only part of it was squash-merged', async () => {
      // Landing is judged per branch: the second commit's change is not in
      // main, so both commits stay hidden until the rest lands or the branch goes.
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'cherry-pick', r.first);
      });
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas.sort()).toEqual([r.first, r.second].sort());
    });

    it('shows the landed commits even when an unmerged branch is built on them', async () => {
      const r = published();
      git(r.dir, 'checkout', '-q', '-b', 'follow-up', 'feature');
      const followUp = commit(r.dir, 'follow-up-work');
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
      });
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas).toEqual([followUp]);
    });

    it('keeps a branch with no net change hidden (empty commit, or a change and its revert)', async () => {
      const r = published();
      landOnMain(r, () => {});
      git(r.dir, 'checkout', '-q', '-b', 'empty', 'main');
      git(r.dir, ...id, 'commit', '-q', '--allow-empty', '-m', 'empty');
      const empty = git(r.dir, 'rev-parse', 'HEAD');
      git(r.dir, 'checkout', '-q', '-b', 'reverted', 'main');
      const change = commit(r.dir, 'reverted-change');
      git(r.dir, ...id, 'revert', '--no-edit', 'HEAD');
      const revert = git(r.dir, 'rev-parse', 'HEAD');
      git(r.dir, 'checkout', '-q', 'main');
      git(r.dir, 'branch', '-q', '-D', 'feature');
      resetBranchScopeCacheForTests();
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas.sort()).toEqual([empty, change, revert].sort());
    });

    // `feature` adds cache.ts; main adds its own cache.ts, so merging feature
    // conflicts and feature is not landed. `undo` starts from feature.
    function conflictingFeatureWithUndo(undo: (dir: string) => void): { dir: string; feature: string } {
      const dir = path.join(root, 'undo-repo');
      execFileSync('mkdir', ['-p', dir]);
      git(dir, 'init', '-q', '-b', 'main');
      commit(dir, 'base');
      git(dir, 'checkout', '-q', '-b', 'feature');
      writeFileSync(path.join(dir, 'cache.ts'), 'export const ttl = 60;\n');
      git(dir, 'add', '.');
      git(dir, ...id, 'commit', '-q', '-m', 'cache ttl 60');
      const feature = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', '-b', 'undo');
      git(dir, ...id, 'revert', '--no-edit', 'HEAD');
      undo(dir);
      git(dir, 'checkout', '-q', 'main');
      writeFileSync(path.join(dir, 'cache.ts'), 'export const ttl = 120;\n');
      git(dir, 'add', '.');
      git(dir, ...id, 'commit', '-q', '-m', 'cache ttl 120');
      return { dir, feature };
    }

    it('keeps a conflicting branch hidden when another branch built on it reverts it', async () => {
      const r = conflictingFeatureWithUndo(() => {});
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas).toContain(r.feature);
    });

    it('keeps a conflicting branch hidden when a landed branch is built on it', async () => {
      // `undo` reverts feature and adds other.txt; main gets other.txt too, so
      // undo has landed. Its history still holds feature's commit.
      const r = conflictingFeatureWithUndo(dir => {
        commit(dir, 'other');
      });
      git(r.dir, 'checkout', '-q', 'main');
      writeFileSync(path.join(r.dir, 'other.txt'), 'other');
      git(r.dir, 'add', '.');
      git(r.dir, ...id, 'commit', '-q', '-m', 'other (#2)');
      resetBranchScopeCacheForTests();
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas).toEqual([r.feature]);
    });

    it('still reports other branch work outside history for unstamped reads', async () => {
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
      });
      const head = readBranchHead(r.dir)!;
      expect(await resolveBranchScope(r.dir)).toBeNull();
      expect(await otherBranchesOutsideHistory(head)).toBe(true);
      expect(await otherBranchesOutsideHistory(head, 'false')).toBe(false);
      git(r.dir, 'branch', '-q', '-D', 'feature');
      resetBranchScopeCacheForTests();
      expect(await otherBranchesOutsideHistory(head)).toBe(false);
    });

    it('shows a reverted experiment stacked on a squash-merged branch (known per-branch limit)', async () => {
      // `follow` adds an experiment to feature and reverts it. Its net change
      // against the merge base with main is feature's work, which landed, so
      // follow counts as landed and the experiment and its revert show on main.
      // Archived events stay closed: follow is still outside main's history.
      const r = published();
      git(r.dir, 'checkout', '-q', '-b', 'follow', 'feature');
      const experiment = commit(r.dir, 'experiment');
      git(r.dir, ...id, 'revert', '--no-edit', 'HEAD');
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
      });
      expect(git(r.dir, 'branch', '--contains', experiment, '--list', 'main')).toBe('');
      expect(await resolveBranchScope(r.dir)).toBeNull();
      expect(await otherBranchesOutsideHistory(readBranchHead(r.dir)!)).toBe(true);
    });

    it('checks at most 16 branches for having landed; the rest stay hidden', async () => {
      const dir = path.join(root, 'many');
      execFileSync('mkdir', ['-p', dir]);
      git(dir, 'init', '-q', '-b', 'main');
      commit(dir, 'base');
      const tips: string[] = [];
      for (let i = 0; i < 17; i++) {
        git(dir, 'checkout', '-q', '-b', `b${i}`, 'main');
        tips.push(commit(dir, `b${i}`));
        git(dir, 'checkout', '-q', 'main');
        git(dir, ...id, 'merge', '-q', '--squash', `b${i}`);
        git(dir, ...id, 'commit', '-q', '-m', `b${i} (#${i})`);
      }
      const hidden = (await resolveBranchScope(dir))?.hiddenCommitShas ?? [];
      expect(hidden).toHaveLength(1);
      expect(tips).toContain(hidden[0]);
    }, 30_000); // about 120 git commands: over Bun's default 5 s on a busy machine

    it('keeps it hidden when git has no merge-tree --write-tree', async () => {
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
      });
      // A git before 2.38 rejects these arguments with a usage error.
      const bin = path.join(root, 'old-git');
      execFileSync('mkdir', ['-p', bin]);
      const realGit = execFileSync('which', ['git'], { encoding: 'utf-8' }).trim();
      writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$3" = merge-tree ] && exit 129\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
      const savedPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
      try {
        expect((await resolveBranchScope(r.dir))?.hiddenCommitShas.sort()).toEqual([r.first, r.second].sort());
      } finally {
        process.env.PATH = savedPath;
      }
    });

    it('checks without writing to the repository or running its merge drivers', async () => {
      // Both sides changed notes.txt, so the check has to build a merged file,
      // and notes.txt has a merge driver of the user's own.
      const dir = path.join(root, 'driver:repo');
      const ran = path.join(root, 'driver-ran');
      execFileSync('mkdir', ['-p', dir]);
      git(dir, 'init', '-q', '-b', 'main');
      const notes = (first: string, last: string) => writeFileSync(path.join(dir, 'notes.txt'), [first, 'b', 'c', 'd', 'e', last, ''].join('\n'));
      notes('a', 'f');
      writeFileSync(path.join(dir, '.gitattributes'), 'notes.txt merge=own\n');
      git(dir, 'config', 'merge.own.driver', `touch '${ran}'`);
      commit(dir, 'base');
      git(dir, 'checkout', '-q', '-b', 'feature');
      notes('A', 'f');
      const feature = commit(dir, 'feature');
      git(dir, 'checkout', '-q', 'main');
      notes('a', 'F');
      commit(dir, 'main-work');
      const landedTip = commit(dir, 'landed');
      git(dir, 'branch', 'landed');
      git(dir, 'reset', '-q', '--hard', 'HEAD~1');
      commit(dir, 'landed');
      git(dir, ...id, 'commit', '-q', '--amend', '-m', 'Landed (#1)');
      expect(git(dir, 'rev-parse', 'HEAD')).not.toBe(landedTip);

      const before = git(dir, 'count-objects', '-v');
      expect((await resolveBranchScope(dir))?.hiddenCommitShas).toEqual([feature]);
      expect(git(dir, 'count-objects', '-v')).toBe(before);
      expect(existsSync(ran)).toBe(false);
    });

    it('keeps it hidden when merging it into this branch would conflict', async () => {
      const r = published();
      landOnMain(r, other => {
        git(other, ...id, 'merge', '-q', '--squash', 'origin/feature');
        git(other, ...id, 'commit', '-q', '-m', 'Feature (#1)');
        // main later rewrites a line the branch added: merging the branch conflicts.
        writeFileSync(path.join(other, 'feature-two.txt'), 'changed on main');
        git(other, ...id, 'commit', '-q', '-am', 'edit');
      });
      expect((await resolveBranchScope(r.dir))?.hiddenCommitShas.sort()).toEqual([r.first, r.second].sort());
    });
  });

  it('keeps only commits that some memory was stamped with', async () => {
    const r = repo();
    expect(await resolveBranchScope(r.dir, { stamped: () => new Set(['f'.repeat(40)]) })).toBeNull();
    expect((await resolveBranchScope(r.dir, { stamped: () => new Set([r.feature]) }))?.hiddenCommitShas).toEqual([r.feature]);
  });

  it('shows everything when off, detached, shallow, outside git, or with no cwd', async () => {
    const r = repo();
    expect(await resolveBranchScope(r.dir, { setting: 'false' })).toBeNull();
    expect(await resolveBranchScope(undefined)).toBeNull();
    expect(await resolveBranchScope(path.join(root))).toBeNull();

    git(r.dir, 'checkout', '-q', '--detach', r.base);
    resetBranchScopeCacheForTests();
    expect(await resolveBranchScope(r.dir)).toBeNull();
    git(r.dir, 'checkout', '-q', 'main');

    const shallow = path.join(root, 'shallow');
    git(root, 'clone', '-q', '--depth', '1', '--no-single-branch', `file://${r.dir}`, shallow);
    git(shallow, 'branch', '-q', 'feature', 'origin/feature');
    expect(await resolveBranchScope(shallow)).toBeNull();
  });
});

describe('branchScopeSql', () => {
  it('keeps unstamped rows and rows not on a hidden commit', () => {
    const db = new Database(':memory:');
    try {
      db.run('CREATE TABLE o (id INTEGER, commit_sha TEXT)');
      db.run("INSERT INTO o VALUES (1, NULL), (2, 'aaa'), (3, 'bbb')");
      const clause = branchScopeSql('o.commit_sha', { repoRoot: '/r', branch: 'main', headSha: 'h', hiddenCommitShas: ['bbb'] })!;
      const ids = db.query(`SELECT id FROM o WHERE ${clause.sql} ORDER BY id`).all(...clause.params);
      expect(ids).toEqual([{ id: 1 }, { id: 2 }]);
      expect(branchScopeSql('o.commit_sha', null)).toBeNull();
    } finally {
      db.close();
    }
  });
});

describe('resolveBranchScope with a head from the asking hook', () => {
  it('scopes to the given head, not to what the checkout has now', async () => {
    const r = repo();
    const mainHead = readBranchHead(r.dir)!;
    expect(mainHead).toMatchObject({ repoRoot: r.dir, branch: 'main', headSha: r.mainOnly });
    git(r.dir, 'checkout', '-q', 'feature');
    const scope = await resolveBranchScope(null, { head: mainHead });
    expect(scope?.branch).toBe('main');
    expect(scope?.hiddenCommitShas).toEqual([r.feature]);
  });

  it('shows everything for a null head or an unreadable repository', async () => {
    const r = repo();
    expect(await resolveBranchScope(r.dir, { head: null })).toBeNull();
    expect(await resolveBranchScope(null, {
      head: { repoRoot: path.join(root, 'elsewhere'), branch: 'main', headSha: r.mainOnly },
    })).toBeNull();
  });

  it('cuts the hidden list to stamped commits', () => {
    const scope = { repoRoot: '/r', branch: 'main', headSha: 'c'.repeat(40), hiddenCommitShas: ['a'.repeat(40), 'b'.repeat(40)] };
    expect(cutBranchScopeToStamped(scope, () => new Set(['b'.repeat(40)]))?.hiddenCommitShas).toEqual(['b'.repeat(40)]);
    expect(cutBranchScopeToStamped(scope, () => new Set())).toBeNull();
    expect(cutBranchScopeToStamped(null, () => new Set(['a'.repeat(40)]))).toBeNull();
  });
});

describe('refs fingerprint for cached startup memory', () => {
  it('updates visibility when another branch moves within a single burst of reads', async () => {
    const r = repo();
    const now = Date.now();
    expect((await resolveBranchScope(r.dir, { now }))?.hiddenCommitShas).toEqual([r.feature]);

    git(r.dir, 'checkout', '-q', 'feature');
    const later = commit(r.dir, 'later');
    git(r.dir, 'checkout', '-q', 'main');
    expect((await resolveBranchScope(r.dir, { now }))?.hiddenCommitShas).toContain(later);

    git(r.dir, 'branch', '-D', 'feature');
    expect(await resolveBranchScope(r.dir, { now })).toBeNull();
  });

  it('changes when another branch is deleted or moves, and not otherwise', () => {
    const r = repo();
    const first = readBranchHead(r.dir)!.refsDigest;
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(readBranchHead(r.dir)!.refsDigest).toBe(first);

    git(r.dir, 'branch', '-D', 'feature');
    const afterDelete = readBranchHead(r.dir)!.refsDigest;
    expect(afterDelete).not.toBe(first);

    git(r.dir, 'branch', 'other', r.base);
    expect(readBranchHead(r.dir)!.refsDigest).not.toBe(afterDelete);
  });

  it('falls back to a per-minute value when packed-refs holds too many branch refs', async () => {
    const { readRefsDigest } = await import('../../src/utils/git-head.js');
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    const now = 90 * 60_000;
    const line = (i: number) => `${'c'.repeat(40)} refs/heads/b${i}`;

    const few = mkdtempSync(join(tmpdir(), 'refs-few-'));
    mkdirSync(join(few, 'refs', 'heads'), { recursive: true });
    writeFileSync(join(few, 'packed-refs'), Array.from({ length: 10 }, (_, i) => line(i)).join('\n'));
    expect(readRefsDigest(few, now)).toMatch(/^[0-9a-f]{16}$/);

    const many = mkdtempSync(join(tmpdir(), 'refs-many-'));
    writeFileSync(join(many, 'packed-refs'), Array.from({ length: 2001 }, (_, i) => line(i)).join('\n'));
    expect(readRefsDigest(many, now)).toBe('t90');

    const huge = mkdtempSync(join(tmpdir(), 'refs-huge-'));
    writeFileSync(join(huge, 'packed-refs'), `# pack-refs\n${'x'.repeat(600 * 1024)}`);
    expect(readRefsDigest(huge, now)).toBe('t90');
  });

  it('keys the context cache on it, and drops a malformed one without losing the head', async () => {
    const { contextCacheKeys, contextCacheVariantId, isValidCachedBranchHead } = await import('../../src/shared/context-cache.js');
    const head = { repoRoot: '/r', branch: 'main', headSha: 'a'.repeat(40) };
    const a = contextCacheVariantId(contextCacheKeys(['p'], undefined, false, undefined, { ...head, refsDigest: '0123456789abcdef' }));
    const b = contextCacheVariantId(contextCacheKeys(['p'], undefined, false, undefined, { ...head, refsDigest: 'fedcba9876543210' }));
    const none = contextCacheVariantId(contextCacheKeys(['p'], undefined, false, undefined, head));
    expect(new Set([a, b, none]).size).toBe(3);
    expect(parseBranchHead('/r', 'main', 'a'.repeat(40), 'not a digest')).toEqual(head);
    expect(isValidCachedBranchHead({ ...head, refsDigest: '0123456789abcdef' })).toBe(true);
    expect(isValidCachedBranchHead({ ...head, refsDigest: 'bad digest' })).toBe(false);
  });
});
