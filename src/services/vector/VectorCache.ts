import type { Database } from 'bun:sqlite';
import { loadVectorMatrix, searchVectorDatabaseVersion, type VectorMatrix } from '../sqlite/search-vectors.js';
import { DOC_KINDS, type DocKind } from './doc-kind.js';
import { quantizeInt8 } from './quantize.js';

export class VectorCache {
  private current: VectorMatrix | undefined;
  private version: string | undefined;

  constructor(private readonly db: Database, private readonly model: string) {}

  load(): void {
    const version = searchVectorDatabaseVersion(this.db);
    // The vector triggers also fire for writers outside DatabaseManager, such
    // as a sync reprojection or an administrative delete.
    if (!this.current || version !== this.version) {
      this.current = loadVectorMatrix(this.db, this.model);
      this.version = version;
    }
  }

  snapshot(): VectorMatrix {
    this.load();
    return this.current!;
  }

  upsert(kind: DocKind, id: number, chunks: Float32Array[]): void {
    const previous = this.snapshot();
    const kindIndex = DOC_KINDS.indexOf(kind);
    const offset = previous.ids.findIndex((oldId, i) => oldId === id && previous.kinds[i] === kindIndex);
    let end = offset;
    while (end >= 0 && previous.ids[end] === id && previous.kinds[end] === kindIndex) end++;
    const retained = previous.ids.length - (end - offset);
    if (retained === previous.ids.length && chunks.length === 0) return;

    const dims = previous.dims || chunks[0]?.length || 0;
    if (chunks.some(chunk => chunk.length !== dims)) throw new Error('Inconsistent search vector dimensions');
    const size = retained + chunks.length;
    const next: VectorMatrix = {
      dims, kinds: new Uint8Array(size), ids: new Float64Array(size),
      chunks: new Uint8Array(size), scales: new Float32Array(size), values: new Int8Array(size * dims),
    };
    const before = offset < 0 ? previous.ids.length : offset;
    const after = end < 0 ? previous.ids.length : end;
    for (const key of ['kinds', 'ids', 'chunks', 'scales'] as const) {
      next[key].set(previous[key].subarray(0, before));
      next[key].set(previous[key].subarray(after), before);
    }
    next.values.set(previous.values.subarray(0, before * dims));
    next.values.set(previous.values.subarray(after * dims), before * dims);
    chunks.forEach((chunk, index) => {
      const { values, scale } = quantizeInt8(chunk);
      const row = retained + index;
      next.kinds[row] = kindIndex;
      next.ids[row] = id;
      next.chunks[row] = index;
      next.scales[row] = scale;
      next.values.set(values, row * dims);
    });
    this.current = next;
  }

  remove(kind: DocKind, id: number): void {
    this.upsert(kind, id, []);
  }

  drop(): void {
    this.current = undefined;
    this.version = undefined;
  }
}
