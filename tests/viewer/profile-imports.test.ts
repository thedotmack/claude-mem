import { describe, expect, it } from 'bun:test';
import { explainChanges } from '../../lab/repo/profile-view.js';

function inspect(imports: number[][], pairs = [[0, 1]], limit?: number) {
  const files = Array.from({ length: 8 }, (_, id) => `src/${id}.ts`);
  return explainChanges({
    files,
    imports,
    pairs: pairs.map(([a, b]) => [a, b, 3, 6, 1200, 87600]),
  }, limit);
}

describe('Import evidence for repeated changes in one project', () => {
  it('counts a pair once, even with duplicate edges or a reverse direct import', () => {
    const { pairs } = inspect([[1, 0], [1, 0], [0, 3], [3, 1]], [[1, 0], [0, 1], [0, 1]]);
    expect(pairs.size).toBe(1);
    expect(pairs.get('0/1')).toEqual({ a: 0, b: 1, spanning: true, kind: 'direct', nodes: [] });
  });

  it('returns the shorter directed path from either endpoint, even through cycles', () => {
    const { pairs } = inspect([[0, 2], [2, 0], [2, 3], [3, 1], [1, 4], [4, 0]]);
    expect(pairs.get('0/1')?.kind).toBe('path');
    expect(pairs.get('0/1')?.nodes).toEqual([1, 4, 0]);
  });

  it('follows a path through four imports and stops before a fifth', () => {
    const { pairs } = inspect([[0, 2], [2, 3], [3, 4], [4, 5], [5, 1]], [[0, 5], [0, 1]]);
    expect(pairs.get('0/5')?.nodes).toEqual([0, 2, 3, 4, 5]);
    expect(pairs.get('0/1')?.kind).toBe('unresolved');
  });

  it('distinguishes a shared dependency from a shared importer and never invents a directed path', () => {
    const imports = [[0, 3], [1, 3], [2, 0], [2, 1], [2, 4], [0, 5], [5, 6], [6, 3]];
    const { pairs } = inspect(imports, [[1, 0], [0, 4], [0, 6], [0, 7]]);
    expect(pairs.get('0/1')?.kind).toBe('dependency');
    expect(pairs.get('0/1')?.nodes).toEqual([0, 3, 1]);
    expect(pairs.get('0/4')?.kind).toBe('importer');
    expect(pairs.get('0/4')?.nodes).toEqual([0, 2, 4]);
    expect(pairs.get('0/6')?.kind).toBe('path');
    expect(pairs.get('0/7')?.kind).toBe('unresolved');
  });

  it('does not join separate snapshots, self links or missing file IDs', () => {
    const a = inspect([[0, 3], [0, 8], [8, 1], [1, 1]], [[0, 1], [1, 1], [0, 8], [-1, 0]]);
    const b = inspect([[3, 1], [0, 1.5], [1.5, 1]]);
    expect(a.pairs.size).toBe(1);
    expect(a.pairs.get('0/1')?.kind).toBe('unresolved');
    expect(b.pairs.get('0/1')?.kind).toBe('unresolved');
  });

  it('labels incomplete walks and intersections separately from missing links', () => {
    const edges = [[0, 2], [0, 3], [2, 4], [4, 1], [1, 0]];
    const result = inspect(edges, [[0, 4], [0, 1]], 1);
    expect(result.visits).toBe(1);
    expect(result.pairs.get('0/4')?.kind).toBe('limited');
    expect(result.pairs.get('0/1')?.kind).toBe('direct');
    expect(inspect([[2, 0], [2, 1]], [[0, 1]], 0).pairs.get('0/1')?.kind).toBe('limited');
    expect(inspect([], [[0, 1]], 0).pairs.get('0/1')?.kind).toBe('unresolved');
  });
});
