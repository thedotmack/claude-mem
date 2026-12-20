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
  dtype: 'fp32' | 'q8';
  /** mean: the average over real tokens; cls: the first token's vector. */
  pooling: 'mean' | 'cls';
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
} satisfies Record<string, EmbeddingModel>;

export type EmbeddingModelName = keyof typeof EMBEDDING_MODELS;

export const WORKER_DEFAULT_EMBEDDING_MODEL: EmbeddingModelName = 'granite-embedding-97m-multilingual-r2';

/** The weight precision of one worker load of a model. */
export type WorkerModelDtype = EmbeddingModel['dtype'];

/** The pinned files one dtype loads: every file that load touches, verified. */
export interface WorkerModelVariant {
  dtype: WorkerModelDtype;
  files: Record<string, string>;
}

/**
 * Pinned Hugging Face revisions, and the SHA-256 of every file the worker loads
 * from them. Another revision or tokenizer would give vectors that do not match
 * the stored ones.
 *
 * The first variant is what the worker loads by default. A model lists more
 * than one when one dtype is known to be defective for it and another is the
 * measured alternative (#7537); an extra variant costs nothing to install
 * unless a user opts into it through CLAUDE_MEM_EMBEDDING_DTYPE.
 */
export const WORKER_MODEL_FILES: Record<EmbeddingModelName, { revision: string; variants: WorkerModelVariant[] }> = {
  'all-MiniLM-L6-v2': {
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    variants: [{
      dtype: 'q8',
      files: {
        'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
        'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
        'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
        'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
      },
    }],
  },
  'paraphrase-multilingual-MiniLM-L12-v2': {
    revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900',
    variants: [{
      dtype: 'q8',
      files: {
        'config.json': '05b570bff786faa5c4604152aa16f19f77ed6dfc31e47dd0f3dd987078693ac7',
        'tokenizer.json': 'b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441',
        'tokenizer_config.json': '3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2',
        'onnx/model_quantized.onnx': '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
      },
    }],
  },
  'multilingual-e5-small': {
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    variants: [{
      dtype: 'q8',
      files: {
        'config.json': 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
        'tokenizer.json': '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
        'tokenizer_config.json': 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
        'onnx/model_quantized.onnx': 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
      },
    }],
  },
  // #7537: the quantized granite weights collapse document vectors to near
  // parallel on some CPUs (pairwise cosine >= 0.9977 across a 12-document
  // multilingual fixture where fp32 on the same machine spread 0.66-0.84),
  // silently ruining multilingual retrieval there. It does not reproduce
  // everywhere, so q8 stays the default and keeps its small download;
  // CLAUDE_MEM_EMBEDDING_DTYPE=fp32 opts into the measured full-precision
  // alternative, pinned here so the opt-in loads verified bytes.
  'granite-embedding-97m-multilingual-r2': {
    revision: '536a9f241cb3f02a9c5995a1e708c784bd274859',
    variants: [{
      dtype: 'q8',
      files: {
        'config.json': 'ae74d55a56f779774cb9a8e63d3c2da9ae1af83c00229ffdff43d0b38407a0ee',
        'tokenizer.json': '51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a',
        'tokenizer_config.json': '6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5',
        'onnx/model_quantized.onnx': '704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22',
      },
    }, {
      dtype: 'fp32',
      files: {
        'config.json': 'ae74d55a56f779774cb9a8e63d3c2da9ae1af83c00229ffdff43d0b38407a0ee',
        'tokenizer.json': '51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a',
        'tokenizer_config.json': '6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5',
        'onnx/model.onnx': '68e592b160673d30250824c1116bc6ab33f70efb22b97c9e1d7ce1e69c1c9d70',
      },
    }],
  },
};

/** The dtype a worker model loads unless CLAUDE_MEM_EMBEDDING_DTYPE says otherwise. */
export function defaultWorkerModelDtype(model: EmbeddingModelName): WorkerModelDtype {
  return WORKER_MODEL_FILES[model].variants[0].dtype;
}

/**
 * The dtype to load for a CLAUDE_MEM_EMBEDDING_DTYPE value: unset or empty is
 * the model's default, and a value the model has no pinned files for is an
 * error naming what it does ship.
 */
export function resolveWorkerModelDtype(model: EmbeddingModelName, raw: string | undefined): WorkerModelDtype {
  const variants = WORKER_MODEL_FILES[model].variants;
  const requested = raw?.trim().toLowerCase();
  if (!requested) return variants[0].dtype;
  const variant = variants.find(candidate => candidate.dtype === requested);
  if (!variant) {
    throw new Error(
      `CLAUDE_MEM_EMBEDDING_DTYPE="${raw}" is not available for ${model}; ` +
      `use one of ${variants.map(candidate => candidate.dtype).join(', ')}`,
    );
  }
  return variant.dtype;
}

/** The pinned files one dtype loads; a dtype the model does not ship is an error. */
export function workerModelVariant(model: EmbeddingModelName, dtype: WorkerModelDtype): WorkerModelVariant {
  const variant = WORKER_MODEL_FILES[model].variants.find(candidate => candidate.dtype === dtype);
  if (!variant) throw new Error(`The ${model} worker has no pinned ${dtype} files`);
  return variant;
}

/**
 * The search index a worker model and dtype write under. The bare model name
 * is the historical q8 index: every install so far embedded with q8 under that
 * name, so renaming it would force a pointless full re-embed on upgrade. Any
 * other dtype gets a suffix, and that suffix is what makes switching safe: the
 * stored rows stop matching the namespace and get deleted and re-embedded
 * instead of being searched as if the same model had written them (#7537).
 */
export function workerIndexNamespace(model: EmbeddingModelName, dtype: WorkerModelDtype): string {
  return dtype === 'q8' ? model : `${model}/${dtype}`;
}

export const DEFAULT_EMBEDDING_MODEL: EmbeddingModel = EMBEDDING_MODELS['all-MiniLM-L6-v2'];

/** The model a CLAUDE_MEM_EMBEDDING_MODEL value names; an unknown name is an error. */
export function resolveEmbeddingModel(name: string): EmbeddingModel {
  const model = (EMBEDDING_MODELS as Record<string, EmbeddingModel>)[name.trim()];
  if (!model) {
    throw new Error(
      `CLAUDE_MEM_EMBEDDING_MODEL="${name}" is not a known embedding model; ` +
      `use one of ${Object.keys(EMBEDDING_MODELS).join(', ')}`,
    );
  }
  return model;
}
/** A failed model load can be attempted again on demand after this interval. */
export const LOAD_RETRY_MS = 5 * 60_000;
