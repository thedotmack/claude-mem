import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitProductsFromCommand, productsFromToolUse } from '../../../src/services/work-view/work-product.mjs';

// The captured shell spelling is parsed, never executed. Native Git receives
// only these fixed argv arrays against the test's temporary repositories.
const quote = (value: string) => /^[\w./:=@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'"'"'`)}'`;
const command = (args: string[]) => ['git', ...args.map(quote)].join(' ');

function repository() {
  const directory = mkdtempSync(join(tmpdir(), 'work-product-global-options-'));
  const checkout = join(directory, 'checkout with spaces');
  const remote = join(directory, 'remote.git');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(directory, 'empty-config'), LC_ALL: 'C' };
  const git = (args: string[]) => execFileSync('git', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '--initial-branch=main', checkout]);
  git(['init', '--bare', remote]);
  for (const [key, value] of [['user.name', 'Fixture Author'], ['user.email', 'fixture@example.test'], ['commit.gpgsign', 'false'], ['core.hooksPath', join(directory, 'no-hooks')]]) {
    git(['-C', checkout, 'config', key, value]);
  }
  mkdirSync(join(directory, 'no-hooks'));
  const run = (args: string[]) => {
    const result = spawnSync('git', args, { env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || result.error?.message || `git exited ${result.status}`);
    return { command: command(args), response: { stdout: result.stdout, stderr: result.stderr }, out: result.stdout + '\n' + result.stderr };
  };
  return { directory, checkout, remote, git, run };
}

test('native commits retain their products with paging, locking and repository-location global options', () => {
  const r = repository();
  try {
    const prefixes = [
      ['--no-pager', '-C', r.checkout],
      ['-P', '-C', r.checkout],
      ['--no-optional-locks', '-C', r.checkout],
      ['-c', 'core.quotepath=false', '--no-pager', '-C', r.checkout],
      [`--git-dir=${join(r.checkout, '.git')}`, `--work-tree=${r.checkout}`],
      ['--git-dir', join(r.checkout, '.git'), '--work-tree', r.checkout],
    ];
    for (const [index, prefix] of prefixes.entries()) {
      const subject = `Record global option case ${index}`;
      const captured = r.run([...prefix, 'commit', '--allow-empty', '-m', subject]);
      const sha = r.git(['-C', r.checkout, 'rev-parse', 'HEAD']).trim();
      const products = productsFromToolUse({ id: index + 1, tool_name: 'Bash',
        tool_input: JSON.stringify({ command: captured.command }), tool_response: JSON.stringify(captured.response), created_at_epoch: 100 + index });
      expect(products).toHaveLength(1);
      expect(products[0]).toMatchObject({ kind: 'commit', branch: 'main', title: `${sha.slice(0, 7)} ${subject}`,
        atEpoch: 100 + index, sourceRef: { kind: 'tool-use', id: index + 1 } });
      expect(sha.startsWith(products[0].sha)).toBe(true);
    }
  } finally { rmSync(r.directory, { recursive: true, force: true }); }
});

test('a commit keeps its product when only part of a -c value is quoted', () => {
  const out = '[main abc1234] Example subject\n 1 file changed';
  for (const input of [
    'git -c user.name="Fixture Author" -c user.email=a@example.test commit -m "Example subject"',
    "git -c user.name='Fixture Author' commit -m 'Example subject'",
    'git -C "$HOME"/checkout commit -m "Example subject"',
    String.raw`git -C my\ checkout commit -m "Example subject"`,
  ]) expect(gitProductsFromCommand(input, {}, out), input).toMatchObject([{ kind: 'commit', sha: 'abc1234' }]);
});

test('quiet commits still use their own message when a global option precedes the command', () => {
  const r = repository();
  try {
    const prefix = ['--no-pager', '-C', r.checkout];
    const captured = r.run([...prefix, 'commit', '--allow-empty', '-q', '-m', 'Retain the quiet subject']);
    const logged = r.run([...prefix, 'log', '-1', '--oneline']);
    const combined = `${captured.command} && ${logged.command}`;
    const products = gitProductsFromCommand(combined, {}, logged.out);
    expect(products).toHaveLength(1);
    expect(products[0].title).toContain('Retain the quiet subject');
  } finally { rmSync(r.directory, { recursive: true, force: true }); }
});

test('native branch creation and push retain evidence while dry-run push stays uncredited', () => {
  const r = repository();
  try {
    r.run(['-C', r.checkout, 'commit', '--allow-empty', '-m', 'Initial commit']);
    const prefix = ['--no-pager', '-C', r.checkout];
    const switched = r.run([...prefix, 'switch', '-c', 'feature/global-options']);
    expect(gitProductsFromCommand(switched.command, switched.response, switched.out).map((product: any) => product.branch))
      .toEqual(['feature/global-options']);
    const simulated = r.run([...prefix, 'push', '--dry-run', r.remote, 'HEAD:refs/heads/feature/global-options']);
    expect(gitProductsFromCommand(simulated.command, simulated.response, simulated.out)).toEqual([]);
    expect(r.git(['--git-dir', r.remote, 'for-each-ref', '--format=%(refname)', 'refs/heads']).trim()).toBe('');
    const pushed = r.run([...prefix, 'push', r.remote, 'HEAD:refs/heads/feature/global-options']);
    expect(gitProductsFromCommand(pushed.command, pushed.response, pushed.out).map((product: any) => product.branch))
      .toEqual(['feature/global-options']);
    expect(r.git(['--git-dir', r.remote, 'rev-parse', 'refs/heads/feature/global-options']).trim())
      .toBe(r.git(['-C', r.checkout, 'rev-parse', 'HEAD']).trim());
  } finally { rmSync(r.directory, { recursive: true, force: true }); }
});

test('global options do not turn reads, quoted mentions or unknown prefixes into created products', () => {
  const out = '[main abcdef1] Example subject\n';
  for (const input of [
    'git --no-pager log --oneline',
    `printf '%s' 'git --no-pager commit -m "Example subject"'`,
    'git --version commit -m "Example subject"',
    'git --unsupported-global commit -m "Example subject"',
  ]) expect(gitProductsFromCommand(input, {}, out)).toEqual([]);
});

test('a commit or push made with environment variables set for that command is recorded', () => {
  const out = '[main abc1234] Example subject\n 1 file changed';
  for (const input of [
    'HUSKY=0 git commit -m "Example subject"',
    'git add . && GIT_AUTHOR_DATE="2026-01-02 10:00" GIT_COMMITTER_DATE=\'2026-01-02 10:00\' git commit -m "Example subject"',
    'env HUSKY=0 rtk git commit -m "Example subject"',
    'GIT_PAGER= git commit -m "Example subject"',
    String.raw`GIT_SSH_COMMAND=ssh\ -i\ key git commit -m "Example subject"`,
  ]) {
    expect(gitProductsFromCommand(input, {}, out), input).toMatchObject([{ kind: 'commit', sha: 'abc1234', branch: 'main' }]);
  }
  expect(gitProductsFromCommand('GIT_SSH_COMMAND="ssh -i key" git push origin feature', {},
    'To github.com:owner/repo.git\n   abc1234..def5678  feature -> feature')).toMatchObject([{ kind: 'branch', branch: 'feature', repo: 'owner/repo' }]);
  // Text that only mentions the command still made nothing.
  expect(gitProductsFromCommand('echo HUSKY=0 git commit -m "Example subject"', {}, out)).toEqual([]);
});
