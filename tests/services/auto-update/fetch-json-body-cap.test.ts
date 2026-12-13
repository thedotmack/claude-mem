import { afterEach, describe, expect, it } from 'bun:test';
import { fetchJsonWithTimeout } from '../../../src/services/auto-update/auto-update-check.js';

// The update check reads two small JSON documents (the promoted-release switch
// and one npm version's metadata). A mirror, a proxy, or a redirect that answers
// with more than the cap must be refused before it is buffered: the JSON that
// follows is validated for shape, but shape checks cannot bound allocation.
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

describe('auto-update fetch body cap', () => {
  it('refuses an answer larger than the cap instead of buffering it', async () => {
    globalThis.fetch = (async () => streamingResponse(new Uint8Array(), 256 * 1024, 16 * 1024 * 1024)) as unknown as typeof fetch;

    await expect(fetchJsonWithTimeout('https://example.test/release.json', 5_000)).rejects.toThrow(/exceeds/i);
  });

  it('parses an answer under the cap', async () => {
    const payload = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, promotedVersion: '1.2.3' }));
    globalThis.fetch = (async () => streamingResponse(payload, payload.byteLength)) as unknown as typeof fetch;

    const result = await fetchJsonWithTimeout('https://example.test/release.json', 5_000);
    expect(result.ok).toBe(true);
    expect(result.body).toEqual({ schemaVersion: 1, promotedVersion: '1.2.3' });
  });
});