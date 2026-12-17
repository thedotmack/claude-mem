import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

type TransformerEnvironment = Pick<typeof import('@huggingface/transformers').env, 'localModelPath' | 'allowLocalModels' | 'allowRemoteModels'>;

interface ModelAssets {
  repo: string;
  revision: string;
  /** SHA-256 of every file the model loads, by its path in the repository. */
  files: Record<string, string>;
}

// Below the 180 s the worker waits for progress, so the reported error names the download.
const DOWNLOAD_HEADERS_TIMEOUT_MS = 120_000;
// The same bound for a body that stops sending bytes. A host loading its model
// with no request pending has no worker deadline at all, so without this a stall
// lasts until the idle retire kills the host (#7343).
const DOWNLOAD_BODY_IDLE_TIMEOUT_MS = 120_000;

/**
 * Put the pinned files on disk, check them, and leave transformers.js no way to
 * the network. Its own downloader asks for the repository's main branch to probe
 * a tokenizer, so a fully cached model still sent a request on every cold start
 * and failed without a connection.
 */
export async function prepareEmbeddingModel(
  env: TransformerEnvironment, modelsDir: string, { repo, revision, files }: ModelAssets,
  onDownloadProgress?: (file: string) => void, download: (url: string, init: RequestInit) => Promise<Response> = fetch,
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
    // Name the file before its request, so a download stuck waiting for headers is visible too.
    onDownloadProgress?.(file);
    await downloadFile(`https://huggingface.co/${repo}/resolve/${revision}/${file}`, path, sha256,
      onDownloadProgress && (() => onDownloadProgress(file)), download);
  }
  env.localModelPath = revisionDir;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
}

async function downloadFile(
  url: string, path: string, sha256: string, onProgress: (() => void) | undefined,
  download: (url: string, init: RequestInit) => Promise<Response>,
): Promise<void> {
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(new Error('no answer in time')), DOWNLOAD_HEADERS_TIMEOUT_MS);
  timeout.unref();
  const response = await download(url, { signal: request.signal }).catch((error: unknown) => {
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
  const reader = response.body.getReader();
  let file: FileHandle | undefined;
  let finished = false;
  try {
    file = await open(partial, 'w', 0o600);
    while (true) {
      const chunk = await readBodyChunk(reader, request, url).catch((error: unknown) => {
        // A body can deliver every byte and then never signal its end (#7343). The
        // pinned SHA-256 proves those bytes are the whole file, so keep it instead
        // of failing and downloading the same bytes again on every retry.
        if (hash.copy().digest('hex') === sha256) return undefined;
        throw error;
      });
      if (!chunk) break;
      if (chunk.done) {
        finished = true;
        break;
      }
      hash.update(chunk.value);
      onProgress?.();
      await writeAll(file, chunk.value);
    }
    await file.close();
    file = undefined;
    if (hash.digest('hex') !== sha256) throw new Error(`SHA-256 verification failed for ${url}`);
    renameSync(partial, path);
  } finally {
    if (finished) reader.releaseLock();
    else await reader.cancel().catch(() => {});
    if (file) await file.close().catch(() => {});
    rmSync(partial, { force: true });
  }
}

type BodyReadResult =
  | { done: false; value: Uint8Array }
  | { done: true; value?: undefined };

async function readBodyChunk(
  reader: { read(): Promise<BodyReadResult> }, request: AbortController, url: string,
): Promise<BodyReadResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<BodyReadResult>([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`Could not download the search model from ${url}: no answer in time`);
          request.abort(error);
          reject(error);
        }, DOWNLOAD_BODY_IDLE_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten === 0) throw new Error('Could not write the search model download');
    offset += bytesWritten;
  }
}
