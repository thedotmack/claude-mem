import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep, join } from 'node:path';
import { MediaError } from '../../shared/media-contract.js';

export function assertContained(root: string, target: string): void {
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new MediaError('unsupported_source');
}

export function assertNoSymlinks(root: string, target: string): void {
  assertContained(root, target);
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new MediaError('unsupported_source');
  let current = root;
  for (const component of relative(root, target).split(sep)) {
    current = join(current, component);
    if (lstatSync(current).isSymbolicLink()) throw new MediaError('unsupported_source');
  }
  if (realpathSync(target) !== resolve(target)) throw new MediaError('unsupported_source');
}

/** Bounded fd read, no-follow where supported, and identity checks around IO.
 * https://nodejs.org/api/fs.html#fsopensyncpath-flags-mode
 * https://nodejs.org/api/fs.html#file-system-flags
 */
function readVerified<T>(root: string, target: string, read: (fd:number,size:number) => T): T {
  root = realpathSync(root);
  target = resolve(target);
  assertNoSymlinks(root, target);
  const before = lstatSync(target);
  if (!before.isFile()) throw new MediaError('unsupported_source');
  const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) throw new MediaError('unsupported_source');
    if (!stat.size) throw new MediaError('source_too_large');
    const result = read(fd,stat.size);
    const after = fstatSync(fd);
    assertNoSymlinks(root, target);
    if (after.size !== stat.size || after.ctimeMs !== stat.ctimeMs || after.mtimeMs !== stat.mtimeMs || lstatSync(target).ino !== stat.ino) throw new MediaError('unsupported_source');
    return result;
  } finally { closeSync(fd); }
}


function readBytes(fd: number, start: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(fd,bytes,offset,size-offset,start+offset);
    if (!count) throw new MediaError('invalid_image');
    offset += count;
  }
  return bytes;
}

export function readContainedFile(root: string, target: string, maxBytes: number): Buffer {
  return readVerified(root,target,(fd,size) => {
    if (size > maxBytes) throw new MediaError('source_too_large');
    return readBytes(fd,0,size);
  });
}

/** A native log keeps its session identity in the first line. An oversized
 * session can still expose a complete recent turn within the byte limit. */
export function readContainedJsonlWindow(root: string, target: string, maxBytes: number) {
  return readVerified(root,target,(fd,size) => {
    if (size <= maxBytes) return {first:null,tail:readBytes(fd,0,size)};
    const headSize = Math.min(256*1024,Math.floor(maxBytes/4));
    const head = readBytes(fd,0,headSize);
    const tailSize = maxBytes-headSize;
    const tail = readBytes(fd,size-tailSize,tailSize);
    const firstEnd = head.indexOf(10), partialEnd = tail.indexOf(10);
    if (firstEnd < 0 || partialEnd < 0) throw new MediaError('unsupported_source');
    return {first:head.subarray(0,firstEnd),tail:tail.subarray(partialEnd+1)};
  });
}
