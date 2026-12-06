import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../../src/services/vector/models.js';
import { SEARCH_CONSTANTS } from '../../../src/services/worker/search/types.js';
import { fuseByReciprocalRank, RRF_K } from '../../../src/shared/reciprocal-rank-fusion.js';
import type { EvalArm, EvalContext, EvalQuery } from './arm.js';
import { dot, embedAll } from './embedding.js';

export async function prepareBaselineLegs(context: EvalContext) {
  const { docs, queries, idByKey, cacheDir } = context;
  const embedder = new LocalEmbedder(EMBEDDING_MODELS['all-MiniLM-L6-v2']);
  // These datasets store only narrative and title, with no text, facts or
  // subtitle. ChromaSync indexes the narrative or falls back to the title.
  const { vectors: docVectors } = await embedAll(embedder, docs.map(doc => doc.narrative || doc.title.trim()), cacheDir, 'passage');
  const { vectors: queryVectors } = await embedAll(embedder, queries.map(query => query.text), cacheDir, 'query');
  const vectorByQuery = new Map(queries.map((query, i) => [query.key, queryVectors[i]]));
  const docsByProject = new Map<string, Array<{ id: number; created_at_epoch: number; vector: Float32Array }>>();
  docs.forEach((doc, i) => {
    const rows = docsByProject.get(doc.project) ?? [];
    rows.push({ id: idByKey.get(doc.key)!, created_at_epoch: doc.createdAt, vector: docVectors[i] });
    docsByProject.set(doc.project, rows);
  });

  return {
    keyword: keywordLeg(context),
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
  return query => fuseLegs(legs.vector(query), legs.keyword(query));
};

interface RankedRow {
  id: number;
  created_at_epoch: number;
}

export function keywordLeg({ search }: EvalContext) {
  return (query: EvalQuery) => search.searchObservations(query.text, {
    project: query.project, limit: SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, orderBy: 'relevance',
  }).map(({ id, created_at_epoch }) => ({ id, created_at_epoch }));
}

export function fuseLegs(vector: RankedRow[], keyword: RankedRow[]): number[] {
  return fuseByReciprocalRank([vector.slice(0, SEARCH_CONSTANTS.CHROMA_BATCH_SIZE), keyword], RRF_K)
    .map(row => row.id);
}
