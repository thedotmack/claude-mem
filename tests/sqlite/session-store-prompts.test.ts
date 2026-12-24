import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { MAX_STORED_PROMPT_CHARS } from '../../src/services/sqlite/prompt-storage.js';
import { findRecentDuplicateUserPrompt as findRecentDuplicateUserPromptRecord } from '../../src/services/sqlite/prompts/get.js';

describe('SessionStore prompts', () => {
  let store: SessionStore;

  beforeEach(() => {
    store = new SessionStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  function createSession(contentSessionId: string): string {
    store.createSDKSession(contentSessionId, 'test-project', 'initial prompt');
    return contentSessionId;
  }

  describe('saveUserPrompt', () => {
    it('does not persist half of a supplementary character at the prompt limit', () => {
      const session = createSession('content-unicode-limit');
      const prefix = 'a'.repeat(MAX_STORED_PROMPT_CHARS - 2);
      const id = store.saveUserPrompt(session, 1, prefix + '🌍 and more');
      const row = store.db.prepare('SELECT prompt_text FROM user_prompts WHERE id = ?').get(id) as { prompt_text: string };
      expect(row.prompt_text).toBe(prefix + '…');
    });

    it('stores a tag-stripped, bounded prompt_text ending in an ellipsis', () => {
      const session = createSession('content-normalized');
      const oversized = `<claude-mem-context>ignored</claude-mem-context>${'A'.repeat(MAX_STORED_PROMPT_CHARS + 250)}`;

      const id = store.saveUserPrompt(session, 1, oversized);
      const stored = store.db.prepare('SELECT prompt_text FROM user_prompts WHERE id = ?').get(id) as { prompt_text: string };

      expect(stored.prompt_text.startsWith('<claude-mem-context>')).toBe(false);
      expect(stored.prompt_text.length).toBe(MAX_STORED_PROMPT_CHARS);
      expect(stored.prompt_text.endsWith('…')).toBe(true);
    });
  });

  describe('importUserPrompt', () => {
    it('uses platform context when raw content_session_id overlaps', () => {
      const contentSessionId = 'shared-import-content-id';
      const claudeSessionDbId = store.createSDKSession(contentSessionId, 'claude-project', 'claude prompt', undefined, 'claude');
      const cursorSessionDbId = store.createSDKSession(contentSessionId, 'cursor-project', 'cursor prompt', undefined, 'cursor');
      const createdAt = new Date().toISOString();

      const cursorImport = store.importUserPrompt({
        content_session_id: contentSessionId,
        platform_source: 'cursor',
        prompt_number: 1,
        prompt_text: 'cursor imported prompt',
        created_at: createdAt,
        created_at_epoch: 1,
      });
      const claudeImport = store.importUserPrompt({
        content_session_id: contentSessionId,
        platform_source: 'claude',
        prompt_number: 1,
        prompt_text: 'claude imported prompt',
        created_at: createdAt,
        created_at_epoch: 2,
      });
      const [storedCursorPrompt] = store.getUserPromptsByIds([cursorImport.id]);
      const cursorDuplicate = store.importUserPrompt({
        ...storedCursorPrompt,
        // Resolve the replay by platform, without relying on this database's id.
        session_db_id: undefined,
      });

      expect(cursorImport.imported).toBe(true);
      expect(claudeImport.imported).toBe(true);
      expect(cursorDuplicate.imported).toBe(false);
      expect(cursorDuplicate.id).toBe(cursorImport.id);

      const rows = store.db.prepare(`
        SELECT up.prompt_text, up.session_db_id, s.platform_source
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        WHERE up.content_session_id = ?
        ORDER BY s.platform_source
      `).all(contentSessionId) as Array<{ prompt_text: string; session_db_id: number; platform_source: string }>;

      expect(rows).toEqual([
        { prompt_text: 'claude imported prompt', session_db_id: claudeSessionDbId, platform_source: 'claude' },
        { prompt_text: 'cursor imported prompt', session_db_id: cursorSessionDbId, platform_source: 'cursor' },
      ]);
    });
  });

  describe('findRecentDuplicateUserPrompt', () => {
    it('finds the newest matching retry across epoch units and excludes expired prompts', () => {
      const session = 'mixed-unit-retry';
      const sessionId = store.createSDKSession(session, 'repo', 'Retry');
      const now = Math.floor(Date.now() / 1000);
      for (const [number, epoch] of [[1, (now - 5) * 1000], [2, now - 1], [3, now - 60]]) {
        const id = store.saveUserPrompt(session, number, number === 3 ? 'Expired' : 'Retry');
        store.db.run('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?', [epoch, id]);
      }

      expect(store.findRecentDuplicateUserPrompt(session, 'Retry', 10_000, sessionId)?.prompt_number).toBe(2);
      expect(store.findRecentDuplicateUserPrompt(session, 'Retry', 10_000)?.prompt_number).toBe(2);
      expect(store.findRecentDuplicateUserPrompt(session, 'Expired', 10_000, sessionId)).toBeUndefined();
    });

    it('matches by content session id and breaks a tie on the same instant by row id', () => {
      const session = 'mixed-unit-tie';
      store.createSDKSession(session, 'repo', 'Retry');
      const now = Math.floor(Date.now() / 1000);
      for (const [number, epoch] of [[1, now - 1], [2, (now - 1) * 1000]]) {
        const id = store.saveUserPrompt(session, number, 'Retry');
        store.db.run('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?', [epoch, id]);
      }

      expect(findRecentDuplicateUserPromptRecord(store.db, session, 'Retry', 10_000)?.prompt_number).toBe(2);
    });

    it('finds a duplicate within the window', () => {
      const session = createSession('duplicate-prompt-session');
      const id = store.saveUserPrompt(session, 1, 'Repeated prompt');

      const duplicate = store.findRecentDuplicateUserPrompt(session, 'Repeated prompt', 10_000);

      expect(duplicate?.id).toBe(id);
      expect(duplicate?.prompt_number).toBe(1);
      expect(duplicate?.prompt_text).toBe('Repeated prompt');
    });
  });

  describe('getPromptNumberFromUserPrompts', () => {
    it('returns 0 when none exist', () => {
      expect(store.getPromptNumberFromUserPrompts('nonexistent-session')).toBe(0);
    });

    it('counts prompts for the session', () => {
      const session = createSession('count-test-session');
      expect(store.getPromptNumberFromUserPrompts(session)).toBe(0);
      store.saveUserPrompt(session, 1, 'First prompt');
      expect(store.getPromptNumberFromUserPrompts(session)).toBe(1);
      store.saveUserPrompt(session, 2, 'Second prompt');
      expect(store.getPromptNumberFromUserPrompts(session)).toBe(2);
    });

    it('is session-isolated', () => {
      const a = createSession('isolation-session-a');
      const b = createSession('isolation-session-b');
      store.saveUserPrompt(a, 1, 'A1');
      store.saveUserPrompt(a, 2, 'A2');
      store.saveUserPrompt(b, 1, 'B1');

      expect(store.getPromptNumberFromUserPrompts(a)).toBe(2);
      expect(store.getPromptNumberFromUserPrompts(b)).toBe(1);
    });

    it('handles many prompts', () => {
      const session = createSession('many-prompts-session');
      for (let i = 1; i <= 100; i++) {
        store.saveUserPrompt(session, i, `Prompt ${i}`);
      }
      expect(store.getPromptNumberFromUserPrompts(session)).toBe(100);
    });
  });

  describe('getLatestPromptTextFromUserPrompts', () => {
    it('returns null when none exist', () => {
      expect(store.getLatestPromptTextFromUserPrompts('nonexistent-session')).toBeNull();
    });

    it('returns the latest non-empty prompt_text by prompt_number', () => {
      const session = createSession('latest-prompt-session');
      store.saveUserPrompt(session, 1, 'prompt1');
      store.saveUserPrompt(session, 11, 'prompt11');

      expect(store.getLatestPromptTextFromUserPrompts(session)).toBe('prompt11');
    });

    it('skips empty prompt_text and returns the previous non-empty row', () => {
      const session = createSession('latest-empty-prompt-session');
      const sessionDbId = (store.db.prepare(
        'SELECT id FROM sdk_sessions WHERE content_session_id = ?'
      ).get(session) as { id: number }).id;
      store.saveUserPrompt(session, 1, 'prompt1', sessionDbId);
      store.db.prepare(`
        INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(sessionDbId, session, 12, '   ', new Date().toISOString(), Date.now());

      expect(store.getLatestPromptTextFromUserPrompts(session, sessionDbId)).toBe('prompt1');
    });

    it('is session-isolated when the same content_session_id is shared', () => {
      const contentSessionId = 'shared-latest-content-id';
      const claudeId = store.createSDKSession(contentSessionId, 'claude-project', 'prompt1', undefined, 'claude');
      const cursorId = store.createSDKSession(contentSessionId, 'cursor-project', 'cursor first', undefined, 'cursor');
      store.saveUserPrompt(contentSessionId, 1, 'claude prompt1', claudeId);
      store.saveUserPrompt(contentSessionId, 11, 'claude prompt11', claudeId);
      store.saveUserPrompt(contentSessionId, 1, 'cursor prompt1', cursorId);

      expect(store.getLatestPromptTextFromUserPrompts(contentSessionId, claudeId)).toBe('claude prompt11');
      expect(store.getLatestPromptTextFromUserPrompts(contentSessionId, cursorId)).toBe('cursor prompt1');
    });
  });
});
