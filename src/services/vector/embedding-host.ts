import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LocalEmbedder } from './LocalEmbedder.js';
import { prepareEmbeddingModel } from './embedding-model-cache.js';
import { EMBEDDING_MODELS, defaultWorkerModelDtype, workerModelVariant, WORKER_MODEL_FILES, type EmbeddingModelName, type WorkerModelDtype } from './models.js';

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
  | { type: 'notice'; message: string }
  | { type: 'error'; id: number; message: string; fatal?: boolean };

function isEmbeddingModel(name: string): name is EmbeddingModelName {
  return Object.hasOwn(EMBEDDING_MODELS, name);
}

function isWorkerModelDtype(value: string | undefined): value is WorkerModelDtype {
  return value === 'fp32' || value === 'q8';
}

const [model, runtimeDir, modelsDir, threadsArg, dtypeArg] = process.argv.slice(2);
const send = process.send?.bind(process);
if (!send || !model || !isEmbeddingModel(model) || !runtimeDir || !modelsDir) {
  throw new Error('The embedding host requires a model, runtime, cache, and IPC channel');
}

const parsedThreads = threadsArg !== undefined && /^\d+$/.test(threadsArg) ? Number(threadsArg) : undefined;

// The worker normally stops the child through the supervisor. Also leave if
// the worker dies abruptly and the OS closes the IPC channel.
process.on('disconnect', () => { process.kill(process.pid, 'SIGTERM'); });

const definition = EMBEDDING_MODELS[model];
const dtype = isWorkerModelDtype(dtypeArg) ? dtypeArg : defaultWorkerModelDtype(model);
const { revision } = WORKER_MODEL_FILES[model];
const { files } = workerModelVariant(model, dtype);

const embedder = new LocalEmbedder({ ...definition, dtype }, parsedThreads, {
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

/**
 * #7537: on some CPUs the q8 granite weights collapse every document vector to
 * near parallel (pairwise cosine >= 0.9977 across the report's 12-document
 * fixture, where fp32 on the same machine spread 0.66-0.84). Retrieval then
 * fails without anything looking broken. Three fixed sentences on unrelated
 * topics spread wide apart on a healthy model, so a minimum pairwise cosine
 * far above their healthy range says this machine is drawing the collapsed
 * weights. The probe only reports once per host process; the fix is the
 * documented CLAUDE_MEM_EMBEDDING_DTYPE=fp32 opt-in, which re-embeds under its
 * own index namespace.
 */
const QUALITY_PROBE_DTYPE: WorkerModelDtype = 'q8';
const QUALITY_PROBE_TEXTS = [
  'The archive holds the monthly rainfall totals of 1931.',
  'Wydruk z drukarki 3D miał zadziory na dolnej powierzchni.',
  'Beim Umbau wurde der Küchentisch an die Wand geschoben.',
];
const QUALITY_PROBE_MIN_COSINE = 0.95;

async function probeVectorQuality(): Promise<void> {
  if (dtype !== QUALITY_PROBE_DTYPE) return;
  try {
    const vectors = await embedder.embed(QUALITY_PROBE_TEXTS, 'passage');
    if (vectors.length !== QUALITY_PROBE_TEXTS.length) return;
    let min = 1;
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        let dot = 0;
        for (let k = 0; k < vectors[i].length; k++) dot += vectors[i][k] * vectors[j][k];
        min = Math.min(min, dot);
      }
    }
    if (min > QUALITY_PROBE_MIN_COSINE && process.connected && send) {
      send({
        type: 'notice',
        message:
          `Search model probe: ${dtype} document vectors look collapsed on this CPU ` +
          `(minimum pairwise cosine ${min.toFixed(4)} over probe texts). Multilingual search quality ` +
          'is likely degraded; set CLAUDE_MEM_EMBEDDING_DTYPE=fp32 to rebuild the index in full precision.',
      });
    }
  } catch {
    // A probe failure must never break embedding; the model may be mid-teardown.
  }
}
void embedder.ready().then(probeVectorQuality).catch(() => {});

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
