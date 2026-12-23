import { seededRandom } from './lib/random.js';

export function ndcgAt(k: number, ranked: number[], relevant: Set<number>): number {
  const idealHits = Math.min(k, relevant.size);
  if (idealHits <= 0) return 0;
  let ideal = 0;
  for (let i = 0; i < idealHits; i++) ideal += 1 / Math.log2(i + 2);

  let actual = 0;
  const seen = new Set<number>();
  for (const [i, id] of ranked.slice(0, k).entries()) {
    if (relevant.has(id) && !seen.has(id)) actual += 1 / Math.log2(i + 2);
    seen.add(id);
  }
  return actual / ideal;
}

export function recallAt(k: number, ranked: number[], relevant: Set<number>): number {
  if (k <= 0 || relevant.size === 0) return 0;
  return new Set(ranked.slice(0, k).filter(id => relevant.has(id))).size / relevant.size;
}

export function mrrAt(k: number, ranked: number[], relevant: Set<number>): number {
  if (k <= 0) return 0;
  const first = ranked.slice(0, k).findIndex(id => relevant.has(id));
  return first < 0 ? 0 : 1 / (first + 1);
}

/** Resample matched query scores and report the percentile interval for a - b. */
export function pairedBootstrapCI(a: number[], b: number[], iterations = 2000, seed = 1): { meanDiff: number; low: number; high: number } {
  if (a.length === 0 || a.length !== b.length) throw new Error('Expected non-empty paired scores of equal length');
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error('Expected a positive iteration count');
  const differences = a.map((score, i) => score - b[i]);
  const meanDiff = differences.reduce((sum, score) => sum + score, 0) / differences.length;
  const random = seededRandom(seed);
  const means = Array.from({ length: iterations }, () => {
    let sum = 0;
    for (let i = 0; i < differences.length; i++) sum += differences[Math.floor(random() * differences.length)];
    return sum / differences.length;
  }).sort((left, right) => left - right);
  return {
    meanDiff,
    low: means[Math.floor((iterations - 1) * 0.025)],
    high: means[Math.ceil((iterations - 1) * 0.975)],
  };
}
