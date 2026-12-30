import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isKeyAllowedForEndpoint } from '../../shared/cmem-gateway.js';
import { truncateAndNormalize } from './models.js';
import { REMOTE_INDEX_PREFIX, textHash } from './search-documents.js';

const CHUNK_SIZE = 1024;
const MAX_CHUNKS = 4;
const BATCH_SIZE = 10;
export const REMOTE_DOCUMENT_BATCH = 4;

// Never let a project's .env or the writable viewer settings opt the whole
// database into remote processing. The key also stays out of child environments.
export function loadRemoteEmbedder(dataDir: string): RemoteEmbedder | undefined {
  const file = join(dataDir, 'remote-embeddings.json');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 16384 || (process.platform !== 'win32' &&
      (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
    throw new Error('Expected a private remote embeddings file');
  }
  return remoteEmbedder(JSON.parse(readFileSync(file, 'utf8')));
}

export function remoteEmbedder(config: Record<string, unknown>): RemoteEmbedder | undefined {
  if (config.enabled === false) return undefined;
  const base = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : '';
  const model = typeof config.model === 'string' ? config.model.trim() : '';
  const dims = config.dimensions;
  const requested = config.truncateDimensions === undefined ? config.outputDimensions : config.truncateDimensions;
  const outputDims = requested === undefined ? dims : requested;
  const key = typeof config.apiKey === 'string' ? config.apiKey.trim() : undefined;
  const invalid = new Error('Invalid remote embedding configuration; check base URL, model and dimensions');
  if (config.enabled !== true || config.provider !== 'openai-compatible' ||
      (config.apiKey !== undefined && (!key || /\s/.test(key))) ||
      !model || model.length > 256 || typeof dims !== 'number' || !Number.isInteger(dims) || dims < 1 || dims > 4096 ||
      typeof outputDims !== 'number' || !Number.isInteger(outputDims) || outputDims < 1 || outputDims > dims ||
      !/^https?:\/\//i.test(base) || /[?#@\\\s]/.test(base) || !URL.canParse(base)) throw invalid;
  const url = new URL(base);
  if (url.protocol !== 'https:' && !/^http:\/\/(127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(base)) throw invalid;
  url.pathname = url.pathname.replace(/\/+$/, '') + '/embeddings';
  if (key && !isKeyAllowedForEndpoint(url.href, key)) throw invalid;
  return new RemoteEmbedder(url.href, model, dims, outputDims, key);
}

function chunks(text: string, limit: number): string[] {
  const parts: string[] = [];
  let part = '', size = 0;
  for (const char of text) {
    part += char;
    if (++size === CHUNK_SIZE) {
      if (part.trim()) parts.push(part);
      if (--limit === 0) return parts.length ? parts : [' '];
      part = '';
      size = 0;
    }
  }
  if (part.trim()) parts.push(part);
  return parts.length ? parts : [' '];
}

async function readVectors(response: Response, count: number, dims: number, outputDims: number): Promise<Float32Array[]> {
  if (!response.ok || !response.body) throw new Error('Remote embedding request failed');
  const invalid = new Error('Invalid embedding response');
  const decoder = new TextDecoder();
  let bytes = 0, json = '';
  for await (const block of response.body) {
    bytes += block.byteLength;
    if (bytes > 4 * 1024 * 1024) throw invalid;
    json += decoder.decode(block, { stream: true });
  }
  const { data } = JSON.parse(json + decoder.decode());
  if (!Array.isArray(data) || data.length !== count) throw invalid;
  const vectors: Float32Array[] = [];
  for (const { index, embedding } of data) {
    if (!Number.isInteger(index) || index < 0 || index >= count || vectors[index] ||
        !Array.isArray(embedding) || embedding.length !== dims || !embedding.every(Number.isFinite)) throw invalid;
    vectors[index] = truncateAndNormalize(embedding, outputDims);
  }
  return vectors;
}

class RemoteEmbedder {
  readonly namespace: string;
  private readonly lifetime = new AbortController();
  readonly #key?: string;

  constructor(private endpoint: string, private model: string, private dims: number, private outputDims: number, key?: string) {
    this.#key = key;
    const space = [endpoint, model, dims, CHUNK_SIZE, MAX_CHUNKS];
    if (outputDims < dims) space.push(outputDims);
    this.namespace = REMOTE_INDEX_PREFIX + textHash(JSON.stringify(space));
  }

  dispose(): void {
    this.lifetime.abort();
  }

  async embed(texts: string[], query: boolean, timeoutMs = query ? 2500 : 30000): Promise<Float32Array[][]> {
    const groups = texts.map(text => chunks(text, query ? 1 : MAX_CHUNKS));
    const input = groups.flat();
    const vectors: Float32Array[] = [];
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.lifetime.signal.throwIfAborted();
    this.lifetime.signal.addEventListener('abort', abort);
    const timer = setTimeout(abort, timeoutMs);
    try {
      for (let i = 0; i < input.length; i += BATCH_SIZE) {
        const batch = input.slice(i, i + BATCH_SIZE);
        const response = await fetch(this.endpoint, {
          method: 'POST', redirect: 'manual', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...(this.#key && { Authorization: `Bearer ${this.#key}` }) },
          body: JSON.stringify({ model: this.model, input: batch, encoding_format: 'float' }),
        });
        vectors.push(...await readVectors(response, batch.length, this.dims, this.outputDims));
      }
      controller.signal.throwIfAborted();
      return groups.map(group => vectors.splice(0, group.length));
    } finally {
      abort();
      clearTimeout(timer);
      this.lifetime.signal.removeEventListener('abort', abort);
    }
  }
}

export type { RemoteEmbedder };
