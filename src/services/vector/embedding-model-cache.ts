import { createHash } from 'node:crypto';
import { createReadStream, existsSync, rmSync } from 'node:fs';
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
  env: TransformerEnvironment, dir: string, assets: ModelAssets, onDownloadProgress?: () => void,
): Promise<void> {
  env.cacheDir = dir;
  env.allowLocalModels = false;
  const cachedWeights = join(dir, assets.repo, assets.revision, assets.weights);
  const verify = (digest: string) => {
    if (digest !== assets.sha256) throw new Error(`SHA-256 verification failed for search model ${assets.repo}`);
  };
  if (existsSync(cachedWeights)) {
    const sha = createHash('sha256');
    for await (const chunk of createReadStream(cachedWeights)) sha.update(chunk);
    const digest = sha.digest('hex');
    if (digest !== assets.sha256) rmSync(cachedWeights, { force: true });
    verify(digest);
  }

  // Transformers writes its cache from the response stream, then atomically
  // renames the file. An invalid digest fails the stream before that rename.
  const weightsUrl = `https://huggingface.co/${assets.repo}/resolve/${assets.revision}/${assets.weights}`;
  const originalFetch = env.fetch;
  env.fetch = async (input, init) => {
    if (String(input) !== weightsUrl) {
      return await originalFetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(120_000) });
    }
    const headers = new AbortController();
    const timeout = setTimeout(() => headers.abort(new Error('Search model weights did not return headers in time')), 120_000);
    timeout.unref();
    const signal = init?.signal ? AbortSignal.any([init.signal, headers.signal]) : headers.signal;
    const response = await originalFetch(input, { ...init, signal }).finally(() => clearTimeout(timeout));
    if (!response.ok) return response;
    if (!response.body) throw new Error(`No weights returned for search model ${assets.repo}`);
    const hash = createHash('sha256');
    return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hash.update(chunk);
        onDownloadProgress?.();
        controller.enqueue(chunk);
      },
      flush() {
        verify(hash.digest('hex'));
      },
    })), { status: response.status, headers: response.headers });
  };
}
