import { SQLiteError, type Database, type SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { buildSubstringClause, substringTerms, viewerRecordIdText } from './search-query.js';
import { pageMatchingRows } from './stream-rows.js';

const TEXT_COLUMNS = ['title', 'subtitle', 'narrative', 'text'];
const DETAIL_LIST_COLUMNS = ['facts', 'concepts'];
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

function decodeStringList(field: string, entry: (value: string) => string): string {
  // Mirror parseStoredStringList. json_each unwraps a string scalar as a single
  // entry, and CASE keeps malformed legacy text out of the JSON functions.
  // SQLite can accept a JSON prefix followed by a literal NUL and more text.
  // Blank entries the card drops are kept: query terms never contain
  // whitespace, so they cannot change a match, and trimming each entry made
  // decoding these lists 1.2-1.5x slower on the unindexed path.
  return `CASE WHEN json_valid(${field}) AND instr(${field}, char(0)) = 0 THEN
    CASE WHEN json_type(${field}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(${entry('value')}, ' ') FROM json_each(${field}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${entry(field)} END`;
}

function decodedStringList(field: string): string {
  return decodeStringList(field, value => value);
}

/** The viewer Files section shows forward slashes; keep both spellings searchable. */
function decodedFileList(field: string): string {
  return decodeStringList(field, value =>
    `CASE WHEN instr(${value}, '\\') > 0 THEN ${value} || ' ' || replace(${value}, '\\', '/') ELSE ${value} END`);
}

/**
 * A list as the index stores it: the decoded strings, plus the raw JSON when it
 * is an object or has an entry that is not a string. Agent searches match the raw
 * column, so without it a legacy value such as [{"key":"value"}] or
 * {"key":"value"} would be missing from the candidates.
 */
function indexedStringList(field: string): string {
  return `CASE WHEN json_valid(${field}) AND instr(${field}, char(0)) = 0 AND json_type(${field}) <> 'null'
    AND (json_type(${field}) = 'object' OR EXISTS (SELECT 1 FROM json_each(${field}) WHERE type <> 'text'))
    THEN ${decodedStringList(field)} || ' ' || ${field} ELSE ${decodedStringList(field)} END`;
}

function observationIndexColumns(alias: string): string[] {
  const lists = new Map(DETAIL_LIST_COLUMNS.map(column => [decodedStringList(`${alias}.${column}`), indexedStringList(`${alias}.${column}`)]));
  return observationSubstringColumns(alias, true).map(column => lists.get(column) ?? column);
}

function observationSubstringColumns(alias: string, viewerSearch: boolean): string[] {
  const text = TEXT_COLUMNS.map(column => `${alias}.${column}`);
  const details = DETAIL_LIST_COLUMNS.map(column => `${alias}.${column}`);
  if (!viewerSearch) return [...text, ...details];
  // All viewer matching paths use decoded strings and retain legacy raw values.
  return [...text, ...details.map(decodedStringList), ...METADATA_COLUMNS.map(column => `${alias}.${column}`),
    ...FILE_COLUMNS.map(column => decodedFileList(`${alias}.${column}`))];
}

function summarySubstringColumns(alias: string, viewerSearch: boolean): string[] {
  const columns = SUMMARY_COLUMNS.map(column => `${alias}.${column}`);
  return viewerSearch ? [...columns, `${alias}.project`] : columns;
}

function substringIndex(
  prefix: string, indexedColumns: string[], columns: typeof observationSubstringColumns,
  bodyColumns: (alias: string) => string[] = alias => columns(alias, true),
) {
  return {
    index: `${prefix}_substring_fts`,
    cursor: `${prefix}_substring_cursor`,
    bodyVersion: createHash('sha256').update(JSON.stringify([body(bodyColumns, 'row'), indexedColumns])).digest('hex'),
    triggers: [`${prefix}_substring_ai`, `${prefix}_substring_ad`, `${prefix}_substring_au`],
    indexedColumns: ['id', ...indexedColumns],
    columns,
    bodyColumns,
  };
}

const INDEXES = {
  observations: substringIndex('observation', [...TEXT_COLUMNS, ...DETAIL_LIST_COLUMNS, ...METADATA_COLUMNS, ...FILE_COLUMNS], observationSubstringColumns, observationIndexColumns),
  session_summaries: substringIndex('summary', [...SUMMARY_COLUMNS, 'project'], summarySubstringColumns),
};
type IndexedTable = keyof typeof INDEXES;
type IndexSchema = (typeof INDEXES)[IndexedTable];

function body(columns: (alias: string) => string[], alias: string): string {
  const text = columns(alias).map(column => `coalesce(${column}, '')`).join(" || ' ' || ");
  // Older FTS5 trigram tokenizers stop at NUL, hiding even the following fields.
  // SQLite replace() cannot match a raw NUL. Protect literal backslashes before
  // replacing escaped NULs in the index copy. Searches recheck the original row.
  return String.raw`(SELECT CASE WHEN instr(value, char(0)) THEN
    json_extract(replace(replace(json_quote(value), '\\', '\u005c'), '\u0000', ' '), '$')
    ELSE value END FROM (SELECT ${text} AS value))`;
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
  const { index, cursor, bodyVersion, triggers, indexedColumns, bodyColumns } = schema;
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
      SELECT new.id, ${body(bodyColumns, 'new')} WHERE ${indexed('new')};`;
    const remove = `INSERT INTO ${index}(${index}, rowid, body)
      SELECT 'delete', old.id, ${body(bodyColumns, 'old')} WHERE ${indexed('old')};`;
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
      SELECT row.id, ${body(schema.bodyColumns, 'row')} FROM ${table} row WHERE row.id >= ? ${next === undefined ? '' : 'AND row.id < ?'}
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
  requiresLiteralMatch?: boolean;
  recheck?: { columns: string[]; terms: string[] };
}

const MASKED_LIKE_CHARACTER = /[ik]|(?=[^\x00-\x7f])\p{Cased}/u;
const SUBSTRING_BREAK = /[\0\u0307]/u;
const NON_ASCII = /[^\x00-\x7f]/u;

export function foldSubstring(value: string): string {
  return value.toLowerCase().replace(/ς/gu, 'σ');
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

const CASED_NON_ASCII = /(?=[^\x00-\x7f])\p{Cased}/u;

/** True when SQLite's ASCII-only LIKE cannot decide the case of a letter in the query. */
export function hasUnicodeCase(text: string): boolean {
  return CASED_NON_ASCII.test(text);
}

export function memorySubstringMatch(query: string, columns: string[], viewerSearch: boolean): MemorySubstringMatch {
  // Plain ASCII queries keep the cheap LIKE. A non-ASCII letter needs the
  // Unicode fold, which LIKE and lower() lack, for viewer and agent searches alike.
  const plain = viewerSearch ? viewerRecordIdText(query) !== undefined : !hasUnicodeCase(query);
  return plain ? buildSubstringClause(query, columns, viewerSearch) : foldedSubstringMatch(query, columns);
}

export function foldedSubstringMatch(query: string, columns: string[]): MemorySubstringMatch {
  const folded = foldSubstring(query);
  const terms = substringTerms(folded);
  if (terms.length === 0) terms.push(folded);

  const needsRecheck = terms.some(term => MASKED_LIKE_CHARACTER.test(term) || SUBSTRING_BREAK.test(term));
  const params: string[] = [];
  const groups = terms.flatMap(term => {
    // U+0130 can account for both an i and the following dot. A run on
    // either side is still required. Use the longest run to bound SQL size.
    const run = term.split(SUBSTRING_BREAK).reduce((longest, part) => part.length > longest.length ? part : longest, '');
    if (!run) return [];
    const masked = Array.from(run, character => MASKED_LIKE_CHARACTER.test(character) ? '_' : escapeLike(character)).join('');
    const unicodeAnchor = Array.from(run).find(character => NON_ASCII.test(character) && MASKED_LIKE_CHARACTER.test(character));
    const variants = unicodeAnchor ? caseSources(unicodeAnchor) : [];
    const firstByte = variants.length ? Buffer.from(variants[0])[0] : undefined;
    const sharedByte = firstByte !== undefined && variants.every(variant => Buffer.from(variant)[0] === firstByte)
      ? firstByte.toString(16).padStart(2, '0') : undefined;
    const specialAsciiSources = [run.includes('i') ? 'İ' : '', run.includes('k') ? 'K' : ''].filter(Boolean);

    return [`(${columns.map(column => {
      const likeSql = `${column} LIKE ? ESCAPE '\\'`;
      const bytes = `CAST(${column} AS BLOB)`;
      // LIKE stops at an embedded NUL. Keep those rows eligible in SQL.
      const hasNul = `instr(${bytes}, CAST(char(0) AS BLOB)) > 0`;
      if (unicodeAnchor) {
        // A LIKE made of underscores has no selective literal. Require a
        // raw case variant of one letter, even when the field contains NUL.
        // A shared UTF-8 lead byte cheaply rejects ASCII fields.
        const byteGuard = sharedByte
          ? `(length(CAST('a' AS BLOB)) <> 1 OR instr(${bytes}, X'${sharedByte}') > 0) AND ` : '';
        const rawCase = variants.map(() => `instr(${bytes}, CAST(? AS BLOB)) > 0`).join(' OR ');
        params.push(...variants, `%${masked}%`);
        return `(${byteGuard}(${rawCase}) AND (${likeSql} OR ${hasNul}))`;
      }
      // Use a literal substring test so a NUL in the field doesn't hide it.
      // UTF-8 can use the faster byte search without matching inside a character.
      const literal = `CASE WHEN length(CAST('a' AS BLOB)) = 1
        THEN instr(CAST(lower(${column}) AS BLOB), CAST(? AS BLOB))
        ELSE instr(lower(${column}), ?) END > 0`;
      params.push(run, run);
      if (specialAsciiSources.length === 0) return literal;

      // Use the relaxed pattern only on fields with an i/k case variant
      // outside SQLite's ASCII fold.
      const special = specialAsciiSources.map(() => `instr(${bytes}, CAST(? AS BLOB)) > 0`).join(' OR ');
      params.push(...specialAsciiSources, `%${masked}%`);
      return `${literal} OR ((${special}) AND (${likeSql} OR ${hasNul}))`;
    }).join(' OR ')})`];
  });
  return {
    clause: groups.length ? groups.join(' AND ') : '1',
    params,
    requiresLiteralMatch: /[%_\\]/u.test(query),
    recheck: needsRecheck ? { columns, terms } : undefined,
  };
}

interface MatchPageQuery {
  idsSql: string;
  params: SQLQueryBindings[];
  source: string;
  alias: string;
  projection: string;
  existenceProbe?: { sql: string; params: SQLQueryBindings[] };
}

interface MatchCandidate {
  id: bigint;
  already_matched?: bigint;
}

export function pageMemorySubstringMatches<T>(
  db: Database, query: MatchPageQuery, match: MemorySubstringMatch, limit: number, offset: number,
): { rows: T[]; hasMatches: boolean } {
  const { idsSql, params, source, alias, projection, existenceProbe } = query;
  const byId = `FROM ${source} WHERE ${alias}.id = ?`;
  // Candidate selection, rechecks and page hydration share one read snapshot.
  return db.transaction(() => {
    let hasMatches = false;
    let candidates: MatchCandidate[];
    if (match.recheck) {
      const { columns, terms } = match.recheck;
      const fields = db.query<unknown, [bigint]>(`SELECT ${columns.map(column => `CAST(${column} AS TEXT)`).join(', ')} ${byId}`);
      candidates = pageMatchingRows<MatchCandidate>(db.prepare(idsSql).safeIntegers(true), params, candidate => {
        if (!candidate.already_matched) {
          const folded = (fields.values(candidate.id)[0] as (string | null)[]).map(field => foldSubstring(field ?? ''));
          if (!terms.every(term => folded.some(field => field.includes(term)))) return false;
        }
        hasMatches = true;
        return true;
      }, limit === 0 && offset > 0 ? { limit: 1 } : { limit, offset });
    } else {
      const page = db.prepare<MatchCandidate, SQLQueryBindings[]>(`${idsSql} LIMIT ? OFFSET ?`).safeIntegers(true);
      try {
        candidates = page.all(...params, limit, offset);
      } finally {
        page.finalize();
      }
      hasMatches = candidates.length > 0;
      if (!hasMatches && offset > 0 && existenceProbe) {
        // SQL OFFSET hides skipped matches. Probe without sorting or merging.
        hasMatches = Boolean(db.query<{ found: number }, SQLQueryBindings[]>(existenceProbe.sql)
          .get(...existenceProbe.params)?.found);
      }
    }
    if (limit === 0 || candidates.length === 0) return { rows: [], hasMatches };
    const ids = JSON.stringify(candidates.map(({ id }) => String(id)));
    const page = db.query<T & { page_index?: number }, [string]>(`
      SELECT ${projection}, page.key AS page_index
      FROM json_each(?) page CROSS JOIN ${source}
      WHERE ${alias}.id = CAST(page.value AS INTEGER)
    `).all(ids);
    const rows: T[] = [];
    for (const row of page) {
      rows[row.page_index!] = row;
      delete row.page_index;
    }
    return { rows, hasMatches };
  })();
}

export function indexedMemorySubstringClause(db: Database, table: IndexedTable, alias: string, query: string, viewerSearch = false): MemorySubstringMatch {
  const schema = INDEXES[table];
  const match = memorySubstringMatch(query, schema.columns(alias, viewerSearch), viewerSearch);
  if (!viewerSearch && table === 'observations') {
    const anchors = substringTerms(query).filter(term => /^[a-z0-9]{3,}$/i.test(term))
      .sort((a, b) => b.length - a.length).slice(0, 3);
    if (anchors.length === 0 || !indexIsComplete(db, schema)) return match;
    const candidates = anchors.map(term => substringIndexMatch([term.toLowerCase()])).join(' AND ');

    // This search matches the raw facts and concepts. The index holds their
    // decoded strings, and the raw JSON of a list with any other entry, so no
    // table read is needed to find candidates. The original clause verifies
    // every term. A raw match on the letters of a JSON escape alone (`nfoo` in
    // "\nfoo") is not a word anyone stored and is not a candidate.
    const { index } = schema;
    return {
      ...match,
      clause: `${alias}.id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?) AND (${match.clause})`,
      params: [candidates, ...match.params],
    };
  }
  const candidates = viewerSearch && substringIndexMatch(match.recheck?.terms ?? substringTerms(foldSubstring(query)));
  if (!candidates || !indexIsComplete(db, schema)) return match;
  const { index } = schema;
  const indexed = `${alias}.id IN (SELECT rowid FROM ${index} WHERE ${index} MATCH ?)`;
  // The trigram index is already a superset. Recheck its ids directly.
  if (match.recheck) return { ...match, clause: indexed, params: [candidates] };
  return {
    ...match,
    clause: `${indexed} AND (${match.clause})`,
    params: [candidates, ...match.params],
  };
}

/** Select candidates from up to three trigrams of a required term, then verify against the original fields. */
function substringIndexMatch(terms: string[]): string | undefined {
  let longest: string[] = [];
  for (const term of terms) {
    // JS lowercases U+0130 to i plus a combining dot. A trigram crossing that
    // expansion need not have three characters in the stored text.
    for (const run of term.split(SUBSTRING_BREAK)) {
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
  const sources = new Map<string, string[]>([['σ', ['ς']]]);
  // SQLite's case table predates some of the pairs supported by JavaScript.
  // Include raw variants so the index is a superset even for those pairs.
  const offsets = Array.from({ length: 0x1000 }, (_, index) => index);
  for (let base = 0; base < 0x110000; base += offsets.length) {
    const chunk = String.fromCodePoint(...offsets.map(offset => base + offset));
    for (const source of chunk.matchAll(/\p{Changes_When_Lowercased}/gu)) {
      const character = source[0];
      const lower = foldSubstring(character);
      sources.set(lower, [...(sources.get(lower) ?? []), character]);
    }
  }
  return sources;
}

function caseSources(character: string): string[] {
  lowercaseSources ??= buildLowercaseSources();
  return [character, ...(lowercaseSources.get(character) ?? [])];
}

function trigramMatch(trigram: string): string {
  const [firstLetters, secondLetters, thirdLetters] = Array.from(trigram, (character, index) => {
    // A final 'i' can also be the first half of the expansion of U+0130.
    if (character === 'i' && index === 2) return ['i', 'İ'];
    if (character === 'k') return ['k', 'K'];
    if (!MASKED_LIKE_CHARACTER.test(character) || character === 'i') return [character];
    return caseSources(character);
  });
  const alternatives = firstLetters.flatMap(first => secondLetters.flatMap(second =>
    thirdLetters.map(third => `"${(first + second + third).replace(/"/g, '""')}"`)));
  return alternatives.length === 1 ? alternatives[0] : `(${alternatives.join(' OR ')})`;
}
