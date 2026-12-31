import { describe, expect, it } from 'bun:test';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_MODELS,
  localIndexName,
  resolveEmbeddingModel,
  resolveWorkerEmbeddingConfig,
  truncateAndNormalize,
} from '../../../src/services/vector/models.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';

describe('embedding models', () => {
  it('resolves the default setting to the default model', () => {
    expect(resolveEmbeddingModel(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_EMBEDDING_MODEL))
      .toBe(DEFAULT_EMBEDDING_MODEL);
  });

  it('rejects an unknown model by name, listing the known ones', () => {
    expect(() => resolveEmbeddingModel('multilingual')).toThrow(
      'CLAUDE_MEM_EMBEDDING_MODEL="multilingual" is not a known embedding model; use one of ' +
      'all-MiniLM-L6-v2, paraphrase-multilingual-MiniLM-L12-v2, multilingual-e5-small, ' +
      'granite-embedding-97m-multilingual-r2',
    );
  });

  it('keeps worker-only models out of the server setting', () => {
    expect(() => resolveEmbeddingModel('embeddinggemma-2')).toThrow('not a known embedding model');
    expect(resolveWorkerEmbeddingConfig({ CLAUDE_MEM_WORKER_EMBEDDING_MODEL: 'embeddinggemma-2' }).model).toBe('embeddinggemma-2');
  });

  it('gives each model its own identity, token limit included', () => {
    const ids = Object.values(EMBEDDING_MODELS).map(model => new LocalEmbedder(model).modelId);
    expect(ids).toEqual([
      'Xenova/all-MiniLM-L6-v2/fp32/mean/l2/256',
      'Xenova/paraphrase-multilingual-MiniLM-L12-v2/fp32/mean/l2/128',
      'Xenova/multilingual-e5-small/fp32/mean/l2/512',
      'onnx-community/granite-embedding-97m-multilingual-r2-ONNX/fp32/cls/l2/512',
      'onnx-community/embeddinggemma-2-ONNX/q4/sentence_embedding/l2/512',
    ]);
  });

  it('prefixes e5 queries and stored text differently, and nothing else', async () => {
    class Recording extends LocalEmbedder {
      seen: string[] = [];
      protected override async encode(texts: string[]): Promise<Float32Array[]> {
        this.seen.push(...texts);
        return texts.map(() => new Float32Array(this.dims));
      }
    }
    const e5 = new Recording(EMBEDDING_MODELS['multilingual-e5-small']);
    await e5.embed(['what changed'], 'query');
    await e5.embed(['the gateway moved']);
    expect(e5.seen).toEqual(['query: what changed', 'passage: the gateway moved']);

    const minilm = new Recording(DEFAULT_EMBEDDING_MODEL);
    await minilm.embed(['what changed'], 'query');
    expect(minilm.seen).toEqual(['what changed']);
  });
});

describe('worker embedding dimensions', () => {
  const model = 'embeddinggemma-2';

  it('keeps native namespaces and separates truncated indexes on each architecture', () => {
    expect(localIndexName(model, 'arm64')).toBe(model);
    expect(localIndexName(model, 'arm64', 768)).toBe(model);
    expect(localIndexName(model, 'x64', 768)).toBe(model + ':x64-precise');
    expect(localIndexName(model, 'arm64', 256)).toBe(model + '@256');
    expect(localIndexName(model, 'x64', 256)).toBe(model + '@256:x64-precise');
  });

  it('validates settings against the chosen model and treats full width as native', () => {
    const settings = { CLAUDE_MEM_WORKER_EMBEDDING_MODEL: model };
    expect(resolveWorkerEmbeddingConfig({ ...settings, CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: '768' }).truncateDims).toBeUndefined();
    expect(() => resolveWorkerEmbeddingConfig({ CLAUDE_MEM_WORKER_EMBEDDING_MODEL: 'constructor' })).toThrow(model);
    for (const value of ['0', '-1', '1.5', '256px', '769', '300']) {
      expect(() => resolveWorkerEmbeddingConfig({ ...settings, CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: value })).toThrow('768');
    }
  });

  it('accepts only the widths a model was trained to be cut to', () => {
    for (const dims of [128, 256, 512]) {
      expect(resolveWorkerEmbeddingConfig({
        CLAUDE_MEM_WORKER_EMBEDDING_MODEL: model, CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: String(dims),
      }).truncateDims).toBe(dims);
    }
    // The default model has no Matryoshka training, so only its full width is valid.
    expect(() => resolveWorkerEmbeddingConfig({ CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: '128' })).toThrow('must be 384 for granite');
    expect(resolveWorkerEmbeddingConfig({ CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: '384' }).truncateDims).toBeUndefined();
  });

  it('leaves a default install on the model and index names it already has', () => {
    const { CLAUDE_MEM_WORKER_EMBEDDING_MODEL, CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS } = SettingsDefaultsManager.getAllDefaults();
    const config = resolveWorkerEmbeddingConfig({ CLAUDE_MEM_WORKER_EMBEDDING_MODEL, CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS });
    expect(config.model).toBe('granite-embedding-97m-multilingual-r2');
    expect(config.truncateDims).toBeUndefined();
    expect(localIndexName(config.model, 'arm64', config.truncateDims)).toBe('granite-embedding-97m-multilingual-r2');
    expect(localIndexName(config.model, 'x64', config.truncateDims)).toBe('granite-embedding-97m-multilingual-r2:x64-precise');
  });

  for (const dims of [256, 512]) {
    it(`preserves cosine on the first ${dims} coordinates of a 768-dimensional vector`, () => {
      const a = new Float32Array(768).fill(12);
      a.fill(0, 0, dims);
      a.set([3, 4], dims - 2);
      const b = new Float32Array(768);
      b[dims - 1] = 2;
      const x = truncateAndNormalize(a, dims);
      const y = truncateAndNormalize(b, dims);
      expect(x).toHaveLength(dims);
      expect(Math.hypot(...x)).toBeCloseTo(1, 6);
      expect(x.reduce((sum, v, i) => sum + v * y[i], 0)).toBeCloseTo(0.8, 6);
      expect(a[dims - 1]).toBe(4);
    });
  }

  it('rejects invalid dimensions and unusable prefixes', () => {
    for (const dims of [0, -1, 1.5, NaN, Infinity, 769]) {
      expect(() => truncateAndNormalize(new Float32Array(768), dims)).toThrow('integer');
      expect(() => new LocalEmbedder({ ...EMBEDDING_MODELS[model], truncateDimensions: dims })).toThrow('integer');
    }
    for (const value of [0, NaN, Infinity]) {
      expect(() => truncateAndNormalize(Float32Array.of(value, 1), 1)).toThrow('norm');
    }
  });
});
