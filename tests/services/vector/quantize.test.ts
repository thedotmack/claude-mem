import { expect, it } from 'bun:test';
import { quantizeInt8, scoreQuantized } from '../../../src/services/vector/quantize.js';

const DIMS = 384;

function unitVectorGenerator(seed: number) {
  return () => {
    const vector = Float32Array.from({ length: DIMS }, () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 0x100000000 * 2 - 1;
    });
    const norm = Math.hypot(...vector);
    return vector.map(value => value / norm);
  };
}

function dot(query: Float32Array, document: Float32Array): number {
  return query.reduce((sum, value, i) => sum + value * document[i], 0);
}

it('quantizes zero without a division by zero', () => {
  expect(quantizeInt8(new Float32Array(3))).toEqual({ values: new Int8Array(3), scale: 0 });
});

it('keeps the dot-product error below 0.01 for 200 unit vectors', () => {
  const nextVector = unitVectorGenerator(1);
  for (let i = 0; i < 200; i++) {
    const query = nextVector();
    const document = nextVector();
    const { values, scale } = quantizeInt8(document);
    const matrix = new Int8Array(2 * DIMS);
    matrix.set(values, DIMS);
    expect(Math.abs(dot(query, document) - scoreQuantized(query, matrix, DIMS, DIMS, scale))).toBeLessThan(0.01);
  }
});

it('keeps at least nine of the fp32 top ten when ranking 1,000 documents', () => {
  const nextVector = unitVectorGenerator(2);
  const query = nextVector();
  const scores = Array.from({ length: 1000 }, (_, id) => {
    const document = nextVector();
    const { values, scale } = quantizeInt8(document);
    return { id, fp32: dot(query, document), int8: scoreQuantized(query, values, 0, DIMS, scale) };
  });
  const topFp32 = new Set(scores.toSorted((a, b) => b.fp32 - a.fp32).slice(0, 10).map(row => row.id));
  const topInt8 = scores.toSorted((a, b) => b.int8 - a.int8).slice(0, 10);
  expect(topInt8.filter(row => topFp32.has(row.id)).length).toBeGreaterThanOrEqual(9);
});
