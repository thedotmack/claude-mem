import type { Database } from 'bun:sqlite';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { substringTerms } from './search-query.js';

export const OBSERVATION_SUBSTRING_INDEX = 'observation_substring_fts';
const TEXT_COLUMNS = ['title', 'subtitle', 'narrative', 'text', 'facts', 'concepts'];
const FILE_COLUMNS = ['files_read', 'files_modified'];
const TRIGGERS = ['observation_substring_ai', 'observation_substring_ad', 'observation_substring_au'];

export function observationSubstringColumns(alias: string, includeFiles: boolean): string[] {
  const text = TEXT_COLUMNS.map(column => `${alias}.${column}`);
  // Stored JSON escapes Windows path separators. Compare the spelling shown on the card.
  return includeFiles ? [...text, ...FILE_COLUMNS.map(column => `replace(${alias}.${column}, char(92) || char(92), char(92))`)] : text;
}

function body(alias: string): string {
  return observationSubstringColumns(alias, true).map(column => `coalesce(${column}, '')`).join(" || ' ' || ");
}

export function hasObservationSubstringIndex(db: Database): boolean {
  return (db.query(`SELECT name FROM sqlite_master WHERE
    (type = 'table' AND name = ?) OR (type = 'trigger' AND name IN (?, ?, ?))`)
    .all(OBSERVATION_SUBSTRING_INDEX, ...TRIGGERS)).length === TRIGGERS.length + 1;
}

/** Rebuild inside the same write transaction that installs the sync triggers. */
export function ensureObservationSubstringIndex(db: Database): void {
  if (hasObservationSubstringIndex(db)) return;
  db.transaction(() => {
    if (hasObservationSubstringIndex(db)) return;
    checkAndRaiseSchemaWriterStampInTransaction(db, LATEST_SCHEMA_VERSION);
    for (const trigger of TRIGGERS) db.run(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.run(`DROP TABLE IF EXISTS ${OBSERVATION_SUBSTRING_INDEX}`);
    db.run(`CREATE VIRTUAL TABLE ${OBSERVATION_SUBSTRING_INDEX} USING fts5(
      body, content='', tokenize='trigram', detail=none
    )`);
    const insert = `INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(rowid, body) VALUES (new.id, ${body('new')});`;
    const remove = `INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(${OBSERVATION_SUBSTRING_INDEX}, rowid, body)
      VALUES ('delete', old.id, ${body('old')});`;
    db.run(`
      INSERT INTO ${OBSERVATION_SUBSTRING_INDEX}(rowid, body) SELECT o.id, ${body('o')} FROM observations o;
      CREATE TRIGGER ${TRIGGERS[0]} AFTER INSERT ON observations BEGIN ${insert} END;
      CREATE TRIGGER ${TRIGGERS[1]} AFTER DELETE ON observations BEGIN ${remove} END;
      CREATE TRIGGER ${TRIGGERS[2]} AFTER UPDATE OF ${[...TEXT_COLUMNS, ...FILE_COLUMNS].join(', ')}
      ON observations BEGIN ${remove} ${insert} END;
    `);
  }).immediate();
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
