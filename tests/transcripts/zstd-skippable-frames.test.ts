import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { scanZstdFramesInFile, scanZstdFramesInFileAsync, decompressZstdFrame } from '../../src/services/transcripts/zstd-frames.js';

// RFC 8878 section 3.1.2: a skippable frame is a magic in 0x184D2A50-0x184D2A5F,
// a 4-byte little-endian frame size, then that many bytes of user data. It
// carries no compressed content, so decoders skip it; writers use skippable
// frames for checkpoints and metadata between data frames.
function skippableFrame(magic: number, payload: Buffer): Buffer {
  const frame = Buffer.alloc(8 + payload.length);
  frame.writeUInt32LE(magic, 0);
  frame.writeUInt32LE(payload.length, 4);
  payload.copy(frame, 8);
  return frame;
}

it('skips skippable frames around data frames just like the real Zstandard decoder', () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-zstd-skippable-'));
  try {
    const first = '{"type":"user","text":"First"}\n';
    const second = '{"type":"user","text":"Second"}\n';
    const firstFrame = zstdCompressSync(Buffer.from(first));
    const secondFrame = zstdCompressSync(Buffer.from(second));
    const lead = skippableFrame(0x184d2a50, Buffer.from('{"checkpoint":0}'));
    const middle = skippableFrame(0x184d2a5f, Buffer.alloc(0));
    const stream = Buffer.concat([
      lead,
      firstFrame,
      middle,
      secondFrame,
      skippableFrame(0x184d2a53, Buffer.from('tail metadata')),
    ]);
    // The real decoder skips the skippable frames and decodes both records.
    expect(zstdDecompressSync(stream).toString()).toBe(first + second);

    const file = join(root, 'session.jsonl.zstd');
    writeFileSync(file, stream);
    const scan = scanZstdFramesInFile(file, 0, stream.length);
    expect(scan.tornStart).toBeNull();
    expect(scan.frames.map(frame => [frame.start, frame.end])).toEqual([
      [lead.length, lead.length + firstFrame.length],
      [lead.length + firstFrame.length + middle.length, lead.length + firstFrame.length + middle.length + secondFrame.length],
    ]);
    expect(scan.frames.map(frame => decompressZstdFrame(stream, frame))).toEqual([first, second]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('reports a skippable frame cut short by EOF as torn, not invalid', () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-zstd-skippable-torn-'));
  try {
    const text = '{"type":"user","text":"Fixture transcript"}\n';
    const frame = zstdCompressSync(Buffer.from(text));
    const torn = skippableFrame(0x184d2a50, Buffer.from('checkpoint payload')).subarray(0, 12);
    const stream = Buffer.concat([frame, torn]);
    const file = join(root, 'session.jsonl.zstd');
    writeFileSync(file, stream);
    const scan = scanZstdFramesInFile(file, 0, stream.length);
    expect(scan.frames.map(found => [found.start, found.end])).toEqual([[0, frame.length]]);
    expect(scan.tornStart).toBe(frame.length);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('still rejects a magic that is neither a data frame nor skippable', () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-zstd-bad-magic-'));
  try {
    const bogus = Buffer.alloc(16);
    bogus.writeUInt32LE(0x184d2a60, 0); // one past the skippable range
    const file = join(root, 'session.jsonl.zstd');
    writeFileSync(file, bogus);
    expect(() => scanZstdFramesInFile(file, 0, bogus.length)).toThrow('invalid Zstandard frame magic');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('clamps stale end offsets to actual file size when scanning truncated skippable frames', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-zstd-skippable-stale-end-'));
  try {
    const headerOnly = Buffer.alloc(8);
    headerOnly.writeUInt32LE(0x184d2a50, 0);
    headerOnly.writeUInt32LE(4096, 4);
    const file = join(root, 'session.jsonl.zstd');
    writeFileSync(file, headerOnly);
    expect(scanZstdFramesInFile(file, 0, 4104)).toEqual({ frames: [], tornStart: 0 });
    expect(await scanZstdFramesInFileAsync(file, 0, 4104)).toEqual({ frames: [], tornStart: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
