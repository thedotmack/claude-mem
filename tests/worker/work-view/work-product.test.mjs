import { Database } from 'bun:sqlite';
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { bucketFileAvailable, copyCoversSource, fileKind, isLocalPath, mergeProducts, productsFromDeliverable, productsFromFields, productsFromObservation, productsFromToolUse, readProductRecords, recordedFile } from '../../../src/services/work-view/work-product.mjs';
import { buildHumanRequests } from '../../../src/services/work-view/request-projection.mjs';

const call = (extra) => ({ id: 5, session_db_id: 7, prompt_number: 1, created_at_epoch: 100, ...extra });

test('an Artifact publish records its link and title; list and read calls record nothing', () => {
  const published = productsFromToolUse(call({ tool_name: 'Artifact', tool_input: JSON.stringify({ file_path: '/w/deck.html', title: 'Launch deck' }), tool_response: JSON.stringify({ url: 'https://claude.ai/artifact/abc', title: 'Launch deck' }) }));
  assert.deepEqual(published, [{ kind: 'artifact', title: 'Launch deck', url: 'https://claude.ai/artifact/abc', atEpoch: 100, sourceRef: { kind: 'tool-use', id: 5 } }]);
  assert.deepEqual(productsFromToolUse(call({ tool_name: 'Artifact', tool_input: JSON.stringify({ action: 'list' }), tool_response: JSON.stringify({ artifacts: [{ url: 'https://claude.ai/artifact/x' }] }) })), []);
});

test('gh pr create records the pull request URL and its title', () => {
  const [product] = productsFromToolUse(call({ tool_name: 'Bash', tool_input: JSON.stringify({ command: 'git push && rtk gh pr create --title "Add work product" --body x' }), tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/42\n' }) }));
  assert.equal(product.kind, 'pull-request');
  assert.equal(product.url, 'https://github.com/o/r/pull/42');
  assert.equal(product.title, 'Add work product');
  const searched = call({ tool_name: 'Bash', tool_input: JSON.stringify({ command: `sqlite3 db "select * from tool_uses where tool_input like '%gh pr create%'"` }), tool_response: JSON.stringify({ stdout: 'x|https://github.com/o/r/pull/7', gitOperation: { pr: { number: 7, url: 'https://github.com/o/r/pull/7', action: 'created' } } }) });
  assert.deepEqual(productsFromToolUse(searched), []);
});

test('a pull request title keeps every part of a shell word that is quoted in pieces', () => {
  for (const [argument, title] of [
    [String.raw`'fix: don'\''t crash on an empty list'`, "fix: don't crash on an empty list"],
    [`'fix: don'"'"'t crash on an empty list'`, "fix: don't crash on an empty list"],
    [String.raw`fix:\ empty\ list`, 'fix: empty list'],
    [String.raw`"fix: keep \"name\" literal"`, 'fix: keep "name" literal'],
    ['wip;', 'wip'],
  ]) {
    const command = `gh pr create --title ${argument} --body x`;
    const [product] = productsFromToolUse(call({ tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/42\n' }) }));
    assert.equal(product.title, title, command);
  }
});

test('gh records a pull request opened with -R before the command, with its `new` alias, or with a token set for it', () => {
  for (const command of [
    'gh -R o/r pr create --title "Add work product"',
    'gh pr --repo o/r create --title "Add work product"',
    'gh pr new --title "Add work product"',
    'gh pr -R o/r new --title "Add work product"',
    'GH_TOKEN="$TOKEN" gh pr create --title "Add work product"',
  ]) {
    const tool_input = JSON.stringify({ command });
    const [product] = productsFromToolUse(call({ tool_name: 'Bash', tool_input, tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/42\n' }) }));
    assert.equal(product?.url, 'https://github.com/o/r/pull/42', command);
    assert.equal(product.title, 'Add work product');
    // The reader selects candidate rows in SQL first, so that filter must keep the call too.
    const database = new Database(':memory:');
    try {
      database.run('CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id, prompt_number, tool_name, tool_input, tool_response, created_at_epoch)');
      database.run("INSERT INTO tool_uses VALUES (1, 1, 1, 'Bash', ?, '{}', 100)", [tool_input]);
      const read = (sql, params) => /FROM tool_uses/.test(sql) ? database.prepare(sql).all(...params) : [];
      assert.equal(readProductRecords(read, 0).productCalls.length, 1, command);
    } finally { database.close(); }
  }
});

test('gh pr create reads the title from --title=, -t, unquoted values, and escaped quotes', () => {
  const titleOf = (command) => productsFromToolUse(call({ tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/42\n' }) }))[0].title;
  assert.equal(titleOf('gh pr create --title="Add work product" --body x'), 'Add work product');
  assert.equal(titleOf("gh pr create -t 'Add work product' -b x"), 'Add work product');
  assert.equal(titleOf('gh pr create --title "Treat \\"all\\" as every category" --body x'), 'Treat "all" as every category');
  assert.equal(titleOf('gh pr create --title "Fix \\d+ matching" --body x'), 'Fix \\d+ matching');
  assert.equal(titleOf('gh pr create --title=Fix --body x'), 'Fix');
  assert.equal(titleOf('gh pr create -t Fix -b x'), 'Fix');
});

test('a PR title and branches that still hold shell variables are kept as recorded, so saved checks keep their fingerprint (design pass Phase 9)', () => {
  // The record keeps a command before the shell filled in $t, $head and $b. My Work names such a PR by its number and
  // leaves such a branch out where it shows them (src/ui/my-work/src/lib/deliverables.ts); the worker changes nothing,
  // because a request's products are hashed into its review fingerprint (sourceProductHash here, and the same title,
  // branch and url in shared-reviews.mjs productMeaning). A changed product would uncheck every saved check on it.
  const bash = (id, command, response) => call({ id, tool_name: 'Bash', tool_input: JSON.stringify({ command }), tool_response: JSON.stringify(response), created_at_epoch: 100 + id });
  const sessions = [{ id: 7, platform_source: 'claude', content_session_id: 'c-7', memory_session_id: 'm-7', user_prompt: 'Rehost the fix.', started_at_epoch: 1 }];
  const agents = [{ id: 'a7', label: 'Claude Code', sessionId: 7, work: [{ id: 7, title: 'work', kind: 'work-state', listId: 'l7', listName: 'l', project: 'p', lastUpdateEpoch: 5 }] }];
  const productCalls = [
    bash(1, 't="Rehost the fix"; gh pr create --title "$t (rehost #6241)" --body x', { stdout: 'https://github.com/o/r/pull/6242\n' }),
    bash(2, 'git push origin HEAD:$head', { stdout: '', stderr: '' }),
    bash(3, 'git checkout -b $b', { stdout: '', stderr: "Switched to a new branch 'feature-x'\n" }),
  ];
  const [request] = buildHumanRequests({ agents }, { sessions, prompts: [], productCalls }).humanRequests;
  assert.deepEqual(request.workProduct.map(({ kind, title, branch }) => ({ kind, title, branch })), [
    { kind: 'branch', title: '$head', branch: '$head' },
    { kind: 'pull-request', title: '$t (rehost #6241)', branch: undefined },
  ]);
  // This same input run through request-projection.mjs and work-product.mjs at 580a04e17, the commit before Phase 9.
  assert.equal(request.sourceProductHash, 'ee7581633d580c9553a853ec3284c85c6ed7cf4db6bc5df1689b0a7efc85cd4b');
});

test('observers record only human-facing files, with their position in the list', () => {
  const products = productsFromObservation({ id: 9, files_modified: JSON.stringify(['/w/src/app.ts', '/w/design/pass-01.png', '/w/report.html']), created_at_epoch: 50 });
  assert.deepEqual(products.map((product) => [product.kind, product.title, product.sourceRef.index]), [['image', 'pass-01.png', 1], ['page', 'report.html', 2]]);
  assert.equal(fileKind('relative/x.png'), null);
  assert.equal(fileKind('/w/../etc/x.png'), null);
});

test('work_product fields attach links and files; unsafe URLs are dropped', () => {
  const products = productsFromFields({
    work_product: [{ title: 'Q4 deck', url: 'https://docs.google.com/presentation/d/1' }, { path: '/w/out/hero.png' }, 'javascript:alert(1)'],
    docs_url: 'https://docs.example.com/guide', status: 'done',
  }, { atEpoch: 3, sourceRef: { kind: 'work-state', id: 11 } });
  assert.deepEqual(products.map((product) => [product.kind, product.title, product.field, product.sourceRef.index]), [
    ['link', 'Q4 deck', 'work_product', 0], ['image', 'hero.png', 'work_product', 1], ['documentation', 'docs.example.com', 'docs_url', 3],
  ]);
});

test('several work products with titles arrive as one JSON string field', () => {
  const products = productsFromFields({ work_product: JSON.stringify([{ title: 'Q4 deck', url: 'https://docs.google.com/presentation/d/1' }, { path: '/w/out/hero.png' }]) });
  assert.deepEqual(products.map((product) => [product.kind, product.title]), [['link', 'Q4 deck'], ['image', 'hero.png']]);
  assert.deepEqual(productsFromFields({ work_product: '/w/out/report.pdf' }).map((product) => product.title), ['report.pdf']);
});

test('a long title is cut by whole code points, so an emoji at the boundary survives', () => {
  // 138 ASCII characters put an astral one across index 138–139, where a
  // 139-unit cut lands inside its surrogate pair.
  const title = `${'a'.repeat(138)}😀${'b'.repeat(10)}`;
  const [product] = productsFromFields({ work_product: JSON.stringify([{ title, path: '/w/out/hero.png' }]) });
  assert.equal(product.title, `${'a'.repeat(138)}😀…`);
  assert.doesNotMatch(product.title, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

test('local paths are absolute for the platform, with no .. part', () => {
  assert.equal(isLocalPath('C:\\work\\hero.png', win32.isAbsolute), true);
  assert.equal(isLocalPath('C:/work/report.pdf', win32.isAbsolute), true);
  assert.equal(isLocalPath('C:\\work\\..\\secret.png', win32.isAbsolute), false);
  assert.equal(isLocalPath('work\\hero.png', win32.isAbsolute), false);
  assert.equal(isLocalPath('/w/out/hero.png', posix.isAbsolute), true);
  assert.equal(isLocalPath('C:\\work\\hero.png', posix.isAbsolute), false);
});

test('merging keeps the newest entry for each link or file', () => {
  const merged = mergeProducts([[{ url: 'https://a', atEpoch: 1, title: 'old' }], [{ url: 'https://a', atEpoch: 2, title: 'new' }, { path: '/b.png', atEpoch: 0 }]]);
  assert.deepEqual(merged.map((product) => product.title ?? product.path), ['new', '/b.png']);
});

test('a request collects work product from its conversation only', () => {
  const sessions = [
    { id: 7, platform_source: 'claude', content_session_id: 'c-7', memory_session_id: 'm-7', user_prompt: 'Build the launch deck.', started_at_epoch: 1 },
    { id: 8, platform_source: 'claude', content_session_id: 'c-8', memory_session_id: 'm-8', user_prompt: 'Fix the login bug.', started_at_epoch: 1 },
  ];
  const agents = sessions.map((session) => ({ id: `a${session.id}`, label: 'Claude Code', sessionId: session.id, work: [{ id: session.id, title: 'work', kind: 'work-state', listId: `l${session.id}`, listName: 'l', project: 'p', lastUpdateEpoch: 5 }] }));
  const { humanRequests } = buildHumanRequests({ agents }, {
    sessions, prompts: [],
    productCalls: [call({ tool_name: 'Artifact', tool_input: '{}', tool_response: JSON.stringify({ url: 'https://claude.ai/artifact/deck', title: 'Deck' }) })],
    productObservations: [{ id: 3, memory_session_id: 'm-8', files_modified: JSON.stringify(['/nowhere/fix.png']), created_at_epoch: 9 }],
  });
  const deck = humanRequests.find((request) => request.original.text === 'Build the launch deck.');
  const fix = humanRequests.find((request) => request.original.text === 'Fix the login bug.');
  assert.deepEqual(deck.workProduct.map((product) => product.url), ['https://claude.ai/artifact/deck']);
  assert.equal(fix.workProduct[0].fileUrl, '/api/work-view/file/observation/3/0');
  assert.equal(fix.workProduct[0].available, false);
});

test('the file route resolves only a file its record names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-product-'));
  try {
    const image = join(dir, 'shot.png');
    writeFileSync(image, 'png');
    const rows = { observation: { id: 4, files_modified: JSON.stringify(['/w/a.ts', image]), created_at_epoch: 1 } };
    const read = (sql) => /FROM observations/.test(sql) ? [rows.observation] : [];
    assert.equal(recordedFile(read, 'observation', 4, 1), image);
    assert.equal(recordedFile(read, 'observation', 4, 0), null);
    assert.equal(recordedFile(read, 'session', 4, 1), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a bucket copy links the request to the deliverables route and replaces the record of the file it was copied from', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-deliverable-'));
  const bucketPath = join(dir, 'report-3f9a1c2b.html');
  writeFileSync(bucketPath, '<h1>Launch report</h1>');
  const sessions = [{ id: 7, platform_source: 'claude', content_session_id: 'c-7', memory_session_id: 'm-7', user_prompt: 'Write the launch report.', started_at_epoch: 1 }];
  const agents = sessions.map((session) => ({ id: `a${session.id}`, label: 'Claude Code', sessionId: session.id, work: [{ id: session.id, title: 'work', kind: 'work-state', listId: `l${session.id}`, listName: 'l', project: 'p', lastUpdateEpoch: 5 }] }));
  const row = { id: 21, project: 'p', content_session_id: 'c-7', platform_source: 'claude', title: 'Launch report', kind: 'page', source_path: '/w/.scratch/report.html', bucket_path: bucketPath, created_at_epoch: 12 };
  const records = {
    sessions, prompts: [], productCalls: [],
    productObservations: [{ id: 3, memory_session_id: 'm-7', files_modified: JSON.stringify(['/w/.scratch/report.html', '/w/design/hero.png']), created_at_epoch: 9 }],
    productDeliverables: [row, { id: 22, project: 'p', content_session_id: 'c-other', platform_source: 'claude', title: 'Elsewhere', kind: 'page', source_path: '/x.html', bucket_path: bucketPath, created_at_epoch: 13 }],
  };
  const [request] = buildHumanRequests({ agents }, records).humanRequests;
  assert.deepEqual(request.workProduct.map((product) => [product.kind, product.title, product.url ?? product.fileUrl, product.available, product.deliverable ?? false]), [
    ['page', 'Launch report', '/api/deliverables/21/report-3f9a1c2b.html', true, true],
    ['image', 'hero.png', '/api/work-view/file/observation/3/1', false, false],
  ]);
  assert.deepEqual(request.workProduct[0].sourceRef, { kind: 'deliverable', id: 21 });

  rmSync(dir, { recursive: true, force: true });
  // With the copy gone, the record of where the file was made is shown again (unavailable too, here: the source is gone).
  const [later] = buildHumanRequests({ agents }, records).humanRequests;
  assert.deepEqual(later.workProduct.map((product) => [product.title, product.available, product.deliverable ?? false]), [
    ['Launch report', false, true], ['report.html', false, false], ['hero.png', false, false],
  ]);
  assert.equal(bucketFileAvailable({ bucketPath }), false);
  assert.deepEqual(productsFromDeliverable({ id: 0, bucket_path: '/x' }), []);
  assert.deepEqual(productsFromDeliverable({ id: 5, bucket_path: '' }), []);
  assert.equal(productsFromDeliverable({ id: 5, bucket_path: '/b/notes-abcdef12.md', title: '' })[0].title, 'notes-abcdef12.md');
  assert.equal(productsFromDeliverable({ id: 5, bucket_path: '/b/notes-abcdef12.md' })[0].kind, 'file');
});

test('a bucket copy covers the source record only while it is on disk and the source has not been written since', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-deliverable-cover-'));
  try {
    const bucketPath = join(dir, 'report-3f9a1c2b.html');
    const sourcePath = join(dir, 'report.html');
    writeFileSync(bucketPath, '<h1>v1</h1>');
    writeFileSync(sourcePath, '<h1>v1</h1>');
    const copiedAt = Date.now();
    const copy = { deliverable: true, bucketPath, sourcePath, atEpoch: copiedAt };
    // Written before the copy: covered.
    utimesSync(sourcePath, new Date(copiedAt - 60_000), new Date(copiedAt - 60_000));
    assert.equal(copyCoversSource(copy, sourcePath), true);
    // Revised after the copy: a newer version, shown beside the copy.
    utimesSync(sourcePath, new Date(copiedAt + 60_000), new Date(copiedAt + 60_000));
    assert.equal(copyCoversSource(copy, sourcePath), false);
    // The source is gone: the copy is all that is left of it.
    rmSync(sourcePath);
    assert.equal(copyCoversSource(copy, sourcePath), true);
    // No copy on disk, or no time for it: nothing is hidden.
    assert.equal(copyCoversSource({ ...copy, bucketPath: join(dir, 'missing.html') }, sourcePath), false);
    assert.equal(copyCoversSource({ ...copy, atEpoch: null }, sourcePath), false);

    // Through the projection: an observation of a file revised after its copy stays on the card as the newer version.
    writeFileSync(sourcePath, '<h1>v2</h1>');
    utimesSync(sourcePath, new Date(copiedAt + 60_000), new Date(copiedAt + 60_000));
    const sessions = [{ id: 7, platform_source: 'claude', content_session_id: 'c-7', memory_session_id: 'm-7', user_prompt: 'Write the launch report.', started_at_epoch: 1 }];
    const agents = sessions.map((session) => ({ id: `a${session.id}`, label: 'Claude Code', sessionId: session.id, work: [{ id: session.id, title: 'work', kind: 'work-state', listId: `l${session.id}`, listName: 'l', project: 'p', lastUpdateEpoch: 5 }] }));
    const records = {
      sessions, prompts: [], productCalls: [],
      productObservations: [{ id: 3, memory_session_id: 'm-7', files_modified: JSON.stringify([sourcePath]), created_at_epoch: copiedAt + 90_000 }],
      productDeliverables: [{ id: 21, project: 'p', content_session_id: 'c-7', platform_source: 'claude', title: 'Launch report', kind: 'page', source_path: sourcePath, bucket_path: bucketPath, created_at_epoch: copiedAt }],
    };
    const [revised] = buildHumanRequests({ agents }, records).humanRequests;
    assert.deepEqual(revised.workProduct.map((product) => [product.title, product.available, product.deliverable ?? false]), [
      ['report.html', true, false], ['Launch report', true, true],
    ]);
    utimesSync(sourcePath, new Date(copiedAt - 60_000), new Date(copiedAt - 60_000));
    const [unchanged] = buildHumanRequests({ agents }, records).humanRequests;
    assert.deepEqual(unchanged.workProduct.map((product) => product.title), ['Launch report']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a pull request takes its own title, not the one of an issue created before it in the same command', () => {
  for (const [issueTitle, create] of [
    ['Login loops forever', 'gh pr create'],
    ['Login loops forever', 'gh pr new'],
    ['Login loops forever', 'gh pr -R o/r create'],
    ['Login loops forever', 'GH_TOKEN="$TOKEN" gh -R o/r pr create'],
    ['gh pr create loops forever', 'gh pr create'],
  ]) {
    const [product] = productsFromToolUse(call({ tool_name: 'Bash',
      tool_input: JSON.stringify({ command: `gh issue create --title "${issueTitle}" --body x && ${create} --title "Stop the login loop" --body "Closes #41"` }),
      tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/issues/41\nhttps://github.com/o/r/pull/42\n' }) }));
    assert.equal(product.url, 'https://github.com/o/r/pull/42', create);
    assert.equal(product.title, 'Stop the login loop', create);
  }
});

test('gh pr create reads only its own --title/-t arguments and skips option values, redirections, and later commands', () => {
  const titleOf = (command) => productsFromToolUse(call({
    tool_name: 'Bash',
    tool_input: JSON.stringify({ command }),
    tool_response: JSON.stringify({ stdout: 'https://github.com/o/r/pull/42\n' }),
  }))[0].title;
  for (const [command, expected] of [
    ['gh pr create --body "Fix --title parsing" --title "Real title"', 'Real title'],
    ['gh pr create --body "$(cat <<\'EOF\'\nHandle "quoted" and don\'t break ) on --title "Fake"\nEOF\n)" --title "Real title"', 'Real title'],
    ['gh pr create --body "$(cat <<\\EOF\n  EOF\nPlain body\nEOF\n)" --title "Real title"', 'Real title'],
    ['gh pr create --body "$(cat <<-\'EOF\'\r\n  EOF\r\n\tEOF\r\n)" --title "Real title"', 'Real title'],
    ['gh pr create --body "$(\n# don\'t fail )\ncat <<\'EOF\'\nbody\nEOF\n)" --title "Real title"', 'Real title'],
    ['gh pr create --body $(cat <<\'EOF\'\n--title "Fake"\nEOF\n) --title "Real title"', 'Real title'],
    ['gh pr create --body "$(echo \'a)\' "b) --title fake" $(echo c))" --title "Real title"', 'Real title'],
    ['gh pr create --title "Real title" --body `echo --title Fake`', 'Real title'],
    ['gh pr create --body "`echo "--title Fake"`" --title "Real title"', 'Real title'],
    ['gh pr create --body-file <(cat pr.md) --title "Real title"', 'Real title'],
    ['gh pr create --title "Real title" > >(tee pr.log)', 'Real title'],
    ['gh pr create --body-file - <<\'EOF\' --title "Real title"\n--title "Fake"\nEOF', 'Real title'],
    ['gh pr create \\\n  --body "Fix --title" \\\n  --title "Continued title"', 'Continued title'],
    ['gh pr create --body "x"\\\r\n  --title "CRLF continued"', 'CRLF continued'],
    ['gh pr create --title "Real title" --body foo\\\n--title Fake', 'Real title'],
    ['gh pr create --title foo\\\nbar --body x', 'foo bar'],
    ['gh pr create -b "Fix -t parsing" -t "Real title"', 'Real title'],
    ['gh pr create -b"Fix -t parsing" -t"Attached title"', 'Attached title'],
    ["gh pr create -t'Single attached'", 'Single attached'],
    ['gh pr create -tAttached', 'Attached'],
    ['gh pr create -t="Equals attached"', 'Equals attached'],
    ['gh pr create --title=-foo --body x', '-foo'],
    ['gh pr create -t=-foo --body x', '-foo'],
    ['gh pr create -t-foo --body x', '-foo'],
    ['gh pr create -dt "Draft title"', 'Draft title'],
    ['gh pr create -db "Mentions -t fake" -t "Real title"', 'Real title'],
    ['gh pr create -xt "Not title"', 'PR #42'],
    ['gh pr create --title "First" --title "Second"', 'Second'],
    ['gh pr create --fill && gh issue create --title "Follow-up"', 'PR #42'],
    ['gh pr create --fill | cat\ngh issue create --title "Follow-up"', 'PR #42'],
    ['{ gh pr create --fill }; gh issue create --title "Follow-up"', 'PR #42'],
    ['gh pr create --fill # --title "Commented"', 'PR #42'],
    ['gh pr create -- --title "Not a title"', 'PR #42'],
    ['gh pr create --title --draft', 'PR #42'],
    ['gh pr create --title "--help flag crashes" --body x', '--help flag crashes'],
    ['gh pr create --body "说明 --title" --title "修复标题解析 🚀"', '修复标题解析 🚀'],
    ['gh pr create 2>&1 > /tmp/pr.log --title "After redirect"', 'After redirect'],
  ]) {
    assert.equal(titleOf(command), expected, command);
  }
});
