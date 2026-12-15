import { afterEach, beforeEach, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

let root: string;
let stage: string;
let archive: string;
const runtime = 'package/plugin/library-runtime';

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'library-archive-'));
  stage = join(root, 'staged');
  archive = join(root, 'release.tgz');
  mkdirSync(stage);
  mkdirSync(join(root, runtime), { recursive: true });
  writeFileSync(join(root, runtime, 'marker'), 'native tool fixture');
  // Execute the extractor with Node, the interpreter used by the npm CLI.
  const source = resolve(import.meta.dir, '../../src/npx-cli/install/library-distribution.ts');
  const module = await Bun.build({ entrypoints: [source], target: 'node', packages: 'external' });
  if (!module.success) throw new Error(module.logs.join('\n'));
  writeFileSync(join(root, 'extract.mjs'), await module.outputs[0].text());
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function pack(member: string) {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : '/usr/bin/tar';
  return execFileSync(tar, ['-cf', '-', member], { cwd: root });
}

function unpack() {
  const command = `import { unpackVerifiedArchive } from './extract.mjs';
    await unpackVerifiedArchive(process.argv[1], process.argv[2], AbortSignal.timeout(10000));`;
  execFileSync('node', ['--input-type=module', '-e', command, archive, stage], { cwd: root, stdio: 'pipe', timeout: 15_000 });
}

it('finishes validating gzip after tar has consumed the selected runtime', () => {
  // A tar writer may pad the last record with zeros after the end marker.
  const padded = gzipSync(Buffer.concat([pack(runtime), Buffer.alloc(2 * 1024 * 1024)]));
  writeFileSync(archive, padded);
  unpack();
  expect(readFileSync(join(stage, runtime, 'marker'), 'utf8')).toBe('native tool fixture');

  // The runtime itself is still readable, but the gzip footer is incomplete.
  writeFileSync(archive, padded.subarray(0, -4));
  expect(unpack).toThrow(/unexpected end/i);
});

it('reports extraction failure when the requested runtime is missing', () => {
  writeFileSync(join(root, 'unrelated'), 'other package entry');
  writeFileSync(archive, gzipSync(pack('unrelated')));
  expect(unpack).toThrow('extraction failed');
});
