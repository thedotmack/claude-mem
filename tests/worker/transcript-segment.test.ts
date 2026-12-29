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

  it('matches across storage cuts without treating word fragments as whole words', () => {
    const text = 'lock'.padStart(TRANSCRIPT_CHUNK_CHARS) + 'file, failed';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text });

    const result = readTranscriptSegment(store.db, observation(1), 'LOCKFILE');
    expect(result.chunks.map(chunk => chunk.text).join('')).toBe(text);
    expect(result.omitted_chunks).toBe(0);
    expect(readTranscriptSegment(store.db, observation(1), 'lock file').chunks).toEqual([]);
    expect(readTranscriptSegment(store.db, observation(1), 'failed').chunks.map(chunk => chunk.chunk_index)).toEqual([1]);
  });

  it('keeps both pieces of a split query term in the original spelling', () => {
    for (const [left, right, query] of [['为什么部', '署失败', '部署'], ['ヒ', '\u3099ルド', 'ビルド']]) {
      const text = left.padStart(TRANSCRIPT_CHUNK_CHARS) + right;
      saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text });
      const result = readTranscriptSegment(store.db, observation(1), query);
      expect(result.chunks.map(chunk => chunk.text).join('')).toBe(text);
    }
  });

  it('never joins speakers or jumps over a missing chunk', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'lock' });
    const text = 'file'.padEnd(TRANSCRIPT_CHUNK_CHARS - 4) + 'lock' + ' '.repeat(TRANSCRIPT_CHUNK_CHARS) + 'file';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text });
    store.db.run('DELETE FROM transcript_segments WHERE chunk_index = 1');

    expect(readTranscriptSegment(store.db, observation(1), 'lockfile').chunks).toEqual([]);
  });

  it('does not spend the final slot on half a match', () => {
    const head = 'lockfile lockfile '.padEnd(TRANSCRIPT_CHUNK_CHARS).repeat(SCOPED_SEGMENT_CHUNKS - 1);
    const text = head + 'lock'.padStart(TRANSCRIPT_CHUNK_CHARS) + 'file';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text });

    const result = readTranscriptSegment(store.db, observation(1), 'lockfile');
    expect(result.chunks.map(chunk => chunk.text).join('')).toBe(head);
    expect(result.omitted_chunks).toBe(2);
  });

  it('keeps the chunks that mention a query word written without spaces around it', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: '为什么部署失败了？' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'ロックファイルが古いためビルドが失敗しました。' });

    const chinese = readTranscriptSegment(store.db, observation(1), '部署');
    const japanese = readTranscriptSegment(store.db, observation(1), 'ロックファイル');

    expect(chinese.chunks.map(chunk => chunk.role)).toEqual(['user']);
    expect(chinese.omitted_chunks).toBe(1);
    expect(japanese.chunks.map(chunk => chunk.role)).toEqual(['assistant']);
    expect(readTranscriptSegment(store.db, observation(1), '回滚').chunks).toEqual([]);
  });

  it('finds a whole word next to unspaced text across a storage cut', () => {
    const text = '𠮷田さんがworke'.padStart(TRANSCRIPT_CHUNK_CHARS) + 'rを再起動した。';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: '检查worker_pool和coworker。' });

    const result = readTranscriptSegment(store.db, observation(1), 'WORKER');
    expect(result.chunks.map(chunk => chunk.text).join('')).toBe(text);
    expect(result.omitted_chunks).toBe(1);
    expect(readTranscriptSegment(store.db, observation(1), 'work').chunks).toEqual([]);
    expect(readTranscriptSegment(store.db, observation(1), 'worker和').chunks).toEqual([]);
  });

  it('keeps vowel marks in scoped transcript queries', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'नई नीति क्या है?' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'मेरा नाती आया।' });

    const segment = readTranscriptSegment(store.db, observation(1), 'नीति');

    expect(segment.mode).toBe('scoped');
    expect(segment.chunks.map(chunk => chunk.role)).toEqual(['user']);
  });

  it('matches composed kana against decomposed evidence without changing the returned text', () => {
    const source = 'ビルドが失敗しました。'.normalize('NFD');
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: '何が起きましたか？' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: source });

    const segment = readTranscriptSegment(store.db, observation(1), 'ビルド');

    expect(segment.mode).toBe('scoped');
    expect(segment.chunks.map(chunk => chunk.text)).toEqual([source]);
    expect(segment.omitted_chunks).toBe(1);
  });

  it('matches a decomposed query against composed Hangul evidence', () => {
    const source = '배포가 완료되었습니다.';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: source });

    const segment = readTranscriptSegment(store.db, observation(1), '배포'.normalize('NFD'));

    expect(segment.mode).toBe('scoped');
    expect(segment.chunks.map(chunk => chunk.text)).toEqual([source]);
  });

  it('matches a lowercase query against a word that starts with the Turkish İ', () => {
    const source = 'İade testi geçti.';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'Test ne durumda?' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: source });

    const segment = readTranscriptSegment(store.db, observation(1), 'iade');

    expect(segment.mode).toBe('scoped');
    expect(segment.chunks.map(chunk => chunk.text)).toEqual([source]);
    expect(segment.omitted_chunks).toBe(1);
  });

  it('ranks chunks by how often they mention a query word written without spaces around it', () => {
    const chunkOf = (text: string) => text.padEnd(TRANSCRIPT_CHUNK_CHARS, '。');
    const mentions = [1, 1, 1, 1, 1, 3, 2];
    saveTranscriptText(store.db, {
      sessionDbId, promptNumber: 1, role: 'assistant', text: mentions.map(count => chunkOf('部署失败了'.repeat(count))).join(''),
    });

    const segment = readTranscriptSegment(store.db, observation(1), '部署');

    expect(segment.chunks.map(chunk => chunk.chunk_index)).toEqual([0, 1, 2, 5, 6]);
    expect(segment.omitted_chunks).toBe(2);
  });

  it('reports a turn with no kept words as unavailable', () => {
    expect(readTranscriptSegment(store.db, observation(7)).available).toBe(false);
    expect(readTranscriptSegment(store.db, observation(null)).available).toBe(false);
    expect(readTranscriptSegment(store.db, { id: 1, memory_session_id: 'unknown', prompt_number: 1 }).available).toBe(false);
  });
});
