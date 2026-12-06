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
export const WORKER_MODEL_FORMAT = {
  dtype: 'q8',
  weights: 'onnx/model_quantized.onnx',
} as const;

/** Hugging Face revisions and LFS SHA-256 digests for onnx/model_quantized.onnx. */
export const WORKER_MODEL_WEIGHTS: Record<EmbeddingModelName, { revision: string; sha256: string }> = {
  'all-MiniLM-L6-v2': {
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    sha256: 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
  },
  'paraphrase-multilingual-MiniLM-L12-v2': {
    revision: '2c4055b12046f11709e9df2c122e59ffbdc2f900',
    sha256: '66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc',
  },
  'multilingual-e5-small': {
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  },
  'granite-embedding-97m-multilingual-r2': {
    revision: '536a9f241cb3f02a9c5995a1e708c784bd274859',
    sha256: '704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22',
  },
};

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
