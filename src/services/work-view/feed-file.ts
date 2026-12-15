import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { DELIVERABLE_MAX_BYTES } from '../../shared/deliverables.js';
import { createSourceByteBudget } from '../media/source-budget.js';
import { safeReviewBucketPath } from './automatic-deliverable-reviews.js';

export interface FeedFile { path: string; hash: string; size: number }
const openedBytes = createSourceByteBudget(DELIVERABLE_MAX_BYTES);

/** The pinned bytes returned are the bytes hashed, including if the pathname is
 * replaced during the read. Retain no new copy on disk. Only an explicit open
 * reads the file; concurrent responses share the capture limit. */
export async function readFeedFile(file:FeedFile) {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > DELIVERABLE_MAX_BYTES) return null;
  const release = await openedBytes.reserve(file.size);
  try {
    if (!safeReviewBucketPath(file.path)) { release(); return null; }
    const handle = await open(file.path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== file.size) { release(); return null; }
      const bytes = Buffer.alloc(file.size);
      const hash = createHash('sha256');
      let offset = 0;
      while (offset < bytes.length) {
        const {bytesRead} = await handle.read(bytes,offset,Math.min(bytes.length-offset,1024*1024),offset);
        if (!bytesRead) { release(); return null; }
        hash.update(bytes.subarray(offset,offset+bytesRead));
        offset += bytesRead;
      }
      if (hash.digest('hex') !== file.hash || !safeReviewBucketPath(file.path)) { release(); return null; }
      return {bytes,release};
    } finally { await handle.close(); }
  } catch { release(); return null; }
}
