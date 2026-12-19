import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  MAX_TRANSCRIPT_TEXT_CHARS,
  TRANSCRIPT_CHUNK_CHARS,
  chunkTranscriptText,
  getTranscriptChunks,
  getTranscriptText,
  saveTranscriptText,
} from '../../../src/services/sqlite/transcript-segments.js';

describe('transcript_segments (Layer 3)', () => {
  let store: SessionStore;
  let sessionDbId: number;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    sessionDbId = store.createSDKSession('layer3-session', 'layer3-project', 'first prompt');
  });

  afterEach(() => {
    store.close();
  });

  it('creates the table without stamping a schema version', () => {
    const table = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transcript_segments'").get();
    expect(table).toBeTruthy();
    const trigger = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'forget_transcript_segments'").get();
    expect(trigger).toBeTruthy();
  });

  it('stores and reads back one turn, user before assistant', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'the reply' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'the question' });

    expect(getTranscriptChunks(store.db, sessionDbId, 1).map(row => row.role)).toEqual(['user', 'assistant']);
    expect(getTranscriptText(store.db, sessionDbId, 1, 'user')).toBe('the question');
    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('the reply');
  });

  it('replaces a turn on a second save instead of keeping two copies', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 2, role: 'assistant', text: 'x'.repeat(TRANSCRIPT_CHUNK_CHARS * 3) });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 2, role: 'assistant', text: 'short' });

    expect(getTranscriptChunks(store.db, sessionDbId, 2)).toHaveLength(1);
    expect(getTranscriptText(store.db, sessionDbId, 2, 'assistant')).toBe('short');
  });

  it('stores nothing for empty text, a missing turn number or prompt 0', () => {
    expect(saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: '   ' })).toBe(0);
    expect(saveTranscriptText(store.db, { sessionDbId, promptNumber: 0, role: 'user', text: 'words' })).toBe(0);
    expect(getTranscriptChunks(store.db, sessionDbId, 0)).toHaveLength(0);
    expect(getTranscriptChunks(store.db, sessionDbId, 1)).toHaveLength(0);
  });

  it('caps one turn at the size limit', () => {
    const written = saveTranscriptText(store.db, { sessionDbId, promptNumber: 3, role: 'assistant', text: 'y'.repeat(MAX_TRANSCRIPT_TEXT_CHARS + 5000) });
    expect(written).toBe(Math.ceil(MAX_TRANSCRIPT_TEXT_CHARS / TRANSCRIPT_CHUNK_CHARS));
    expect(getTranscriptText(store.db, sessionDbId, 3, 'assistant')).toHaveLength(MAX_TRANSCRIPT_TEXT_CHARS);
  });

  it('never leaves half of a surrogate pair at the size limit', () => {
    const text = 'a'.repeat(MAX_TRANSCRIPT_TEXT_CHARS - 1) + '😀' + 'tail';
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 4, role: 'user', text });
    const kept = getTranscriptText(store.db, sessionDbId, 4, 'user');
    expect(kept).toHaveLength(MAX_TRANSCRIPT_TEXT_CHARS - 1);
    expect(kept.endsWith('a')).toBe(true);
  });

  it('forgets a deleted session’s words', () => {
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'private words' });
    store.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(sessionDbId);
    const left = store.db.prepare('SELECT COUNT(*) AS n FROM transcript_segments').get() as { n: number };
    expect(left.n).toBe(0);
  });

  it('forgets a turn when its prompt is deleted, and keeps other turns', () => {
    const promptId = store.saveUserPrompt('layer3-session', 1, 'first prompt', sessionDbId);
    store.saveUserPrompt('layer3-session', 2, 'second prompt', sessionDbId);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'turn one' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'reply one' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 2, role: 'user', text: 'turn two' });

    store.db.prepare('DELETE FROM user_prompts WHERE id = ?').run(promptId);

    expect(getTranscriptChunks(store.db, sessionDbId, 1)).toHaveLength(0);
    expect(getTranscriptText(store.db, sessionDbId, 2, 'user')).toBe('turn two');
  });

  it('forgets the assistant reply when its summary is deleted', () => {
    store.updateMemorySessionId(sessionDbId, 'layer3-memory');
    const summary = store.storeSummary('layer3-memory', 'layer3-project', {
      request: 'r', investigated: 'i', learned: 'l', completed: 'c', next_steps: 'n', notes: null,
    }, 1);
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'user', text: 'turn one' });
    saveTranscriptText(store.db, { sessionDbId, promptNumber: 1, role: 'assistant', text: 'reply one' });

    store.db.prepare('DELETE FROM session_summaries WHERE id = ?').run(summary.id);

    expect(getTranscriptText(store.db, sessionDbId, 1, 'assistant')).toBe('');
    expect(getTranscriptText(store.db, sessionDbId, 1, 'user')).toBe('turn one');
  });
});

describe('chunkTranscriptText', () => {
  it('never splits a surrogate pair', () => {
    const text = `${'a'.repeat(3)}😀${'b'.repeat(3)}`;
    const chunks = chunkTranscriptText(text, 4);
    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      const last = chunk.charCodeAt(chunk.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  it('returns no chunks for empty text', () => {
    expect(chunkTranscriptText('')).toEqual([]);
  });
});
