// The Library media plane versions recipes independently of the frozen observation-image contract.
import { MEDIA_LIMITS } from './media-contract.js';

const MiB = 1024 * 1024;
export const LIBRARY_REPRESENTATION_MAX_BYTES = 64 * MiB;
const representations = {
  'library-screenshot-v1': ['image/webp', 'webp', MEDIA_LIMITS.maxEncodedCanonicalBytes],
  'library-photo-v1': ['image/webp', 'webp', MEDIA_LIMITS.maxEncodedCanonicalBytes],
  'library-image-sequence-v1': ['application/zip', 'zip', 32 * MiB],
  'library-qpdf-v1': ['application/pdf', 'pdf', 32 * MiB],
  'library-office-pdf-v1': ['application/pdf', 'pdf', 32 * MiB],
  'library-video-v1': ['video/mp4', 'mp4', LIBRARY_REPRESENTATION_MAX_BYTES],
  'library-audio-v1': ['audio/mp4', 'm4a', 32 * MiB],
  'library-publication-v1': ['application/zip', 'zip', 32 * MiB],
  'library-workbook-v1': ['application/zip', 'zip', 32 * MiB],
  'library-functional-v1': ['application/zip', 'zip', 32 * MiB],
} as const;
export type LibraryRecipe = keyof typeof representations;

export function libraryRepresentationType(recipe: LibraryRecipe) {
  const [mimeType, extension, maxBytes] = representations[recipe];
  return { recipe, mimeType, extension, maxBytes };
}

export function isLibraryRepresentationManifest(declaration: {
  mimeType: string; extension: string; recipe: string; bytes: number;
}): boolean {
  if (!Object.hasOwn(representations, declaration.recipe)) return false;
  const { mimeType, extension, maxBytes } = libraryRepresentationType(declaration.recipe as LibraryRecipe);
  return extension === declaration.extension && mimeType === declaration.mimeType && Number.isSafeInteger(declaration.bytes)
    && declaration.bytes >= 12 && declaration.bytes <= maxBytes;
}

export function validateLibraryRepresentation(bytes: Uint8Array, declaration: {
  mimeType: string; extension: string; recipe: string;
}): boolean {
  if (!isLibraryRepresentationManifest({ ...declaration, bytes: bytes.length })) return false;
  const { extension } = declaration;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (extension === 'webp') return validWebp(b);
  if (extension === 'pdf') {
    if (b.toString('latin1', 0, 5) !== '%PDF-') return false;
    const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(b.subarray(-256).toString('latin1'));
    if (!trailer) return false;
    const pos = Number(trailer[1]);
    return pos > 0 && pos < b.length && /^(?:xref|\d+\s+\d+\s+obj\b)/.test(b.toString('latin1', pos, pos + 32));
  }
  if (extension === 'zip') return validZip(b);
  return validMp4(b, extension === 'mp4');
}

function validWebp(b: Buffer): boolean {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP' || b.readUInt32LE(4) !== b.length - 8) return false;
  let found = false;
  for (let i = 12; i < b.length;) {
    if (i + 8 > b.length) return false;
    const tag = b.toString('latin1', i, i + 4);
    const n = b.readUInt32LE(i + 4);
    if (i + 8 + n + (n & 1) > b.length) return false;
    if (tag === 'ANIM' || tag === 'ANMF') return false;
    if (tag === 'VP8 ') {
      if (found || n < 10 || b.toString('hex', i + 11, i + 14) !== '9d012a') return false;
      const w = b.readUInt16LE(i + 14) & 0x3fff, h = b.readUInt16LE(i + 16) & 0x3fff;
      found = w > 0 && h > 0 && Math.max(w, h) <= MEDIA_LIMITS.maxDimension && w * h <= MEDIA_LIMITS.maxPixels;
      if (!found) return false;
    }
    i += 8 + n + (n & 1);
  }
  return found;
}

// Producer ZIPs are single-volume ZIP32 with plain files, fixed local headers and no extra fields.
// Check their index and expanded size before accepting a remote download for an owner.
function validZip(b: Buffer): boolean {
  const end = b.length - 22;
  if (end < 30 || b.readUInt32LE(end) !== 0x06054b50 || b.readUInt32LE(end + 4) !== 0 || b.readUInt16LE(end + 20)) return false;
  const count = b.readUInt16LE(end + 10);
  const directory = b.readUInt32LE(end + 16);
  if (!count || count > 4096 || count !== b.readUInt16LE(end + 8) || directory + b.readUInt32LE(end + 12) !== end) return false;
  let pos = directory, local = 0, expanded = 0;
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || local + 30 > directory || b.readUInt32LE(pos) !== 0x02014b50 ||
        b.readUInt32LE(pos + 42) !== local || b.readUInt32LE(local) !== 0x04034b50) return false;
    if (b.readUInt16LE(local + 6) !== 0x800 || b.readUInt16LE(local + 8) !== 8 ||
        !b.subarray(local + 4, local + 30).equals(b.subarray(pos + 6, pos + 32)) ||
        b.readUInt32LE(pos + 30) !== 0 || b.readUInt32LE(pos + 34) !== 0 || b.readUInt32LE(pos + 38) !== 0) return false;
    const n = b.readUInt16LE(pos + 28);
    if (!n || n > 512 || pos + 46 + n > end || local + 30 + n > directory) return false;
    const name = b.toString('utf8', pos + 46, pos + 46 + n);
    if (names.has(name) || /[\\:\x00-\x1f\x7f]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..') ||
        !b.subarray(pos + 46, pos + 46 + n).equals(b.subarray(local + 30, local + 30 + n))) return false;
    names.add(name);
    expanded += b.readUInt32LE(pos + 24);
    if (expanded > 96 * 1024 * 1024) return false;
    local += 30 + n + b.readUInt32LE(pos + 20);
    pos += 46 + n;
  }
  return pos === end && local === directory;
}

function validMp4(b: Buffer, video: boolean): boolean {
  if (b.length < 32 || b.toString('latin1', 4, 8) !== 'ftyp') return false;
  const tracks: string[] = [];
  let payload = false, boxes = 0;
  function scan(start: number, end: number, parent: string): boolean {
    for (let i = start; i < end;) {
      if (++boxes > 20_000 || i + 8 > end) return false;
      const size = b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8);
      if (size < 8 || i + size > end) return false;
      if ((parent === '' && type === 'moov') || (parent === 'moov' && type === 'trak') || (parent === 'trak' && type === 'mdia')) {
        if (!scan(i + 8, i + size, type)) return false;
      }
      if (parent === 'mdia' && type === 'hdlr' && size >= 20) tracks.push(b.toString('latin1', i + 16, i + 20));
      if (!parent && type === 'mdat' && size > 8) payload = true;
      i += size;
    }
    return true;
  }
  return scan(0, b.length, '') && payload && tracks.includes(video ? 'vide' : 'soun') && (video || !tracks.includes('vide'));
}
