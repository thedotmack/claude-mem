export const REJECTED_PARENT_REASON = 'The parent session was rejected during import';

/**
 * A child-only export may refer to a local session. A rejected parent in this
 * export makes that same lookup unsafe, even if the ID also resolves locally.
 * Rejections include validation failures, so the parent row is still untyped.
 */
export function rejectedMemorySessionIds(
  sessions: readonly unknown[] | undefined,
  rejections: readonly { index: number }[],
): Set<string> {
  const ids = new Set<string>();
  for (const { index } of rejections) {
    const row = sessions?.[index];
    if (row && typeof row === 'object' && 'memory_session_id' in row && typeof row.memory_session_id === 'string') {
      ids.add(row.memory_session_id);
    }
  }
  return ids;
}
