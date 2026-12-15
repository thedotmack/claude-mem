import { createHash } from 'node:crypto';
import { basename, extname, posix } from 'node:path';
import { MediaError, MEDIA_LIMITS } from '../../shared/media-contract.js';
import { libraryRepresentationType, validateLibraryRepresentation, type LibraryRecipe } from '../../shared/library-representation.js';
import { convertMedia, loadNativeMediaDecoder, LOCAL_MAX_INPUT_PIXELS, LOCAL_MAX_SOURCE_BYTES } from './converter.js';
import { readLibraryZip, writeLibraryZip, safePackageName } from './library-archive.js';
import { publicationFiles } from './library-page.js';
import { avDemuxer, convertNative, decodeAnimatedPng } from './library-native-conversion.js';

export { MediaError as LibraryConversionError };
export const LIBRARY_SOURCE_MAX_BYTES = LOCAL_MAX_SOURCE_BYTES;
export interface LibraryConversion {
  bytes: Buffer; mimeType: string; extension: string; recipe: LibraryRecipe; sourceSha256: string; sha256: string;
}
const MAX_PAGES = 64;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function imageKind(b: Buffer) {
  const tag = b.toString('latin1', 0, 12);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'jpeg';
  if (tag.startsWith('RIFF') && tag.endsWith('WEBP')) return 'webp';
  if (tag.startsWith('II*\x00') || tag.startsWith('MM\x00*')) return 'tiff';
  if (tag.startsWith('GIF87a') || tag.startsWith('GIF89a')) return 'gif';
}
function pngAnimation(b: Buffer) {
  let count = 0, loop = 0;
  const delaysMs: number[] = [];
  for (let i = 8; i + 12 <= b.length;) {
    const size = b.readUInt32BE(i);
    if (i + size + 12 > b.length) throw new MediaError('invalid_image');
    const tag = b.toString('latin1', i + 4, i + 8);
    if (tag === 'acTL') {
      if (size !== 8 || count) throw new MediaError('invalid_image');
      count = b.readUInt32BE(i + 8);
      loop = b.readUInt32BE(i + 12);
      if (!count || count > MAX_PAGES) throw new MediaError('pixel_limit');
    }
    if (tag === 'fcTL') {
      if (size !== 26 || delaysMs.length >= count) throw new MediaError('invalid_image');
      delaysMs.push(1000 * b.readUInt16BE(i + 28) / (b.readUInt16BE(i + 30) || 100));
    }
    i += size + 12;
  }
  if (delaysMs.length !== count) throw new MediaError('invalid_image');
  return count ? { count, loop, delaysMs } : undefined;
}
async function imageOutput(bytes: Buffer, format: string, deadlineAt: number) {
  const decoder = await loadNativeMediaDecoder();
  const options = { failOn: 'warning', limitInputPixels: LOCAL_MAX_INPUT_PIXELS, sequentialRead: true } as const;
  const info = await decoder(bytes, options).timeout({ seconds: 20 }).metadata();
  if (info.format !== format) throw new MediaError('mime_mismatch');
  const animation = format === 'png' ? pngAnimation(bytes) : undefined;
  const pages = animation?.count ?? info.pages ?? 1;
  if (pages > MAX_PAGES || (info.width ?? 0) * (info.height ?? 0) * pages > LOCAL_MAX_INPUT_PIXELS)
    throw new MediaError('pixel_limit');
  if (!info.width || !info.height) throw new MediaError('invalid_image');
  const photo = format === 'jpeg';
  const recipe = photo ? 'library-photo-v1' : 'library-screenshot-v1';
  if (!animation && pages === 1 && ['png', 'jpeg', 'webp'].includes(format)) {
    const view = (await convertMedia(bytes, 'image/' + format, photo ? 'photo-v1' : 'screenshot-v1', undefined, deadlineAt)).viewer;
    return { bytes: view.bytes, recipe } as const;
  }
  const seq = new Map<string, Buffer>();
  const deadline = Math.min(deadlineAt, Date.now() + 45_000);
  const frames = animation ? await decodeAnimatedPng(bytes, pages, deadline) : null;
  for (let i = 0; i < pages; i++) {
    if (Date.now() > deadline) throw new MediaError('conversion_timeout');
    const source = frames?.[i] ?? bytes;
    const pageOptions = { ...options, page: frames ? 0 : i, pages: 1 };
    const page = await decoder(source, pageOptions).timeout({ seconds: 10 }).metadata();
    const w = page.width ?? 0, h = page.height ?? 0;
    if (!w || !h) throw new MediaError('invalid_image');
    const edge = Math.max(1, Math.floor(Math.max(w, h) * Math.min(1, MEDIA_LIMITS.maxDimension / Math.max(w, h),
      Math.sqrt(MEDIA_LIMITS.maxPixels / (w * h)))));
    const png = await decoder(source, pageOptions).autoOrient().resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .png().timeout({ seconds: 10 }).toBuffer();
    const view = (await convertMedia(png, 'image/png', 'screenshot-v1', undefined, deadline)).viewer;
    if (pages === 1) return { bytes: view.bytes, recipe } as const;
    seq.set('page-' + String(i + 1).padStart(3, '0') + '.webp', view.bytes);
  }
  seq.set('sequence.json', Buffer.from(JSON.stringify({ version: 1, pages: [...seq.keys()], delaysMs: animation?.delaysMs ?? info.delay, loop: animation?.loop ?? info.loop })));
  return { bytes: await writeLibraryZip(seq, libraryRepresentationType('library-image-sequence-v1').maxBytes), recipe: 'library-image-sequence-v1' } as const;
}

const officeTypes = {
  docx: ['word/document.xml', 'wordprocessingml.document.main+xml'],
  docm: ['word/document.xml', 'word.document.macroEnabled.main+xml'],
  pptx: ['ppt/presentation.xml', 'presentationml.presentation.main+xml'],
  pptm: ['ppt/presentation.xml', 'powerpoint.presentation.macroEnabled.main+xml'],
  xlsx: ['xl/workbook.xml', 'spreadsheetml.sheet.main+xml'],
  xlsm: ['xl/workbook.xml', 'excel.sheet.macroEnabled.main+xml'],
} as const;
const odfTypes = { odt: 'text', odp: 'presentation', ods: 'spreadsheet' } as const;
function officeKind(parts: Map<string, Buffer>) {
  const types = parts.get('[Content_Types].xml')?.toString('utf8') ?? '';
  for (const [ext, [document, type]] of Object.entries(officeTypes)) {
    if (parts.get(document)?.length && types.includes(type) && parts.has('_rels/.rels')) return ext;
  }
  for (const [ext, type] of Object.entries(odfTypes)) {
    if (parts.get('mimetype')?.toString() === 'application/vnd.oasis.opendocument.' + type &&
        parts.get('content.xml')?.length && parts.has('META-INF/manifest.xml')) return ext;
  }
}

function needsFunctionalOffice(parts: Map<string, Buffer>) {
  for (const [name, bytes] of parts) {
    if (/^(?:word|ppt)\/printerSettings\/printerSettings\d+\.bin$/i.test(name)) continue;
    if (/(?:^|\/)(?:embeddings|activeX|scripts|basic|externalLinks|media\/.*\.(?:mp[34]|wav|avi))\b|vbaProject|\.bin$/i.test(name)) return true;
    if (!/\.(xml|rels)$/i.test(name)) {
      if (name !== 'mimetype' && !imageKind(bytes)) return true;
      continue;
    }
    const xml = bytes.toString('utf8');
    // External relationships, fields, event handlers, embedded objects and animations cannot be faithfully
    // represented by a static PDF. Keep native functionality inside the downloadable package.
    if (!xml.trimStart().startsWith('<') || /[\x00]|<!DOCTYPE|<!ENTITY|&#|TargetMode\s*=\s*['"]External|<[^\s>]*:(?:fldSimple|instrText|fldChar|oleObj|object|altChunk|timing|event-listeners|script|dde-connection|file-name)\b/i.test(xml)) return true;
    for (const ref of xml.matchAll(/(?:\bTarget|\b(?:xlink:)?href|\bsrc)\s*=\s*["']([^"']+)["']/gi)) {
      const target = ref[1];
      if (/^[a-z][\w+.-]*:|^[/\\]|[\\%&]/i.test(target)) return true;
      if (target.startsWith('#')) continue;
      // OPC relationship targets are relative to the document, one directory above its .rels file.
      const owner = name.endsWith('.rels') ? name.replace(/(?:^|\/)_rels\/[^/]*$/, '') : name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
      const resolved = posix.join(owner, target);
      if (!parts.has(resolved)) return true;
    }
  }
  return false;
}

const TEXT_EXT = new Set(['md', 'markdown', 'html', 'htm', 'txt', 'csv', 'tsv', 'json', 'css', 'svg', 'xml', 'log', 'yaml', 'yml']);
function checkedText(bytes: Buffer, ext: string): string {
  // Detect UTF-16 BOM and preserve the complete original encoding in the package.
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let value: string;
  try { value = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch {
    if (ext !== 'csv' && ext !== 'tsv') throw new MediaError('unsupported_format');
    value = bytes.toString('latin1');
  }
  if (/[\x00-\x08\x0e-\x1f\x7f]/.test(value)) throw new MediaError('unsupported_format');
  if (ext === 'html' || ext === 'htm') {
    if (!/<[a-z!][^>]*>/i.test(value)) throw new MediaError('mime_mismatch');
  }
  if (ext === 'svg' && !/<svg[\s>]/i.test(value)) throw new MediaError('mime_mismatch');
  if (ext === 'json') JSON.parse(value);
  return value;
}
async function packageSingle(bytes: Buffer, name: string, recipe: LibraryRecipe) {
  return { bytes: await writeLibraryZip(new Map([[name, bytes]]), libraryRepresentationType(recipe).maxBytes), recipe };
}

async function convert(bytes: Buffer, name: string, deadline: number, resources?: ReadonlyMap<string, Uint8Array>) {
  const ext = extname(name).slice(1).toLowerCase();
  const image = imageKind(bytes);
  if (image) return imageOutput(bytes, image, deadline);
  if (bytes.toString('ascii', 0, 5) === '%PDF-') return convertNative(bytes, 'pdf', 'pdf', deadline);
  if (avDemuxer(bytes)) return convertNative(bytes, 'bin', 'av', deadline);
  if (bytes.length >= 4 && bytes.readUInt32LE() === 0x04034b50) {
    const parts = await readLibraryZip(bytes);
    const office = officeKind(parts);
    if (office) {
      if (Object.hasOwn(officeTypes, ext) || Object.hasOwn(odfTypes, ext)) {
        if (ext !== office) throw new MediaError('mime_mismatch');
      }
      const nativeName = ext === office ? name : 'document.' + office;
      if (['xlsx', 'xlsm', 'ods'].includes(office)) {
        const valid = office === 'ods'
          ? /<table:table[\s>]/.test(parts.get('content.xml')!.toString('utf8'))
          : /<(?:\w+:)?workbook[\s>]/.test(parts.get('xl/workbook.xml')!.toString('utf8')) &&
            /<(?:\w+:)?sheet[\s>]/.test(parts.get('xl/workbook.xml')!.toString('utf8')) &&
            parts.has('xl/_rels/workbook.xml.rels') &&
            [...parts.keys()].some(path => /^xl\/(?:worksheets|chartsheets)\/[^/]+\.xml$/i.test(path));
        if (!valid) throw new MediaError('unsupported_format');
        return packageSingle(bytes, nativeName, 'library-workbook-v1');
      }
      if (needsFunctionalOffice(parts)) return packageSingle(bytes, nativeName, 'library-functional-v1');
      return convertNative(bytes, office, 'office', deadline);
    }
    if (ext !== 'zip') throw new MediaError('unsupported_format');
    return { bytes: await writeLibraryZip(parts, libraryRepresentationType('library-functional-v1').maxBytes), recipe: 'library-functional-v1' } as const;
  }
  if (!TEXT_EXT.has(ext)) throw new MediaError('unsupported_format');
  checkedText(bytes, ext);
  const workbook = ext === 'csv' || ext === 'tsv';
  const recipe = workbook ? 'library-workbook-v1' : 'library-publication-v1';
  return { bytes: await writeLibraryZip(publicationFiles(name, bytes, resources), libraryRepresentationType(recipe).maxBytes), recipe } as const;
}

// Keep native/scratch use bounded across concurrent producer hooks in this process. No disk queue or deferred retries.
let inProgress = false;
export async function convertLibraryOutput(source: Uint8Array, name: string, options: {
  resources?: ReadonlyMap<string, Uint8Array>; deadlineMs?: number;
} = {}): Promise<LibraryConversion> {
  if (!source.byteLength) throw new MediaError('unsupported_source');
  if (source.byteLength > LIBRARY_SOURCE_MAX_BYTES) throw new MediaError('source_too_large');
  const filename = basename(name.replaceAll('\\', '/'));
  if (!safePackageName(filename)) throw new MediaError('unsupported_source');
  if (inProgress) throw new MediaError('conversion_busy');
  const deadline = Math.min(Date.now() + 120_000, options.deadlineMs ?? Infinity);
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new MediaError('conversion_timeout');
  inProgress = true;
  const work = (async () => {
    const input = Buffer.from(source);
    const { bytes, recipe } = await convert(input, filename, deadline, options.resources);
    const { mimeType, extension } = libraryRepresentationType(recipe);
    const sha256 = hash(bytes), sourceSha256 = hash(input);
    if (!validateLibraryRepresentation(bytes, { recipe, extension, mimeType }) || sourceSha256 === sha256)
      throw new MediaError('unsupported_source');
    return { bytes, recipe, mimeType, extension, sha256, sourceSha256 };
  })().finally(() => { inProgress = false; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MediaError('conversion_timeout')), Math.max(1, deadline - Date.now()));
    })]);
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw new MediaError('unsupported_format');
  } finally { clearTimeout(timer); }
}
