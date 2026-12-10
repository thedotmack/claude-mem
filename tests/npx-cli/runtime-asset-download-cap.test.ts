// A runtime download read response.arrayBuffer() unbounded with redirect
// 'follow', so a redirected or hostile answer was buffered whole before the
// SHA-256 check ever ran. The rest of the install path already caps the bodies
// it reads (#6797 answer file, #7029 tree-sitter asset); the runtime asset and
// its checksums file must too.
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { downloadRuntimeAsset, MAX_RUNTIME_ASSET_BYTES, MAX_RUNTIME_CHECKSUMS_BYTES } from '../../src/npx-cli/install/setup-runtime.js';

/** A Response whose body streams `length` bytes and records whether it was cancelled. */
function streamingResponse(length: number): { response: Response; cancelled: Promise<void> } {
  const chunk = new Uint8Array(64 * 1024).fill(120);
  let sent = 0;
  let markCancelled!: () => void;
  const cancelled = new Promise<void>(resolve => { markCancelled = resolve; });
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= length) { controller.close(); return; }
      const size = Math.min(chunk.byteLength, length - sent);
      sent += size;
      controller.enqueue(chunk.subarray(0, size));
    },
    cancel() { markCancelled(); },
  });
  return { response: new Response(body, { headers: { 'content-type': 'application/octet-stream' } }), cancelled };
}

describe('runtime asset download cap', () => {
  let fetchSpy: ReturnType<typeof spyOn> | undefined;
  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = undefined;
  });

  it('refuses an asset past the cap instead of buffering it whole', async () => {
    const { response } = streamingResponse(MAX_RUNTIME_ASSET_BYTES + 1);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const error = await downloadRuntimeAsset('https://example.invalid/bun.zip', 0).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).toMatch(/more than \d+ bytes/i);
  });

  it('bounds the checksums file far tighter than the archive', async () => {
    const { response } = streamingResponse(MAX_RUNTIME_CHECKSUMS_BYTES + 1);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const error = await downloadRuntimeAsset('https://example.invalid/SHASUMS256.txt', 0, MAX_RUNTIME_CHECKSUMS_BYTES).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).toMatch(/more than \d+ bytes/i);
  });

  it('returns a real-sized asset intact', async () => {
    const { response } = streamingResponse(3 * 1024 * 1024);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const buffer = await downloadRuntimeAsset('https://example.invalid/uv.tar.gz', 0);
    expect(buffer.byteLength).toBe(3 * 1024 * 1024);
  });
});