// The landed check's temporary object folders (#7531): 17.14.0 to 17.15.0 left
// a new one behind on every read whenever the check was cut off.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from 'bun:test';
import { execFileSync, spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { resolveBranchScope, resetBranchScopeCacheForTests, setGitTimeoutForTests, sweepStaleMergeTreeScratch } from '../../src/services/git/branch-visibility.js';
import { logger } from '../../src/utils/logger.js';

const PREFIX = 'claude-mem-merge-tree-';
const MODULE = path.join(import.meta.dir, '../../src/services/git/branch-visibility.ts');
const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
let root: string, temp: string, dir: string, feature: string, calls: string;

const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf-8' }).trim();
const commit = (name: string): string => {
  writeFileSync(path.join(dir, `${name}.txt`), name);
  git('add', '.');
  git('commit', '-q', '-m', name);
  return git('rev-parse', 'HEAD');
};
const folders = (): string[] => readdirSync(temp).filter(name => name.startsWith(PREFIX));
const merges = (): number => (existsSync(calls) ? readFileSync(calls, 'utf-8').split('\n').filter(Boolean).length : 0);

/** A git on PATH that records each merge-tree call and runs `onMerge` for it. */
function wrapGit(onMerge: string): void {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf-8' }).trim();
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'git'),
    `#!/bin/sh\nif [ "$3" = merge-tree ]; then echo x >> '${calls}'; ${onMerge}; fi\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cm-merge-scratch-')));
  temp = path.join(root, 'temp');
  dir = path.join(root, 'repo');
  calls = path.join(root, 'calls');
  mkdirSync(temp);
  mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  commit('base');
  git('checkout', '-q', '-b', 'feature');
  feature = commit('feature-work');
  git('checkout', '-q', 'main');
  commit('main-work');
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp;
  resetBranchScopeCacheForTests();
});

afterEach(() => {
  setGitTimeoutForTests();
  mock.restore();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (process.platform !== 'win32') execFileSync('chmod', ['-R', 'u+rwx', root]);
  rmSync(root, { recursive: true, force: true });
});

describe('temporary merge folders', () => {
  it('are gone after a check', async () => {
    expect((await resolveBranchScope(dir))?.hiddenCommitShas).toEqual([feature]);
    expect(folders()).toEqual([]);
  });

  it('are swept once old, and left alone while a check may be using them', async () => {
    const make = (name: string, ageMinutes: number): void => {
      mkdirSync(path.join(temp, name, 'ab'), { recursive: true });
      writeFileSync(path.join(temp, name, 'ab', 'object'), 'x', { mode: 0o444 });
      const at = new Date(Date.now() - ageMinutes * 60_000);
      utimesSync(path.join(temp, name), at, at);
    };
    make(`${PREFIX}aB3xYz`, 90); // the random names 17.14.0 to 17.15.0 used
    make(`${PREFIX}${'a'.repeat(32)}`, 90);
    make(`${PREFIX}${'b'.repeat(32)}`, 1);
    make('someone-elses-folder', 90);

    expect(await sweepStaleMergeTreeScratch()).toBe(2);
    expect(readdirSync(temp).sort()).toEqual([`${PREFIX}${'b'.repeat(32)}`, 'someone-elses-folder']);
  });

  // Needs a real git: on Windows a fake one would not sit behind Git for
  // Windows' launcher, which is what the timeout failed to stop.
  it('are gone after a merge that outlasts the timeout', async () => {
    const files = 60_000; // conflicts this many take over 4 s on the fastest CI runner, so 1 s always cuts them off
    const commitOf = (ref: string, mark: number, from = ''): string => {
      const parts = [`commit refs/heads/${ref}\nmark :${mark}\ncommitter t <t@example.com> ${1700000000 + mark} +0000\ndata ${ref.length}\n${ref}\n${from}`];
      for (let i = 0; i < files; i++) {
        const text = `head ${i}\n${ref} ${mark} ${i}\ntail\n`;
        parts.push(`M 100644 inline d${i % 500}/f${i}.txt\ndata ${text.length}\n${text}\n`);
      }
      return parts.join('');
    };
    dir = path.join(root, 'large');
    mkdirSync(dir);
    git('init', '-q', '-b', 'main');
    execFileSync('git', ['fast-import', '--quiet'], {
      cwd: dir,
      input: commitOf('main', 1) + commitOf('large', 2, 'from :1\n') + commitOf('main', 3, 'from :1\n'),
    });
    const info = spyOn(logger, 'info');

    setGitTimeoutForTests(1_000);
    expect((await resolveBranchScope(dir))?.hiddenCommitShas).toEqual([git('rev-parse', 'large')]);
    expect(info.mock.calls.filter(([, message]) => message.startsWith('Stopping a git command')).map(call => call[2])).toEqual([{ command: 'merge-tree' }]);
    expect(folders()).toEqual([]);
  }, 60_000);

  describe.skipIf(process.platform === 'win32')('when the check is cut off', () => {
    it('are not made again on every later read', async () => {
      wrapGit('exec sleep 30');
      // A process that ends mid-merge, like a terminated reader thread, runs no `finally`.
      const child = spawn(process.execPath, ['-e', `const m = await import(${JSON.stringify(MODULE)}); await m.resolveBranchScope(${JSON.stringify(dir)});`], { env: process.env, stdio: 'ignore' });
      const ended = new Promise(resolve => child.on('exit', resolve));
      while (merges() === 0) await Bun.sleep(20);
      child.kill('SIGKILL');
      await ended;
      expect(folders()).toHaveLength(1);
      const aMinuteAgo = new Date(Date.now() - 60_000);
      utimesSync(path.join(temp, folders()[0]), aMinuteAgo, aMinuteAgo);

      for (let read = 0; read < 3; read++) {
        resetBranchScopeCacheForTests(); // each read in a fresh thread
        expect((await resolveBranchScope(dir))?.hiddenCommitShas).toEqual([feature]);
      }
      expect(merges()).toBe(1);
      expect(folders()).toHaveLength(1);
    }, 30_000);

    it('a second thread on the same question waits for the first and gets the answer', async () => {
      git('merge', '-q', '--squash', 'feature');
      git('commit', '-q', '-m', 'Feature (#1)');
      wrapGit('sleep 1');
      const code = `const m = await import(${JSON.stringify(MODULE)}); console.log(await m.resolveBranchScope(${JSON.stringify(dir)}) === null);`;
      const read = async (): Promise<string> => {
        const child = Bun.spawn([process.execPath, '-e', code], { env: process.env, stdout: 'pipe', stderr: 'ignore' });
        return (await new Response(child.stdout).text()).trim();
      };
      // The squash-merged branch has landed, so both must show everything.
      expect(await Promise.all([read(), read()])).toEqual(['true', 'true']);
      expect(folders()).toEqual([]);
    }, 30_000);

    it('a read that arrives during a long check shares it', async () => {
      wrapGit('sleep 1');
      const now = Date.now();
      // The second read is past the 2 s result cache while the first still runs.
      const reads = await Promise.all([now, now + 60_000].map(at => resolveBranchScope(dir, { now: at })));
      expect(reads.map(scope => scope?.hiddenCommitShas)).toEqual([[feature], [feature]]);
      expect(merges()).toBe(1);
    }, 30_000);

    it('a merge that timed out is not run again', async () => {
      wrapGit('exec sleep 30');
      const now = Date.now();
      // Past the 2 s result cache, so the second read asks again.
      for (const at of [now, now + 60_000]) {
        expect((await resolveBranchScope(dir, { now: at }))?.hiddenCommitShas).toEqual([feature]);
      }
      expect(merges()).toBe(1);
      expect(folders()).toEqual([]);
    }, 30_000);

    it('a merge git could not judge is not run on every read, and is asked again at a new HEAD', async () => {
      wrapGit('exit 128');
      const now = Date.now();
      // Past the 2 s result cache, so the second read asks again.
      for (const at of [now, now + 60_000]) {
        expect((await resolveBranchScope(dir, { now: at }))?.hiddenCommitShas).toEqual([feature]);
      }
      expect(merges()).toBe(1);

      commit('more-main-work');
      expect((await resolveBranchScope(dir))?.hiddenCommitShas).toEqual([feature]);
      expect(merges()).toBe(2);
      expect(folders()).toEqual([]);
    }, 30_000);

    it('a merge git could not judge is asked again once the back-off has passed', async () => {
      wrapGit('exit 128');
      const now = Date.now();
      await resolveBranchScope(dir, { now });
      const clock = spyOn(Date, 'now').mockReturnValue(now + 120_000);
      try {
        await resolveBranchScope(dir, { now: now + 120_000 });
      } finally {
        clock.mockRestore();
      }
      expect(merges()).toBe(2);
    }, 30_000);

    it.skipIf(process.getuid?.() === 0)('a folder that cannot be deleted does not cost the answer', async () => {
      git('merge', '-q', '--squash', 'feature');
      git('commit', '-q', '-m', 'Feature (#1)');
      wrapGit('mkdir "$GIT_OBJECT_DIRECTORY/held"; touch "$GIT_OBJECT_DIRECTORY/held/file"; chmod 500 "$GIT_OBJECT_DIRECTORY/held"');
      const now = Date.now();
      for (const at of [now, now + 60_000]) {
        // The squash-merged branch has landed, so nothing is hidden.
        expect(await resolveBranchScope(dir, { now: at })).toBeNull();
      }
      expect(merges()).toBe(1);
      expect(folders()).toHaveLength(1);
    }, 30_000);
  });
});
