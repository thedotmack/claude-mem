import { createHash } from 'node:crypto';

/**
 * The local session identity of one imported export group. Its rows carry this
 * as `memory_session_id`, or this plus `-<deletedAt>` after a session deletion.
 */
export function historyContentId(source: string, conversationId: string, projectId: string | null, project: string): string {
  return 'history-' + createHash('sha256').update(JSON.stringify([source, conversationId, projectId, project])).digest('hex');
}

/** True when `memorySessionId` was written for the group identified by `contentId`. */
export function isHistoryMemorySessionOf(contentId: string, memorySessionId: string): boolean {
  return memorySessionId === contentId || memorySessionId.startsWith(contentId + '-');
}
