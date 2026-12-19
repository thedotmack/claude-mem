import type { Database } from 'bun:sqlite';
import { getTranscriptChunks, type TranscriptRole } from '../sqlite/transcript-segments.js';
import { UNSEGMENTED_SCRIPT } from '../../shared/search-terms.js';

/** Most chunks one segment answer carries (about 100,000 characters). */
export const MAX_SEGMENT_CHUNKS = 50;

/** Chunks a scoped answer keeps: the best matches for the query. */
export const SCOPED_SEGMENT_CHUNKS = 5;

export interface TranscriptSegmentChunk {
  role: TranscriptRole;
  chunk_index: number;
  text: string;
}

export interface TranscriptSegment {
  observation_id: number;
  prompt_number: number | null;
  /** full: every kept chunk of the turn; scoped: the chunks that best match `query`. */
  mode: 'full' | 'scoped';
  /** False when this device kept no words for the turn (an older turn, a turn from another device, or transcripts off). */
  available: boolean;
  total_chunks: number;
  /** Chunks left out of this answer, by the size cap or because they did not match. */
  omitted_chunks: number;
  chunks: TranscriptSegmentChunk[];
}

export interface SegmentObservation {
  id: number;
  memory_session_id: string;
  prompt_number: number | null;
}

// Compare canonically equivalent spellings; keep the archived evidence unchanged.
function searchText(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Word tokens from normalized text; one-letter tokens say nothing about a match. */
function terms(text: string): string[] {
  return (text.match(/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*/gu) ?? []).filter(term => term.length > 1);
}

/**
 * How often the query's distinct terms occur in the chunk. In the scripts of
 * UNSEGMENTED_SCRIPT a word sits inside a longer run of letters (Chinese and
 * Japanese have no spaces, Korean attaches particles), so such a term counts
 * wherever it appears, not only as a whole token.
 */
function matchScore(chunk: string, queryTerms: Set<string>): number {
  const text = searchText(chunk);
  let score = 0;
  for (const term of terms(text)) if (queryTerms.has(term) && !UNSEGMENTED_SCRIPT.test(term)) score += 1;
  for (const term of queryTerms) if (UNSEGMENTED_SCRIPT.test(term)) score += text.split(term).length - 1;
  return score;
}

/**
 * The words of the turn that produced an observation. The observation names
 * its session (memory_session_id) and turn (prompt_number); the turn's words
 * are kept per local session row.
 */
export function readTranscriptSegment(db: Database, observation: SegmentObservation, query?: string): TranscriptSegment {
  const promptNumber = observation.prompt_number ?? null;
  const empty = (mode: 'full' | 'scoped'): TranscriptSegment => ({
    observation_id: observation.id, prompt_number: promptNumber, mode, available: false, total_chunks: 0, omitted_chunks: 0, chunks: [],
  });
  const queryTerms = new Set(terms(searchText(query ?? '')));
  const mode: 'full' | 'scoped' = queryTerms.size > 0 ? 'scoped' : 'full';
  if (promptNumber === null || promptNumber < 1) return empty(mode);

  const session = db.prepare('SELECT id FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1')
    .get(observation.memory_session_id) as { id: number } | null;
  if (!session) return empty(mode);

  const rows = getTranscriptChunks(db, session.id, promptNumber);
  if (rows.length === 0) return empty(mode);
  const all = rows.map(({ role, chunk_index, text }) => ({ role, chunk_index, text }));

  let chunks: TranscriptSegmentChunk[];
  if (mode === 'scoped') {
    const scored = all.map((chunk, position) => ({ chunk, position, score: matchScore(chunk.text, queryTerms) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.position - b.position)
      .slice(0, SCOPED_SEGMENT_CHUNKS)
      // Back in reading order: user first, then the reply, each in sequence.
      .sort((a, b) => a.position - b.position);
    chunks = scored.map(entry => entry.chunk);
  } else {
    // A very long question must not push the whole reply out: when both sides
    // do not fit, each keeps at least half the room.
    const user = all.filter(chunk => chunk.role === 'user');
    const reply = all.filter(chunk => chunk.role !== 'user');
    const half = Math.ceil(MAX_SEGMENT_CHUNKS / 2);
    const userKeep = Math.min(user.length, Math.max(MAX_SEGMENT_CHUNKS - reply.length, half));
    chunks = [...user.slice(0, userKeep), ...reply.slice(0, MAX_SEGMENT_CHUNKS - userKeep)];
  }
  return {
    observation_id: observation.id,
    prompt_number: promptNumber,
    mode,
    available: true,
    total_chunks: all.length,
    omitted_chunks: all.length - chunks.length,
    chunks,
  };
}
