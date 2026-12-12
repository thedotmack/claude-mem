export const REJECTED_PARENT_REASON = 'The parent session was rejected during import';

/**
 * Memory IDs whose children must not be imported because their parent in this
 * export was rejected. The ID can still resolve locally, to an unrelated
 * session, so children are kept only when `localOwnerOf` shows that the local
 * session is the same one:
 *  - it has the parent's content ID (the parent row was invalid, or it named
 *    another platform, as exports from before v12 do by naming none);
 *  - it is a Cloud Sync stub, whose content ID is the memory ID itself until
 *    the real one arrives (SyncApply).
 * Rejections include validation failures, so the parent row is still untyped.
 */
export function rejectedMemorySessionIds(
  sessions: readonly unknown[] | undefined,
  rejections: readonly { index: number }[],
  localOwnerOf: (memorySessionId: string) => { content_session_id: string } | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const { index } of rejections) {
    const row = sessions?.[index] as { memory_session_id?: unknown; content_session_id?: unknown } | null | undefined;
    if (typeof row?.memory_session_id !== 'string') continue;
    const localContentId = localOwnerOf(row.memory_session_id)?.content_session_id;
    const sameSession = localContentId !== undefined
      && (localContentId === row.content_session_id || localContentId === row.memory_session_id);
    if (!sameSession) ids.add(row.memory_session_id);
  }
  return ids;
}
