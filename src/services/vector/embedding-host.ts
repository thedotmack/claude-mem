import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LocalEmbedder } from './LocalEmbedder.js';
import { prepareEmbeddingModel } from './embedding-model-cache.js';
import { EMBEDDING_MODELS, WORKER_MODEL_DTYPE, WORKER_MODEL_FILES, type EmbeddingModel, type EmbeddingModelName } from './models.js';

export type EmbeddingHostInput =
  | { type: 'embedQuery'; text: string }
  | { type: 'embedDocuments'; texts: string[] };

export type EmbeddingHostRequest = EmbeddingHostInput & { id: number };

export type EmbeddingHostDocumentOutcome =
  | { vectors: Float32Array[] }
  | { error: string };

export type EmbeddingHostReply =
  | { type: 'result'; id: number; vectors?: Float32Array[] | Float32Array[][]; outcomes?: EmbeddingHostDocumentOutcome[] }
  | { type: 'processing'; id: number }
  | { type: 'downloading'; file: string }
  | { type: 'error'; id: number; message: string; fatal?: boolean };

function isEmbeddingModel(name: string): name is EmbeddingModelName {
  return Object.hasOwn(EMBEDDING_MODELS, name);
}

const [model, runtimeDir, modelsDir, threadsArg, truncateDimsArg] = process.argv.slice(2);
const send = process.send?.bind(process);
if (!send || !model || !isEmbeddingModel(model) || !runtimeDir || !modelsDir) {
  throw new Error('The embedding host requires a model, runtime, cache, and IPC channel');
}

const parsedThreads = threadsArg !== undefined && /^\d+$/.test(threadsArg) ? Number(threadsArg) : undefined;

// The worker normally stops the child through the supervisor. Also leave if
// the worker dies abruptly and the OS closes the IPC channel.
process.on('disconnect', () => { process.kill(process.pid, 'SIGTERM'); });

const definition: EmbeddingModel = EMBEDDING_MODELS[model];
const { revision, files } = WORKER_MODEL_FILES[model];

const embedder = new LocalEmbedder({
  ...definition,
  dtype: definition.workerDtype ?? WORKER_MODEL_DTYPE,
  truncateDimensions: truncateDimsArg === undefined ? undefined : Number(truncateDimsArg),
}, parsedThreads, {
  revision,
  loadTransformers: async () => {
    const requireFromRuntime = createRequire(join(runtimeDir, 'package.json'));
    const entry = requireFromRuntime.resolve('@huggingface/transformers');
    const transformers: typeof import('@huggingface/transformers') = await import(pathToFileURL(entry).href);
    await prepareEmbeddingModel(transformers.env, modelsDir, { repo: definition.repo, revision, files }, file => {
      if (process.connected) send({ type: 'downloading', file });
    });
    return transformers;
  },
});

async function embedDocuments(texts: string[], onProgress: () => void): Promise<EmbeddingHostDocumentOutcome[]> {
  const outcomes: EmbeddingHostDocumentOutcome[] = [];
  for (const text of texts) {
    try {
      const vectors = await embedder.embedDocument(text, onProgress);
      outcomes.push({ vectors });
    } catch (error) {
      // Quarantine a single poison document instead of crashing the host or stalling backfill.
      outcomes.push({ error: error instanceof Error ? error.message : String(error) });
    }
    onProgress();
    // Let incoming queries run between documents of a backfill batch.
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return outcomes;
}

process.on('message', async (request: EmbeddingHostRequest) => {
  let reply: EmbeddingHostReply;
  try {
    await embedder.ready();
  } catch (error) {
    reply = { type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error), fatal: true };
    if (process.connected) send(reply);
    return;
  }

  try {
    const onProgress = () => {
      if (process.connected) send({ type: 'processing', id: request.id });
    };
    onProgress();
    if (request.type === 'embedQuery') {
      const vectors = await embedder.embed([request.text], 'query');
      reply = { type: 'result', id: request.id, vectors };
    } else {
      const outcomes = await embedDocuments(request.texts, onProgress);
      reply = { type: 'result', id: request.id, outcomes };
    }
  } catch (error) {
    reply = { type: 'error', id: request.id, message: error instanceof Error ? error.message : String(error), fatal: false };
  }
  if (process.connected) send(reply);
});
