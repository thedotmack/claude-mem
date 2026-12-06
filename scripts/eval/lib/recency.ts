import { SEARCH_CONSTANTS } from '../../../src/services/worker/search/types.js';
import { RRF_K, fuseByReciprocalRank } from '../../../src/shared/reciprocal-rank-fusion.js';
import { ndcgAt, recallAt, mrrAt } from '../metrics.js';
import type { EvalContext } from './arm.js';
import { BASELINE_VECTOR_CANDIDATES, prepareBaselineLegs } from './baseline.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = SEARCH_CONSTANTS.DEFAULT_LIMIT;

function scoreRanking(ranked: number[], relevant: Set<number>) {
  return {
    r5: recallAt(5, ranked, relevant), r10: recallAt(10, ranked, relevant),
    ndcg10: ndcgAt(10, ranked, relevant), mrr10: mrrAt(10, ranked, relevant),
  };
}

export async function runRecencyComparison(dataset: string, context: EvalContext): Promise<void> {
  const { docs, queries, idByKey, docById } = context;
  if (!queries.length) throw new Error(`No queries to score for the ${dataset} recency comparison`);
  const legs = await prepareBaselineLegs(context);
  const rowEpoch = (id: number) => docById.get(id)!.createdAt;
  const nowOf = new Map<string, number>();
  for (const doc of docs) nowOf.set(doc.project, Math.max(nowOf.get(doc.project) ?? 0, doc.createdAt));
  const policies = ['keyword', 'vector 90d', 'no window', 'decay', 'recency list', 'rrf k=5'] as const;
  const totals = new Map<string, Map<string, { n: number; r5: number; r10: number; ndcg10: number; mrr10: number }>>();
  const ftsMs: number[] = [];
  let keywordEmpty = 0;
  queries.forEach(query => {
    const now = nowOf.get(query.project)!;
    const byRelevance = legs.vector(query);
    const vector = byRelevance.candidates(BASELINE_VECTOR_CANDIDATES);
    // ChromaSearchStrategy: drop rows older than the window, and widen the
    // candidate window until a page survives, at most 1600 rows.
    const windowStart = now - SEARCH_CONSTANTS.RECENCY_WINDOW_MS;
    let candidates: number = BASELINE_VECTOR_CANDIDATES;
    let windowed = vector.filter(row => row.created_at_epoch >= windowStart);
    while (windowed.length < PAGE && candidates < byRelevance.count && candidates < 1600) {
      candidates = Math.min(candidates * 2, 1600);
      windowed = byRelevance.candidates(candidates).filter(row => row.created_at_epoch >= windowStart);
    }
    const t0 = performance.now();
    const keyword = legs.keyword(query);
    ftsMs.push(performance.now() - t0);
    if (keyword.length === 0) keywordEmpty++;
    const ids = (rows: Array<{ id: number }>) => rows.map(row => row.id);
    const fused = fuseByReciprocalRank([vector, keyword], RRF_K);
    const rrfScore = (id: number, lists: Array<Array<{ id: number }>>) => lists.reduce((sum, list) => {
      const rank = list.findIndex(row => row.id === id);
      return rank < 0 ? sum : sum + 1 / (RRF_K + rank + 1);
    }, 0);
    const age = (id: number) => Math.max(1, Math.floor((now - rowEpoch(id)) / DAY_MS));
    const decayed = fused.map(row => ({ row, score: rrfScore(row.id, [vector, keyword]) * Math.pow(age(row.id), -0.5) }))
      .sort((a, b) => b.score - a.score).map(entry => entry.row);
    const newestFirst = [...fused].sort((a, b) => b.created_at_epoch - a.created_at_epoch || b.id - a.id);
    const ranked: Record<(typeof policies)[number], number[]> = {
      keyword: ids(keyword),
      'vector 90d': ids(fuseByReciprocalRank([windowed, keyword], RRF_K)),
      'no window': ids(fused),
      decay: ids(decayed),
      'recency list': ids(fuseByReciprocalRank([vector, keyword, newestFirst], RRF_K)),
      'rrf k=5': ids(fuseByReciprocalRank([vector, keyword], 5)),
    };
    const relevant = new Set(query.relevant.flatMap(key => {
      const id = idByKey.get(key);
      return id === undefined ? [] : [id];
    }));
    if (relevant.size === 0) return;
    const ages = [...relevant].map(k => now - rowEpoch(k));
    const ageGroup = ages.every(a => a > SEARCH_CONSTANTS.RECENCY_WINDOW_MS) ? 'evidence all older than 90 days'
      : ages.every(a => a <= SEARCH_CONSTANTS.RECENCY_WINDOW_MS) ? 'evidence all within 90 days'
        : 'evidence mixed';
    for (const group of [query.group, ageGroup, 'all']) {
      if (!totals.has(group)) totals.set(group, new Map());
      for (const policy of policies) {
        const m = scoreRanking(ranked[policy], relevant);
        const t = totals.get(group)!.get(policy) ?? { n: 0, r5: 0, r10: 0, ndcg10: 0, mrr10: 0 };
        t.n++; t.r5 += m.r5; t.r10 += m.r10; t.ndcg10 += m.ndcg10; t.mrr10 += m.mrr10;
        totals.get(group)!.set(policy, t);
      }
    }
  });

  ftsMs.sort((a, b) => a - b);
  console.log(`## ${dataset}: ${docs.length} documents, ${queries.length} queries`);
  console.log(`keyword leg empty for ${keywordEmpty} queries; keyword search p50 ${ftsMs[Math.floor(ftsMs.length / 2)].toFixed(2)} ms, p95 ${ftsMs[Math.floor(ftsMs.length * 0.95)].toFixed(2)} ms`);
  for (const [group, byPolicy] of [...totals.entries()].sort()) {
    console.log(`\n### ${group} (n=${byPolicy.get(policies[0])!.n})\n`);
    console.log('| policy | R@5 | R@10 | nDCG@10 | MRR@10 |\n| --- | --- | --- | --- | --- |');
    for (const policy of policies) {
      const t = byPolicy.get(policy)!;
      console.log(`| ${policy} | ${(t.r5 / t.n).toFixed(3)} | ${(t.r10 / t.n).toFixed(3)} | ${(t.ndcg10 / t.n).toFixed(3)} | ${(t.mrr10 / t.n).toFixed(3)} |`);
    }
  }
}
