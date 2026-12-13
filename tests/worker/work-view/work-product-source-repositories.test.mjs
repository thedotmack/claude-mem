import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeProducts, productsFromToolUse } from '../../../src/services/work-view/work-product.mjs';

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);
const UNKNOWN = 'c'.repeat(40);
const call = (id, command, stdout) => ({ id, tool_name: 'Bash', tool_input: JSON.stringify({ command }),
  tool_response: JSON.stringify({ stdout, stderr: '' }), created_at_epoch: id });
const commits = () => productsFromToolUse(call(1,
  "git -C first commit -m 'First' && git -C second commit -m 'Second' && git -C third commit -m 'Third'",
  `[detached HEAD ${FIRST}] First\n[detached HEAD ${SECOND}] Second\n[detached HEAD ${UNKNOWN}] Third\n`));
const push = (id, sha, repo) => productsFromToolUse(call(id, `git push https://github.com/${repo}.git HEAD:feature`,
  `To https://github.com/${repo}.git\n   1111111..${sha}  HEAD -> feature\n`));

test('a command touching different repositories does not invent a URL for an unassigned commit', () => {
  for (const pushes of [
    [push(2, FIRST, 'owner/first'), push(3, SECOND, 'owner/second')],
    [push(3, SECOND, 'owner/second'), push(2, FIRST, 'owner/first')],
  ]) {
    const products = mergeProducts([commits(), ...pushes]);
    assert.equal(products.find(product => product.sha === FIRST).url, `https://github.com/owner/first/commit/${FIRST}`);
    assert.equal(products.find(product => product.sha === SECOND).url, `https://github.com/owner/second/commit/${SECOND}`);
    assert.equal(products.find(product => product.sha === UNKNOWN).url, undefined);
  }
});

test('unambiguous source evidence still links earlier commits from the same command', () => {
  const products = mergeProducts([commits(), push(2, FIRST, 'owner/repo'), push(3, SECOND, 'owner/repo')]);
  assert.equal(products.find(product => product.sha === UNKNOWN).url, `https://github.com/owner/repo/commit/${UNKNOWN}`);
});

test('repository evidence from another tool call does not fill an unassigned commit', () => {
  const unknown = productsFromToolUse(call(4, "git commit -m 'Third'", `[detached HEAD ${UNKNOWN}] Third\n`));
  const products = mergeProducts([commits().filter(product => product.sha !== UNKNOWN), unknown,
    push(2, FIRST, 'owner/first'), push(3, SECOND, 'owner/second')]);
  assert.equal(products.find(product => product.sha === UNKNOWN).url, undefined);
});

test('branch evidence respects the commit cutoff and retains every exact head', () => {
  const commit = (sha, atEpoch) => ({ kind: 'commit', sha, atEpoch, branch: 'feature' });
  const history = [
    push(8, '1111112', 'owner/new'), push(3, FIRST, 'owner/old'),
    push(10, '1111113', 'owner/new'), push(6, '1111114', 'owner/other'),
  ];
  for (const pushes of [history, [...history].reverse()]) {
    const products = mergeProducts([...pushes, commit(FIRST, 2), commit(SECOND, 6), commit(UNKNOWN, 10), commit('ddddddd', 11)]);
    const repo = sha => products.find(product => product.sha === sha).repo;
    assert.equal(repo(FIRST), 'owner/old');
    assert.equal(repo(SECOND), undefined);
    assert.equal(repo(UNKNOWN), 'owner/new');
    assert.equal(repo('ddddddd'), undefined);
  }
});

test('repeated pushes to one branch take bounded repository reads per product', () => {
  let reads = 0;
  const count = 200;
  const commits = Array.from({ length: count }, (_, i) => ({
    kind: 'commit', branch: 'feature', sha: i.toString(16).padStart(8, '0'), atEpoch: i,
  }));
  const pushes = commits.map(({ atEpoch }) => ({
    kind: 'branch', branch: 'feature', atEpoch,
    get repo() { reads++; return 'owner/repo'; },
  }));
  const products = mergeProducts([commits, pushes], 2 * count);
  assert.equal(products.length, count + 1);
  assert.ok(products.every(product => product.repo === 'owner/repo'));
  assert.ok(reads < 20 * count, `read push destinations ${reads} times`);
});
