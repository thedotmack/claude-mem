import type { Database } from 'bun:sqlite';
import { DOC_KINDS, type DocKind } from '../vector/doc-kind.js';
import { eventLoopSlices } from '../vector/event-loop-slices.js';
import { quantizeInt8 } from '../vector/quantize.js';
import {
  SEARCH_DOCUMENT_FIELDS,
  REMOTE_INDEX_PREFIX,
  observationSearchText,
  promptSearchText,
  summarySearchText,
  textHash,
  type SearchDocumentFields,
} from '../vector/search-documents.js';
import { streamRows } from './stream-rows.js';
import { TOP_OF_MIND_PROJECT } from '../work-view/top-of-mind-lists.mjs';

const SEARCH_DOCUMENTS = {
  observation: { table: 'observations', render: observationSearchText },
  summary: { table: 'session_summaries', render: summarySearchText },
  prompt: { table: 'user_prompts', render: promptSearchText },
} satisfies { [Kind in DocKind]: { table: string; render: (row: SearchDocumentFields<Kind>) => string } };

type DocumentRow = { id: number } & SearchDocumentFields<DocKind>;

// Align pages with the document and vector primary keys. A committed write
// invalidates only the ID range that contains the rows it changed.
const PAGE_SHIFT = 8;
const PAGE_SIZE = 1 << PAGE_SHIFT;
export interface SearchIndexPage { kind: DocKind; page: number; documents: number; vectors: number }
export type SearchIndexPages<T> = Map<string, { kind: DocKind; page: number; revision: number; value: T }>;

export interface SearchDocument {
  kind: DocKind;
  id: number;
  text: string;
  textHash: string;
}

export function createSearchVectorsSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${DOC_KINDS.map(kind => `'${kind}'`).join(', ')})),
      doc_id INTEGER NOT NULL,
      chunk INTEGER NOT NULL,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      scale REAL NOT NULL,
      vector BLOB NOT NULL,
      text_hash TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (doc_kind, doc_id, chunk, model)
    ) WITHOUT ROWID
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS search_vector_failures (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${DOC_KINDS.map(kind => `'${kind}'`).join(', ')})),
      doc_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      error TEXT NOT NULL,
      failed_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (doc_kind, doc_id, model)
    ) WITHOUT ROWID
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS search_index_revisions (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      documents INTEGER NOT NULL,
      vectors INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO search_index_revisions VALUES (1, 0, 0);
  `);
  for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
    db.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_vectors_${action} AFTER ${action} ON search_vectors
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `);
    db.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_failures_${action} AFTER ${action} ON search_vector_failures
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `);
  }
  db.transaction(() => {
    const existing = db.query("SELECT 1 FROM sqlite_master WHERE name = 'search_index_pages'").get();
    db.run(`
      CREATE TABLE IF NOT EXISTS search_index_pages (
        kind TEXT NOT NULL, page INTEGER NOT NULL, documents INTEGER NOT NULL, vectors INTEGER NOT NULL,
        PRIMARY KEY (kind, page)
      ) WITHOUT ROWID
    `);
    if (!existing) {
      for (const kind of DOC_KINDS) {
        db.run(`INSERT INTO search_index_pages SELECT ?, id >> ${PAGE_SHIFT}, 0, 0
          FROM ${SEARCH_DOCUMENTS[kind].table} GROUP BY id >> ${PAGE_SHIFT}`, [kind]);
      }
      db.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${PAGE_SHIFT}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${PAGE_SHIFT}`);
    }
    const bumpPage = (kind: string, id: string, revision: 'documents' | 'vectors') => `
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${kind}, ${id} >> ${PAGE_SHIFT}, ${revision === 'documents' ? 1 : 0}, ${revision === 'vectors' ? 1 : 0})
      ON CONFLICT (kind, page) DO UPDATE SET ${revision} = ${revision} + 1;
    `;
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const rows = action === 'UPDATE' ? ['OLD', 'NEW'] : [action === 'INSERT' ? 'NEW' : 'OLD'];
      db.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${action} AFTER ${action} ON search_vectors
        BEGIN ${rows.map(row => bumpPage(`${row}.doc_kind`, `${row}.doc_id`, 'vectors')).join(' ')} END`);
      db.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${action} AFTER ${action} ON search_vector_failures
        BEGIN ${rows.map(row => bumpPage(`${row}.doc_kind`, `${row}.doc_id`, 'vectors')).join(' ')} END`);
      for (const kind of DOC_KINDS) {
        const { table } = SEARCH_DOCUMENTS[kind];
        const fields = ['id', ...SEARCH_DOCUMENT_FIELDS[kind]];
        const update = action === 'UPDATE'
          ? ` OF ${fields.join(', ')} ON ${table} WHEN ${fields.map(field => `NEW.${field} IS NOT OLD.${field}`).join(' OR ')}`
          : ` ON ${table}`;
        db.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${kind}_${action} AFTER ${action}${update}
          BEGIN ${rows.map(row => bumpPage(`'${kind}'`, `${row}.id`, 'documents')).join(' ')} END`);
      }
    }
  }).immediate();
  for (const kind of DOC_KINDS) {
    const { table } = SEARCH_DOCUMENTS[kind];
    const fields = ['id', ...SEARCH_DOCUMENT_FIELDS[kind]];
    const deleteVectors = `DELETE FROM search_vectors WHERE doc_kind = '${kind}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${kind}' AND doc_id = OLD.id;`;
    const bumpDocuments = 'UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;';
    const changedText = fields.map(field => `NEW.${field} IS NOT OLD.${field}`).join(' OR ');
    db.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${kind}_delete AFTER DELETE ON ${table}
      BEGIN ${deleteVectors} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${kind}_update
      AFTER UPDATE OF ${fields.join(', ')} ON ${table}
      WHEN ${changedText}
      BEGIN ${deleteVectors} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${kind}_delete AFTER DELETE ON ${table}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${kind}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${kind}_update
      AFTER UPDATE OF ${fields.join(', ')} ON ${table}
      WHEN ${changedText}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${kind}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${kind}_insert AFTER INSERT ON ${table}
      BEGIN ${bumpDocuments} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${kind}_delete AFTER DELETE ON ${table}
      BEGIN ${bumpDocuments} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${kind}_update
      AFTER UPDATE OF ${fields.join(', ')} ON ${table}
      WHEN ${changedText}
      BEGIN ${bumpDocuments} END;
    `);
  }
}

export function writeDocumentVectors(
  db: Database, kind: DocKind, id: number, model: string, hash: string, chunks: Float32Array[],
): void {
  const dims = chunks[0]?.length ?? 0;
  const vectors = chunks.map(chunk => {
    if (dims === 0 || chunk.length !== dims) throw new Error('Inconsistent search vector dimensions');
    const vector = quantizeInt8(chunk);
    if (!Number.isFinite(vector.scale)) throw new Error('Invalid search vector');
    return vector;
  });
  db.transaction(() => {
    db.query('DELETE FROM search_vectors WHERE doc_kind = ? AND doc_id = ? AND model = ?').run(kind, id, model);
    db.query('DELETE FROM search_vector_failures WHERE doc_kind = ? AND doc_id = ? AND model = ?').run(kind, id, model);
    const insert = db.query(`
      INSERT INTO search_vectors (doc_kind, doc_id, chunk, model, dims, scale, vector, text_hash, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    vectors.forEach(({ values, scale }, chunk) => insert.run(kind, id, chunk, model, dims, scale, values, hash, now));
  })();
}

export function quarantineSearchDocument(
  db: Database, kind: DocKind, id: number, model: string, hash: string, error: string,
): void {
  db.query(`
    INSERT INTO search_vector_failures (doc_kind, doc_id, model, text_hash, error, failed_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (doc_kind, doc_id, model) DO UPDATE SET
      text_hash = excluded.text_hash,
      error = excluded.error,
      failed_at_epoch = excluded.failed_at_epoch
  `).run(kind, id, model, hash, error.slice(0, 1000), Date.now());
}

export function countQuarantinedDocuments(db: Database, model: string): number {
  const row = db.query<{ count: number }, [string]>(
    'SELECT COUNT(*) AS count FROM search_vector_failures WHERE model = ?',
  ).get(model);
  return row?.count ?? 0;
}

// Match String.trim() so SQL can skip blank rows before applying LIMIT or COUNT.
const WHITESPACE = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)';

function hasSearchText(kind: DocKind): string {
  return SEARCH_DOCUMENT_FIELDS[kind].map(field => field === 'facts'
    ? `CASE WHEN json_valid(d.facts) THEN
         CASE json_type(d.facts)
           WHEN 'array' THEN EXISTS (SELECT 1 FROM json_each(d.facts)
             WHERE type = 'text' AND trim(value, ${WHITESPACE}) <> '')
           WHEN 'text' THEN trim(json_extract(d.facts, '$'), ${WHITESPACE}) <> ''
           ELSE trim(d.facts, ${WHITESPACE}) <> ''
         END
       ELSE trim(d.facts, ${WHITESPACE}) <> '' END`
    : `trim(d.${field}, ${WHITESPACE}) <> ''`,
  ).join(' OR ');
}

/**
 * Rows the vector index embeds: those with search text, less top of mind's
 * own records (shared/hidden-projects.ts), which are read in full by the
 * top-of-mind corpus and never searched by meaning.
 */
function isIndexable(kind: DocKind): string {
  return kind === 'observation'
    ? `(${hasSearchText(kind)}) AND d.project IS NOT '${TOP_OF_MIND_PROJECT}'`
    : `(${hasSearchText(kind)})`;
}

const HAS_VECTOR = `EXISTS (SELECT 1 FROM search_vectors v WHERE v.doc_kind = ? AND v.doc_id = d.id AND v.model = ?)`;
const HAS_FAILURE = `EXISTS (SELECT 1 FROM search_vector_failures f WHERE f.doc_kind = ? AND f.doc_id = d.id AND f.model = ?)`;

export function readSearchDocument(db: Database, kind: DocKind, id: number): SearchDocument | null {
  const { table, render } = SEARCH_DOCUMENTS[kind];
  const row = db.query<DocumentRow, [number]>(`
    SELECT id, ${SEARCH_DOCUMENT_FIELDS[kind].join(', ')} FROM ${table} WHERE id = ?
  `).get(id);
  if (!row) return null;
  const text = render(row);
  return text ? { kind, id, text, textHash: textHash(text) } : null;
}

/** Newest first, within one page of records when `page` is given. */
export function listDocumentsMissingVectors(
  db: Database, model: string, limit: number, page?: Pick<SearchIndexPage, 'kind' | 'page'>,
): SearchDocument[] {
  const missing: SearchDocument[] = [];
  const bounds = page ? [page.page * PAGE_SIZE, (page.page + 1) * PAGE_SIZE] : [];
  for (const kind of page ? [page.kind] : DOC_KINDS) {
    if (missing.length >= limit) break;
    const { table, render } = SEARCH_DOCUMENTS[kind];
    const rows = db.query<DocumentRow, [DocKind, string, DocKind, string, ...number[]]>(`
      SELECT id, ${SEARCH_DOCUMENT_FIELDS[kind].join(', ')} FROM ${table} d
      WHERE NOT ${HAS_VECTOR} AND NOT ${HAS_FAILURE} AND ${isIndexable(kind)} ${page ? 'AND id >= ? AND id < ?' : ''}
      ORDER BY id DESC LIMIT ?
    `).all(kind, model, kind, model, ...bounds, limit - missing.length);
    for (const row of rows) {
      const text = render(row);
      missing.push({ kind, id: row.id, text, textHash: textHash(text) });
    }
  }
  return missing;
}

export function listIndexedIds(db: Database, model: string, kind: DocKind, ids: number[]): Set<number> {
  return new Set(db.query<{ doc_id: number }, [DocKind, string, string]>(`
    SELECT DISTINCT doc_id FROM search_vectors
    WHERE doc_kind = ? AND model = ? AND doc_id IN (SELECT value FROM json_each(?))
  `).all(kind, model, JSON.stringify(ids)).map(row => row.doc_id));
}

export function countIndexed(
  db: Database, model: string, page?: SearchIndexPage,
): { indexed: number; quarantined: number; total: number } {
  const counts = { indexed: 0, quarantined: 0, total: 0 };
  const bounds = page ? [page.page * PAGE_SIZE, (page.page + 1) * PAGE_SIZE] : [];
  for (const kind of page ? [page.kind] : DOC_KINDS) {
    const { table } = SEARCH_DOCUMENTS[kind];
    const results = db.query<
      { indexed: number; quarantined: number; total: number },
      [DocKind, string, DocKind, string, ...number[]]
    >(`
      SELECT COALESCE(SUM(${HAS_VECTOR}), 0) AS indexed, COALESCE(SUM(${HAS_FAILURE}), 0) AS quarantined, COUNT(*) AS total
      FROM ${table} d WHERE ${isIndexable(kind)} ${page ? 'AND id >= ? AND id < ?' : ''}
    `).get(kind, model, kind, model, ...bounds)!;
    counts.indexed += results.indexed;
    counts.quarantined += results.quarantined;
    counts.total += results.total;
  }
  return counts;
}

function readSearchIndexPages(db: Database): SearchIndexPage[] {
  return db.query<SearchIndexPage, []>('SELECT * FROM search_index_pages').all();
}

/**
 * Load the pages that are new or changed, and let other work run in between.
 * A first read of 200,000 records would otherwise hold every request for about
 * 0.3 s. Call refreshSearchIndexPages afterwards: it then loads only pages that
 * changed meanwhile.
 */
export async function warmSearchIndexPages<T>(
  db: Database, pages: SearchIndexPages<T>, revision: (page: SearchIndexPage) => number,
  load: (page: SearchIndexPage) => T, stopped: () => boolean = () => false,
): Promise<void> {
  const changed = readSearchIndexPages(db)
    .filter(page => pages.get(`${page.kind}:${page.page}`)?.revision !== revision(page));
  const nextSlice = eventLoopSlices();
  for (const page of changed) {
    if (stopped()) return;
    pages.set(`${page.kind}:${page.page}`, { kind: page.kind, page: page.page, revision: revision(page), value: load(page) });
    await nextSlice();
  }
}

/** Call inside the same read transaction as the aggregate revision check. */
export function refreshSearchIndexPages<T>(
  db: Database, previous: SearchIndexPages<T>, revision: (page: SearchIndexPage) => number,
  load: (page: SearchIndexPage) => T,
): SearchIndexPages<T> {
  const next: SearchIndexPages<T> = new Map();
  for (const page of readSearchIndexPages(db)) {
    const key = `${page.kind}:${page.page}`;
    const cached = previous.get(key);
    const version = revision(page);
    next.set(key, cached?.revision === version ? cached : { kind: page.kind, page: page.page, revision: version, value: load(page) });
  }
  return next;
}

export interface VectorMatrix {
  dims: number;
  kinds: Uint8Array;
  ids: Float64Array;
  chunks: Uint32Array;
  scales: Float32Array;
  values: Int8Array;
}

/** Visible across connections only when the source write commits. */
export function searchIndexRevisions(db: Database): { documents: number; vectors: number } {
  const revisions = db.query<{ documents: number; vectors: number }, []>(
    'SELECT documents, vectors FROM search_index_revisions WHERE id = 1',
  ).get();
  if (!revisions) throw new Error('Search index revision row is missing');
  return revisions;
}

interface VectorRow {
  doc_id: number;
  chunk: number;
  dims: number;
  scale: number;
  vector: Uint8Array;
}

export function loadVectorMatrix(db: Database, model: string, page?: SearchIndexPage): VectorMatrix {
  return db.transaction(() => {
    const boundsSql = page ? 'AND doc_id >= ? AND doc_id < ?' : '';
    const bounds = page ? [page.page * PAGE_SIZE, (page.page + 1) * PAGE_SIZE] : [];
    const size = db.query<{ size: number; dims: number }, [string, ...Array<string | number>]>(`
      SELECT COUNT(*) AS size, COALESCE(MAX(dims), 0) AS dims FROM search_vectors WHERE model = ?
      ${page ? 'AND doc_kind = ?' : ''} ${boundsSql}
    `).get(model, ...(page ? [page.kind, ...bounds] : []))!;
    const { dims } = size;
    const kinds = new Uint8Array(size.size);
    const ids = new Float64Array(size.size);
    const chunks = new Uint32Array(size.size);
    const scales = new Float32Array(size.size);
    const values = new Int8Array(size.size * dims);
    const query = db.query<VectorRow, [DocKind, string, ...number[]]>(`
      SELECT doc_id, chunk, dims, scale, vector FROM search_vectors
      WHERE doc_kind = ? AND model = ? ${boundsSql} ORDER BY doc_id, chunk
    `);
    let index = 0;
    for (const kind of page ? [page.kind] : DOC_KINDS) {
      const kindIndex = DOC_KINDS.indexOf(kind);
      for (const row of streamRows(query, kind, model, ...bounds) as Iterable<VectorRow>) {
        if (row.dims !== dims || row.vector.byteLength !== dims) throw new Error('Invalid stored search vector dimensions');
        kinds[index] = kindIndex;
        ids[index] = row.doc_id;
        chunks[index] = row.chunk;
        scales[index] = row.scale;
        values.set(new Int8Array(row.vector.buffer, row.vector.byteOffset, dims), index * dims);
        index++;
      }
    }
    return { dims, kinds, ids, chunks, scales, values };
  })();
}

/** By page, because one statement over 200,000 vectors held the event loop for 4.7 s. */
export function deleteVectorsForOtherModels(db: Database, model: string, page: Pick<SearchIndexPage, 'kind' | 'page'>): number {
  let deleted = 0;
  const where = `WHERE doc_kind = ? AND doc_id >= ? AND doc_id < ? AND model <> ?
    AND model NOT GLOB ?`;
  const bounds = [page.kind, page.page * PAGE_SIZE, (page.page + 1) * PAGE_SIZE, model, `${REMOTE_INDEX_PREFIX}*`] as const;
  for (const table of ['search_vector_failures', 'search_vectors']) {
    // Look first: a delete takes the write lock even when it finds nothing.
    if (db.query(`SELECT 1 FROM ${table} ${where} LIMIT 1`).get(...bounds)) {
      deleted += db.query(`DELETE FROM ${table} ${where}`).run(...bounds).changes;
    }
  }
  return deleted;
}

/** Give every quarantined document another try. */
export function clearQuarantinedDocuments(db: Database, model: string): void {
  db.query('DELETE FROM search_vector_failures WHERE model = ?').run(model);
}
