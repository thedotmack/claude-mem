import { normalizePlatformSource } from './platform-source.js';

export const REJECTED_PARENT_REASON = 'The parent session was rejected during import';

export interface RejectedParentSessions {
  /** Memory IDs whose children (observations, summaries) must not be imported. */
  memorySessionIds: Set<string>;
  /** The same for prompts, which name no memory ID: content IDs, each with its rejected parents' platforms. */
  contentSessionPlatforms: Map<string, Set<string>>;
}

/**
 * The parents in this export that were rejected and are not here already, by
 * memory ID and by content ID. Either ID can still resolve locally, to an
 * unrelated session, so children are kept only when the local session is the
 * same one.
 *
 * By memory ID, `localOwnerOf` must show that the local owner
 *  - has the parent's content ID (the parent row was invalid, or it named
 *    another platform, as exports from before v12 do by naming none); or
 *  - is a Cloud Sync stub, whose content ID is the memory ID itself until
 *    the real one arrives (SyncApply).
 *
 * By content ID, that same owner is enough, and so is a local session with the
 * parent's platform and content ID (`hasLocalSession`): that pair is a
 * session's identity, whoever owns the exported memory ID and even if the
 * export has none. A parent that names no platform matches on content ID alone.
 *
 * Rejections include validation failures, so the parent row is still untyped.
 */
export function rejectedParentSessions(
  sessions: readonly unknown[] | undefined,
  rejections: readonly { index: number }[],
  localOwnerOf: (memorySessionId: string) => { content_session_id: string } | null | undefined,
  hasLocalSession: (contentSessionId: string, platformSource: string | undefined) => boolean,
): RejectedParentSessions {
  const memorySessionIds = new Set<string>();
  const contentSessionPlatforms = new Map<string, Set<string>>();
  for (const { index } of rejections) {
    const row = sessions?.[index] as {
      memory_session_id?: unknown;
      content_session_id?: unknown;
      platform_source?: unknown;
    } | null | undefined;
    const memorySessionId = row?.memory_session_id;
    const contentSessionId = row?.content_session_id;
    if (typeof memorySessionId === 'string') {
      const localContentId = localOwnerOf(memorySessionId)?.content_session_id;
      if (localContentId !== undefined
        && (localContentId === contentSessionId || localContentId === memorySessionId)) continue;
      memorySessionIds.add(memorySessionId);
    }
    if (typeof contentSessionId !== 'string' || contentSessionId === '') continue;
    const platformSource = typeof row?.platform_source === 'string'
      ? normalizePlatformSource(row.platform_source)
      : undefined;
    if (hasLocalSession(contentSessionId, platformSource)) continue;
    const platforms = contentSessionPlatforms.get(contentSessionId) ?? new Set<string>();
    platforms.add(normalizePlatformSource(platformSource));
    contentSessionPlatforms.set(contentSessionId, platforms);
  }
  return { memorySessionIds, contentSessionPlatforms };
}

/**
 * Whether a prompt row belongs to a rejected parent. A row that names no
 * platform cannot be told apart from another platform's session under the same
 * content ID, so it is withheld too.
 */
export function promptHasRejectedParent(
  prompt: { content_session_id?: unknown; platform_source?: unknown } | null | undefined,
  contentSessionPlatforms: RejectedParentSessions['contentSessionPlatforms'],
): boolean {
  if (typeof prompt?.content_session_id !== 'string') return false;
  const platforms = contentSessionPlatforms.get(prompt.content_session_id);
  if (!platforms) return false;
  return typeof prompt.platform_source !== 'string'
    || platforms.has(normalizePlatformSource(prompt.platform_source));
}
