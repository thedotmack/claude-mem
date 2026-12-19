import type { Database } from 'bun:sqlite';
import { z } from 'zod';

/**
 * Layer 3 of progressive disclosure: the conversation behind a memory.
 *
 * One turn's words, as the user typed them and as the assistant last replied,
 * kept on this device so a search hit can be traced back to what was actually
 * said. Raw text, so it is never synced, never embedded into search_vectors,
 * and never read by the observer; it is read only when a caller asks for the
 * transcript of one observation it already holds.
 *
 * A turn's text is split into fixed-size chunks so one very long reply never
 * has to come back whole.
 */

/** The two speakers of a turn. One definition; the CHECK and the parser derive from it. */
export const TRANSCRIPT_ROLES = ['user', 'assistant'] as const;
export const TranscriptRoleSchema = z.enum(TRANSCRIPT_ROLES);
export type TranscriptRole = z.infer<typeof TranscriptRoleSchema>;

/** Characters per stored chunk. */
export const TRANSCRIPT_CHUNK_CHARS = 2000;

/** Text past this is not stored: one turn may not fill the disk. */
export const MAX_TRANSCRIPT_TEXT_CHARS = 200_000;

export interface TranscriptChunkRow {
  role: TranscriptRole;
  chunk_index: number;
  text: string;
  created_at_epoch: number;
}

/**
 * Additive, like search_vectors: no schema_versions stamp, so an older worker
 * that never heard of this table still opens the database. The trigger keeps a
 * deleted session (a user delete, a GDPR erase) from stranding its words.
 */
export function createTranscriptSegmentsSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS transcript_segments (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN (${TRANSCRIPT_ROLES.map(role => `'${role}'`).join(', ')})),
      chunk_index INTEGER NOT NULL,
      text TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (session_db_id, prompt_number, role, chunk_index)
    ) WITHOUT ROWID
  `);
  db.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_segments AFTER DELETE ON sdk_sessions
    BEGIN
      DELETE FROM transcript_segments WHERE session_db_id = OLD.id;
    END
  `);
  // Deleting one prompt or one summary forgets that turn's words too, whatever
  // path did the delete (the viewer, cloud sync, a direct SQL erase).
  db.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_prompt AFTER DELETE ON user_prompts
    BEGIN
      DELETE FROM transcript_segments
      WHERE session_db_id = OLD.session_db_id AND prompt_number = OLD.prompt_number;
    END
  `);
  db.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_summary AFTER DELETE ON session_summaries
    WHEN OLD.prompt_number IS NOT NULL
    BEGIN
      DELETE FROM transcript_segments
      WHERE role = 'assistant'
        AND prompt_number = OLD.prompt_number
        AND session_db_id IN (SELECT id FROM sdk_sessions WHERE memory_session_id = OLD.memory_session_id);
    END
  `);
}

/** Cut text to the size limit without leaving half of a surrogate pair at the end. */
function capTranscriptText(text: string): string {
  if (text.length <= MAX_TRANSCRIPT_TEXT_CHARS) return text;
  let end = MAX_TRANSCRIPT_TEXT_CHARS;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Split text into chunks of at most `size` characters, never splitting a surrogate pair. */
export function chunkTranscriptText(text: string, size: number = TRANSCRIPT_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    // A high surrogate at the cut belongs with the low surrogate after it.
    if (end < text.length && end > start + 1) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * Store one speaker's words for one turn, replacing what that turn held for
 * that speaker: a retried hook or a second Stop of the same turn keeps one
 * copy, the newest. Empty text stores nothing and clears nothing.
 * Returns the number of chunks written.
 */
export function saveTranscriptText(
  db: Database,
  input: { sessionDbId: number; promptNumber: number; role: TranscriptRole; text: string; createdAtEpoch?: number },
): number {
  const role = TranscriptRoleSchema.parse(input.role);
  if (!Number.isSafeInteger(input.sessionDbId) || !Number.isSafeInteger(input.promptNumber) || input.promptNumber < 1) {
    return 0;
  }
  const text = capTranscriptText(input.text);
  if (!text.trim()) return 0;
  const chunks = chunkTranscriptText(text);
  const createdAt = input.createdAtEpoch ?? Date.now();
  db.transaction(() => {
    db.prepare('DELETE FROM transcript_segments WHERE session_db_id = ? AND prompt_number = ? AND role = ?')
      .run(input.sessionDbId, input.promptNumber, role);
    const insert = db.prepare(
      'INSERT INTO transcript_segments (session_db_id, prompt_number, role, chunk_index, text, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?)',
    );
    chunks.forEach((chunk, index) => insert.run(input.sessionDbId, input.promptNumber, role, index, chunk, createdAt));
  }).immediate();
  return chunks.length;
}

/** One turn's chunks, user before assistant, in order. */
export function getTranscriptChunks(db: Database, sessionDbId: number, promptNumber: number): TranscriptChunkRow[] {
  return db.prepare(
    `SELECT role, chunk_index, text, created_at_epoch FROM transcript_segments
     WHERE session_db_id = ? AND prompt_number = ?
     ORDER BY CASE role WHEN 'user' THEN 0 ELSE 1 END, chunk_index`,
  ).all(sessionDbId, promptNumber) as TranscriptChunkRow[];
}

/** A speaker's whole text for one turn, chunks joined back together. */
export function getTranscriptText(db: Database, sessionDbId: number, promptNumber: number, role: TranscriptRole): string {
  return getTranscriptChunks(db, sessionDbId, promptNumber)
    .filter(row => row.role === role)
    .map(row => row.text)
    .join('');
}
