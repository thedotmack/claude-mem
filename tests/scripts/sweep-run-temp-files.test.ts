import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { scratchDir } from '../helpers/scratch-dir.js';

const SCRIPT = join(import.meta.dir, '..', '..', '.claude', 'skills', 'community-sweep', 'scripts', 'run-temp-files.ts');

// The sweep runs on the owner's Mac, and the in-use check needs lsof.
describe.skipIf(process.platform === 'win32' || !Bun.which('lsof'))('community sweep temporary files', () => {
  let root: string;
  let checkout: string;
  let runs: string;
  let runFolder: string;
  let environment: Record<string, string | undefined>;

  function git(...args: string[]): string {
    const result = Bun.spawnSync(['git', ...args], { cwd: checkout, env: environment });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.toString().trim();
  }

  function tempFiles(...args: string[]): { exitCode: number; output: string } {
    const result = Bun.spawnSync([process.execPath, SCRIPT, ...args], { cwd: checkout, env: environment });
    return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}`.trim() };
  }

  /** A stand-in for gh: GitHub has the commits named here and no others. */
  function githubHas(...commits: string[]): void {
    const known = commits.map((commit) => `*/commits/${commit}) exit 0 ;;`).join('\n');
    writeFileSync(join(root, 'bin', 'gh'), `#!/bin/sh\ncase "$2" in\n${known}\nesac\nexit 1\n`);
    chmodSync(join(root, 'bin', 'gh'), 0o755);
  }

  beforeEach(() => {
    root = realpathSync(scratchDir('sweep-temp-files'));
    checkout = join(root, 'checkout');
    runs = join(root, 'runs');
    runFolder = join(runs, 'CS-1');
    for (const folder of [checkout, runFolder, join(root, 'bin'), join(root, 'system-temp')]) mkdirSync(folder, { recursive: true });
    environment = {
      PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
      HOME: root,
      TMPDIR: join(root, 'system-temp'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Sweep', GIT_AUTHOR_EMAIL: 'sweep@example.com',
      GIT_COMMITTER_NAME: 'Sweep', GIT_COMMITTER_EMAIL: 'sweep@example.com',
    };
    git('init', '-q', '-b', 'main');
    mkdirSync(join(checkout, 'plugin'));
    writeFileSync(join(checkout, 'plugin', 'bundle.cjs'), 'built\n');
    writeFileSync(join(checkout, 'source.ts'), 'original\n');
    writeFileSync(join(checkout, '.gitignore'), 'node_modules\n.claude\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'start');
    githubHas(git('rev-parse', 'HEAD'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('removes everything the run made and nothing else', () => {
    git('branch', 'owners-branch');
    writeFileSync(join(root, 'system-temp', 'owners-file'), '');
    const tempDir = tempFiles('temp-dir', runFolder).output;
    expect(tempFiles('temp-dir', runFolder).output).toBe(tempDir);
    writeFileSync(join(tempDir, 'test-leftover'), '');
    const worktree = tempFiles('worktree', runFolder, 'pr-7', 'main').output;
    mkdirSync(join(worktree, 'node_modules'));
    writeFileSync(join(worktree, 'plugin', 'bundle.cjs'), 'rebuilt\n');
    expect(tempFiles('track', runFolder, 'branch', 'pr-7').exitCode).toBe(0);
    git('-C', worktree, 'checkout', '-q', '-b', 'pr-7');
    const download = join(root, 'download');
    expect(tempFiles('track', runFolder, 'path', download).exitCode).toBe(0);
    mkdirSync(download);
    expect(tempFiles('leftovers', runs).output).toContain('CS-1 (NO REPORT)');

    const cleaned = tempFiles('clean', runFolder);

    expect(cleaned.output).toEndWith('4 removed, 0 kept');
    expect(cleaned.exitCode).toBe(0);
    expect([tempDir, worktree, download].filter(existsSync)).toEqual([]);
    expect(git('branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'owners-branch']);
    expect(readdirSync(join(root, 'system-temp'))).toEqual(['owners-file']);
    // Build output is not work, so there was nothing to save.
    expect(git('for-each-ref', 'refs/sweep-saved')).toBe('');
    expect(tempFiles('leftovers', runs).output).toBe('');
    expect(tempFiles('clean', runFolder).output).toBe('0 removed, 0 kept');
  });

  it('refuses to list something that already exists', () => {
    git('branch', 'owners-branch');
    expect(tempFiles('track', runFolder, 'branch', 'owners-branch').exitCode).toBe(1);
    expect(tempFiles('track', runFolder, 'path', checkout).exitCode).toBe(1);
    expect(tempFiles('track', runFolder, 'path', 'relative/folder').exitCode).toBe(1);
    expect(tempFiles('clean', runFolder).output).toBe('0 removed, 0 kept');
    expect(existsSync(join(checkout, 'source.ts'))).toBe(true);
  });

  it('saves work that is nowhere else before removing its worktree', () => {
    const worktree = tempFiles('worktree', runFolder, 'fix', 'main').output;
    writeFileSync(join(worktree, 'source.ts'), 'committed\n');
    git('-C', worktree, 'commit', '-q', '-am', 'unpushed');
    writeFileSync(join(worktree, 'new.ts'), 'never committed\n');

    expect(tempFiles('clean', runFolder).exitCode).toBe(0);

    expect(existsSync(worktree)).toBe(false);
    const saved = git('for-each-ref', '--format=%(refname)', 'refs/sweep-saved');
    expect(saved).toBe('refs/sweep-saved/CS-1/community-CS-1-fix');
    expect(git('show', `${saved}:source.ts`)).toBe('committed');
    expect(git('show', `${saved}:new.ts`)).toBe('never committed');
  });

  it('saves a merge only when someone had to resolve it', () => {
    const start = git('rev-parse', 'main');
    const makeMerge = (name: string, theirs: string, resolution?: string): string[] => {
      const worktree = tempFiles('worktree', runFolder, name, start).output;
      const commit = (file: string, text: string): string => {
        writeFileSync(join(worktree, file), text);
        git('-C', worktree, 'add', '-A');
        git('-C', worktree, 'commit', '-q', '-m', file);
        return git('-C', worktree, 'rev-parse', 'HEAD');
      };
      const pushed = [commit('source.ts', `${name} contributor\n`)];
      git('-C', worktree, 'checkout', '-q', '--detach', start);
      pushed.push(commit(theirs, `${name} main\n`));
      try {
        git('-C', worktree, 'merge', '-q', '--no-edit', pushed[0]!);
      } catch {
        commit('source.ts', resolution!);
      }
      return pushed;
    };
    const pushed = [...makeMerge('trial', 'other.ts'), ...makeMerge('resolved', 'source.ts', 'both\n')];
    githubHas(start, ...pushed);

    expect(tempFiles('clean', runFolder).output).toEndWith('2 removed, 0 kept');

    const saved = git('for-each-ref', '--format=%(refname)', 'refs/sweep-saved');
    expect(saved).toBe('refs/sweep-saved/CS-1/community-CS-1-resolved');
    expect(git('show', `${saved}:source.ts`)).toBe('both');
  });

  it('keeps a worktree something is still working in, says so, and removes it next time', async () => {
    const worktree = tempFiles('worktree', runFolder, 'busy', 'main').output;
    const worker = Bun.spawn(['sleep', '60'], { cwd: worktree });
    try {
      const cleaned = tempFiles('clean', runFolder);
      expect(cleaned.exitCode).toBe(1);
      expect(cleaned.output).toContain(`KEPT worktree ${worktree}: process ${worker.pid} is working in it`);
      expect(existsSync(worktree)).toBe(true);
    } finally {
      worker.kill();
      await worker.exited;
    }
    expect(tempFiles('clean', runFolder).output).toEndWith('1 removed, 0 kept');
  });
});
