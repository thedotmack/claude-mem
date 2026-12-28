import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import {
  ZstdFrameTooLargeError,
  decompressZstdFrameBytes,
  scanZstdFramesInFile,
} from '../../src/services/transcripts/zstd-frames.js';

/**
 * A `.jsonl.zstd` transcript is a concatenation of frames written by the host,
 * and the compressed size of a frame says nothing about the size it decodes to:
 * a few KiB of zstd can expand to gigabytes. The watcher bounds the bytes it
 * reads per pass, so this decoder is the only place that can bound the bytes it
 * allocates.
 */

const compressed = (payload: Buffer): Buffer => zstdCompressSync(payload);

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
};

/**
 * A structurally complete frame whose header declares a 1 GiB content size but
 * whose single raw block carries a few bytes. The scan accepts it; a decoder
 * must refuse it from the declared size alone, without allocating anything.
 */
const lyingContentSizeFrame = (declaredBytes: number): Buffer => {
  const frame = Buffer.alloc(4 + 1 + 4 + 3 + 8 + 4);
  frame.writeUInt32LE(0xfd2fb528, 0);
  frame.writeUInt8(0xa4, 4); // single-segment + 4-byte frame content size + checksum
  frame.writeUInt32LE(declaredBytes, 5);
  frame.writeUIntLE(0x41, 9, 3); // last block, raw, 8 bytes
  frame.fill(0x61, 12, 20);
  frame.fill(0, 20, 24);
  return frame;
};

describe('a decoded zstd frame is bounded', () => {
  it('decodes a frame that stays under the cap', () => {
    const payload = Buffer.from('{"type":"user/message","seq":1}\n'.repeat(256), 'utf8');
    const frame = compressed(payload);

    const decoded = decompressZstdFrameBytes(
      frame,
      { start: 0, end: frame.length },
      payload.length + 1,
    );

    expect(decoded.toString('utf8')).toBe(payload.toString('utf8'));
  });

  it('refuses a frame that decodes past the cap when no size is declared', () => {
    const frame = compressed(Buffer.alloc(4 * 1024 * 1024, 0x61));

    // No declared size on the range: only the decoder's own limit can stop this one.
    const refusal = thrownBy(() => decompressZstdFrameBytes(frame, { start: 0, end: frame.length }, 1024 * 1024));
    expect(refusal).toBeInstanceOf(ZstdFrameTooLargeError);
    expect((refusal as ZstdFrameTooLargeError).declaredBytes).toBeUndefined();
    expect(String(refusal)).not.toContain('declares');
  });

  it('refuses a declared content size past the cap before it decodes', () => {
    const declared = 1024 * 1024 * 1024;
    const frame = lyingContentSizeFrame(declared);

    const refusal = thrownBy(() =>
      decompressZstdFrameBytes(frame, { start: 0, end: frame.length, contentSize: declared }));
    expect(refusal).toBeInstanceOf(ZstdFrameTooLargeError);
    expect(String(refusal)).toContain('declares 1073741824 bytes');
  });

  it('reports the declared content size the frame header carries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-zstd-cap-'));
    try {
      const filePath = join(dir, 'session.jsonl.zstd');
      const payload = Buffer.from('{"type":"user/message"}\n', 'utf8');
      writeFileSync(filePath, compressed(payload));

      const { frames } = scanZstdFramesInFile(filePath, 0, payload.length + 1024);

      expect(frames).toHaveLength(1);
      expect(frames[0].contentSize).toBe(payload.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
