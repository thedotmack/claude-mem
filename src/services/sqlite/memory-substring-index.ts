import { SQLiteError, type Database } from 'bun:sqlite';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { buildSubstringClause, substringTerms } from './search-query.js';

const TEXT_COLUMNS = ['title', 'subtitle', 'narrative', 'text', 'facts', 'concepts'];
const FILE_COLUMNS = ['files_read', 'files_modified'];
const METADATA_COLUMNS = ['project', 'type'];
const SUMMARY_COLUMNS = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes'];
const BATCH_SIZE = 64;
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

function body({ columns }: IndexSchema, alias: string): string {
  return columns(alias, true).map(column => `coalesce(${column}, '')`).join(" || ' ' || ");
}

function hasIndexSchema(db: Database, { index, cursor, triggers }: IndexSchema): boolean {
  return (db.query(`SELECT name FROM sqlite_master WHERE
    (type = 'table' AND name IN (?, ?)) OR (type = 'trigger' AND name IN (?, ?, ?))`)
    .all(index, cursor, ...triggers)).length === triggers.length + 2;
}

function indexIsComplete(db: Database, schema: IndexSchema): boolean {
  return hasIndexSchema(db, schema) && !!db.query(`SELECT 1 FROM ${schema.cursor} WHERE next_id IS NULL`).get();
}

function prepareIndex(db: Database, table: IndexedTable, schema: IndexSchema): void {
  if (hasIndexSchema(db, schema)) return;
  const { index, cursor, triggers, indexedColumns } = schema;
  const prepare = db.transaction(() => {
    if (hasIndexSchema(db, schema)) return;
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
      SELECT new.id, ${body(schema, 'new')} WHERE ${indexed('new')};`;
    const remove = `INSERT INTO ${index}(${index}, rowid, body)
      SELECT 'delete', old.id, ${body(schema, 'old')} WHERE ${indexed('old')};`;
    db.run(`
      CREATE TABLE ${cursor}(next_id INTEGER);
      INSERT INTO ${cursor} SELECT min(id) FROM ${table};
      CREATE TRIGGER ${triggers[0]} AFTER INSERT ON ${table} BEGIN ${insert} END;
      CREATE TRIGGER ${triggers[1]} AFTER DELETE ON ${table} BEGIN ${remove} END;
      CREATE TRIGGER ${triggers[2]} AFTER UPDATE OF ${indexedColumns.join(', ')}
      ON ${table} WHEN ${indexedColumns.map(column => `old.${column} IS NOT new.${column}`).join(' OR ')}
      BEGIN ${remove} ${insert} END;
    `);
  });
  indexWrite(db, prepare.immediate);
}

/** Fill the derived index in the existing initialization path, committing and yielding between batches. */
export async function ensureMemorySubstringIndex(db: Database, table: IndexedTable, signal?: AbortSignal): Promise<void> {
  const schema = INDEXES[table];
  const { index, cursor } = schema;
  if (signal?.aborted || indexIsComplete(db, schema)) return;
  let prepared = false;
  const buildBatch = db.transaction(() => {
    const firstId = db.query<{ next_id: bigint | null }, []>(
      `SELECT next_id FROM ${cursor}`,
    ).safeIntegers(true).get()!.next_id;
    if (firstId === null) return false;
    const next = db.query<{ id: bigint }, [bigint, number]>(
      `SELECT id FROM ${table} WHERE id >= ? ORDER BY id LIMIT 1 OFFSET ?`,
    ).safeIntegers(true).get(firstId, BATCH_SIZE)?.id;
    db.run(`INSERT INTO ${index}(rowid, body)
      SELECT row.id, ${body(schema, 'row')} FROM ${table} row WHERE row.id >= ? ${next === undefined ? '' : 'AND row.id < ?'}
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

export function indexedMemorySubstringClause(db: Database, table: IndexedTable, alias: string, query: string, viewerSearch = false) {
  const schema = INDEXES[table];
  const match = buildSubstringClause(query, schema.columns(alias, viewerSearch), viewerSearch);
  const candidates = viewerSearch && substringIndexMatch(query);
  if (!candidates || !indexIsComplete(db, schema)) return match;
  const { index } = schema;
  return {
    clause: `${alias}.id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?) AND ${match.clause}`,
    params: [candidates, ...match.params],
  };
}

/** Select candidates from up to three trigrams of a required term, then verify against the original fields. */
function substringIndexMatch(query: string): string | undefined {
  if (query.includes('\0')) return;
  let longest: string[] = [];
  for (const term of substringTerms(query)) {
    const characters = Array.from(term);
    if (characters.length > longest.length) longest = characters;
  }
  if (longest.length < 3) return;
  const last = longest.length - 3;
  const trigrams = new Set([0, Math.floor(last / 2), last].map(start => longest.slice(start, start + 3).join('')));
  return [...trigrams].map(trigram => `"${trigram.replace(/"/g, '""')}"`).join(' AND ');
}
