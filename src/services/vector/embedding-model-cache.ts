import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

type TransformerEnvironment = Pick<typeof import('@huggingface/transformers').env, 'localModelPath' | 'allowLocalModels' | 'allowRemoteModels'>;

interface ModelAssets {
  repo: string;
  revision: string;
  /** SHA-256 of every file the model loads, by its path in the repository. */
  files: Record<string, string>;
}

// Below the 180 s the worker waits for progress, so the reported error names the download.
const DOWNLOAD_HEADERS_TIMEOUT_MS = 120_000;

/**
 * Put the pinned files on disk, check them, and leave transformers.js no way to
 * the network. Its own downloader asks for the repository's main branch to probe
 * a tokenizer, so a fully cached model still sent a request on every cold start
 * and failed without a connection.
 */
export async function prepareEmbeddingModel(
  env: TransformerEnvironment, modelsDir: string, { repo, revision, files }: ModelAssets,
  onDownloadProgress?: () => void, download: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  const revisionDir = join(modelsDir, revision);
  for (const [file, sha256] of Object.entries(files)) {
    const path = join(revisionDir, repo, file);
    if (existsSync(path)) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      if (hash.digest('hex') === sha256) continue;
      rmSync(path, { force: true });
    }
    await downloadFile(`https://huggingface.co/${repo}/resolve/${revision}/${file}`, path, sha256, onDownloadProgress, download);
  }
  env.localModelPath = revisionDir;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
}

async function downloadFile(
  url: string, path: string, sha256: string, onProgress: (() => void) | undefined,
  download: (url: string, init: RequestInit) => Promise<Response>,
): Promise<void> {
  const headers = new AbortController();
  const timeout = setTimeout(() => headers.abort(new Error('no answer in time')), DOWNLOAD_HEADERS_TIMEOUT_MS);
  timeout.unref();
  const response = await download(url, { signal: headers.signal }).catch((error: unknown) => {
    throw new Error(`Could not download the search model from ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }).finally(() => clearTimeout(timeout));
  if (!response.ok || !response.body) throw new Error(`Could not download the search model: HTTP ${response.status} for ${url}`);

  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  // A host killed while downloading leaves its partial file behind.
  for (const name of readdirSync(dir)) {
    if (name.startsWith(`${basename(path)}.partial-`)) rmSync(join(dir, name), { force: true });
  }
  const partial = `${path}.partial-${process.pid}`;
  const hash = createHash('sha256');
  try {
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk);
        onProgress?.();
        yield chunk;
      }
    }, createWriteStream(partial, { mode: 0o600 }));
    if (hash.digest('hex') !== sha256) throw new Error(`SHA-256 verification failed for ${url}`);
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}
