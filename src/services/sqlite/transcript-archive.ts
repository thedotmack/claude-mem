import { Database } from 'bun:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { transcriptEventSchema, type TranscriptEvent } from '../../shared/archived-turn.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';
import { chunkTranscriptText } from './transcript-segments.js';
import { projectScopeSql } from './project-read-keys.js';
import {
  createTranscriptMetaSchema, listSourceObservationIds, metaForTurn, searchMetaObservations, type MetaObservation,
} from './transcript-meta.js';
export { saveMetaObservation, type MetaObservation } from './transcript-meta.js';

export interface ArchiveEvent extends TranscriptEvent {
  eventId: number;
  sessionDbId: number;
  promptNumber: number;
  project: string;
  platformSource: string;
  sequence: number;
  createdAtEpoch: number;
  part: number;
  parts: number;
}
export interface ArchiveHit extends Omit<ArchiveEvent, 'text'> {
  excerpt: string;
  partial: boolean;
  sourceObservationIds: number[];
  metaObservation?: MetaObservation;
}
interface Turn { sessionDbId: number; promptNumber: number; requireLivePrompt?: boolean }
interface Scope { projects: string[]; platformSource?: string; limit?: number }
interface Search extends Scope {
  query: string; dateStart?: number; dateEnd?: number;
  /** Leave out one turn's events (top of mind's layer 3 searches for turns other than the one that missed). */
  excludeTurn?: { sessionDbId: number; promptNumber: number };
}
interface Page {
  events: ArchiveEvent[];
  nextCursor: number | null;
  partial: boolean;
  sourceObservationIds: number[];
  metaObservations: MetaObservation[];
}

const ARCHIVE_TOKENIZER = 'unicode61 remove_diacritics 2';

// The tokenizer reads a whole Chinese or Japanese clause as one token, so a word inside
// it never matches. Index those scripts by character and look a word up as a phrase.
// Leave Thai, Lao, Khmer and Burmese to the tokenizer, which splits them at vowel signs.
const CHARACTER = `(?![\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}])${UNSEGMENTED_SCRIPT.source}`;
const CHARACTERS = new RegExp(CHARACTER, 'gu');
const SEPARATOR = '\x1f';
// A phrase ignores the punctuation between two tokens. This private-use character is a
// token itself, so where a clause starts or ends it keeps a phrase from running on.
const CLAUSE_EDGE = '\ue000';
const CLAUSE_EDGES = new RegExp(`(?<=${CHARACTER})(?=[^\\p{L}\\p{N}\\p{M}])|(?<=[^\\p{L}\\p{N}\\p{M}])(?=${CHARACTER})`, 'gu');
const ADDED = new RegExp(`[${SEPARATOR}${CLAUSE_EDGE}]`, 'g');
const separateCharacters = (text: string) => text.replace(CLAUSE_EDGES, CLAUSE_EDGE).replace(CHARACTERS, `${SEPARATOR}$&${SEPARATOR}`);

/** Whether this database holds the archive. The table name alone is not proof: old
 * releases created an unrelated transcript_events table, keyed by a text session_id. */
export function hasTranscriptArchive(db: Database): boolean {
  return !!db.query("SELECT 1 FROM pragma_table_info('transcript_events') WHERE name='session_db_id'").get();
}

// Lazy and additive. A gzip member per bounded event fragment makes both a
// seek and a privacy deletion local. FTS holds postings, no second raw body.
// Keep the rowid stable across an identical Stop, never reuse a deleted ID.
function ensureArchive(db: Database): void {
  if (!hasTranscriptArchive(db)) createArchive(db);
  // Every write looks up its turn by slot. Without this, each lookup reads every row the turn already has (#8123).
  // Outside createArchive so that archives made by earlier releases get it on their next write.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_transcript_events_slot
    ON transcript_events(session_db_id, prompt_number, slot, sequence)`);
}

function createArchive(db: Database): void {
  // Still there without session_db_id means it is the old release's table. Keep its rows under another name.
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='transcript_events' AND type='table'").get()) {
    db.exec('ALTER TABLE transcript_events RENAME TO legacy_transcript_events');
  }
  db.exec(`
    CREATE TABLE transcript_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_db_id INTEGER NOT NULL, prompt_number INTEGER NOT NULL,
      sequence INTEGER NOT NULL, slot TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL,
      created_at_epoch INTEGER NOT NULL, partial INTEGER NOT NULL, digest TEXT NOT NULL, payload BLOB NOT NULL,
      UNIQUE(session_db_id,prompt_number,sequence)
    );
    CREATE VIRTUAL TABLE transcript_event_fts USING fts5(
      body, content='', contentless_delete=1, tokenize='${ARCHIVE_TOKENIZER}'
    );
    CREATE TRIGGER forget_event_terms AFTER DELETE ON transcript_events BEGIN
      DELETE FROM transcript_event_fts WHERE rowid=OLD.id;
    END;
    CREATE TRIGGER forget_event_session AFTER DELETE ON sdk_sessions BEGIN
      DELETE FROM transcript_events WHERE session_db_id=OLD.id;
    END;
    CREATE TRIGGER forget_event_prompt AFTER DELETE ON user_prompts BEGIN
      DELETE FROM transcript_events WHERE session_db_id=OLD.session_db_id AND prompt_number=OLD.prompt_number;
    END;
    CREATE TRIGGER forget_event_summary AFTER DELETE ON session_summaries WHEN OLD.prompt_number IS NOT NULL BEGIN
      DELETE FROM transcript_events WHERE prompt_number=OLD.prompt_number AND session_db_id IN
        (SELECT id FROM sdk_sessions WHERE memory_session_id=OLD.memory_session_id);
    END;
  `);
  createTranscriptMetaSchema(db);
}

function digestOf(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}

function encode(events: TranscriptEvent[]) {
  return events.flatMap(raw => {
    const event = transcriptEventSchema.parse(raw);
    const pieces = chunkTranscriptText(stripMemoryTags(event.text), 8000);
    return pieces.map((text, part) => {
      const body = Buffer.from(JSON.stringify({ ...event, text }) + '\n');
      return {
        payload: gzipSync(body, { level: 3 }), digest: digestOf(body),
        terms: separateCharacters([event.toolName, text].join(' ')), part, parts: pieces.length, at: event.createdAtEpoch,
      };
    });
  });
}

export function saveArchivedTurn(db: Database, input: Turn & { events: TranscriptEvent[]; partial?: boolean }): void {
  write(db, input, 'turn', input.events, !!input.partial);
}

export function appendArchivedEvents(db: Database, turn: Turn, slot: string, events: TranscriptEvent[]): void {
  write(db, turn, slot, events, true);
}

// A full Stop supersedes live fragments. Repeated deliveries must preserve
// citations. Hosts without full transcripts keep the individually observed events.
function write(db: Database, turn: Turn, slot: string, events: TranscriptEvent[], partial: boolean): void {
  const { sessionDbId, promptNumber } = turn;
  if (!Number.isSafeInteger(sessionDbId) || sessionDbId < 1 || !Number.isSafeInteger(promptNumber) || promptNumber < 1) return;
  const pieces = encode(events);
  if (!pieces.length) return;
  db.transaction(() => {
    // Recheck under the write lock. A delete racing a Stop or slow tool
    // must not recreate the archive after the forget triggers have fired.
    const key = [sessionDbId, promptNumber];
    if (!db.query('SELECT 1 FROM sdk_sessions WHERE id=?').get(sessionDbId)) return;
    if (turn.requireLivePrompt && !db.query(
      'SELECT 1 FROM user_prompts WHERE session_db_id=? AND prompt_number=? LIMIT 1',
    ).get(...key)) return;
    ensureArchive(db);
    const replace = slot === 'turn';
    if (!replace && db.query(`SELECT 1 FROM transcript_events
        WHERE session_db_id=? AND prompt_number=? AND slot='turn' LIMIT 1`).get(...key)) return;
    const old = db.query(`SELECT digest,partial FROM transcript_events
      WHERE session_db_id=? AND prompt_number=? AND slot=? ORDER BY sequence`).all(...key, slot) as {digest:string;partial:number}[];
    if (old.length === pieces.length && old.every((row, i) => row.digest === pieces[i].digest && !!row.partial === partial)) return;
    if (replace) {
      db.query('DELETE FROM transcript_events WHERE session_db_id=? AND prompt_number=?').run(...key);
    } else if (old.length) {
      db.query('DELETE FROM transcript_events WHERE session_db_id=? AND prompt_number=? AND slot=?').run(...key, slot);
    }
    const last = db.query(`SELECT max(sequence) AS seq FROM transcript_events WHERE session_db_id=? AND prompt_number=?`)
      .get(...key) as {seq: number|null};
    let seq = last.seq ?? 0;
    const insert = db.query(`INSERT INTO transcript_events
      (session_db_id,prompt_number,sequence,slot,part,parts,created_at_epoch,partial,digest,payload)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const index = db.query('INSERT INTO transcript_event_fts(rowid,body) VALUES(?,?)');
    const now = Date.now();
    for (const p of pieces) {
      const result = insert.run(...key, ++seq, slot, p.part, p.parts, p.at ?? now, Number(partial), p.digest, p.payload);
      index.run(result.lastInsertRowid, p.terms);
    }
  }).immediate();
}

interface Row {
  id: number; session_db_id: number; prompt_number: number; project: string; platform_source: string;
  sequence: number; part: number; parts: number; created_at_epoch: number; partial: number; digest: string; payload: Uint8Array;
}
const COLUMNS = 'e.*, s.project, s.platform_source';
const FROM = 'transcript_events e JOIN sdk_sessions s ON s.id=e.session_db_id';

function unpack(r: Row): ArchiveEvent {
  const data = gunzipSync(r.payload, { maxOutputLength: 96 * 1024 });
  if (digestOf(data) !== r.digest) throw new Error('Damaged transcript event');
  return {
    ...transcriptEventSchema.parse(JSON.parse(data.toString('utf8'))),
    eventId: r.id, sessionDbId: r.session_db_id, promptNumber: r.prompt_number,
    sequence: r.sequence, project: r.project, platformSource: r.platform_source, createdAtEpoch: r.created_at_epoch,
    part: r.part, parts: r.parts,
  };
}

function scope(options: Scope) {
  const filter = projectScopeSql('s', options.projects, { includeMerged: false });
  if (options.platformSource) {
    filter.sql += ' AND s.platform_source=?';
    filter.params.push(options.platformSource);
  }
  return filter;
}

/** One page of a turn's events, without the observations and notes readArchivedTurn adds. */
export function readArchivedTurnEvents(db: Database, input: Scope & Turn & { cursor?: number }):
  Pick<Page, 'events' | 'nextCursor' | 'partial'> {
  const none = { events: [], nextCursor: null, partial: true };
  if (!input.projects.length || !hasTranscriptArchive(db)) return none;
  const where = scope(input);
  const limit = Math.min(64, Math.max(1, Math.floor(input.limit ?? 16)));
  const rows = db.prepare(`SELECT ${COLUMNS} FROM ${FROM}
    WHERE e.session_db_id=? AND e.prompt_number=? AND e.sequence>? AND ${where.sql}
    ORDER BY e.sequence LIMIT ?`)
    .all(input.sessionDbId, input.promptNumber, input.cursor ?? 0, ...where.params, limit + 1) as Row[];
  if (!rows.length) return none;
  const more = rows.length > limit;
  const events = rows.slice(0, limit).map(unpack);
  return {
    events, nextCursor: more ? events[events.length - 1].sequence : null,
    partial: rows.some(row => !!row.partial),
  };
}

export function readArchivedTurn(db: Database, input: Scope & Turn & { cursor?: number }): Page {
  const { sessionDbId, promptNumber } = input;
  return db.transaction(() => {
    const page = readArchivedTurnEvents(db, input);
    if (!page.events.length) return { ...page, sourceObservationIds: [], metaObservations: [] };
    return {
      ...page,
      sourceObservationIds: listSourceObservationIds(db, sessionDbId, promptNumber),
      metaObservations: metaForTurn(db, sessionDbId, promptNumber),
    };
  })();
}

/** Scan persisted fragments independently of text matches. The cursor is an exclusive
 * archive event ID, including across session boundaries and after privacy deletions. */
export function readArchiveSeries(db: Database, input: { projects: string[]; cursor?: number; limit?: number }) {
  const turns = new Map<string, Turn & { partial: boolean; sourceObservationIds: number[] }>();
  const cursor = input.cursor ?? 0;
  const limit = input.limit ?? 16;
  if (!input.projects.length || !Number.isSafeInteger(cursor) || cursor < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || !hasTranscriptArchive(db)) {
    return { events: [] as ArchiveEvent[], turns: [], nextCursor: null };
  }
  const where = scope(input);
  return db.transaction(() => {
    const count = Math.min(limit, 64);
    const rows = db.prepare(`SELECT ${COLUMNS} FROM ${FROM}
      WHERE e.id > ? AND ${where.sql} ORDER BY e.id LIMIT ?`)
      .all(cursor, ...where.params, count + 1) as Row[];
    const events = rows.slice(0, count).map(row => {
      const event = unpack(row);
      const { sessionDbId, promptNumber } = event;
      const key = `${sessionDbId}:${promptNumber}`;
      const prior = turns.get(key);
      if (prior) prior.partial ||= !!row.partial;
      else turns.set(key, { sessionDbId, promptNumber, partial: !!row.partial,
        sourceObservationIds: listSourceObservationIds(db, sessionDbId, promptNumber) });
      return event;
    });
    return { events, turns: [...turns.values()], nextCursor: rows.length > count ? events[count - 1].eventId : null };
  })();
}

/** Words a search drops: question words and glue. Top of mind's job key drops the same ones (top-of-mind/layer3-store.ts). */
export const FILLER: ReadonlySet<string> = new Set('the what when where which who why how did does can could have has had was were are would should about with that this from and for our you they'.split(' '));

function firstMatchOffset(db: Database, text: string, match: string): number {
  // highlight() can truncate at a NUL in tool output. Substitute an equally wide
  // separator only in this copy, so the offset still addresses the original text.
  const { lastInsertRowid } = db.query('INSERT INTO blocks(body) VALUES(?)')
    .run(separateCharacters(text.replaceAll('\0', ' ').replace(ADDED, ' ')));
  const marker = randomUUID();
  const hit = db.query(`SELECT highlight(blocks, 0, ?, '') AS marked FROM blocks
    WHERE rowid=? AND blocks MATCH ?`).get(marker, lastInsertRowid, match) as { marked: string } | null;
  // A tool name or linked note can match without the event text matching.
  return hit ? hit.marked.slice(0, hit.marked.indexOf(marker)).replace(ADDED, '').length : 0;
}

/** Search a question without evaluating user-supplied FTS syntax. Inflate
 * only the highest ranked blocks. No observation ID is needed. */
export function searchArchivedEvents(db: Database, options: Search): ArchiveHit[] {
  if (!options.projects.length || !hasTranscriptArchive(db)) return [];
  const query = options.query.slice(0,2048).toLowerCase();
  const wordsOf = (pattern: RegExp) => [...new Set(query.match(pattern) ?? [])]
    .filter(w => (w.replace(/\p{M}/gu, '').length > 1 || /\p{Script=Han}/u.test(w)) && !FILLER.has(w)).slice(0,24);
  // Runs of letters are the tokens in saved notes and in what earlier releases indexed.
  // Whole words keep their combining marks: some have no two letters without one between.
  const runs = wordsOf(/[\p{L}\p{N}]+/gu);
  const terms = new Set([...runs, ...[...runs, ...wordsOf(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)].map(separateCharacters)]);
  if (!terms.size) return [];
  const match = [...terms].map(w => '"'+w+'"').join(' OR ');
  const limit = Math.min(12, Math.max(1, Math.floor(options.limit ?? 5)));
  const where = scope(options);
  const args: Array<string|number> = [...where.params];
  for (const [op, time] of [['>=', options.dateStart], ['<=', options.dateEnd]] as const) {
    if (time !== undefined) { where.sql += ' AND e.created_at_epoch'+op+'?'; args.push(time); }
  }
  if (options.excludeTurn) {
    where.sql += ' AND NOT (e.session_db_id=? AND e.prompt_number=?)';
    args.push(options.excludeTurn.sessionDbId, options.excludeTurn.promptNumber);
  }
  return db.transaction(() => {
    // CROSS JOIN keeps the text match first. With excludeTurn, SQLite otherwise starts from
    // the project's sessions and repeats the match for each of their archived events.
    const rows = db.prepare(`SELECT ${COLUMNS} FROM transcript_event_fts
      CROSS JOIN transcript_events e ON e.id=transcript_event_fts.rowid
      CROSS JOIN sdk_sessions s ON s.id=e.session_db_id
      WHERE transcript_event_fts MATCH ? AND ${where.sql} ORDER BY rank LIMIT ?`)
      .all(match, ...args, limit) as Row[];
    const hits = new Map<number, ArchiveHit>();
    let excerpts: Database | undefined;
    function include(row: Row, metaObservation?: MetaObservation) {
      const {text, ...address} = unpack(row);
      const lead = 180;
      let start = 0;
      if (text.length > lead) {
        // The contentless archive cannot highlight hits. Reuse its tokenizer on just
        // the selected blocks, in memory, without writing to the reader connection.
        if (!excerpts) {
          excerpts = new Database(':memory:');
          excerpts.exec(`CREATE VIRTUAL TABLE blocks USING fts5(body, tokenize='${ARCHIVE_TOKENIZER}')`);
        }
        start = Math.max(0, firstMatchOffset(excerpts, text, match) - lead);
      }
      // Neither end of the window may fall inside a surrogate pair.
      const { tail } = retainTextHeadTail(text, 0, text.length - start);
      hits.set(row.id, {
        ...address, excerpt: retainTextHeadTail(tail, 640, 0).head, partial: !!row.partial,
        sourceObservationIds: listSourceObservationIds(db, row.session_db_id, row.prompt_number),
        ...(metaObservation && {metaObservation}),
      });
    }
    try {
      for (const row of rows) include(row);
      for (const note of searchMetaObservations(db, {...options, match, limit:2})) {
        const row = db.prepare(`SELECT ${COLUMNS} FROM ${FROM} WHERE e.id=? AND ${where.sql}`)
          .get(note.sourceEventIds[0], ...args) as Row|null;
        if (!row) continue;
        // Notes arrive in rank order. A direct event hit can take the first one that cites it.
        const hit = hits.get(row.id);
        if (hit) hit.metaObservation ??= note;
        else if (hits.size < limit) include(row, note);
      }
      return Array.from(hits.values());
    } finally {
      excerpts?.close();
    }
  })();
}
