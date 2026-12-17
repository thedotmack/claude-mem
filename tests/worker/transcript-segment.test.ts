import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { TRANSCRIPT_CHUNK_CHARS, saveTranscriptText } from '../../src/services/sqlite/transcript-segments.js';
import { MAX_SEGMENT_CHUNKS, SCOPED_SEGMENT_CHUNKS, readTranscriptSegment } from '../../src/services/worker/transcript-segment.js';

describe('readTranscriptSegment', () => {
  let store: SessionStore;
  let sessionDbId: number;
  const memorySessionId = 'mem-layer3';

  beforeEach(() => {
    store = new SessionStore(':memory:');
    sessionDbId = store.createSDKSession('layer3-read', 'layer3-project', 'first prompt');
    store.updateMemorySessionId(sessionDbId, memorySessionId);
  });

  afterEach(() => {
    store.close();
  });

  const observation = (promptNumber: number | null) => ({ id: 42, memory_session_id: memorySessionId, prompt_number: promptNumber });

  it('returns the whole turn when no query is given', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'why does the build fail' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'the lockfile is stale' });

    const segment = readTranscriptSegment(store.db, observation(1));

    expect(segment.mode).toBe('full');
    expect(segment.available).toBe(true);
    expect(segment.chunks.map(chunk => chunk.role)).toEqual(['user', 'assistant']);
    expect(segment.omitted_chunks).toBe(0);
  });

  it('keeps room for the reply when a long question fills the chunk limit', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'q'.repeat(TRANSCRIPT_CHUNK_CHARS * (MAX_SEGMENT_CHUNKS + 10)) });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'the answer' });

    const segment = readTranscriptSegment(store.db, observation(1));

    expect(segment.chunks).toHaveLength(MAX_SEGMENT_CHUNKS);
    expect(segment.chunks.at(-1)).toMatchObject({ role: 'assistant', text: 'the answer' });
    expect(segment.omitted_chunks).toBe(segment.total_chunks - MAX_SEGMENT_CHUNKS);
  });

  it('keeps only the chunks that match the query, in reading order', () => {
    const chunkSize = 2000;
    const filler = (word: string) => `${word} `.repeat(Math.ceil(chunkSize / (word.length + 1))).slice(0, chunkSize);
    const reply = [filler('alpha'), filler('lockfile'), filler('beta'), filler('lockfile stale')].join('');
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: reply });

    const segment = readTranscriptSegment(store.db, observation(1), 'stale lockfile');

    expect(segment.mode).toBe('scoped');
    expect(segment.total_chunks).toBe(4);
    expect(segment.chunks.map(chunk => chunk.chunk_index)).toEqual([1, 3]);
    expect(segment.chunks.length).toBeLessThanOrEqual(SCOPED_SEGMENT_CHUNKS);
    expect(segment.omitted_chunks).toBe(2);
  });

  it('reports a turn with no kept words as unavailable', () => {
    expect(readTranscriptSegment(store.db, observation(7)).available).toBe(false);
    expect(readTranscriptSegment(store.db, observation(null)).available).toBe(false);
    expect(readTranscriptSegment(store.db, { id: 1, memory_session_id: 'unknown', prompt_number: 1 }).available).toBe(false);
  });
});
