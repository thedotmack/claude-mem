import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../../src/services/vector/models.js';
import { SEARCH_CONSTANTS } from '../../../src/services/worker/search/types.js';
import { fuseByReciprocalRank } from '../../../src/shared/reciprocal-rank-fusion.js';
import type { EvalArm, EvalContext, EvalQuery } from './arm.js';
import { writeAtomically } from './files.js';

async function embedAll(
  embedder: LocalEmbedder,
  texts: string[],
  cacheDir: string,
  role: 'query' | 'passage',
): Promise<Float32Array[]> {
  const { dims } = embedder;
  const hash = createHash('sha256').update(JSON.stringify([embedder.modelId, role, texts])).digest('hex');
  const cachePath = join(cacheDir, `${role}-${hash}.f32`);
  const file = Bun.file(cachePath);
  const expectedBytes = texts.length * dims * Float32Array.BYTES_PER_ELEMENT;
  let all: Float32Array;
  if (await file.exists() && file.size === expectedBytes) {
    all = new Float32Array(await file.arrayBuffer());
  } else {
    all = new Float32Array(texts.length * dims);
    const batchSize = 64;
    for (let i = 0; i < texts.length; i += batchSize) {
      const vectors = await embedder.embed(texts.slice(i, i + batchSize), role);
      vectors.forEach((vector, j) => all.set(vector, (i + j) * dims));
      if ((i / batchSize) % 20 === 0) console.error(`embedded ${Math.min(i + batchSize, texts.length)}/${texts.length} ${role} texts`);
    }
    await writeAtomically(cachePath, new Uint8Array(all.buffer));
  }
  return texts.map((_, i) => all.subarray(i * dims, (i + 1) * dims));
}

function dot(a: Float32Array, b: Float32Array): number {
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}

export async function prepareBaselineLegs(context: EvalContext) {
  const { docs, queries, search, idByKey, cacheDir } = context;
  const embedder = new LocalEmbedder(EMBEDDING_MODELS['all-MiniLM-L6-v2']);
  // These datasets store only narrative and title, with no text, facts or
  // subtitle. ChromaSync indexes the narrative or falls back to the title.
  const docVectors = await embedAll(embedder, docs.map(doc => doc.narrative || doc.title.trim()), cacheDir, 'passage');
  const queryVectors = await embedAll(embedder, queries.map(query => query.text), cacheDir, 'query');
  const vectorByQuery = new Map(queries.map((query, i) => [query.key, queryVectors[i]]));
  const docsByProject = new Map<string, Array<{ id: number; created_at_epoch: number; vector: Float32Array }>>();
  docs.forEach((doc, i) => {
    const rows = docsByProject.get(doc.project) ?? [];
    rows.push({ id: idByKey.get(doc.key)!, created_at_epoch: doc.createdAt, vector: docVectors[i] });
    docsByProject.set(doc.project, rows);
  });

  return {
    keyword(query: EvalQuery) {
      return search.searchObservations(query.text, {
        project: query.project, limit: SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, orderBy: 'relevance',
      }).map(({ id, created_at_epoch }) => ({ id, created_at_epoch }));
    },
    vector(query: EvalQuery) {
      const queryVector = vectorByQuery.get(query.key)!;
      return (docsByProject.get(query.project) ?? [])
        .map(({ vector, ...row }) => ({ ...row, score: dot(vector, queryVector) }))
        .sort((left, right) => right.score - left.score);
    },
  };
}

export const baseline: EvalArm = async context => {
  const legs = await prepareBaselineLegs(context);
  return query => {
    const vector = legs.vector(query).slice(0, SEARCH_CONSTANTS.CHROMA_BATCH_SIZE);
    return fuseByReciprocalRank([vector, legs.keyword(query)]).map(row => row.id);
  };
};
