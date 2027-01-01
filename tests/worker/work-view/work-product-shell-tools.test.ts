// Work product from every shell tool claude-mem records, not only the one named Bash. On Windows, Claude Code runs
// commands through its PowerShell tool, and without Git Bash it has no Bash tool at all.
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { antigravityCliAdapter } from '../../../src/cli/adapters/antigravity-cli.js';
import { createToolUsesSchema, upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { gitProductsFromCommand, mergeProducts, productsFromToolUse, readProductRecords } from '../../../src/services/work-view/work-product.mjs';

/** What My Work reads back for one session's recorded calls: stored by the real writer, found by the real queries. */
function recorded(calls: Array<{ toolName: string; input: unknown; response: unknown }>, platformSource = 'claude') {
  const db = new Database(':memory:');
  try {
    createToolUsesSchema(db);
    db.exec(`CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, prompt_number INTEGER, files_modified TEXT, created_at_epoch INTEGER);
      CREATE TABLE deliverables (id INTEGER PRIMARY KEY, project TEXT, content_session_id TEXT, platform_source TEXT, title TEXT, kind TEXT, source_path TEXT, bucket_path TEXT, created_at_epoch INTEGER);`);
    calls.forEach(({ toolName, input, response }, index) => upsertToolUse(db, {
      toolUseId: `call-${index}`, contentSessionId: 'session', sessionDbId: 1, project: 'app', platformSource, toolName,
      toolInput: JSON.stringify(input), toolResponse: JSON.stringify(response), promptNumber: 1, createdAtEpoch: 100 + index,
    }));
    const { productCalls } = readProductRecords((sql: string, params: any[]) => db.prepare(sql).all(...params), 0, 2000, { database: db });
    return mergeProducts([productCalls.flatMap(productsFromToolUse)]).map(({ kind, title, url }: any) => ({ kind, title, url }));
  } finally { db.close(); }
}

const COMMITTED = '[fix/login 5df56ae] Keep the session after login\n 1 file changed, 2 insertions(+)\n';
const PUSHED = 'To https://github.com/acme/app.git\n * [new branch]      fix/login -> fix/login\n';
const OPENED = 'https://github.com/acme/app/pull/42\n';
const commit = { kind: 'commit', title: '5df56ae Keep the session after login', url: 'https://github.com/acme/app/commit/5df56ae' };
const branch = { kind: 'branch', title: 'fix/login', url: 'https://github.com/acme/app/tree/fix/login' };
const pullRequest = { kind: 'pull-request', title: 'Keep the session after login', url: 'https://github.com/acme/app/pull/42' };

test('a branch, commit, push and pull request are the same work product whichever shell tool ran them', () => {
  const steps = [
    ['git checkout -b fix/login', '', "Switched to a new branch 'fix/login'\n"],
    ['git commit -am "Keep the session after login"', COMMITTED, ''],
    ['git push -u origin fix/login', '', PUSHED],
    ['gh pr create --title "Keep the session after login" --body "Fixes the logout loop."', OPENED, ''],
  ];
  // Claude Code records both streams; Antigravity and the Codex transcript record the output as one string.
  const calls = (toolName: string, field = 'command', oneString = false) => steps.map(([command, stdout, stderr]) =>
    ({ toolName, input: { [field]: command }, response: oneString ? stdout + stderr : { stdout, stderr } }));
  const expected = [pullRequest, branch, commit];
  expect(recorded(calls('Bash'))).toEqual(expected);
  expect(recorded(calls('PowerShell'))).toEqual(expected);
  expect(recorded(calls('run_command', 'command', true))).toEqual(expected);
  expect(recorded(calls('exec_command', 'cmd', true))).toEqual(expected);
  expect(recorded(calls('exec', 'command', true), 'openclaw')).toEqual(expected);
  expect(recorded(calls('execute_pwsh', 'command', true), 'kiro')).toEqual(expected);
  const respond = (toolName: string, wrap: (output: string) => unknown) =>
    calls(toolName, 'command', true).map(call => ({ ...call, response: wrap(call.response as string) }));
  expect(recorded(respond('run_shell_command', output => ({ llmContent: `Output: ${output}`, returnDisplay: output })), 'qwen-code')).toEqual(expected);
  expect(recorded(respond('terminal', output => JSON.stringify({ output, exit_code: 0, error: null })), 'hermes')).toEqual(expected);
  // Another tool that happens to carry a command field ran no shell.
  expect(recorded(calls('mcp__ci__run_job'))).toEqual([]);
});

test('a Hermes push that failed without a report is not a push', () => {
  const push = (exit_code: number) => recorded([{ toolName: 'terminal', input: { command: 'git push -q -u origin fix/login' },
    response: JSON.stringify({ output: '', exit_code, error: null }) }], 'hermes').map(({ title }) => title);
  expect(push(0)).toEqual(['fix/login']);
  expect(push(128)).toEqual([]);
});

test('a title from Kiro on Windows is read with PowerShell quoting', () => {
  const [product] = recorded([{ toolName: 'execute_pwsh', input: { command: `gh pr create --title 'Don''t log out' --body x` }, response: OPENED }], 'kiro');
  expect(product.title).toBe("Don't log out");
});

test('commands chained in a PowerShell block keep their products', () => {
  // Windows PowerShell has no `&&`, so a dependent command runs as `A; if ($?) { B }`.
  const powerShell = (command: string, stdout: string) => recorded([{ toolName: 'PowerShell', input: { command }, response: { stdout, stderr: PUSHED } }]);
  expect(powerShell('git add -A; if ($?) { git commit -m "Keep the session after login" }; if ($?) { git push -u origin fix/login }', COMMITTED))
    .toEqual([commit, branch]);
  expect(powerShell('git push; if ($?) { gh pr create --title "Keep the session after login" --body x }', OPENED))
    .toEqual([pullRequest, branch]);
});

test('a push in a block counts only when Git reports it', () => {
  // Without output, a block that was skipped looks like a quiet push.
  const branches = (command: string, out = '') => gitProductsFromCommand(command, {}, out).map((product: any) => product.branch);
  expect(branches('if (Test-Path .git) { git push -u origin fix/login }')).toEqual([]);
  expect(branches('if (Test-Path .git) { git add -A; git push -u origin fix/login }')).toEqual([]);
  expect(branches('if (Test-Path .git) { git push -u origin fix/login }', PUSHED)).toEqual(['fix/login']);
  expect(branches('if (Test-Path .git) { git fetch }; git push -q -u origin fix/login')).toEqual(['fix/login']);
  // The } ends the push: what follows belongs to the next one.
  expect(branches('if ($new) { git push -u origin fix/login } else { git push --delete origin old }', PUSHED)).toEqual(['fix/login']);
  expect(branches('git push origin }topic --dry-run', PUSHED)).toEqual([]);
  // A dry run reports the same, so one report can't tell which of the two ran.
  expect(branches('if ($publish) { git push origin fix/login } else { git push --dry-run origin fix/login }', PUSHED)).toEqual([]);
});

test('a pull request that gh only names was not opened by the call', () => {
  const error = `Exit code 1\na pull request for branch "fix/login" into branch "main" already exists:\n${OPENED}`;
  for (const toolName of ['Bash', 'PowerShell']) {
    expect(recorded([{ toolName, input: { command: 'gh pr create --title "Keep the session after login" --body x' }, response: { is_error: true, error } }])).toEqual([]);
  }
});

test('an Antigravity run_command links its branch from output that ends lines with \\r\\n', () => {
  // The PostToolUse agy 1.5.30 sent, with a push in place of `echo hello`.
  const { runCommandSuccess: captured } = JSON.parse(readFileSync(join(import.meta.dir, '../../fixtures/hosts/antigravity-cli-1.5.30-post-tool-use.json'), 'utf8'));
  const input = antigravityCliAdapter.normalizeInput({
    ...captured,
    toolCall: { ...captured.toolCall, args: { ...captured.toolCall.args, CommandLine: 'git push -u origin fix/login' } },
    result: captured.result.replace('hello\r\n', PUSHED.replaceAll('\n', '\r\n')),
  }, 'observation');
  expect(recorded([{ toolName: input.toolName!, input: input.toolInput, response: input.toolResponse }], 'antigravity-cli')).toEqual([branch]);
});

test('a shell call the host marked failed names no branch from its arguments alone', () => {
  // Antigravity records a failed call as { is_error, error, result }.
  const failedPush = (error: string, result?: string) => recorded([{
    toolName: 'run_command', input: { command: 'git commit -am "Keep the session after login"; git push https://github.com/acme/app.git HEAD:fix/login' },
    response: { is_error: true, error, ...(result === undefined ? {} : { result }) },
  }]);
  expect(failedPush('Command exited with code 128.')).toEqual([]);
  // The commit the output confirms is still credited, with no GitHub link, since the push never reached GitHub.
  expect(failedPush('Command exited with code 1.', `Command output:\r\n${COMMITTED.replaceAll('\n', '\r\n')}`)).toEqual([{ ...commit, url: undefined }]);
});

test('PowerShell pull request titles keep their quotes', () => {
  const title = (command: string) => recorded([{ toolName: 'PowerShell', input: { command }, response: { stdout: OPENED, stderr: '' } }])[0]?.title;
  expect(title("gh pr create --title 'Don''t log out' --body x")).toBe("Don't log out");
  expect(title('gh pr create --title "Keep the `"remember me`" box" --body x')).toBe('Keep the "remember me" box');
  expect(title('gh pr create --title "Keep the ""remember me"" box" --body x')).toBe('Keep the "remember me" box');
  expect(title('gh pr create --body "Fix --title parsing" --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body (Get-Content -Raw pr.md) --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body $(cat pr.md) --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body $(Get-Content -Raw pr.md | Out-String) --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body $(# don\'t )\nGet-Content "pr.md") --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body "foo $(Get-Content "bar") baz" --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body $(@\'\nDon\'t )\n\'@) --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body @\'\nDon\'t break --title "Fake"\n\'@ --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body @"\nSay "hi\n"@ --title "Real title"')).toBe('Real title');
  expect(title('gh pr create --body "x"`\r\n  --title "CRLF continued"')).toBe('CRLF continued');
  expect(title('gh pr create --title Real` title --body x')).toBe('Real title');
  expect(title('gh pr create -t"Attached title" --body x')).toBe('Attached title');
  expect(title('gh pr create --fill; gh issue create --title "Later"')).toBe('PR #42');
  expect(title('if ($?) { gh pr create --fill }; gh issue create --title "Later"')).toBe('PR #42');
  expect(title('gh pr create 2>&1 --title "After redirect"')).toBe('After redirect');
  expect(title('gh pr create --title --draft')).toBe('PR #42');
  expect(title('gh pr create --title "--draft"')).toBe('--draft');
  expect(title('gh pr create `\n  --title "Continued"')).toBe('Continued');
  // Bash keeps Bash's quoting rules.
  expect(recorded([{ toolName: 'Bash', input: { command: 'gh pr create --title "Keep the \\"remember me\\" box" --body x' }, response: { stdout: OPENED, stderr: '' } }])[0]?.title)
    .toBe('Keep the "remember me" box');
});

test('commits, pushes and pull requests count inside then/else/do and behind time or timeout', () => {
  const products = (command: string, stdout: string) => productsFromToolUse({
    id: 1, tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout, stderr: '' }), created_at_epoch: 1,
  });
  const committed = '[main abc1234] fix login\n 1 file changed';
  for (const command of [
    'if ! git diff --cached --quiet; then git commit -m "fix login"; fi',
    'if git diff --cached --quiet; then echo clean; else git commit -m "fix login"; fi',
    'for d in a b; do git -C "$d" commit -m "fix login"; done',
    'if test -f ready\nthen git commit -m "fix login"\nfi',
    'timeout 60 git commit -m "fix login"',
    'git add . && HUSKY=0 timeout -k 5 2m git commit -m "fix login"',
    'time git commit -m "fix login"',
  ]) expect(products(command, committed).map(({ kind, sha }) => [kind, sha])).toEqual([['commit', 'abc1234']]);
  expect(products('timeout 120 git push origin fix/login', 'To github.com:o/r.git\n * [new branch]      fix/login -> fix/login').map(({ kind, branch }) => [kind, branch]))
    .toEqual([['branch', 'fix/login']]);
  expect(products('timeout 60 gh pr create --title "Fix login"', 'https://github.com/o/r/pull/9').map(({ title }) => title)).toEqual(['Fix login']);
  // A long run of options is read in linear time.
  const startedAt = performance.now();
  expect(products(`timeout${' -k'.repeat(5_000)} x`, committed)).toEqual([]);
  expect(performance.now() - startedAt).toBeLessThan(1_000);
  // Words that only mention git still made nothing.
  for (const command of ['echo then git commit', 'grep -rn "timeout 60 git commit" docs']) expect(products(command, committed)).toEqual([]);
});

test('a push inside a shell block that printed nothing is not credited', () => {
  const pushed = (command: string) => productsFromToolUse({
    id: 1, tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout: '', stderr: '' }), created_at_epoch: 1,
  }).map(({ branch }) => branch);
  expect(pushed('if test -f ready; then git push -q origin fix/login; fi')).toEqual([]);
  expect(pushed('if test -f ready\nthen\n  git push -q origin fix/login\nfi')).toEqual([]);
  expect(pushed('for r in a b; do git push -q origin fix/login; done')).toEqual([]);
  expect(pushed('if test -f ready\nthen git push -q origin fix/login\nfi')).toEqual([]);
  expect(pushed('if test -f a; then echo a; elif test -f b; then git push -q origin fix/login; fi')).toEqual([]);
  expect(pushed('if test -f ready; then echo ok; fi; git push -q origin fix/login')).toEqual(['fix/login']);
  expect(pushed('if test -f a; then echo a; elif test -f b; then echo b; fi; git push -q origin fix/login')).toEqual(['fix/login']);
  expect(pushed('if false; \\\nthen git push -q origin fix/login; fi')).toEqual([]);
  expect(pushed("# Push once; do not retry, it's slow\ngit push -q origin fix/login")).toEqual(['fix/login']);
  expect(pushed("git commit -qF - <<'EOF'\nfix login\n\ndo not cache what isn't ours\nEOF\ngit push -q origin fix/login")).toEqual(['fix/login']);
  // A line of a commit message is not a shell keyword.
  expect(pushed('git commit -qm "fix login\n\ndo not cache the token" && git push -q origin fix/login')).toEqual(['fix/login']);
});

test('a push that is only written down is not credited', () => {
  const pushed = (command: string, stdout = '') => productsFromToolUse({
    id: 1, tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout, stderr: '' }), created_at_epoch: 1,
  }).filter(({ kind }) => kind === 'branch').map(({ branch }) => branch);
  for (const command of [
    'echo "run: npm test && git push origin fix/login" >> NOTES.md',
    "printf '%s\\n' 'example; timeout 60 git push origin fix/login'",
    "cat > deploy.sh <<'EOF'\n#!/bin/sh\ngit push origin fix/login\nEOF",
    'git commit -qm "docs: how to release\n\ngit push origin fix/login"',
    "git commit -qm \"$(cat <<'EOF'\ndocs: how to release\n\ngit push origin fix/login\nEOF\n)\"",
    'npm test # then; git push origin fix/login',
  ]) expect(pushed(command)).toEqual([]);
  // Text handed to a shell, and a substitution, do run.
  for (const command of [
    'bash -lc "cd app && git push -q origin fix/login"',
    "ssh build 'cd app && git push -q origin fix/login'",
    "bash <<'EOF'\ncd app\ngit push -q origin fix/login\nEOF",
    'result="$(cd app && git push -q origin fix/login 2>&1)"',
    "cat > notes.md <<'EOF' && git push -q origin fix/login\nnotes\nEOF",
    "cat > notes.md <<'EOF'\nnotes\nEOF\ngit push -q origin fix/login",
  ]) expect(pushed(command)).toEqual(['fix/login']);
  // Git's own output still proves a push, whatever ran the text.
  expect(pushed('docker exec app run "cd app; git push origin fix/login"', PUSHED)).toEqual(['fix/login']);
});

test('written text follows the command that receives it', () => {
  const pushed = (command: string) => productsFromToolUse({
    id: 1, tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout: '', stderr: '' }), created_at_epoch: 1,
  }).filter(({ kind }) => kind === 'branch').map(({ branch }) => branch);
  // A shell name that echo only prints, and an escaped substitution, are text.
  expect(pushed('echo bash "npm test && git push origin fix/login" >> NOTES.md')).toEqual([]);
  expect(pushed('echo "run \\$(git push origin fix/login)" >> NOTES.md')).toEqual([]);
  // Nested substitutions and an unquoted heredoc's substitutions run.
  expect(pushed('result="$(cd $(git rev-parse --show-toplevel) && git push -q origin fix/login 2>&1)"')).toEqual(['fix/login']);
  expect(pushed('cat > NOTES.md <<EOF\n$(git push -q origin fix/login)\nEOF')).toEqual(['fix/login']);
  expect(pushed("cat > NOTES.md <<'EOF'\n$(git push -q origin fix/login)\nEOF")).toEqual([]);
  // The rest of a heredoc's first line is shell, so its `fi` closes the block.
  expect(pushed('if true; then cat > notes.md <<EOF; fi\nnotes\nEOF\ngit push -q origin fix/login')).toEqual(['fix/login']);
  expect(pushed('cat > notes.md <<EOF; echo "git push origin fix/login"\nnotes\nEOF')).toEqual([]);
});

test('a pull request title is not read from a variable set for the command', () => {
  const [product] = productsFromToolUse({
    id: 1, tool_name: 'Bash', tool_input: JSON.stringify({ command: `PR_BODY='Explain --title parsing' gh pr create --title "Fix login"` }),
    tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/9', stderr: '' }), created_at_epoch: 1,
  });
  expect(product.title).toBe('Fix login');
});
