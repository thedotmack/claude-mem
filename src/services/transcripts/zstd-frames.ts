import * as zlib from 'node:zlib';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { logger } from '../../utils/logger.js';

type ZstdDecompressSync = (data: Uint8Array, options?: { maxOutputLength?: number }) => Buffer;

// zlib.zstdDecompressSync exists only on newer runtimes (Node 22.15+, recent
// Bun). A named import would fail the whole transcript-watcher module at load
// on an older one, so it is looked up at call time instead.
function zstdDecompressor(): ZstdDecompressSync | undefined {
  const candidate = (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync;
  return typeof candidate === 'function' ? (candidate as ZstdDecompressSync) : undefined;
}

/** Whether this runtime can decode Zstandard frames at all. */
export function isZstdSupported(): boolean {
  return zstdDecompressor() !== undefined;
}

/**
 * Zstandard frame utilities for concatenated-frame session containers.
 *
 * DeepSeek Harness (DSH) persists each session as a `.jsonl.zstd` file built
 * from a sequence of independently decodable Zstandard frames: every durable
 * write appends one complete, checksummed frame to the end of the file. Node's
 * one-shot `zstdDecompressSync` only decodes the first frame of such a
 * container, so the transcript watcher must locate frame boundaries itself and
 * decode each frame separately.
 */

const ZSTD_MAGIC = 0xfd2fb528;

// Skippable frames (RFC 8878 section 3.1.2): any magic in this range, a
// 4-byte little-endian frame size, then that many bytes of user data. They
// carry no compressed content, so a decoder skips them and moves on to the
// next frame; writers use them for checkpoints and metadata between the
// frames that hold data.
const SKIPPABLE_MAGIC_MIN = 0x184d2a50;
const SKIPPABLE_MAGIC_MAX = 0x184d2a5f;

export interface ZstdFrameRange {
  start: number;
  end: number;
  /**
   * The `Frame_Content_Size` the frame header declares, when the writer set it.
   * A frame that streamed without knowing its size carries none, and only a
   * decoder can say how large it is.
   */
  contentSize?: number;
}

export interface ZstdScanResult {
  /** Complete frames, in file order, with absolute byte offsets. */
  frames: ZstdFrameRange[];
  /** Absolute offset of an incomplete trailing frame, or null when the scan met none. */
  tornStart: number | null;
}

/** Header reads go through a window this large, so payloads are skipped rather than read. */
const HEADER_WINDOW_BYTES = 64 * 1024;

/**
 * How much one frame may decode to. A compressed frame is a few KiB either
 * way, so its compressed size says nothing about the bytes it asks the worker
 * to allocate: a crafted frame of RLE blocks expands to gigabytes from a tiny
 * window. This is the same bound the JSONL path applies to one record
 * (`MAX_RECORD_BYTES` in watcher.ts), and it is far above any real transcript
 * chunk.
 */
export const MAX_DECOMPRESSED_FRAME_BYTES = 64 * 1024 * 1024;

/** A frame that would decode past {@link MAX_DECOMPRESSED_FRAME_BYTES}. */
export class ZstdFrameTooLargeError extends Error {
  constructor(
    readonly limitBytes: number,
    /** The size in the frame header; absent when the writer did not set one. */
    readonly declaredBytes?: number,
  ) {
    super(`the zstd frame decodes past the ${limitBytes}-byte cap`
      + (declaredBytes === undefined ? '' : ` (its header declares ${declaredBytes} bytes)`));
    this.name = 'ZstdFrameTooLargeError';
  }
}

/**
 * Frame_Content_Size, the last field of the frame header (RFC 8878):
 * [window descriptor][dictionary id][frame content size]. The decoder reads it
 * raw except for the 2-byte form, which names size - 256.
 */
function readContentSize(field: Buffer, bytes: number): number {
  if (bytes === 1) return field.readUInt8(0);
  if (bytes === 2) return field.readUInt16LE(0) + 256;
  if (bytes === 4) return field.readUInt32LE(0);
  const value = field.readBigUInt64LE(0);
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}

/**
 * Locate complete Zstandard frames in [start, end) of a file without reading
 * their compressed payloads: only the frame and block headers are read,
 * through a small window. The layout follows the Zstandard frame
 * specification: magic(4) + frame-header-descriptor(1) + optional header
 * fields (window descriptor / frame content size / dictionary id) + one or
 * more blocks (3-byte header + payload, last block flagged) + optional 4-byte
 * checksum. Skippable frames (magic 0x184D2A50-0x184D2A5F, a 4-byte size and
 * that many payload bytes) hold no compressed content and are stepped over,
 * as a decoder skips them. EOF inside any structure is reported as a torn frame instead of an
 * error, so an interrupted durable write can be retried once the file grows.
 *
 * The scan stops once the frames found span `maxBytes` (it always returns at
 * least one complete frame when one exists), so a single call stays bounded
 * however large the file is; the caller continues from the last frame's end.
 */
export function scanZstdFramesInFile(
  filePath: string,
  start: number,
  end: number,
  maxBytes = Number.POSITIVE_INFINITY,
): ZstdScanResult {
  const fd = openSync(filePath, 'r');
  try {
    const limit = Math.min(end, fstatSync(fd).size);
    const scan = scanFrames(start, limit, maxBytes);
    let step = scan.next();
    while (!step.done) {
      const { position, size } = step.value;
      const buffer = Buffer.alloc(size);
      step = scan.next(buffer.subarray(0, readSync(fd, buffer, 0, size, position)));
    }
    return step.value;
  } finally {
    closeSync(fd);
  }
}

/**
 * The same scan of [start, end) with asynchronous reads. `maxBytes` cannot
 * bound a file that is one large frame (compressed Codex history), and a
 * synchronous walk over its blocks holds up live captures in the worker.
 */
export async function scanZstdFramesInFileAsync(filePath: string, start: number, end: number): Promise<ZstdScanResult> {
  const file = await open(filePath, 'r');
  try {
    const limit = Math.min(end, (await file.stat()).size);
    const scan = scanFrames(start, limit, Number.POSITIVE_INFINITY);
    let step = scan.next();
    while (!step.done) {
      const { position, size } = step.value;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, position);
      step = scan.next(buffer.subarray(0, bytesRead));
    }
    return step.value;
  } finally {
    await file.close();
  }
}

/** The frame walk both scans share: it yields each read it needs and is resumed with the bytes read. */
function* scanFrames(
  start: number,
  end: number,
  maxBytes: number,
): Generator<{ position: number; size: number }, ZstdScanResult, Buffer> {
  let window: Buffer = Buffer.alloc(0);
  let windowStart = 0;
  // The requested bytes, or null when they run past `end` (a torn frame).
  function* bytesAt(position: number, length: number): Generator<{ position: number; size: number }, Buffer | null, Buffer> {
    if (position + length > end) return null;
    if (position < windowStart || position + length > windowStart + window.length) {
      window = yield { position, size: Math.min(Math.max(length, HEADER_WINDOW_BYTES), end - position) };
      windowStart = position;
      if (window.length < length) return null;
    }
    return window.subarray(position - windowStart, position - windowStart + length);
  }

  const frames: ZstdFrameRange[] = [];
  let offset = start;
  while (offset < end && (frames.length === 0 || offset - start < maxBytes)) {
    const frameStart = offset;
    const magic = yield* bytesAt(offset, 4);
    if (!magic) return { frames, tornStart: frameStart };
    const magicValue = magic.readUInt32LE(0);
    if (magicValue >= SKIPPABLE_MAGIC_MIN && magicValue <= SKIPPABLE_MAGIC_MAX) {
      // A skippable frame holds no compressed content: step over its
      // declared payload and keep scanning. EOF inside the size field or
      // the payload is a torn frame, like EOF inside any other structure.
      const sizeField = yield* bytesAt(offset + 4, 4);
      if (!sizeField) return { frames, tornStart: frameStart };
      const skippableEnd = offset + 8 + sizeField.readUInt32LE(0);
      if (skippableEnd > end) return { frames, tornStart: frameStart };
      offset = skippableEnd;
      continue;
    }
    if (magicValue !== ZSTD_MAGIC) {
      throw new Error(`invalid Zstandard frame magic at byte ${offset}`);
    }
    offset += 4;

    const descriptorByte = yield* bytesAt(offset, 1);
    if (!descriptorByte) return { frames, tornStart: frameStart };
    const descriptor = descriptorByte.readUInt8(0);
    offset += 1;
    // Bit 4 is unused and must be ignored by decoders (RFC 8878).
    // Bit 3 is reserved and must still be rejected.
    if ((descriptor & 8) !== 0) {
      throw new Error(`reserved Zstandard frame-header bit at byte ${offset - 1}`);
    }

    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (offset + remainingHeaderBytes > end) return { frames, tornStart: frameStart };
    let contentSize: number | undefined;
    if (contentSizeBytes > 0) {
      const field = yield* bytesAt(offset + (singleSegment ? 0 : 1) + dictionaryBytes, contentSizeBytes);
      if (field) contentSize = readContentSize(field, contentSizeBytes);
    }
    offset += remainingHeaderBytes;

    for (;;) {
      const blockHeaderBytes = yield* bytesAt(offset, 3);
      if (!blockHeaderBytes) return { frames, tornStart: frameStart };
      const blockHeader = blockHeaderBytes.readUIntLE(0, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) {
        throw new Error(`reserved Zstandard block type at byte ${offset - 3}`);
      }
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      if (offset + payloadBytes > end) return { frames, tornStart: frameStart };
      offset += payloadBytes;
      if (lastBlock) break;
    }

    if (checksum) {
      if (offset + 4 > end) return { frames, tornStart: frameStart };
      offset += 4;
    }
    frames.push(contentSize === undefined ? { start: frameStart, end: offset } : { start: frameStart, end: offset, contentSize });
  }

  return { frames, tornStart: null };
}

/**
 * Decompress one complete Zstandard frame without decoding an incomplete UTF-8 suffix.
 *
 * A frame past `maxOutputBytes` throws ZstdFrameTooLargeError: before decoding
 * when its header declares the size, otherwise when the decoder reaches
 * `maxOutputLength` and stops with ERR_BUFFER_TOO_LARGE.
 */
export function decompressZstdFrameBytes(
  buffer: Buffer,
  frame: ZstdFrameRange,
  maxOutputBytes = MAX_DECOMPRESSED_FRAME_BYTES,
): Buffer {
  if (frame.contentSize !== undefined && frame.contentSize > maxOutputBytes) {
    throw new ZstdFrameTooLargeError(maxOutputBytes, frame.contentSize);
  }
  try {
    const decompress = zstdDecompressor();
    if (!decompress) throw new Error('this runtime cannot decode Zstandard (zlib.zstdDecompressSync is missing)');
    const decoded = decompress(buffer.subarray(frame.start, frame.end), { maxOutputLength: maxOutputBytes });
    return decoded;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new ZstdFrameTooLargeError(maxOutputBytes, frame.contentSize);
    }
    logger.warn('TRANSCRIPT', 'Failed to decompress Zstandard frame', {
      start: frame.start,
      end: frame.end,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** Decode a standalone frame as text; streaming JSONL readers retain bytes until newline. */
export function decompressZstdFrame(buffer: Buffer, frame: ZstdFrameRange): string {
  return decompressZstdFrameBytes(buffer, frame).toString('utf8');
}
