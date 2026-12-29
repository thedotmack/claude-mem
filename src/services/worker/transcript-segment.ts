import type { Database } from 'bun:sqlite';
import { getTranscriptChunks, type TranscriptRole } from '../sqlite/transcript-segments.js';
import { foldCase } from '../../shared/fold-case.js';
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
  return foldCase(text);
}

const QUERY_WORD = /[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*/gu;
// Keep a mixed query like "重启worker" intact. In the passage, treat the
// surrounding script as a boundary so "worker" matches "重启worker进程".
const PASSAGE_WORD = new RegExp(
  String.raw`[[\p{L}\p{N}_]--${UNSEGMENTED_SCRIPT.source}][[\p{L}\p{N}\p{M}_]--${UNSEGMENTED_SCRIPT.source}]*`,
  'gv',
);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Match one uninterrupted speaker, then map each hit back to the chunks that contain it. */
function scorePassage(chunks: TranscriptSegmentChunk[], queryTerms: Set<string>) {
  const raw = chunks.map(chunk => chunk.text).join('');
  const text = searchText(raw);
  const segments = graphemes.segment(raw);
  // A storage cut can even split a base letter from its accent. Both chunks
  // own that grapheme, whose length can change under normalization.
  let cut = 0;
  let offset = 0;
  let previous = 0;
  const boundaries = chunks.slice(0, -1).map(chunk => {
    cut += chunk.text.length;
    const { index, segment } = segments.containing(cut)!;
    offset += searchText(raw.slice(previous, index)).length;
    previous = index;
    return { left: offset, right: index === cut ? offset : offset + searchText(segment).length };
  });

  const hits = new Map<string, { chunks: TranscriptSegmentChunk[]; score: number }>();
  let first = 0;
  function count(start: number, length: number) {
    while (first < boundaries.length && boundaries[first].right <= start) first++;
    let last = first;
    while (last < boundaries.length && boundaries[last].left < start + length) last++;
    const key = `${first}:${last}`;
    const hit = hits.get(key);
    if (hit) hit.score++;
    else hits.set(key, { chunks: chunks.slice(first, last + 1), score: 1 });
  }

  for (const match of text.matchAll(PASSAGE_WORD)) {
    if (queryTerms.has(match[0])) count(match.index!, match[0].length);
  }
  // In scripts written without spaces, a query can occur inside a longer word.
  for (const term of queryTerms) {
    if (!UNSEGMENTED_SCRIPT.test(term)) continue;
    first = 0;
    for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) count(at, term.length);
  }
  return [...hits.values()];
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
  // A single Han character can be a searchable term in unspaced text.
  const queryTerms = new Set((searchText(query ?? '').match(QUERY_WORD) ?? [])
    .filter(term => term.length > 1 || /\p{Script=Han}/u.test(term)));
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
    const passages: TranscriptSegmentChunk[][] = [];
    for (const chunk of all) {
      const passage = passages.at(-1);
      const previous = passage?.at(-1);
      if (passage && previous?.role === chunk.role && previous.chunk_index + 1 === chunk.chunk_index) {
        passage.push(chunk);
      } else {
        passages.push([chunk]);
      }
    }
    const scored = passages.flatMap(passage => scorePassage(passage, queryTerms))
      .sort((a, b) => b.score - a.score || all.indexOf(a.chunks[0]) - all.indexOf(b.chunks[0]));
    // A hit split over a cut needs room for both halves.
    const kept = new Set<TranscriptSegmentChunk>();
    for (const hit of scored) {
      const extra = hit.chunks.filter(chunk => !kept.has(chunk));
      if (kept.size + extra.length <= SCOPED_SEGMENT_CHUNKS) extra.forEach(chunk => kept.add(chunk));
    }
    chunks = all.filter(chunk => kept.has(chunk));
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
