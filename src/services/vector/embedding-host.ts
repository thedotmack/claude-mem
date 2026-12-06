import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LocalEmbedder } from './LocalEmbedder.js';
import { configureEmbeddingModelCache } from './embedding-model-cache.js';
import { EMBEDDING_MODELS, WORKER_MODEL_FORMAT, WORKER_MODEL_WEIGHTS, type EmbeddingModelName } from './models.js';

export type EmbeddingHostInput =
  | { type: 'embedQuery'; text: string }
  | { type: 'embedDocuments'; texts: string[] };

export type EmbeddingHostRequest = EmbeddingHostInput & { id: number };

export type EmbeddingHostReply =
  | { type: 'result'; id: number; vectors: Float32Array[] | Float32Array[][] }
  | { type: 'processing'; id: number }
  | { type: 'downloading' }
  | { type: 'error'; id: number; message: string };

function isEmbeddingModel(name: string): name is EmbeddingModelName {
  return Object.hasOwn(EMBEDDING_MODELS, name);
}

const [model, runtimeDir, modelsDir] = process.argv.slice(2);
const send = process.send?.bind(process);
if (!send || !model || !isEmbeddingModel(model) || !runtimeDir || !modelsDir) {
  throw new Error('The embedding host requires a model, runtime, cache, and IPC channel');
}

// The worker normally stops the child through the supervisor. Also leave if
// the worker dies abruptly and the OS closes the IPC channel.
process.on('disconnect', () => { process.kill(process.pid, 'SIGTERM'); });

const definition = EMBEDDING_MODELS[model];
const { revision, sha256 } = WORKER_MODEL_WEIGHTS[model];

const embedder = new LocalEmbedder({ ...definition, dtype: WORKER_MODEL_FORMAT.dtype }, undefined, {
  revision,
  loadTransformers: async () => {
    const requireFromRuntime = createRequire(join(runtimeDir, 'package.json'));
    const entry = requireFromRuntime.resolve('@huggingface/transformers');
    const transformers: typeof import('@huggingface/transformers') = await import(pathToFileURL(entry).href);
    await configureEmbeddingModelCache(transformers.env, modelsDir, {
      repo: definition.repo, revision, sha256, weights: WORKER_MODEL_FORMAT.weights,
    }, () => {
      if (process.connected) send({ type: 'downloading' });
    });
    return transformers;
  },
});

async function embedDocuments(texts: string[], onProgress: () => void): Promise<Float32Array[][]> {
  const documents: Float32Array[][] = [];
  for (const text of texts) {
    documents.push(await embedder.embedDocument(text, onProgress));
    onProgress();
    // Let incoming queries run between documents of a backfill batch.
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return documents;
}

process.on('message', async (request: EmbeddingHostRequest) => {
  let reply: EmbeddingHostReply;
  try {
    await embedder.ready();
    const onProgress = () => {
      if (process.connected) send({ type: 'processing', id: request.id });
    };
    onProgress();
    const vectors = request.type === 'embedQuery'
      ? await embedder.embed([request.text], 'query')
      : await embedDocuments(request.texts, onProgress);
    reply = { type: 'result', id: request.id, vectors };
  } catch (error) {
    reply = { type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error) };
  }
  if (process.connected) send(reply);
});
