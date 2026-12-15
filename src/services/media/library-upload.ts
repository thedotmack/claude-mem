// Worker and PostgreSQL server receive the same pathless manifest and raw
// derivative. The route checks its own session grant before reserving bytes.
import type { Request, Response } from 'express';
import { remoteLibraryOutputs, serverLibraryRegistration } from '../../shared/library-outputs.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES } from '../../shared/library-representation.js';

export function libraryUploadManifest(req: Request): ReturnType<typeof remoteLibraryOutputs.parse> | null;
export function libraryUploadManifest(req: Request, schema:typeof serverLibraryRegistration): ReturnType<typeof serverLibraryRegistration.parse> | null;
export function libraryUploadManifest(req: Request, schema:typeof remoteLibraryOutputs | typeof serverLibraryRegistration=remoteLibraryOutputs) {
  const raw = req.get('x-library-registration') ?? '';
  if (!/^[A-Za-z0-9_-]{1,12000}$/.test(raw) || !req.is('application/octet-stream') || req.get('content-encoding')) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success && parsed.data.files.length === 1 && parsed.data.files[0].representation ? parsed.data : null;
  } catch { return null; }
}

/** Cap the sum of simultaneous uploads through commit, including slow or
 * interrupted requests. A caller rechecks consent in its commit callback. */
export class LibraryUploadReceiver {
  private receiving = 0;
  async receive(req: Request, res: Response, length: number, commit: (bytes: Buffer) => Promise<number> | number) {
    if (req.get('content-length') !== String(length) || length > LIBRARY_REPRESENTATION_MAX_BYTES) {
      res.sendStatus(413); return;
    }
    if (length + this.receiving > LIBRARY_REPRESENTATION_MAX_BYTES) { res.sendStatus(429); return; }
    this.receiving += length;
    const timeout = setTimeout(() => req.destroy(), 60_000);
    timeout.unref();
    try {
      const body = Buffer.allocUnsafe(length);
      let used = 0;
      for await (const chunk of req) {
        if (!(chunk instanceof Uint8Array) || chunk.byteLength > length - used) { res.sendStatus(413); return; }
        body.set(chunk, used);
        used += chunk.byteLength;
      }
      res.sendStatus(used === length ? await commit(body) : 400);
    } finally {
      clearTimeout(timeout);
      this.receiving -= length;
    }
  }
}
