import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../../src/services/vector/models.js';
import { SEARCH_CONSTANTS } from '../../../src/services/worker/search/types.js';
import { fuseByReciprocalRank, RRF_K } from '../../../src/shared/reciprocal-rank-fusion.js';
import type { EvalArm, EvalContext, EvalQuery } from './arm.js';
import { dot, embedAll } from './embedding.js';
import { fieldTexts } from './fragments.js';

export const BASELINE_VECTOR_CANDIDATES = 100;
// The project-filtered row-ID query on origin/main over-fetched raw fragments.
const CHROMA_OVERFETCH_FACTOR = 20;
const CHROMA_OVERFETCH_CAP = 2_000;

interface RankedRow {
  id: number;
  created_at_epoch: number;
}

export function selectBaselineCandidates(fragments: readonly RankedRow[], limit: number): RankedRow[] {
  const fragmentLimit = Math.max(limit, Math.min(limit * CHROMA_OVERFETCH_FACTOR, CHROMA_OVERFETCH_CAP));
  const rows = new Map<number, RankedRow>();
  for (const row of fragments.slice(0, fragmentLimit)) {
    if (rows.has(row.id)) continue;
    rows.set(row.id, row);
    if (rows.size === limit) break;
  }
  return [...rows.values()];
}

export async function prepareBaselineLegs(context: EvalContext) {
  const { docs, queries, idByKey, cacheDir } = context;
  const embedder = new LocalEmbedder(EMBEDDING_MODELS['all-MiniLM-L6-v2']);
  const texts = docs.flatMap(doc => fieldTexts(doc).map(text => ({ doc, text })));
  const { vectors: docVectors } = await embedAll(embedder, texts.map(({ text }) => text), cacheDir, 'passage');
  const { vectors: queryVectors } = await embedAll(embedder, queries.map(query => query.text), cacheDir, 'query');
  const vectorByQuery = new Map(queries.map((query, i) => [query.key, queryVectors[i]]));
  const docsByProject = new Map<string, Array<{ id: number; created_at_epoch: number; vector: Float32Array }>>();
  texts.forEach(({ doc }, i) => {
    const rows = docsByProject.get(doc.project) ?? [];
    rows.push({ id: idByKey.get(doc.key)!, created_at_epoch: doc.createdAt, vector: docVectors[i] });
    docsByProject.set(doc.project, rows);
  });

  return {
    keyword: keywordLeg(context),
    vector(query: EvalQuery) {
      const queryVector = vectorByQuery.get(query.key)!;
      const fragments = (docsByProject.get(query.project) ?? [])
        .map(({ vector, ...row }) => ({ ...row, score: dot(vector, queryVector) }))
        .sort((left, right) => right.score - left.score);
      return {
        count: fragments.length,
        candidates: (limit: number) => selectBaselineCandidates(fragments, limit),
      };
    },
  };
}

export const baseline: EvalArm = async context => {
  const legs = await prepareBaselineLegs(context);
  return query => fuseLegs(legs.vector(query).candidates(BASELINE_VECTOR_CANDIDATES), legs.keyword(query));
};

export function keywordLeg({ search }: EvalContext) {
  return (query: EvalQuery) => search.searchObservations(query.text, {
    project: query.project, limit: SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, orderBy: 'relevance',
  }).map(({ id, created_at_epoch }) => ({ id, created_at_epoch }));
}

export function fuseLegs(vector: RankedRow[], keyword: RankedRow[]): number[] {
  return fuseByReciprocalRank([vector.slice(0, BASELINE_VECTOR_CANDIDATES), keyword], RRF_K)
    .map(row => row.id);
}
