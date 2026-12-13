import { normalizePlatformSource } from './platform-source.js';

export const REJECTED_PARENT_REASON = 'The parent session was rejected during import';

/** The key a prompt row's parent is recognised by: its platform and content session id. */
export function rejectedParentContentKey(platformSource: unknown, contentSessionId: string): string {
  return `${normalizePlatformSource(typeof platformSource === 'string' ? platformSource : undefined)}\0${contentSessionId}`;
}

export interface RejectedParentSessions {
  /** Memory IDs whose children (observations, summaries) must not be imported. */
  memorySessionIds: Set<string>;
  /**
   * `rejectedParentContentKey` of the same parents, for the children that name a
   * content session instead of a memory session: prompt rows carry only the
   * content ID, and importing one resolves it locally — to another session when
   * this export's parent is not here.
   */
  contentSessionKeys: Set<string>;
  /**
   * The content IDs of the same parents without their platform, for a prompt row
   * that names none: it cannot be told apart from the other platform's session
   * under that ID, so such a row is kept out of the import too.
   */
  contentSessionIds: Set<string>;
}

/**
 * The parents in this export that were rejected and are not the same session
 * locally, by memory ID and by content ID. The ID can still resolve locally, to
 * an unrelated session, so a parent is kept only when `localOwnerOf` shows that
 * the local session is the same one:
 *  - it has the parent's content ID (the parent row was invalid, or it named
 *    another platform, as exports from before v12 do by naming none);
 *  - it is a Cloud Sync stub, whose content ID is the memory ID itself until
 *    the real one arrives (SyncApply).
 * Rejections include validation failures, so the parent row is still untyped.
 */
export function rejectedParentSessions(
  sessions: readonly unknown[] | undefined,
  rejections: readonly { index: number }[],
  localOwnerOf: (memorySessionId: string) => { content_session_id: string } | null | undefined,
): RejectedParentSessions {
  const memorySessionIds = new Set<string>();
  const contentSessionKeys = new Set<string>();
  const contentSessionIds = new Set<string>();
  for (const { index } of rejections) {
    const row = sessions?.[index] as {
      memory_session_id?: unknown;
      content_session_id?: unknown;
      platform_source?: unknown;
    } | null | undefined;
    if (typeof row?.memory_session_id !== 'string') continue;
    const localContentId = localOwnerOf(row.memory_session_id)?.content_session_id;
    const sameSession = localContentId !== undefined
      && (localContentId === row.content_session_id || localContentId === row.memory_session_id);
    if (sameSession) continue;
    memorySessionIds.add(row.memory_session_id);
    if (typeof row.content_session_id === 'string' && row.content_session_id !== '') {
      contentSessionKeys.add(rejectedParentContentKey(row.platform_source, row.content_session_id));
      contentSessionIds.add(row.content_session_id);
    }
  }
  return { memorySessionIds, contentSessionKeys, contentSessionIds };
}

/** The memory IDs of `rejectedParentSessions` alone, for callers that import no content-addressed children. */
export function rejectedMemorySessionIds(
  sessions: readonly unknown[] | undefined,
  rejections: readonly { index: number }[],
  localOwnerOf: (memorySessionId: string) => { content_session_id: string } | null | undefined,
): Set<string> {
  return rejectedParentSessions(sessions, rejections, localOwnerOf).memorySessionIds;
}
