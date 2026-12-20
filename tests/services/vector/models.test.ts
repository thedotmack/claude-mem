import { describe, expect, it } from 'bun:test';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_MODELS,
  WORKER_DEFAULT_EMBEDDING_MODEL,
  WORKER_MODEL_FILES,
  defaultWorkerModelDtype,
  resolveWorkerModelDtype,
  resolveEmbeddingModel,
  workerIndexNamespace,
  workerModelVariant,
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

  it('gives each model its own identity, token limit included', () => {
    const ids = Object.values(EMBEDDING_MODELS).map(model => new LocalEmbedder(model).modelId);
    expect(ids).toEqual([
      'Xenova/all-MiniLM-L6-v2/fp32/mean/l2/256',
      'Xenova/paraphrase-multilingual-MiniLM-L12-v2/fp32/mean/l2/128',
      'Xenova/multilingual-e5-small/fp32/mean/l2/512',
      'onnx-community/granite-embedding-97m-multilingual-r2-ONNX/fp32/cls/l2/512',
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

  it('pins every worker variant file set and defaults to the first variant', () => {
    for (const [name, pin] of Object.entries(WORKER_MODEL_FILES)) {
      expect(pin.variants.length).toBeGreaterThan(0);
      for (const variant of pin.variants) {
        expect(Object.keys(variant.files)).toContain('config.json');
        expect(Object.keys(variant.files)).toContain('tokenizer.json');
        expect(Object.keys(variant.files)).toContain('tokenizer_config.json');
        expect(Object.keys(variant.files).some(file => file.startsWith('onnx/'))).toBe(true);
        expect(() => workerModelVariant(name as keyof typeof WORKER_MODEL_FILES, variant.dtype)).not.toThrow();
      }
      expect(defaultWorkerModelDtype(name as keyof typeof WORKER_MODEL_FILES)).toBe(pin.variants[0].dtype);
    }
    expect(defaultWorkerModelDtype(WORKER_DEFAULT_EMBEDDING_MODEL)).toBe('q8');
  });

  it('ships an fp32 granite variant with its own onnx file', () => {
    const variants = WORKER_MODEL_FILES['granite-embedding-97m-multilingual-r2'].variants;
    expect(variants.map(variant => variant.dtype)).toEqual(['q8', 'fp32']);
    expect(Object.keys(variants[0].files)).toContain('onnx/model_quantized.onnx');
    expect(Object.keys(variants[1].files)).toContain('onnx/model.onnx');
    expect(() => workerModelVariant('granite-embedding-97m-multilingual-r2', 'fp32')).not.toThrow();
  });

  it('resolves the dtype override to a pinned dtype and rejects the rest', () => {
    expect(resolveWorkerModelDtype('granite-embedding-97m-multilingual-r2', undefined)).toBe('q8');
    expect(resolveWorkerModelDtype('granite-embedding-97m-multilingual-r2', '')).toBe('q8');
    expect(resolveWorkerModelDtype('granite-embedding-97m-multilingual-r2', ' FP32 ')).toBe('fp32');
    expect(() => resolveWorkerModelDtype('all-MiniLM-L6-v2', 'fp32')).toThrow(
      'CLAUDE_MEM_EMBEDDING_DTYPE="fp32" is not available for all-MiniLM-L6-v2; use one of q8',
    );
  });

  it('keeps the q8 index under the bare model name and namespaces other dtypes', () => {
    expect(workerIndexNamespace('granite-embedding-97m-multilingual-r2', 'q8'))
      .toBe('granite-embedding-97m-multilingual-r2');
    expect(workerIndexNamespace('granite-embedding-97m-multilingual-r2', 'fp32'))
      .toBe('granite-embedding-97m-multilingual-r2/fp32');
  });
});
