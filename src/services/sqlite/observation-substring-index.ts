import type { Database } from 'bun:sqlite';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { substringTerms } from './search-query.js';

export const OBSERVATION_SUBSTRING_INDEX = 'observation_substring_fts';
const TEXT_COLUMNS = ['title', 'subtitle', 'narrative', 'text', 'facts', 'concepts'];
const FILE_COLUMNS = ['files_read', 'files_modified'];
const METADATA_COLUMNS = ['project', 'type'];
const INDEXED_COLUMNS = ['id', ...TEXT_COLUMNS, ...METADATA_COLUMNS, ...FILE_COLUMNS];
const TRIGGERS = ['observation_substring_ai', 'observation_substring_ad', 'observation_substring_au'];
const CURSOR_TABLE = 'observation_substring_cursor';
const BATCH_SIZE = 64;
const INDEX_BUSY_TIMEOUT_MS = 50;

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

export function observationSubstringColumns(alias: string, viewerSearch: boolean): string[] {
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

function body(alias: string): string {
  return observationSubstringColumns(alias, true).map(column => `coalesce(${column}, '')`).join(" || ' ' || ");
}

function hasIndexSchema(db: Database): boolean {
  return (db.query(`SELECT name FROM sqlite_master WHERE
    (type = 'table' AND name IN (?, ?)) OR (type = 'trigger' AND name IN (?, ?, ?))`)
    .all(OBSERVATION_SUBSTRING_INDEX, CURSOR_TABLE, ...TRIGGERS)).length === TRIGGERS.length + 2;
}

export function hasObservationSubstringIndex(db: Database): boolean {
  return hasIndexSchema(db) && !!db.query(`SELECT 1 FROM ${CURSOR_TABLE} WHERE next_id IS NULL`).get();
}

function prepareIndex(db: Database): void {
  if (hasIndexSchema(db)) return;
  const prepare = db.transaction(() => {
    if (hasIndexSchema(db)) return;
    checkAndRaiseSchemaWriterStampInTransaction(db, LATEST_SCHEMA_VERSION);
    for (const trigger of TRIGGERS) db.run(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.run(`DROP TABLE IF EXISTS ${OBSERVATION_SUBSTRING_INDEX}`);
    db.run(`DROP TABLE IF EXISTS ${CURSOR_TABLE}`);
    db.run(`CREATE VIRTUAL TABLE ${OBSERVATION_SUBSTRING_INDEX} USING fts5(
      body, content='', tokenize='trigram', detail=none
    )`);
    // next_id is the first unindexed id, or NULL once all rows are covered.
    const indexed = (row: 'old' | 'new') => `(SELECT next_id IS NULL OR ${row}.id < next_id FROM ${CURSOR_TABLE})`;
    const insert = `INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(rowid, body)
      SELECT new.id, ${body('new')} WHERE ${indexed('new')};`;
    const remove = `INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(${OBSERVATION_SUBSTRING_INDEX}, rowid, body)
      SELECT 'delete', old.id, ${body('old')} WHERE ${indexed('old')};`;
    db.run(`
      CREATE TABLE ${CURSOR_TABLE}(next_id INTEGER);
      INSERT INTO ${CURSOR_TABLE} SELECT min(id) FROM observations;
      CREATE TRIGGER ${TRIGGERS[0]} AFTER INSERT ON observations BEGIN ${insert} END;
      CREATE TRIGGER ${TRIGGERS[1]} AFTER DELETE ON observations BEGIN ${remove} END;
      CREATE TRIGGER ${TRIGGERS[2]} AFTER UPDATE OF ${INDEXED_COLUMNS.join(', ')}
      ON observations WHEN ${INDEXED_COLUMNS.map(column => `old.${column} IS NOT new.${column}`).join(' OR ')}
      BEGIN ${remove} ${insert} END;
    `);
  });
  indexWrite(db, prepare.immediate);
}

/** Fill the derived index in the existing initialization path, committing and yielding between batches. */
export async function ensureObservationSubstringIndex(db: Database, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || hasObservationSubstringIndex(db)) return;
  prepareIndex(db);
  const buildBatch = db.transaction(() => {
    const cursor = db.query<{ next_id: bigint | null }, []>(
      `SELECT next_id FROM ${CURSOR_TABLE}`,
    ).safeIntegers(true).get()!.next_id;
    if (cursor === null) return false;
    const next = db.query<{ id: bigint }, [bigint, number]>(
      'SELECT id FROM observations WHERE id >= ? ORDER BY id LIMIT 1 OFFSET ?',
    ).safeIntegers(true).get(cursor, BATCH_SIZE)?.id;
    db.run(`INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(rowid, body)
      SELECT o.id, ${body('o')} FROM observations o WHERE o.id >= ? ${next === undefined ? '' : 'AND o.id < ?'}
      ORDER BY o.id`, next === undefined ? [cursor] : [cursor, next]);
    db.run(`UPDATE ${CURSOR_TABLE} SET next_id = ?`, [next ?? null]);
    return next !== undefined;
  });
  while (!signal?.aborted) {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (signal?.aborted || !indexWrite(db, buildBatch.immediate)) return;
  }
}

/** Select candidates from up to three trigrams of a required term. LIKE still verifies every term in the original fields. */
export function observationSubstringMatch(query: string): string | undefined {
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
