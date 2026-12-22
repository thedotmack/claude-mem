import { z } from 'zod';
import { isObserverCaptureEnabled, type ObserverCaptureSettings } from './observer-capture.js';

interface ArchiveSettings extends ObserverCaptureSettings {
  CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED?: unknown;
  CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED?: unknown;
}

export function isTranscriptArchiveEnabled(settings: ArchiveSettings): boolean {
  // Pre-archive configurations can omit the key. Respect an explicit opt-out.
  const archive = settings.CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED;
  return (archive === undefined || archive === 'true' || archive === true)
    && settings.CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED !== 'false' && isObserverCaptureEnabled(settings);
}

// Shared by the hook, local HTTP validator and SQLite reader. Never accept a path.
export const transcriptEventSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool_use', 'tool_result']),
  text: z.string().min(1),
  toolUseId: z.string().min(1).max(512).optional(),
  toolName: z.string().min(1).max(512).optional(),
  createdAtEpoch: z.number().int().positive().optional(),
}).strict();

export const transcriptTurnSchema = z.object({
  events: z.array(transcriptEventSchema).min(2).max(4096),
  partial: z.boolean(),
}).strict();

export type TranscriptEvent = z.infer<typeof transcriptEventSchema>;
export type TranscriptTurn = z.infer<typeof transcriptTurnSchema>;
