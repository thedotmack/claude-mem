import { deflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { fromBufferPromise } from 'yauzl';
import { MediaError } from '../../shared/media-contract.js';

const compress = promisify(deflateRaw);
const MAX_PACKAGE_SIZE = 96 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (~crc) >>> 0;
}
export function safePackageName(name: string): boolean {
  return name.length > 0 && Buffer.byteLength(name) <= 512 && !/[\\:\x00-\x1f\x7f]/.test(name)
    && name.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** Inspect without extracting. Check declared and actual expansion, file types, names and CRC of every part. */
export async function readLibraryZip(bytes: Buffer, maxExpanded = MAX_PACKAGE_SIZE): Promise<Map<string, Buffer>> {
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true });
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new MediaError('source_too_large');
    const files = new Map<string, Buffer>();
    let remaining = Math.min(maxExpanded, MAX_PACKAGE_SIZE);
    for await (const entry of zip.eachEntry()) {
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (entry.isEncrypted() || (kind && kind !== 0x8000 && kind !== 0x4000)) throw new MediaError('unsupported_source');
      if (entry.fileName.endsWith('/')) continue;
      if (!safePackageName(entry.fileName) || files.has(entry.fileName)) throw new MediaError('unsupported_source');
      if (entry.uncompressedSize > remaining) throw new MediaError('source_too_large');
      const chunks: Buffer[] = [];
      let size = 0;
      const stream = await zip.openReadStreamPromise(entry);
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > entry.uncompressedSize) throw new MediaError('source_too_large');
        chunks.push(chunk);
      }
      remaining -= size;
      const content = Buffer.concat(chunks, size);
      if (size !== entry.uncompressedSize || crc32(content) !== entry.crc32) throw new MediaError('checksum_mismatch');
      files.set(entry.fileName, content);
    }
    return files;
  } finally { zip.close(); }
}

/** Deterministic portable ZIP32. No absolute paths, directory enumeration, OS attributes or timestamps from the producer. */
export async function writeLibraryZip(files: ReadonlyMap<string, Uint8Array>, maxBytes: number) {
  if (!files.size || files.size > MAX_ENTRIES) throw new MediaError('source_too_large');
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let inputSize = 0, offset = 0, centralSize = 0;
  for (const [path, data] of files) {
    if (!safePackageName(path)) throw new MediaError('unsupported_source');
    inputSize += data.length;
    if (inputSize > MAX_PACKAGE_SIZE) throw new MediaError('source_too_large');
    const name = Buffer.from(path);
    const packed = await compress(data, { level: 6 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); // UTF-8 names
    header.writeUInt16LE(8, 8); // DEFLATE
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    local.push(header, name, packed);
    central.push(record, name);
    offset += header.length + name.length + packed.length;
    centralSize += record.length + name.length;
    if (offset + centralSize + 22 > maxBytes) throw new MediaError('derivative_too_large');
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}
