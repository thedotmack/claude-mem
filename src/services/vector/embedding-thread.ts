import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { LocalEmbedder } from './LocalEmbedder.js';
import { configureEmbeddingModelCache } from './embedding-model-cache.js';
import { EMBEDDING_MODELS, WORKER_MODEL_WEIGHTS, type EmbeddingModelName } from './models.js';

export type EmbeddingThreadInput =
  | { type: 'embedQuery'; text: string }
  | { type: 'embedDocuments'; texts: string[] };

export type EmbeddingThreadRequest = EmbeddingThreadInput & { id: number };

export type EmbeddingThreadReply =
  | { type: 'result'; id: number; vectors: Float32Array[] | Float32Array[][] }
  | { type: 'error'; id: number; message: string };

export interface EmbeddingThreadData {
  model: EmbeddingModelName;
  runtimeDir: string;
  modelsDir: string;
}

const port = parentPort;
if (!port) throw new Error('The embedding entry point requires a worker thread');
const { model, runtimeDir, modelsDir }: EmbeddingThreadData = workerData;
const definition = EMBEDDING_MODELS[model];
const { revision, sha256 } = WORKER_MODEL_WEIGHTS[model];

const embedder = new LocalEmbedder({ ...definition, dtype: 'q8' }, undefined, {
  revision,
  loadTransformers: async () => {
    const requireFromRuntime = createRequire(join(runtimeDir, 'package.json'));
    const entry = requireFromRuntime.resolve('@huggingface/transformers');
    const transformers: typeof import('@huggingface/transformers') = await import(pathToFileURL(entry).href);
    await configureEmbeddingModelCache(transformers.env, modelsDir, {
      repo: definition.repo, revision, sha256, weights: 'onnx/model_quantized.onnx',
    });
    return transformers;
  },
});

async function embedDocuments(texts: string[]): Promise<Float32Array[][]> {
  const documents: Float32Array[][] = [];
  for (const text of texts) {
    documents.push(await embedder.embedDocument(text));
    // Let incoming queries run between documents of a backfill batch.
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return documents;
}

port.on('message', async (request: EmbeddingThreadRequest) => {
  try {
    const vectors = request.type === 'embedQuery'
      ? await embedder.embed([request.text], 'query')
      : await embedDocuments(request.texts);
    const reply: EmbeddingThreadReply = { type: 'result', id: request.id, vectors };
    const buffers = vectors.flat().map(vector => vector.buffer).filter(buffer => buffer instanceof ArrayBuffer);
    port.postMessage(reply, buffers);
  } catch (error) {
    const reply: EmbeddingThreadReply = {
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    };
    port.postMessage(reply);
  }
});
