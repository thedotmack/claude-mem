import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitProductsFromCommand } from '../../../src/services/work-view/work-product.mjs';

// The fixture runs each command in real bash to create the commit. `&>>` needs bash 4+;
// macOS ships bash 3.2, which rejects it as a syntax error before git runs.
function bashParses(command) {
  try {
    execFileSync('bash', ['-n', '-c', command], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const bashSupportsAppendBoth = process.platform !== 'win32' && bashParses('true &>>/dev/null');

const cases = [
  ['long separate single quotes', "--message 'fix: preserve long message'", 'fix: preserve long message'],
  ['long equals single quotes', "--message='fix: preserve equals message'", 'fix: preserve equals message'],
  ['long separate double quotes', '--message "fix: preserve long double quotes"', 'fix: preserve long double quotes'],
  ['long equals double quotes', '--message="fix: preserve equals double quotes"', 'fix: preserve equals double quotes'],
  ['long literal backslash', "--message='fix: retain \\$HOME literally'", 'fix: retain \\$HOME literally'],
  ['long separate heredoc', '--message "$(cat <<\'EOF\'\nfix: retain "quoted" heredoc\nEOF\n)"', 'fix: retain "quoted" heredoc'],
  ['long equals heredoc', '--message="$(cat <<\'EOF\'\nfix: retain equals heredoc\nEOF\n)"', 'fix: retain equals heredoc'],
  ['short option control', "-m 'fix: preserve short message'", 'fix: preserve short message'],
  ['clustered option control', "-qm 'fix: preserve clustered message'", 'fix: preserve clustered message'],
  ['long literal shell separators', "--message='fix: preserve ; and && and |'", 'fix: preserve ; and && and |'],
  ['duplicated output descriptor', "2>&1 -m 'fix: descriptor redirection'", 'fix: descriptor redirection'],
  ['duplicated input descriptor', "3<&0 --message='fix: input descriptor'", 'fix: input descriptor'],
  ['combined output redirection', "&>/dev/null --message 'fix: combined redirect'", 'fix: combined redirect'],
  ['combined append redirection', "&>>message-output.log --message 'fix: append redirect'", 'fix: append redirect'],
  ['clobber output redirection', ">|/dev/null --message 'fix: clobber redirect'", 'fix: clobber redirect'],
  ['heredoc before long tag message', "-F - <<'EOF'\nfix: commit before release tag\nEOF", 'fix: commit before release tag', "\ngit tag -a v1 --message 'Release tag'\n"],
  ['heredoc before substituted tag message', "-F - <<'EOF'\nfix: commit before substituted tag\nEOF", 'fix: commit before substituted tag', '\ngit tag -a v1 --message="$(cat <<\'TAG\'\nRelease tag\nTAG\n)"\n'],
];

for (const [name, argument, subject, followup = ' && '] of cases) {
  const skip = process.platform === 'win32'
    || (argument.includes('&>>') && !bashSupportsAppendBoth && 'local bash is older than 4 and cannot run &>>');
  test(name + ' retains a quiet commit in My Work', { skip }, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cmem-message-options-'));
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    try {
      git('init', '-q');
      git('config', 'user.name', 'Message option fixture');
      git('config', 'user.email', 'fixture@example.invalid');
      git('config', 'commit.gpgSign', 'false');
      git('config', 'core.hooksPath', join(cwd, 'no-hooks'));
      const command = `git commit --allow-empty -q ${argument}${followup}git log --oneline --abbrev=40 -1`;
      const output = execFileSync('bash', ['-c', command], { cwd, env, encoding: 'utf8' });
      const sha = git('rev-parse', 'HEAD');
      assert.equal(git('log', '-1', '--format=%s'), subject);
      const products = gitProductsFromCommand(command, {}, output);
      assert.equal(products.length, 1);
      assert.equal(products[0].sha, sha);
      assert.equal(products[0].title, `${sha.slice(0, 7)} ${subject}`);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

test('a quiet commit keeps its subject when -m is unquoted or attached to its value', () => {
  for (const [argument, subject] of [
    ['-q -m wip', 'wip'],
    ['-qam wip', 'wip'],
    ['-q --message=wip', 'wip'],
    ['-q -m"fix: attached message"', 'fix: attached message'],
    ["-qm'fix: attached message'", 'fix: attached message'],
    ['-q -mcomment', 'comment'],
    ['-q -Ssam@example.com -m "Real subject"', 'Real subject'],
  ]) {
    const products = gitProductsFromCommand(`git commit ${argument} && git log --oneline -1`, {}, `abc1234 ${subject}\n`);
    assert.deepEqual(products.map(product => product.title), [`abc1234 ${subject}`], argument);
  }
  // The first message is the subject; the second one is the body.
  assert.deepEqual(gitProductsFromCommand('git commit -q -m wip -m "The body" && git log --oneline -2', {}, 'abc1234 wip\ndef5678 The body\n')
    .map(product => product.sha), ['abc1234']);
});

test('a quiet commit is matched by its whole message word, never by the start of it', () => {
  for (const argument of [String.raw`fix\ bug`, 'fix" bug"', `"fix"' bug'`]) {
    const products = gitProductsFromCommand(`git commit -q -m ${argument} && git log --oneline -2`, {}, 'abc1234 fix bug\ndef5678 fix\n');
    assert.deepEqual(products.map(product => product.title), ['abc1234 fix bug'], argument);
  }
});
