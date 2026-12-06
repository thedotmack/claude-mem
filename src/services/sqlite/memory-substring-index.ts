import { SQLiteError, type Database, type SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { buildSubstringClause, substringTerms, viewerRecordIdText } from './search-query.js';
import { pageMatchingRows } from './stream-rows.js';

const TEXT_COLUMNS = ['title', 'subtitle', 'narrative', 'text', 'facts', 'concepts'];
const FILE_COLUMNS = ['files_read', 'files_modified'];
const METADATA_COLUMNS = ['project', 'type'];
const SUMMARY_COLUMNS = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes'];
const BATCH_SIZE = 64;
const BATCH_BYTES = 1024n * 1024n;
const INDEX_BUSY_TIMEOUT_MS = 50;
const BUSY_YIELD_MS = 250;

function indexWrite<T>(db: Database, write: () => T): T {
  // These optional writes run on the worker's event loop. Limit waits for
  // another connection and restore the ordinary timeout before yielding.
  const { timeout } = db.query<{ timeout: number }, []>('PRAGMA busy_timeout').get()!;
  db.run(`PRAGMA busy_timeout = ${INDEX_BUSY_TIMEOUT_MS}`);
  try {
    return write();
  } finally {
    db.run(`PRAGMA busy_timeout = ${timeout}`);
  }
}

function observationSubstringColumns(alias: string, viewerSearch: boolean): string[] {
  const text = TEXT_COLUMNS.map(column => `${alias}.${column}`);
  if (!viewerSearch) return text;
  // Match the card's decoded strings, including legacy plain-text paths.
  const files = FILE_COLUMNS.map(column => {
    const field = `${alias}.${column}`;
    return `CASE WHEN json_valid(${field}) THEN
      (SELECT group_concat(value, ' ') FROM json_each(${field}) WHERE type = 'text'
        AND json_type(${field}) IN ('array', 'text'))
      ELSE ${field} END`;
  });
  return [...text, ...METADATA_COLUMNS.map(column => `${alias}.${column}`), ...files];
}

function summarySubstringColumns(alias: string, viewerSearch: boolean): string[] {
  const columns = SUMMARY_COLUMNS.map(column => `${alias}.${column}`);
  return viewerSearch ? [...columns, `${alias}.project`] : columns;
}

function substringIndex(prefix: string, indexedColumns: string[], columns: typeof observationSubstringColumns) {
  return {
    index: `${prefix}_substring_fts`,
    cursor: `${prefix}_substring_cursor`,
    bodyVersion: createHash('sha256').update(JSON.stringify([body(columns, 'row'), indexedColumns])).digest('hex'),
    triggers: [`${prefix}_substring_ai`, `${prefix}_substring_ad`, `${prefix}_substring_au`],
    indexedColumns: ['id', ...indexedColumns],
    columns,
  };
}

const INDEXES = {
  observations: substringIndex('observation', [...TEXT_COLUMNS, ...METADATA_COLUMNS, ...FILE_COLUMNS], observationSubstringColumns),
  session_summaries: substringIndex('summary', [...SUMMARY_COLUMNS, 'project'], summarySubstringColumns),
};
type IndexedTable = keyof typeof INDEXES;
type IndexSchema = (typeof INDEXES)[IndexedTable];

function body(columns: typeof observationSubstringColumns, alias: string): string {
  return columns(alias, true).map(column => `coalesce(${column}, '')`).join(" || ' ' || ");
}

function readIndexCursor(db: Database, { index, cursor, bodyVersion, triggers }: IndexSchema) {
  // Older databases may have a cursor without a body version.
  const objects = db.query(`SELECT name FROM sqlite_master WHERE
    (type = 'table' AND (name = ? OR (name = ? AND EXISTS (
      SELECT 1 FROM pragma_table_info(?) WHERE name = 'body_version'
    )))) OR (type = 'trigger' AND name IN (?, ?, ?))`).all(index, cursor, cursor, ...triggers);
  if (objects.length !== triggers.length + 2) return null;
  return db.query<{ next_id: bigint | null }, [string]>(
    `SELECT next_id FROM ${cursor} WHERE body_version = ?`,
  ).safeIntegers(true).get(bodyVersion);
}

function indexIsComplete(db: Database, schema: IndexSchema): boolean {
  return readIndexCursor(db, schema)?.next_id === null;
}

function prepareIndex(db: Database, table: IndexedTable, schema: IndexSchema): void {
  if (readIndexCursor(db, schema)) return;
  const { index, cursor, bodyVersion, triggers, indexedColumns, columns } = schema;
  const prepare = db.transaction(() => {
    if (readIndexCursor(db, schema)) return;
    checkAndRaiseSchemaWriterStampInTransaction(db, LATEST_SCHEMA_VERSION);
    for (const trigger of triggers) db.run(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.run(`DROP TABLE IF EXISTS ${index}`);
    db.run(`DROP TABLE IF EXISTS ${cursor}`);
    db.run(`CREATE VIRTUAL TABLE ${index} USING fts5(
      body, content='', tokenize='trigram', detail=none
    )`);
    // next_id is the first unindexed id, or NULL once all rows are covered.
    const indexed = (row: 'old' | 'new') => `(SELECT next_id IS NULL OR ${row}.id < next_id FROM ${cursor})`;
    const insert = `INSERT INTO ${index}(rowid, body)
      SELECT new.id, ${body(columns, 'new')} WHERE ${indexed('new')};`;
    const remove = `INSERT INTO ${index}(${index}, rowid, body)
      SELECT 'delete', old.id, ${body(columns, 'old')} WHERE ${indexed('old')};`;
    db.run(`
      CREATE TABLE ${cursor}(next_id INTEGER, body_version TEXT NOT NULL);
      CREATE TRIGGER ${triggers[0]} AFTER INSERT ON ${table} BEGIN ${insert} END;
      CREATE TRIGGER ${triggers[1]} AFTER DELETE ON ${table} BEGIN ${remove} END;
      CREATE TRIGGER ${triggers[2]} AFTER UPDATE OF ${indexedColumns.join(', ')}
      ON ${table} WHEN ${indexedColumns.map(column => `old.${column} IS NOT new.${column}`).join(' OR ')}
      BEGIN ${remove} ${insert} END;
    `);
    db.run(`INSERT INTO ${cursor} SELECT min(id), ? FROM ${table}`, [bodyVersion]);
  });
  indexWrite(db, prepare.immediate);
}

/** Fill the derived index in the existing initialization path, committing and yielding between batches. */
export async function ensureMemorySubstringIndex(db: Database, table: IndexedTable, signal?: AbortSignal): Promise<void> {
  const schema = INDEXES[table];
  const { index, cursor } = schema;
  if (signal?.aborted || indexIsComplete(db, schema)) return;
  // The stored fields bound the decoded body, plus its separating spaces.
  // Read at most one row past the batch, including on older SQLite.
  const fields = schema.indexedColumns.slice(1);
  const bytes = fields.map(column => `coalesce(length(CAST(${column} AS BLOB)), 0)`).join(' + ');
  const selectRow = `SELECT id, ${bytes} + ${fields.length - 1} AS bytes FROM ${table} WHERE id`;
  type RowSize = { id: bigint; bytes: bigint };
  const firstRow = db.query<RowSize, [bigint]>(`${selectRow} >= ? ORDER BY id LIMIT 1`).safeIntegers(true);
  const nextRow = db.query<RowSize, [bigint]>(`${selectRow} > ? ORDER BY id LIMIT 1`).safeIntegers(true);
  let prepared = false;
  const buildBatch = db.transaction(() => {
    const firstId = readIndexCursor(db, schema)?.next_id;
    if (firstId == null) return false;
    let row = firstRow.get(firstId);
    let batchBytes = 0n;
    for (let count = 0; row && count < BATCH_SIZE; count++) {
      batchBytes += row.bytes;
      if (count > 0 && batchBytes > BATCH_BYTES) break;
      row = nextRow.get(row.id);
    }
    const next = row?.id;
    db.run(`INSERT INTO ${index}(rowid, body)
      SELECT row.id, ${body(schema.columns, 'row')} FROM ${table} row WHERE row.id >= ? ${next === undefined ? '' : 'AND row.id < ?'}
      ORDER BY row.id`, next === undefined ? [firstId] : [firstId, next]);
    db.run(`UPDATE ${cursor} SET next_id = ?`, [next ?? null]);
    return next !== undefined;
  });
  while (!signal?.aborted) {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (signal?.aborted) return;
    try {
      if (!prepared) {
        prepareIndex(db, table, schema);
        prepared = true;
      }
      if (!indexWrite(db, buildBatch.immediate)) return;
    } catch (error) {
      if (!(error instanceof SQLiteError) || !error.code?.match(/^SQLITE_BUSY(?:_|$)/u)) throw error;
      // The transaction left the cursor in place. Give the other writer a turn before the next batch.
      await new Promise<void>(resolve => setTimeout(resolve, BUSY_YIELD_MS));
    }
  }
}

export interface MemorySubstringMatch {
  clause: string;
  params: string[];
  recheck?: { fields: string; terms: string[] };
}

export function memorySubstringMatch(query: string, columns: string[], viewerSearch: boolean): MemorySubstringMatch {
  if (!viewerSearch || viewerRecordIdText(query) !== undefined) {
    return buildSubstringClause(query, columns, viewerSearch);
  }
  const lowerQuery = query.toLowerCase();
  const terms = substringTerms(lowerQuery);
  return {
    clause: '1',
    params: [],
    recheck: {
      fields: `json_array(${columns.map(column => `CAST(${column} AS TEXT)`).join(', ')})`,
      terms: terms.length ? terms : [lowerQuery],
    },
  };
}

export function substringRecheckProjection(match: MemorySubstringMatch, alreadyMatched = '0'): string {
  return match.recheck
    ? `, CASE WHEN NOT (${alreadyMatched}) THEN ${match.recheck.fields} END AS substring_fields`
    : '';
}

export function pageMemorySubstringMatches<T>(
  db: Database, sql: string, params: SQLQueryBindings[], match: MemorySubstringMatch, limit: number, offset: number,
): T[] {
  if (!match.recheck) return db.prepare<T, SQLQueryBindings[]>(`${sql} LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const { terms } = match.recheck;
  return pageMatchingRows<T & { substring_fields?: string | null }>(db.prepare(sql), params, row => {
    const { substring_fields: fields } = row;
    // A NULL projection marks a result that has already matched the whole-word FTS leg.
    delete row.substring_fields;
    if (fields == null) return true;
    const lowerFields = (JSON.parse(fields) as (string | null)[]).map(field => field?.toLowerCase() ?? '');
    return terms.every(term => lowerFields.some(field => field.includes(term)));
  }, { limit, offset });
}

export function indexedMemorySubstringClause(db: Database, table: IndexedTable, alias: string, query: string, viewerSearch = false): MemorySubstringMatch {
  const schema = INDEXES[table];
  const match = memorySubstringMatch(query, schema.columns(alias, viewerSearch), viewerSearch);
  const candidates = viewerSearch && substringIndexMatch(match.recheck?.terms ?? substringTerms(query));
  if (!candidates || !indexIsComplete(db, schema)) return match;
  const { index } = schema;
  return {
    ...match,
    clause: `${alias}.id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?) AND ${match.clause}`,
    params: [candidates, ...match.params],
  };
}

/** Select candidates from up to three trigrams of a required term, then verify against the original fields. */
function substringIndexMatch(terms: string[]): string | undefined {
  let longest: string[] = [];
  for (const term of terms) {
    // JS lowercases U+0130 to i plus a combining dot. A trigram crossing that
    // expansion need not have three characters in the stored text.
    for (const run of term.split(/[\0\u0307]/u)) {
      const characters = Array.from(run);
      if (characters.length > longest.length) longest = characters;
    }
  }
  if (longest.length < 3) return;
  const last = longest.length - 3;
  const trigrams = new Set([0, Math.floor(last / 2), last].map(start => longest.slice(start, start + 3).join('')));
  return [...trigrams].map(trigramMatch).join(' AND ');
}

let lowercaseSources: Map<string, string[]> | undefined;

function buildLowercaseSources(): Map<string, string[]> {
  // Capital sigma also lowercases to final sigma in context.
  const sources = new Map<string, string[]>([['ς', ['Σ']]]);
  // SQLite's case table predates some of the pairs supported by JavaScript.
  // Include raw variants so the index is a superset even for those pairs.
  const offsets = Array.from({ length: 0x1000 }, (_, index) => index);
  for (let base = 0; base < 0x110000; base += offsets.length) {
    const chunk = String.fromCodePoint(...offsets.map(offset => base + offset));
    for (const source of chunk.matchAll(/\p{Changes_When_Lowercased}/gu)) {
      const character = source[0];
      const lower = character.toLowerCase();
      sources.set(lower, [...(sources.get(lower) ?? []), character]);
    }
  }
  return sources;
}

function trigramMatch(trigram: string): string {
  const [firstLetters, secondLetters, thirdLetters] = Array.from(trigram, (character, index) => {
    // SQLite already folds ASCII (and the Kelvin sign). A final 'i' can
    // also be the first half of the expansion of U+0130.
    if (character === 'i' && index === 2) return ['i', 'İ'];
    if (!/[^\x00-\x7f]/u.test(character) || !/\p{Cased}/u.test(character)) return [character];
    lowercaseSources ??= buildLowercaseSources();
    return [character, ...(lowercaseSources.get(character) ?? [])];
  });
  const alternatives = firstLetters.flatMap(first => secondLetters.flatMap(second =>
    thirdLetters.map(third => `"${(first + second + third).replace(/"/g, '""')}"`)));
  return alternatives.length === 1 ? alternatives[0] : `(${alternatives.join(' OR ')})`;
}
