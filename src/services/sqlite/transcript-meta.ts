import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { stripMemoryTags } from '../../utils/tag-stripping.js';

export interface MetaObservation {
  id: number;
  text: string;
  sourceEventIds: number[];
  sourceObservationIds: number[];
}

interface MetaInput extends Omit<MetaObservation, 'id'> {
  /** Every key the project reads, including projects merged into it. */
  projects: string[];
  platformSource?: string;
  question?: string;
}

/**
 * An interpretation may quote an archived source. Keep it off the ordinary
 * observations/sync path, and invalidate the whole interpretation if ANY
 * cited source disappears. The reverse indexes also support walking from
 * a source to its notes. Use triggers even on connections with FKs off.
 */
export function createTranscriptMetaSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS transcript_meta (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      question TEXT,
      fingerprint TEXT NOT NULL UNIQUE,
      created_at_epoch INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transcript_meta_events (
      meta_id INTEGER NOT NULL, event_id INTEGER NOT NULL,
      PRIMARY KEY (meta_id, event_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_meta_event ON transcript_meta_events(event_id);
    CREATE TABLE IF NOT EXISTS transcript_meta_observations (
      meta_id INTEGER NOT NULL, observation_id INTEGER NOT NULL,
      PRIMARY KEY (meta_id, observation_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_meta_observation ON transcript_meta_observations(observation_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS transcript_meta_fts USING fts5(
      text, content='transcript_meta', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER IF NOT EXISTS index_transcript_meta AFTER INSERT ON transcript_meta BEGIN
      INSERT INTO transcript_meta_fts(rowid, text) VALUES (NEW.id, NEW.text);
    END;
    CREATE TRIGGER IF NOT EXISTS forget_transcript_meta AFTER DELETE ON transcript_meta BEGIN
      INSERT INTO transcript_meta_fts(transcript_meta_fts, rowid, text) VALUES ('delete', OLD.id, OLD.text);
      DELETE FROM transcript_meta_events WHERE meta_id = OLD.id;
      DELETE FROM transcript_meta_observations WHERE meta_id = OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS forget_meta_event AFTER DELETE ON transcript_events BEGIN
      DELETE FROM transcript_meta WHERE id IN (SELECT meta_id FROM transcript_meta_events WHERE event_id = OLD.id);
    END;
    CREATE TRIGGER IF NOT EXISTS forget_meta_observation AFTER DELETE ON observations BEGIN
      DELETE FROM transcript_meta WHERE id IN (SELECT meta_id FROM transcript_meta_observations WHERE observation_id = OLD.id);
    END;
    CREATE TRIGGER IF NOT EXISTS forget_changed_meta_observation
    AFTER UPDATE OF title, subtitle, text, facts, narrative, memory_session_id, prompt_number, project ON observations
    WHEN OLD.title IS NOT NEW.title OR OLD.subtitle IS NOT NEW.subtitle OR OLD.text IS NOT NEW.text
      OR OLD.facts IS NOT NEW.facts OR OLD.narrative IS NOT NEW.narrative
      OR OLD.memory_session_id IS NOT NEW.memory_session_id OR OLD.prompt_number IS NOT NEW.prompt_number
      OR OLD.project IS NOT NEW.project
    BEGIN
      DELETE FROM transcript_meta WHERE id IN (SELECT meta_id FROM transcript_meta_observations WHERE observation_id = OLD.id);
    END;
  `);
}

function hasGraph(db: Database): boolean {
  return !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transcript_meta'").get();
}

function sourceIds(ids: number[]): number[] {
  if (!Array.isArray(ids) || ids.length > 64 || ids.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Invalid source IDs');
  }
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** Verify all citations under one writer lock before publishing even one edge. */
export function saveMetaObservation(db: Database, input: MetaInput): MetaObservation {
  const sourceEventIds = sourceIds(input.sourceEventIds);
  const sourceObservationIds = sourceIds(input.sourceObservationIds);
  if (!sourceEventIds.length || !input.projects.length || !input.text || input.text.length > 4000 ||
    (input.question?.length ?? 0) > 2000) throw new Error('Invalid meta-observation');
  const text = stripMemoryTags(input.text);
  if (!text) throw new Error('Missing meta-observation text');
  const question = input.question ? stripMemoryTags(input.question) : null;
  // Repeating the same finding for a differently worded question adds no new evidence.
  const hash = createHash('sha256').update(JSON.stringify([text, sourceEventIds, sourceObservationIds])).digest('hex');

  return db.transaction(() => {
    const events = db.query<{ session_db_id: number; prompt_number: number }, [string, string, string | null, string | null]>(`
      SELECT e.session_db_id, e.prompt_number
      FROM transcript_events e JOIN sdk_sessions s ON s.id = e.session_db_id
      WHERE e.id IN (SELECT value FROM json_each(?))
        AND s.project COLLATE NOCASE IN (SELECT value FROM json_each(?)) AND (? IS NULL OR s.platform_source = ?)
    `).all(JSON.stringify(sourceEventIds), JSON.stringify(input.projects), input.platformSource ?? null, input.platformSource ?? null);
    if (events.length !== sourceEventIds.length || events.some(e => e.session_db_id !== events[0].session_db_id)) {
      throw new Error('Unavailable transcript sources');
    }
    if (sourceObservationIds.length) {
      const matched = db.query(`
        SELECT o.id FROM observations o JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id IN (SELECT value FROM json_each(?)) AND s.id = ?
          AND o.project = s.project COLLATE NOCASE AND o.prompt_number IN (SELECT value FROM json_each(?))
      `).all(JSON.stringify(sourceObservationIds), events[0].session_db_id, JSON.stringify(events.map(e => e.prompt_number)));
      if (matched.length !== sourceObservationIds.length) throw new Error('Unavailable observation sources');
    }
    const prior = db.query<{ id: number }, [string]>('SELECT id FROM transcript_meta WHERE fingerprint = ?').get(hash);
    if (prior) return { id: prior.id, text, sourceEventIds, sourceObservationIds };
    const id = Number(db.query(
      'INSERT INTO transcript_meta(text, question, fingerprint, created_at_epoch) VALUES (?, ?, ?, ?)'
    ).run(text, question, hash, Date.now()).lastInsertRowid);
    const linkEvent = db.query('INSERT INTO transcript_meta_events(meta_id, event_id) VALUES (?, ?)');
    const linkObservation = db.query('INSERT INTO transcript_meta_observations(meta_id, observation_id) VALUES (?, ?)');
    for (const eventId of sourceEventIds) linkEvent.run(id, eventId);
    for (const observationId of sourceObservationIds) linkObservation.run(id, observationId);
    return { id, text, sourceEventIds, sourceObservationIds };
  }).immediate();
}

export function listSourceObservationIds(db: Database, sessionDbId: number, promptNumber: number): number[] {
  if (!hasGraph(db)) return [];
  // The `+` keeps SQLite off the project index. Without ANALYZE statistics it picks that
  // one over the session index and walks every observation in the project on each call.
  return db.query<{ id: number }, [number, number]>(`
    SELECT o.id FROM sdk_sessions s JOIN observations o ON o.memory_session_id = s.memory_session_id
    WHERE s.id = ? AND +o.project = s.project COLLATE NOCASE AND o.prompt_number = ?
    ORDER BY o.id DESC LIMIT 64
  `).all(sessionDbId, promptNumber).map(row => row.id);
}

const META_COLUMNS = `m.id, m.text,
  (SELECT json_group_array(event_id) FROM (SELECT event_id FROM transcript_meta_events WHERE meta_id = m.id ORDER BY event_id)) AS events,
  (SELECT json_group_array(observation_id) FROM (SELECT observation_id FROM transcript_meta_observations WHERE meta_id = m.id ORDER BY observation_id)) AS observations`;

type MetaRow = { id: number; text: string; events: string; observations: string };
function decodeNote(row: MetaRow): MetaObservation {
  return { id: row.id, text: row.text, sourceEventIds: JSON.parse(row.events), sourceObservationIds: JSON.parse(row.observations) };
}

export function metaForTurn(db: Database, sessionDbId: number, promptNumber: number): MetaObservation[] {
  if (!hasGraph(db)) return [];
  return db.query<MetaRow, [number, number]>(`
    SELECT ${META_COLUMNS} FROM transcript_meta m WHERE m.id IN (
      SELECT l.meta_id FROM transcript_events e JOIN transcript_meta_events l ON l.event_id = e.id
      WHERE e.session_db_id = ? AND e.prompt_number = ?
    ) ORDER BY m.id DESC LIMIT 8
  `).all(sessionDbId, promptNumber).map(decodeNote);
}

export function searchMetaObservations(db: Database, options: {
  projects: string[]; platformSource?: string; match: string; limit: number; dateStart?: number; dateEnd?: number;
  excludeTurn?: { sessionDbId: number; promptNumber: number };
}): MetaObservation[] {
  if (!options.projects.length || !options.match.trim() || !Number.isSafeInteger(options.limit) || options.limit < 1 || !hasGraph(db)) return [];
  const scope = ['s.project COLLATE NOCASE IN (SELECT value FROM json_each(?))'];
  const params: (string | number)[] = [options.match, JSON.stringify(options.projects)];
  if (options.platformSource !== undefined) { scope.push('s.platform_source = ?'); params.push(options.platformSource); }
  if (options.dateStart !== undefined) { scope.push('e.created_at_epoch >= ?'); params.push(options.dateStart); }
  if (options.dateEnd !== undefined) { scope.push('e.created_at_epoch <= ?'); params.push(options.dateEnd); }
  if (options.excludeTurn) {
    // searchArchivedEvents uses sourceEventIds[0] (the lowest event ID) as the hit.
    // Skip that turn before LIMIT, but keep earlier hits that also cite the missed turn.
    scope.push(`NOT (e.session_db_id = ? AND e.prompt_number = ? AND e.id = (
      SELECT MIN(event_id) FROM transcript_meta_events WHERE meta_id = m.id
    ))`);
    params.push(options.excludeTurn.sessionDbId, options.excludeTurn.promptNumber);
  }
  // A cross-turn synthesis can describe all its sources. Require all of them
  // to be visible, even when the query matches only a word in the note.
  return db.query<MetaRow, (string | number)[]>(`
    SELECT ${META_COLUMNS} FROM transcript_meta_fts f JOIN transcript_meta m ON m.id = f.rowid
    WHERE transcript_meta_fts MATCH ? AND NOT EXISTS (
      SELECT 1 FROM transcript_meta_events l
      LEFT JOIN transcript_events e ON e.id = l.event_id
      LEFT JOIN sdk_sessions s ON s.id = e.session_db_id
      WHERE l.meta_id = m.id AND (s.id IS NULL OR NOT (${scope.join(' AND ')}))
    ) ORDER BY rank, m.id DESC LIMIT ?
  `).all(...params, Math.min(options.limit, 32)).map(decodeNote);
}
