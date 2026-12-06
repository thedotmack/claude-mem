import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

type TransformerEnvironment = Pick<typeof import('@huggingface/transformers').env, 'fetch' | 'cacheDir' | 'allowLocalModels'>;

interface ModelAssets {
  repo: string;
  revision: string;
  weights: string;
  sha256: string;
}

/** Check weights before ONNX reads them, including on a cold start from disk. */
export async function configureEmbeddingModelCache(
  env: TransformerEnvironment, dir: string, assets: ModelAssets,
): Promise<void> {
  env.cacheDir = dir;
  env.allowLocalModels = false;
  const cachedWeights = join(dir, assets.repo, assets.revision, assets.weights);
  const verify = (digest: string) => {
    if (digest !== assets.sha256) throw new Error(`SHA-256 verification failed for search model ${assets.repo}`);
  };
  if (existsSync(cachedWeights)) {
    const sha = createHash('sha256');
    const file = await open(cachedWeights, 'r');
    try {
      // Reuse one read buffer to bound checksum memory before ONNX loads
      // the weights.
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      for (;;) {
        const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        sha.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      await file.close();
    }
    verify(sha.digest('hex'));
  }

  // Transformers writes its cache from the response stream, then atomically
  // renames the file. An invalid digest fails the stream before that rename.
  const weightsUrl = `https://huggingface.co/${assets.repo}/resolve/${assets.revision}/${assets.weights}`;
  const originalFetch = env.fetch;
  env.fetch = async (input, init) => {
    const response = await originalFetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(120_000) });
    if (String(input) !== weightsUrl || !response.ok) return response;
    if (!response.body) throw new Error(`No weights returned for search model ${assets.repo}`);
    const hash = createHash('sha256');
    return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hash.update(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        verify(hash.digest('hex'));
      },
    })), { status: response.status, headers: response.headers });
  };
}
