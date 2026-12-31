/**
 * Embedding models, and what each one fixes about the stores that hold its
 * vectors.
 *
 * The server defaults to all-MiniLM-L6-v2, the historical Chroma model.
 * It is English-only: its 30k-entry vocabulary
 * reduces Chinese, Japanese and Korean text to single characters or [UNK],
 * which is where the CJK recall gap measured in #3422 comes from (plan-25,
 * #3982). This table exists so other models, multilingual ones especially,
 * can be evaluated against it by adding an entry rather than editing the
 * embedder and the schema separately. A model's vector length is not a free
 * choice: the server's Postgres column is declared vector(dims), so the
 * schema reads it from here (see applyVectorSchema).
 *
 * CLAUDE_MEM_EMBEDDING_MODEL selects the server entry. The local worker uses
 * the separate model and weights below.
 */
export interface EmbeddingModel {
  /** Hugging Face repository transformers.js loads. */
  repo: string;
  /** Weight precision for this use of the model. */
  dtype: 'fp32' | 'q8' | 'q4';
  /** The worker's precision, where it is not WORKER_MODEL_DTYPE. */
  workerDtype?: EmbeddingModel['dtype'];
  /** Not offered to the server, whose Docker image only prefetches fp32 text models. */
  workerOnly?: boolean;
  /** A multimodal model loaded without its image and audio encoders. */
  textOnlyMultimodal?: boolean;
  /** Shorter widths the model was trained to be cut to (Matryoshka). Any other cut loses quality. */
  matryoshkaDims?: readonly number[];
  /** The width to cut vectors to; unset keeps `dims`. */
  truncateDimensions?: number;
  /** mean: the average over real tokens; cls: the first token's vector. */
  pooling: 'mean' | 'cls' | 'sentence_embedding';
  /** Vector length; sizes the server's vector(n) column. */
  dims: number;
  /**
   * Tokens per input, [CLS] and [SEP] included: the length the model was
   * trained at (sentence-transformers' max_seq_length), not the tokenizer's
   * model_max_length, which is 512 for all of these.
   */
  maxTokens: number;
  /** Prepended to search queries and to stored text; e5 was trained with both. */
  queryPrefix: string;
  passagePrefix: string;
}

export const EMBEDDING_MODELS = {
  'all-MiniLM-L6-v2': {
    repo: 'Xenova/all-MiniLM-L6-v2',
    dtype: 'fp32',
    pooling: 'mean',
    dims: 384,
    maxTokens: 256,
    queryPrefix: '',
    passagePrefix: '',
  },
  // The multilingual model measured in #3422.
  'paraphrase-multilingual-MiniLM-L12-v2': {
    repo: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
    dtype: 'fp32',
    pooling: 'mean',
    dims: 384,
    maxTokens: 128,
    queryPrefix: '',
    passagePrefix: '',
  },
  'multilingual-e5-small': {
    repo: 'Xenova/multilingual-e5-small',
    dtype: 'fp32',
    pooling: 'mean',
    dims: 384,
    maxTokens: 512,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
  // IBM's granite-embedding-97m-multilingual-r2 (ModernBERT, Apache-2.0). Its
  // sentence-transformers config pools the [CLS] token and sets no prompts.
  // It was trained to 8192 tokens; cut at 512 here, because at 8192 one text
  // takes about 10 s and 8 GB on a CPU (attention grows with length squared),
  // and 512 keeps a forward pass the size of e5-small's.
  'granite-embedding-97m-multilingual-r2': {
    repo: 'onnx-community/granite-embedding-97m-multilingual-r2-ONNX',
    dtype: 'fp32',
    pooling: 'cls',
    dims: 384,
    maxTokens: 512,
    queryPrefix: '',
    passagePrefix: '',
  },
  'embeddinggemma-2': {
    repo: 'onnx-community/embeddinggemma-2-ONNX',
    dtype: 'q4',
    workerDtype: 'q4',
    workerOnly: true,
    pooling: 'sentence_embedding',
    dims: 768,
    matryoshkaDims: [128, 256, 512],
    maxTokens: 512,
    queryPrefix: 'task: search result | query: ',
    passagePrefix: 'title: none | text: ',
    textOnlyMultimodal: true,
  },
} satisfies Record<string, EmbeddingModel>;

export type EmbeddingModelName = keyof typeof EMBEDDING_MODELS;

export const WORKER_DEFAULT_EMBEDDING_MODEL: EmbeddingModelName = 'granite-embedding-97m-multilingual-r2';
export const WORKER_MODEL_DTYPE = 'q8';

export function validateDimensions(dims: number, nativeDims: number): void {
  if (!Number.isInteger(dims) || dims < 1 || dims > nativeDims) {
    throw new Error(`Embedding dimensions must be an integer between 1 and ${nativeDims}`);
  }
}

export function truncateAndNormalize(vector: Float32Array | number[], targetDims = vector.length): Float32Array {
  validateDimensions(targetDims, vector.length);
  const prefix = vector.slice(0, targetDims);
  // Keep remote JSON values in double precision until after normalization.
  let norm = 0;
  if (Array.isArray(prefix)) {
    norm = Math.hypot(...prefix);
  } else {
    for (let i = 0; i < prefix.length; i++) norm += prefix[i] * prefix[i];
    norm = Math.sqrt(norm);
  }
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error('Invalid embedding norm: expected a positive finite value');
  }
  if (Array.isArray(prefix)) return Float32Array.from(prefix, value => value / norm);
  for (let i = 0; i < prefix.length; i++) prefix[i] /= norm;
  return prefix;
}

export function resolveWorkerEmbeddingConfig(settings?: {
  CLAUDE_MEM_WORKER_EMBEDDING_MODEL?: string;
  CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS?: string;
}): { model: EmbeddingModelName; truncateDims?: number } {
  const name = settings?.CLAUDE_MEM_WORKER_EMBEDDING_MODEL?.trim() || WORKER_DEFAULT_EMBEDDING_MODEL;
  if (!Object.hasOwn(EMBEDDING_MODELS, name)) {
    throw new Error(`Unknown CLAUDE_MEM_WORKER_EMBEDDING_MODEL="${name}". Use one of ${Object.keys(EMBEDDING_MODELS).join(', ')}`);
  }
  const model = name as EmbeddingModelName;
  const { dims: nativeDims, matryoshkaDims = [] }: EmbeddingModel = EMBEDDING_MODELS[model];
  const raw = String(settings?.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS ?? '').trim();
  if (!raw) return { model };
  const allowed = [...matryoshkaDims, nativeDims];
  const dims = allowed.find(width => String(width) === raw);
  if (dims === undefined) {
    throw new Error(`CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS="${raw}" must be ${allowed.join(', ')} for ${model}`);
  }
  return { model, truncateDims: dims === nativeDims ? undefined : dims };
}

/**
 * On an x86 CPU without VNNI, ONNX Runtime's default 8-bit multiply overflows:
 * every text gets nearly the same vector (cosine 0.998 and up, against 0.6 to
 * 0.8), so search by meaning often misses the right one (#7537). This option
 * picks a multiply that cannot overflow. With VNNI the vectors are the same
 * either way and embedding takes about half as long again; Node and Bun cannot
 * tell the two apart on Windows or macOS, so every x86 CPU gets it.
 */
export const X64_QUANTIZED_SESSION_OPTIONS = { extra: { session: { x64quantprecision: '1' } } };

/**
 * The name the worker's local vectors are stored under. x86 has its own, so the
 * vectors an overflow spoiled are embedded again and then deleted.
 */
export function localIndexName(model: EmbeddingModelName, arch: string = process.arch, truncateDims?: number): string {
  const name = truncateDims && truncateDims < EMBEDDING_MODELS[model].dims ? `${model}@${truncateDims}` : model;
  return arch === 'x64' ? `${name}:x64-precise` : name;
}

/**
 * Pinned Hugging Face revisions, and the SHA-256 of every file the worker loads
 * from them. Another revision or tokenizer would give vectors that do not match
 * the stored ones.
 */
export const WORKER_MODEL_FILES: Record<EmbeddingModelName, { revision: string; files: Record<string, string> }> = {
  'all-MiniLM-L6-v2': {
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    files: {
      'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
      'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
      'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
      'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
    },
  },
  'paraphrase-multilingual-MiniLM-L12-v2': {
    revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900',
    files: {
      'config.json': '05b570bff786faa5c4604152aa16f19f77ed6dfc31e47dd0f3dd987078693ac7',
      'tokenizer.json': 'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441',
      'tokenizer_config.json': '3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2',
      'onnx/model_quantized.onnx': '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
    },
  },
  'multilingual-e5-small': {
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    files: {
      'config.json': 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
      'tokenizer.json': '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
      'tokenizer_config.json': 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      'onnx/model_quantized.onnx': 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
    },
  },
  'granite-embedding-97m-multilingual-r2': {
    revision: '536a9f241cb3f02a9c5995a1e708c784bd274859',
    files: {
      'config.json': 'ae74d55a56f779774cb9a8e63d3c2da9ae1af83c00229ffdff43d0b38407a0ee',
      'tokenizer.json': '51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a',
      'tokenizer_config.json': '6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5',
      'onnx/model_quantized.onnx': '704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22',
    },
  },
  'embeddinggemma-2': {
    revision: 'daa72c51243991dfcaf9f9137d2c573d8f7790c0',
    files: {
      'config.json': '8d011bfe08b5e345bbe0b81e5c6fd02c381920b345b986047bc2a33ce7b90d1d',
      'tokenizer.json': '4d777ef5bdc1aa36227abdfb77c3e49e7b9c892d16e1b6bda41c393504828be4',
      'tokenizer_config.json': '17bd5d6e9364ca49a534e1502076593317c298d4a663623091ed45388f004874',
      'onnx/model_q4.onnx': 'f9eeba97acddf139b8ee2ddf04bc30dceafa88de93fadf74d7644e0d61a477a9',
      'onnx/model_q4.onnx_data': 'c3975f2d1ab7a1878ae31a7d7a9b7804a827aff3800b60dfceafce21cac3df49',
    },
  },
};

export const DEFAULT_EMBEDDING_MODEL: EmbeddingModel = EMBEDDING_MODELS['all-MiniLM-L6-v2'];

/** The model a CLAUDE_MEM_EMBEDDING_MODEL value names; an unknown name is an error. */
export function resolveEmbeddingModel(name: string): EmbeddingModel {
  const model = (EMBEDDING_MODELS as Record<string, EmbeddingModel>)[name.trim()];
  if (!model || model.workerOnly) {
    const names = Object.entries<EmbeddingModel>(EMBEDDING_MODELS).filter(([, entry]) => !entry.workerOnly).map(([key]) => key);
    throw new Error(
      `CLAUDE_MEM_EMBEDDING_MODEL="${name}" is not a known embedding model; ` +
      `use one of ${names.join(', ')}`,
    );
  }
  return model;
}
/** A failed model load can be attempted again on demand after this interval. */
export const LOAD_RETRY_MS = 5 * 60_000;
