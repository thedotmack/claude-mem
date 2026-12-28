import { describe, expect, test } from 'bun:test';
import { ndcgAt, recallAt, mrrAt, pairedBootstrapCI } from '../../scripts/eval/metrics.js';

describe('retrieval metrics', () => {
  test('nDCG discounts a relevant result at rank two', () => {
    expect(ndcgAt(10, [5, 1, 2], new Set([1]))).toBe(1 / Math.log2(3));
  });

  test('recall divides the hits by all relevant results', () => {
    expect(recallAt(10, [1, 2], new Set([2, 9]))).toBe(0.5);
  });

  test('MRR uses the rank of the first relevant result', () => {
    expect(mrrAt(10, [3, 4, 2], new Set([2]))).toBe(1 / 3);
  });
});

describe('paired bootstrap', () => {
  test('reports a positive interval for a consistent improvement', () => {
    const { meanDiff, low } = pairedBootstrapCI([1, 1, 1], [0, 0, 0]);
    expect(meanDiff).toBe(1);
    expect(low).toBeGreaterThan(0.9);
  });

  test('includes zero when the paired inputs are identical', () => {
    const { low, high } = pairedBootstrapCI([0, 0.5, 1], [0, 0.5, 1]);
    expect(low).toBeLessThanOrEqual(0);
    expect(high).toBeGreaterThanOrEqual(0);
  });
});
