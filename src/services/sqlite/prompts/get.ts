
import type { Database } from 'bun:sqlite';
import { logger } from '../../../utils/logger.js';
import type { LatestPromptResult } from '../../../types/database.js';
import { DEFAULT_PLATFORM_SOURCE } from '../../../shared/platform-source.js';
import { asMs } from '../../telemetry/common.js';
import { epochMs } from '../../../shared/epoch-ms.js';
import type { ThreadPrompt } from '../../../shared/compaction-note.js';
import { isStoredPromptTextCut, MAIN_THREAD_AGENT_ID } from '../prompt-storage.js';
import { VISIBLE_USER_PROMPT_SQL } from '../user-prompt-visibility.js';

export function findRecentDuplicateUserPrompt(
  db: Database,
  contentSessionId: string,
  promptText: string,
  windowMs: number,
  sessionDbId?: number
): LatestPromptResult | undefined {
  const cutoffEpoch = Date.now() - windowMs;
  const whereClause = sessionDbId !== undefined ? 'up.session_db_id = ?' : 'up.content_session_id = ?';
  const sessionParam = sessionDbId ?? contentSessionId;
  const stmt = db.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${whereClause}
      AND up.prompt_text = ?
      AND ${asMs('up.created_at_epoch')} >= ?
    ORDER BY ${asMs('up.created_at_epoch')} DESC, up.id DESC
    LIMIT 1
  `);

  const row = stmt.get(sessionParam, promptText, cutoffEpoch) as LatestPromptResult | null;
  return row ? { ...row, created_at_epoch: epochMs(row.created_at_epoch) } : undefined;
}

export interface ThreadPromptHistory {
  /** The main thread's prompts, oldest first. */
  prompts: ThreadPrompt[];
  /** Prompts stored before claude-mem recorded which thread sent one, or not captured by a hook. */
  unattributedPromptCount: number;
}

/**
 * What the main thread of one session was asked. A host can send a child
 * thread's prompt under its parent's session id (Codex does, with an
 * agent_id): those are written by the parent agent, not by the user, and are
 * left out. A prompt with no recorded thread is counted but not returned,
 * since it may be a child's.
 *
 * Takes the row id of the session, not the host's session id: two hosts can
 * use the same one.
 */
export function getMainThreadPromptHistory(db: Database, sessionDbId: number): ThreadPromptHistory {
  const rows = db.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${MAIN_THREAD_AGENT_ID}')
      AND ${VISIBLE_USER_PROMPT_SQL}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(sessionDbId) as Array<{ promptNumber: number; text: string; agentId: string | null }>;
  const prompts = rows.flatMap((row, index) => row.agentId === null ? [] : [{
    promptNumber: row.promptNumber,
    text: row.text,
    isFirstOfSession: index === 0,
    isStoredCopyCut: isStoredPromptTextCut(row.text),
  }]);
  return { prompts, unattributedPromptCount: rows.length - prompts.length };
}
