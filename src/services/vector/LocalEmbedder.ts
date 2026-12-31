import { cpus } from 'node:os';
import type { Embedder } from './types.js';
import {
  DEFAULT_EMBEDDING_MODEL, LOAD_RETRY_MS, truncateAndNormalize, validateDimensions,
  X64_QUANTIZED_SESSION_OPTIONS, type EmbeddingModel,
} from './models.js';
export { LOAD_RETRY_MS } from './models.js';

export function defaultEmbeddingThreads(coreCount: number = cpus().length): number {
  return Math.max(1, Math.floor(coreCount / 2));
}

/**
 * Documents per forward pass.
 *
 * A batch is padded to its longest member and run as one graph execution, so
 * activation memory grows with the batch. The caller's array length is
 * whatever a row set happened to render to, which is not a size to hand a
 * model unchecked. onnxruntime-node runs a pass on the event loop's thread, so
 * a pass also blocks every request in the process for its length: on 256
 * observation texts, 32 per pass blocked for up to 750 ms, 4 per pass for
 * about 110 ms, and 4 per pass was no slower overall, padding less.
 */
const EMBED_CHUNK_SIZE = 4;

/**
 * Characters of a text handed to the tokenizer.
 *
 * The tokenizer walks every character before the model truncates to its token
 * limit, so a megabyte of text costs a quarter of a second on the event loop
 * for the same vector as its first few kilobytes. 32 KB holds far more than
 * the token limit of ordinary text; the longest observation in a 39k-row
 * store is 8 KB.
 */
const MAX_TEXT_CHARS = 32 * 1024;

/**
 * EmbeddingGemma 2 reads these as slots for media and throws when no media comes
 * with them, so a memory that only mentions one could never be embedded.
 */
const MEDIA_PLACEHOLDERS = /<\|(image|audio|video)\|>/g;

type TransformersModule = typeof import('@huggingface/transformers');
type Transformers = Pick<TransformersModule, 'AutoModel' | 'AutoTokenizer'> & Partial<Pick<TransformersModule, 'AutoConfig'>>;

/**
 * all-MiniLM-L6-v2, or another model from models.ts, via transformers.js,
 * in-process. all-MiniLM-L6-v2 is the model and dimensionality of Chroma's
 * default embedding function. The server still uses it by default.
 *
 * onnxruntime-node is pinned below 1.24 for Intel Macs; see the plugin
 * `overrides` in scripts/build-hooks.js.
 */
export class LocalEmbedder implements Embedder {
  readonly modelId: string;
  readonly encodingIdentity: string;
  readonly dims: number;
  private readonly nativeDims: number;

  private extractor: { tokenizer: any; model: any } | null = null;
  private loading: Promise<{ tokenizer: any; model: any }> | null = null;
  // A failed load, and when. Each attempt can take minutes where a firewall
  // drops the download, so calls fail at once until LOAD_RETRY_MS has passed.
  private failed: { error: unknown; at: number } | null = null;

  /**
   * `threads` caps onnxruntime's intra-op threads: unset defaults to half the
   * CPU cores, `0` leaves it uncapped. Fixed when the model loads.
   */
  readonly threads: number;

  constructor(
    private readonly model: EmbeddingModel = DEFAULT_EMBEDDING_MODEL,
    threads?: number,
    private readonly options: { loadTransformers?: () => Promise<Transformers>; revision?: string } = {},
  ) {
    this.threads = threads === undefined ? defaultEmbeddingThreads() : threads;
    // The token limit is part of the identity: the same model truncated
    // elsewhere produces different vectors for long texts.
    this.modelId = `${model.repo}/${model.dtype}/${model.pooling}/l2/${model.maxTokens}`;
    this.nativeDims = model.dims;
    this.dims = model.truncateDimensions ?? this.nativeDims;
    validateDimensions(this.dims, this.nativeDims);
    if (this.dims < this.nativeDims) this.modelId += `/mrl${this.dims}`;
    this.encodingIdentity = JSON.stringify([this.modelId, this.dims, model.queryPrefix, model.passagePrefix, options.revision]);
  }

  /**
   * Model init costs ~3s, so it is deferred until something is actually
   * embedded — a worker that only reads never pays it. Concurrent callers
   * share one in-flight load rather than racing to initialise twice.
   */
  async ready(): Promise<{ tokenizer: any; model: any }> {
    if (this.extractor) return this.extractor;
    if (this.failed && Date.now() - this.failed.at < LOAD_RETRY_MS) throw this.failed.error;
    if (!this.loading) {
      this.loading = (async () => {
        const { AutoModel, AutoTokenizer, AutoConfig } = await (this.options.loadTransformers?.() ?? import('@huggingface/transformers'));
        const revision = this.options.revision ? { revision: this.options.revision } : {};
        const sessionOptions = {
          ...(this.threads ? { intraOpNumThreads: this.threads } : {}),
          ...(this.model.dtype === 'q8' && process.arch === 'x64' ? X64_QUANTIZED_SESSION_OPTIONS : {}),
        };
        let config;
        if (this.model.textOnlyMultimodal) {
          const loader = AutoConfig ?? (await import('@huggingface/transformers')).AutoConfig;
          config = await loader.from_pretrained(this.model.repo, revision);
          Object.assign(config, { vision_config: null, audio_config: null });
        }
        this.extractor = {
          tokenizer: await AutoTokenizer.from_pretrained(this.model.repo, revision),
          model: await AutoModel.from_pretrained(this.model.repo, {
            dtype: this.model.dtype,
            ...revision,
            ...(config ? { config } : {}),
            ...(Object.keys(sessionOptions).length > 0 ? { session_options: sessionOptions } : {}),
          }),
        };
        return this.extractor;
      })().catch((error: unknown) => {
        // A failed load (a download error, say) is retried by a call after
        // LOAD_RETRY_MS rather than failing every call until the process restarts.
        this.loading = null;
        this.failed = { error, at: Date.now() };
        throw error;
      });
    }
    return this.loading;
  }

  /** Whether the model has loaded, so an embed runs without waiting for a download. */
  isReady(): boolean {
    return this.extractor !== null;
  }

  /**
   * Start loading the model if it is not loaded or loading. Resolves true once
   * it is ready and false if the load fails; never rejects.
   */
  warm(): Promise<boolean> {
    return this.ready().then(() => true, () => false);
  }

  private plainText(text: string): string {
    return this.model.textOnlyMultimodal ? text.replace(MEDIA_PLACEHOLDERS, '[$1]') : text;
  }

  async embed(texts: string[], role: 'query' | 'passage' = 'passage'): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const prefix = role === 'query' ? this.model.queryPrefix : this.model.passagePrefix;
    texts = texts.map(text => prefix + this.plainText(text));
    const vectors: Float32Array[] = [];
    for (let start = 0; start < texts.length; start += EMBED_CHUNK_SIZE) {
      const chunk = texts.slice(start, start + EMBED_CHUNK_SIZE).map(text => text.slice(0, MAX_TEXT_CHARS));
      for (const vector of await this.encode(chunk)) vectors.push(vector);
    }
    return vectors;
  }

  async embedDocument(text: string, onProgress?: () => void): Promise<Float32Array[]> {
    if (!text.trim()) return [];
    text = this.plainText(text);
    const { tokenizer } = await this.ready();
    const prefix = this.model.passagePrefix;
    const chunkSize = this.model.maxTokens - tokenizer.encode(prefix).length;
    if (chunkSize < 1) throw new Error('Search document prefix exceeds the embedding model token limit');

    const vectors: Float32Array[] = [];
    let batch: string[] = [];
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + MAX_TEXT_CHARS, text.length);
      if (end < text.length) {
        // Avoid splitting a word near the boundary, or a UTF-16 surrogate pair
        // in an unbroken run of text.
        const boundary = text.slice(end - 1024, end).search(/\s\S*$/u);
        if (boundary !== -1) end = end - 1024 + boundary + 1;
        else if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
      }
      const section = text.slice(offset, end);
      offset = end;
      if (!section.trim()) continue;
      const tokens: number[] = tokenizer.encode(section, { add_special_tokens: false });
      for (let start = 0; start < Math.max(1, tokens.length); start += chunkSize) {
        batch.push(prefix + (tokens.length <= chunkSize ? section : tokenizer.decode(tokens.slice(start, start + chunkSize))));
        if (batch.length === EMBED_CHUNK_SIZE) {
          vectors.push(...await this.encode(batch));
          onProgress?.();
          batch = [];
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
    }
    if (batch.length) vectors.push(...await this.encode(batch));
    return vectors;
  }

  /**
   * The tokenizer and model are called directly, not through the
   * feature-extraction pipeline, which truncates at the tokenizer's
   * model_max_length (512) rather than the length the model was trained at:
   * for all-MiniLM-L6-v2 that is 256, which Chroma uses, and a text of 936 to
   * 1,716 tokens embedded at 512 came out at cosine 0.79 to 0.83 from Chroma's
   * vector. Truncation also drops the closing [SEP] (or </s>), which
   * transformers.js 4.3.1 adds before cutting (huggingface/tokenizers.js#41);
   * it is restored here. With both, vectors match Chroma's to cosine 0.9999995.
   * EmbeddingGemma 2 has no separator token and ends its texts with <eos>.
   */
  protected async encode(texts: string[]): Promise<Float32Array[]> {
    const { tokenizer, model } = await this.ready();
    const maxTokens = this.model.maxTokens;
    const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: maxTokens });
    const [rows, width] = inputs.input_ids.dims as number[];
    const ids = inputs.input_ids.data as BigInt64Array;
    const mask = inputs.attention_mask.data as BigInt64Array;
    const endTokenId = this.model.pooling === 'sentence_embedding' ? tokenizer.eos_token_id : tokenizer.sep_token_id;
    if (width === maxTokens && endTokenId != null) {
      const sep = BigInt(endTokenId);
      for (let r = 0; r < rows; r++) {
        const last = r * width + maxTokens - 1;
        if (mask[last] === 1n && ids[last] !== sep) ids[last] = sep;
      }
    }
    const outputs = await model(inputs);
    const dims = this.nativeDims;
    if (this.model.pooling === 'sentence_embedding') {
      const sentence = outputs.sentence_embedding;
      const shape = sentence?.dims;
      const data = sentence?.data as Float32Array;
      if (rows !== texts.length || shape?.length !== 2 || shape[0] !== rows || shape[1] !== dims
        || data?.length !== rows * dims) {
        throw new Error(`Unexpected sentence_embedding tensor shape [${shape}]; expected [${texts.length},${dims}]`);
      }
      return texts.map((_, r) => truncateAndNormalize(data.subarray(r * dims, (r + 1) * dims), this.dims));
    }

    const hidden = outputs.last_hidden_state;
    const h = hidden?.data as Float32Array;
    const shape = hidden?.dims as number[];
    // Token and row offsets always use the native width, even for a truncated index.
    if (rows !== texts.length || shape?.length !== 3 || shape[0] !== rows
      || shape[1] !== width || shape[2] !== dims || h?.length !== rows * width * dims) {
      throw new Error(`Unexpected embedding tensor shape [${shape}] for ${texts.length} texts; expected [${texts.length},${width},${dims}]`);
    }
    // Mean over the real tokens (or the first token's vector), then unit
    // length, so cosine reduces to a dot product at query time.
    return texts.map((_, r) => {
      const v = new Float32Array(dims);
      if (this.model.pooling === 'cls') {
        v.set(h.subarray(r * width * dims, r * width * dims + dims));
      } else {
        let n = 0;
        for (let t = 0; t < width; t++) {
          if (mask[r * width + t] !== 1n) continue;
          n++;
          const base = (r * width + t) * dims;
          for (let d = 0; d < dims; d++) v[d] += h[base + d];
        }
        for (let d = 0; d < dims; d++) v[d] /= n;
      }
      return truncateAndNormalize(v, this.dims);
    });
  }
}
