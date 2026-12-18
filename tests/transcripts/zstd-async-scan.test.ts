import { afterAll, afterEach, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { scanZstdFramesInFile, scanZstdFramesInFileAsync } from '../../src/services/transcripts/zstd-frames.js';

const zstdCompressSync = (zlib as unknown as { zstdCompressSync(data: Buffer): Buffer }).zstdCompressSync;
const directory = mkdtempSync(join(tmpdir(), 'zstd-async-scan-'));
const path = join(directory, 'frames.jsonl.zst');
afterEach(() => rmSync(path, { force: true }));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const small = zstdCompressSync(Buffer.from('{"line":1}\n'));
const large = zstdCompressSync(randomBytes(700 * 1024));

it('finds the same frames as the synchronous scan', async () => {
  const bytes = Buffer.concat([small, large, small]);
  writeFileSync(path, bytes);
  const scan = await scanZstdFramesInFileAsync(path, 0, bytes.length);
  expect(scan.tornStart).toBeNull();
  expect(scan.frames.map(frame => frame.end)).toEqual([
    small.length, small.length + large.length, bytes.length,
  ]);
  expect(scan).toEqual(scanZstdFramesInFile(path, 0, bytes.length));
});

it('reports the same torn frame as the synchronous scan', async () => {
  const bytes = Buffer.concat([small, large.subarray(0, large.length - 10)]);
  writeFileSync(path, bytes);
  const scan = await scanZstdFramesInFileAsync(path, 0, bytes.length);
  expect(scan.tornStart).toBe(small.length);
  expect(scan).toEqual(scanZstdFramesInFile(path, 0, bytes.length));
});

it('rejects bytes that are not a frame', async () => {
  writeFileSync(path, 'not a zstd frame');
  await expect(scanZstdFramesInFileAsync(path, 0, 16)).rejects.toThrow('invalid Zstandard frame magic at byte 0');
});
