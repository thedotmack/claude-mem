import type { Database } from 'bun:sqlite';
import {
  loadVectorMatrix, refreshSearchIndexPages, searchIndexRevisions, type SearchIndexPages, type VectorMatrix,
} from '../sqlite/search-vectors.js';

export class VectorCache {
  private pages: SearchIndexPages<VectorMatrix> = new Map();
  private version: number | undefined;
  private matrices: VectorMatrix[] = [];

  constructor(private readonly db: Database, private readonly model: string) {}

  snapshot(): VectorMatrix[] {
    return this.db.transaction(() => {
      const version = searchIndexRevisions(this.db).vectors;
      if (this.version !== version) {
        this.pages = refreshSearchIndexPages(this.db, this.pages, page => page.vectors,
          page => loadVectorMatrix(this.db, this.model, page));
        this.matrices = [...this.pages.values()].map(page => page.value).filter(matrix => matrix.ids.length > 0);
        this.version = version;
      }
      return this.matrices;
    })();
  }

  drop(): void {
    this.pages.clear();
    this.matrices = [];
    this.version = undefined;
  }
}
