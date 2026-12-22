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
  // Another tool that happens to carry a command field ran no shell.
  expect(recorded(calls('mcp__ci__run_job'))).toEqual([]);
});

test('commands chained in a PowerShell block keep their products', () => {
  // Windows PowerShell has no `&&`, so a dependent command runs as `A; if ($?) { B }`.
  const powerShell = (command: string, stdout: string) => recorded([{ toolName: 'PowerShell', input: { command }, response: { stdout, stderr: PUSHED } }]);
  expect(powerShell('git add -A; if ($?) { git commit -m "Keep the session after login" }; if ($?) { git push -u origin fix/login }', COMMITTED))
    .toEqual([commit, branch]);
  expect(powerShell('git push; if ($?) { gh pr create --title "Keep the session after login" --body x }', OPENED))
    .toEqual([pullRequest, branch]);
});

test('the brace that closes a block is not a branch the push named', () => {
  // A quiet push prints nothing, so only its arguments name a branch.
  const branches = (command: string) => gitProductsFromCommand(command, {}, '').map((product: any) => product.branch);
  expect(branches('if ($?) { git push -q -u origin fix/login }')).toEqual(['fix/login']);
  expect(branches('if ($?) { git push -q -u origin HEAD }')).toEqual([]);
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
