import { appendArchivedEvents } from '../sqlite/transcript-archive.js';
import { isTranscriptArchiveEnabled } from '../../shared/archived-turn.js';
import type { Database } from 'bun:sqlite';
import { logger } from '../../utils/logger.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { saveTranscriptText, type TranscriptRole } from '../sqlite/transcript-segments.js';

export interface TranscriptCaptureSettings {
  CLAUDE_MEM_OBSERVER_ENABLED?: unknown;
  CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED?: unknown;
  CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED?: unknown;
}

/**
 * Whether a turn's words are kept for Layer 3. Off when the user turned
 * capture off (nothing of the session is recorded then) or turned transcripts
 * off. Only the explicit string "false" turns it off, like the capture gate.
 */
export function shouldKeepTranscripts(settings: TranscriptCaptureSettings): boolean {
  return isObserverCaptureEnabled(settings) && settings.CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED !== 'false';
}

/**
 * Keep one speaker's words for one turn. Best effort: the prompt and summary
 * paths it rides on must never fail because a transcript could not be kept.
 * The caller passes text that is already stripped of private and memory tags.
 */
export function keepTurnTranscript(
  db: Database,
  settings: TranscriptCaptureSettings,
  input: { sessionDbId: number; promptNumber: number; role: TranscriptRole; text: string | undefined | null },
): void {
  if (!shouldKeepTranscripts(settings)) return;
  if (typeof input.text !== 'string' || !input.text.trim()) return;
  try {
    saveTranscriptText(db, { sessionDbId: input.sessionDbId, promptNumber: input.promptNumber, role: input.role, text: input.text });
    if (input.role === 'user' && isTranscriptArchiveEnabled(settings)) {
      appendArchivedEvents(db, { ...input, requireLivePrompt: true }, 'prompt', [{ role: 'user', text: input.text }]);
    }
  } catch (error) {
    logger.warn('SESSION', 'Could not keep the turn transcript', {
      sessionId: input.sessionDbId,
      promptNumber: input.promptNumber,
      role: input.role,
    }, error instanceof Error ? error : undefined);
  }
}
