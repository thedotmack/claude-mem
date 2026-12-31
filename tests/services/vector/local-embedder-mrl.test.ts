import { expect, it } from 'bun:test';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { DEFAULT_EMBEDDING_MODEL, EMBEDDING_MODELS } from '../../../src/services/vector/models.js';

function tokenize(texts: string[]) {
  const tokens = { dims: [texts.length, 2], data: new BigInt64Array(texts.length * 2).fill(1n) };
  return { input_ids: tokens, attention_mask: tokens };
}

for (const pooling of ['mean', 'cls'] as const) {
  it(`uses native token and row strides for ${pooling} pooling before truncation`, async () => {
    const model = { ...DEFAULT_EMBEDDING_MODEL, dims: 3, pooling };
    const native = new LocalEmbedder(model);
    const full = new LocalEmbedder({ ...model, truncateDimensions: 3 });
    const reduced = new LocalEmbedder({ ...model, truncateDimensions: 2 });
    expect(full.modelId).toBe(native.modelId);
    expect(full.encodingIdentity).toBe(native.encodingIdentity);
    expect(reduced.modelId).toBe(native.modelId + '/mrl2');
    expect(reduced.encodingIdentity).not.toBe(native.encodingIdentity);
    expect(reduced.dims).toBe(2);
    const hidden = { dims: [2, 2, 3], data: Float32Array.of(6, 0, 12, 0, 8, 12, 0, 1, 12, 0, 1, 12) };
    Object.assign(reduced, { extractor: { tokenizer: tokenize, model: async () => ({ last_hidden_state: hidden }) } });
    expect(await reduced.embed(['a', 'b'])).toEqual([
      pooling === 'mean' ? Float32Array.of(0.6, 0.8) : Float32Array.of(1, 0),
      Float32Array.of(0, 1),
    ]);
    hidden.dims = [2, 2, 2];
    await expect(reduced.embed(['a', 'b'])).rejects.toThrow('tensor shape');
  });
}

it('loads only the text encoder and normalizes each Gemma sentence prefix for queries and documents', async () => {
  const gemma = EMBEDDING_MODELS['embeddinggemma-2'];
  const seen: string[] = [];
  const tokenizer = Object.assign((texts: string[]) => {
    seen.push(...texts);
    return tokenize(texts);
  }, { encode: () => [1] });
  const data = new Float32Array(2 * gemma.dims);
  data.set([3, 4, 12]);
  data.set([4, 3, 12], gemma.dims);
  const config = { vision_config: {}, audio_config: {}, text_config: {} };
  const loadTransformers = async () => ({
    AutoConfig: { from_pretrained: async (repo: string, options: unknown) => {
      expect(repo).toBe(gemma.repo);
      expect(options).toEqual({ revision: 'pinned' });
      return config;
    } },
    AutoTokenizer: { from_pretrained: async () => tokenizer },
    AutoModel: { from_pretrained: async (_repo: string, options: unknown) => {
      expect(options).toEqual({
        dtype: 'q4', revision: 'pinned', config: { vision_config: null, audio_config: null, text_config: {} },
      });
      return async ({ input_ids }: ReturnType<typeof tokenize>) => {
        const rows = input_ids.dims[0];
        return { sentence_embedding: { dims: [rows, 768], data: data.subarray(0, rows * 768) } };
      };
    } },
  }) as unknown as typeof import('@huggingface/transformers');
  const embedder = new LocalEmbedder({ ...gemma, truncateDimensions: 2 }, 0, { loadTransformers, revision: 'pinned' });
  const first = Float32Array.of(0.6, 0.8);
  expect(await embedder.embed(['a', 'b'], 'query')).toEqual([first, Float32Array.of(0.8, 0.6)]);
  expect(await embedder.embed(['c'], 'passage')).toEqual([first]);
  expect(await embedder.embedDocument('d')).toEqual([first]);
  expect(seen).toEqual(['task: search result | query: a', 'task: search result | query: b', 'title: none | text: c', 'title: none | text: d']);
});

it('rejects missing, truncated or incomplete sentence tensors', async () => {
  const embedder = new LocalEmbedder({ ...EMBEDDING_MODELS['embeddinggemma-2'], truncateDimensions: 2 });
  for (const sentence_embedding of [undefined, { dims: [1, 2], data: Float32Array.of(1, 1) },
    { dims: [1, 768], data: Float32Array.of(1, 1) }]) {
    Object.assign(embedder, { extractor: { tokenizer: tokenize, model: async () => ({ sentence_embedding }) } });
    await expect(embedder.embed(['a'])).rejects.toThrow('sentence_embedding');
  }
});

it('writes media placeholders as plain words, so Gemma does not expect an image', async () => {
  const seen: string[] = [];
  const tokenizer = Object.assign((texts: string[]) => {
    seen.push(...texts);
    return tokenize(texts);
  }, { encode: (text: string) => { seen.push(text); return [1]; } });
  const model = async ({ input_ids }: ReturnType<typeof tokenize>) => {
    const rows = input_ids.dims[0];
    return { sentence_embedding: { dims: [rows, 768], data: new Float32Array(rows * 768).fill(1) } };
  };
  const text = 'put <|image|>, <|audio|> or <|video|> first';
  const gemma = new LocalEmbedder(EMBEDDING_MODELS['embeddinggemma-2']);
  Object.assign(gemma, { extractor: { tokenizer, model } });
  await gemma.embed([text], 'query');
  await gemma.embedDocument(text);
  expect(seen).toContain('task: search result | query: put [image], [audio] or [video] first');
  expect(seen).toContain('title: none | text: put [image], [audio] or [video] first');
  expect(seen.join()).not.toContain('<|');

  // Text models have no such tokens, so their input stays as it was.
  seen.length = 0;
  const minilm = new LocalEmbedder({ ...DEFAULT_EMBEDDING_MODEL, dims: 1 });
  const hidden = { dims: [1, 2, 1], data: Float32Array.of(1, 1) };
  Object.assign(minilm, { extractor: { tokenizer, model: async () => ({ last_hidden_state: hidden }) } });
  await minilm.embed([text]);
  expect(seen).toEqual([text]);
});

it('ends a truncated Gemma text with <eos>, and leaves models without a separator alone', async () => {
  const gemma = { ...EMBEDDING_MODELS['embeddinggemma-2'], maxTokens: 2 };
  for (const [definition, last] of [[gemma, 1n], [{ ...DEFAULT_EMBEDDING_MODEL, dims: 768, maxTokens: 2 }, 7n]] as const) {
    const ids = BigInt64Array.of(2n, 7n);
    const tokenizer = Object.assign(() => ({
      input_ids: { dims: [1, 2], data: ids }, attention_mask: { dims: [1, 2], data: BigInt64Array.of(1n, 1n) },
    }), { eos_token_id: 1 });
    const model = async () => ({
      sentence_embedding: { dims: [1, 768], data: new Float32Array(768).fill(1) },
      last_hidden_state: { dims: [1, 2, 768], data: new Float32Array(2 * 768).fill(1) },
    });
    const embedder = new LocalEmbedder(definition);
    Object.assign(embedder, { extractor: { tokenizer, model } });
    await embedder.embed(['long'], 'query');
    expect(ids[1]).toBe(last);
  }
});
