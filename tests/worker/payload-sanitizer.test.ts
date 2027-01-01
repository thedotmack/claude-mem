import { expect, test } from 'bun:test';
import { sanitizeObservationFields } from '../../src/services/worker/payload-sanitizer.js';
import { optimizeObservationFields } from '../../src/services/worker/field-optimizer.js';

function outcome(toolOutput: unknown) {
  return sanitizeObservationFields({ toolInput: {}, toolOutput }).toolOutput;
}

function diff(path: string) {
  return `diff --git a/${path} b/${path}\nindex aaa..bbb\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
}

test('only lockfile and generated diff sections are omitted, keeping paths and counts', () => {
  const src = `diff --git a/src/lib.js b/src/lib.js\nindex aaa..bbb\n--- a/src/lib.js\n+++ b/src/lib.js\n@@ -1 +1,5 @@\n-old\n+new\n`
    + '+repeated source line\n'.repeat(4);
  for (const name of [
    'package-lock.json', 'bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock',
    'poetry.lock', 'uv.lock', 'Gemfile.lock', 'composer.lock', 'go.sum', 'file.min.js',
    'style.min.css', 'app.js.map',
  ]) {
    const path = 'my project/' + name;
    expect(outcome(src + diff(path) + src)).toBe(
      src + `[omitted diff for lockfile/generated file: ${path} (~7 lines)]\n` + src);
  }
  for (const path of ['build/notarize.js', 'build/app.js', 'dist/app.js',
    'src/build.ts', 'build/app.ts', 'src/undist/app.js', 'my-yarn.lock', 'go.sum.md']) {
    expect(outcome(diff(path))).toBe(diff(path));
  }
});

test('the lockfiles of other package managers are omitted too', () => {
  for (const name of ['npm-shrinkwrap.json', 'deno.lock', 'Pipfile.lock', 'pdm.lock', 'pubspec.lock', 'mix.lock',
    'Podfile.lock', 'Package.resolved', 'packages.lock.json', 'flake.lock', '.terraform.lock.hcl']) {
    expect(outcome(diff(name))).toBe(`[omitted diff for lockfile/generated file: ${name} (~7 lines)]\n`);
    const body = 'hash '.repeat(1000);
    expect(JSON.stringify(sanitizeObservationFields({
      toolName: 'Read', toolInput: { file_path: `/app/${name}` }, toolOutput: { file: { content: body } },
    }).toolOutput)).toContain('[omitted lockfile body');
  }
  for (const name of ['packages.json', 'Package.swift', 'main.tf', 'flake.nix']) expect(outcome(diff(name))).toBe(diff(name));
});

test('handles plain unified deletions, binary files and trailing command diagnostics', () => {
  const patch = '--- a/yarn.lock\n+++ /dev/null\n@@ -1 +0 @@\n-removed\n';
  const src = '--- a/lib.ts\n+++ b/lib.ts\n@@ -1 +1 @@\n-x\n+y\n';
  const binary = 'diff --git a/bun.lockb b/bun.lockb\nBinary files a/bun.lockb and b/bun.lockb differ\n';
  expect(outcome(patch + src + binary + 'Failed!')).toBe(
    '[omitted diff for lockfile/generated file: yarn.lock (~4 lines)]\n' + src
    + '[omitted diff for lockfile/generated file: bun.lockb (~2 lines)]\nFailed!');

  // Trailing test output starting with +/-/space after a lockfile hunk must never be swallowed.
  const combined = diff('package-lock.json') + '  FAIL test/app.test.ts\n- Expected\n+ Received\n';
  expect(outcome(combined)).toBe(
    '[omitted diff for lockfile/generated file: package-lock.json (~7 lines)]\n  FAIL test/app.test.ts\n- Expected\n+ Received\n');
});

test('collapses only consecutive runs of at least four lines or frames', () => {
  const frame = '    at app (app.ts:12:4)';
  const stream = ['ok', 'ok', 'ok', 'err', 'err', 'err', 'err', ...Array(6).fill(frame), 'err'].join('\r\n');
  expect(outcome(stream)).toBe(
    `ok\r\nok\r\nok\r\nerr\r\n[... repeated 3 more times]\r\n${frame}\r\n[... repeated 5 more times]\r\nerr`);
  expect(outcome(JSON.stringify(stream))).toBe(outcome(stream));
});

test('retains exact head and tail lengths with a count adjusted at surrogate boundaries', () => {
  const text = 'a'.repeat(9599) + '😀' + 'c'.repeat(2000) + '😄' + 'z'.repeat(4799);
  const expected = 'a'.repeat(9599) + '\n[... elided 2004 chars from middle ...]\n' + 'z'.repeat(4799);
  expect(outcome(text)).toBe(expected);
  const streams = { stdout: text, stderr: text, exitCode: 23, body: text };
  expect(outcome(JSON.stringify(streams))).toEqual({ ...streams, stdout: expected, stderr: expected });
});

test('keeps the full prompt allowance and honors smaller and larger caller limits', () => {
  for (const size of [13_000, 16_000]) {
    const text = 'x'.repeat(size);
    expect(outcome(text)).toBe(text);
  }
  for (const maxOutputChars of [12_000, 20_000]) {
    const head = 'a'.repeat(maxOutputChars * 0.6);
    const tail = 'z'.repeat(maxOutputChars * 0.3);
    const toolOutput = head + 'b'.repeat(3000) + tail;
    expect(sanitizeObservationFields({ toolInput: {}, toolOutput }, { maxOutputChars }).toolOutput)
      .toBe(head + '\n[... elided 3000 chars from middle ...]\n' + tail);
  }
});

test('Read and Edit lockfile summaries preserve metadata and leave capture intact', () => {
  const body = 'package'.repeat(1000);
  const toolInput = { file_path: '/app/Cargo.lock', old_string: body, new_string: 'after' };
  const toolOutput = { filePath: toolInput.file_path, oldString: body, newString: 'after',
    originalFile: body, structuredPatch: [{ lines: [body] }], userModified: false };
  const original = JSON.stringify({ toolInput, toolOutput });
  const view = sanitizeObservationFields({ toolName: 'Edit', toolInput, toolOutput });
  expect(view.toolInput).toMatchObject({ file_path: '/app/Cargo.lock', new_string: 'after' });
  expect(view.toolOutput).toMatchObject({ filePath: '/app/Cargo.lock', newString: 'after', userModified: false });
  expect(JSON.stringify(view)).not.toContain(body);
  expect(JSON.stringify(view)).toContain('7000 chars');
  expect(JSON.stringify({ toolInput, toolOutput })).toBe(original);

  const read = (content: unknown, path = '/app/yarn.lock') => sanitizeObservationFields({
    toolName: 'Read', toolInput: JSON.stringify({ file_path: path }), toolOutput: JSON.stringify(content),
  }).toolOutput;
  expect(read(body)).toContain('/app/yarn.lock');
  expect(read({ lockfileVersion: 3, packages: { root: body } }, 'package-lock.json')).toContain('omitted lockfile');
  expect(read({ file: { content: body, numLines: 87 } })).toMatchObject({ file: { numLines: 87 } });
  expect(JSON.stringify(read({ file: { content: body } }))).not.toContain(body);
  expect(read(body, 'lib.ts')).toBe(JSON.stringify(body));
  expect(read('a'.repeat(2000))).toBe(JSON.stringify('a'.repeat(2000)));
});

test('disabling keeps raw fields and unchanged values preserve their representation', () => {
  const fields = { toolInput: { command: 'test' }, toolOutput: { stdout: 'test\n'.repeat(3000) } };
  const result = sanitizeObservationFields(fields, { enabled: false });
  expect(result.toolInput).toBe(fields.toolInput);
  expect(result.toolOutput).toBe(fields.toolOutput);
  expect(outcome(' { "stdout" : "ok" } ')).toBe(' { "stdout" : "ok" } ');
  expect(outcome(null)).toBeNull();
});

test('image stripping and structural noise removal take effect before paid compression without pre-truncating genuine oversized fields', async () => {
  const noisy = { toolInput: {}, toolOutput: JSON.stringify({
    stdout: '    at app (app.ts:12:4)\n'.repeat(250),
    image: { type: 'image', source: { type: 'base64', data: 'Z'.repeat(5000), media_type: 'image/png' } },
  }) };
  const sent: string[] = [];
  const optimize = (fields: { toolInput: unknown; toolOutput: unknown }, enabled: boolean) =>
    optimizeObservationFields(fields, async text => {
      sent.push(text);
      return null;
    }, { sessionDbId: 0, toolName: 'Bash' }, 4000, undefined, undefined, undefined, true, enabled);

  const cleaned = await optimize(noisy, true);
  expect(sent).toHaveLength(0);
  expect(JSON.stringify(cleaned)).toContain('[... repeated 249 more times]');
  expect(JSON.stringify(cleaned)).not.toContain('Z'.repeat(20));

  const genuine = { toolInput: {}, toolOutput: JSON.stringify({
    stdout: 'a'.repeat(5000),
    image: { type: 'image', source: { type: 'base64', data: 'Z'.repeat(5000), media_type: 'image/png' } },
  }) };
  await optimize(genuine, true);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('a'.repeat(5000));
  expect(sent[0]).not.toContain('Z'.repeat(20));
});
