import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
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
// A body that stops delivering bytes has stalled: fail it well inside the worker's
// 180 s deadline so the error names the download instead of an idle retire.
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

/**
 * Put the pinned files on disk, check them, and leave transformers.js no way to
 * the network. Its own downloader asks for the repository's main branch to probe
 * a tokenizer, so a fully cached model still sent a request on every cold start
 * and failed without a connection.
 */
export async function prepareEmbeddingModel(
  env: TransformerEnvironment, modelsDir: string, { repo, revision, files }: ModelAssets,
  onDownloadProgress?: (file: string) => void,
  download: (url: string, init: RequestInit) => Promise<Response> = fetch,
  stallTimeoutMs: number = DOWNLOAD_STALL_TIMEOUT_MS,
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
    await downloadFile(`https://huggingface.co/${repo}/resolve/${revision}/${file}`, path, sha256,
      onDownloadProgress && (() => onDownloadProgress(file)), download, stallTimeoutMs);
  }
  env.localModelPath = revisionDir;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
}

async function downloadFile(
  url: string, path: string, sha256: string, onProgress: (() => void) | undefined,
  download: (url: string, init: RequestInit) => Promise<Response>, stallTimeoutMs: number,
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
  const output = createWriteStream(partial, { mode: 0o600 });
  let digest: string | undefined;
  let received = 0;
  let writeError: Error | undefined;
  let resume: (() => void) | undefined;
  output.on('drain', () => resume?.());
  output.on('error', error => { writeError = error; resume?.(); });
  const write = async (chunk: Uint8Array): Promise<void> => {
    if (output.write(chunk)) return;
    await new Promise<void>(resolve => { resume = resolve; });
  };
  let outputEnded = false;
  const flushed = (): Promise<boolean> => {
    outputEnded = true;
    return new Promise(resolve => { output.end(() => resolve(!writeError)); });
  };
  // Read the body chunk by chunk instead of piping it through Readable.fromWeb:
  // that conversion can stop short of its end event, which left the pipeline
  // running with every byte already on disk until the idle retire killed the
  // host (upstream issue 7343). Reading directly keeps the transfer's end, its
  // progress, and a stall under our control.
  const reader = (response.body as import('node:stream/web').ReadableStream<Uint8Array>).getReader();
  let onStall: ((error: Error) => void) | undefined;
  const stalled = new Promise<never>((_, reject) => { onStall = reject; });
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const armStall = (): void => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      const error = new Error(`stalled after ${received} bytes with no data for ${stallTimeoutMs} ms`);
      headers.abort(error);
      onStall?.(error);
    }, stallTimeoutMs);
    stallTimer.unref();
  };
  try {
    armStall();
    for (;;) {
      const next = await Promise.race([reader.read(), stalled]);
      if (next.done) break;
      armStall();
      received += next.value.byteLength;
      hash.update(next.value);
      onProgress?.();
      await write(next.value);
      if (writeError) throw writeError;
    }
    if (!await flushed()) throw writeError ?? new Error(`Could not write the search model to ${partial}`);
    digest ??= hash.digest('hex');
    if (digest !== sha256) throw new Error(`SHA-256 verification failed for ${url}`);
    renameSync(partial, path);
  } catch (error) {
    clearTimeout(stallTimer);
    void reader.cancel(error).catch(() => { });
    // The stall may have hit after every byte arrived: keep a fully written and
    // verified file instead of deleting it just to download the same bytes again.
    const recovered = !outputEnded && await flushed();
    digest ??= hash.digest('hex');
    if (recovered && digest === sha256) {
      renameSync(partial, path);
    } else {
      throw new Error(`Could not download the search model from ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  } finally {
    clearTimeout(stallTimer);
    rmSync(partial, { force: true });
  }
}
