import { afterEach, describe, expect, it } from 'bun:test';
import { downloadArchive } from '../../../src/services/smart-file-read/tree-sitter-cli-provision.js';

// The asset download is the only place the tree-sitter provisioner reads a
// network body into memory. A mirror (or a proxy in front of it) that answers
// with more than the cap must be refused before it is buffered: the SHA-256 pin
// is checked on the whole buffer, so it can only protect what already fits.
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Streams `body`, padded with zero bytes out to `totalBytes` so the oversized case can run cheap. */
function streamingResponse(body: Uint8Array, chunkBytes: number, totalBytes = body.byteLength): Response {
  let written = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (written >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - written);
      const chunk = new Uint8Array(size);
      chunk.set(body.subarray(written, Math.min(written + size, body.byteLength)));
      controller.enqueue(chunk);
      written += size;
    },
  });
  return new Response(stream, { status: 200 });
}

describe('tree-sitter asset download size cap', () => {
  it('refuses a body larger than the cap instead of buffering it', async () => {
    globalThis.fetch = (async () => streamingResponse(new Uint8Array(), 1024 * 1024, 200 * 1024 * 1024)) as unknown as typeof fetch;

    await expect(downloadArchive('https://example.test/tree-sitter.conda', 5_000))
      .rejects.toThrow(/exceeds/i);
  });

  it('reads a body under the cap unchanged', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    globalThis.fetch = (async () => streamingResponse(payload, payload.byteLength)) as unknown as typeof fetch;

    const downloaded = await downloadArchive('https://example.test/tree-sitter.conda', 5_000);
    expect([...downloaded]).toEqual([...payload]);
  });
});