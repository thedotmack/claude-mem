import { epochMs } from '../../epoch-ms';

/**
 * Where a viewer feed page ends: the instant its last row names, and that row's
 * id. The feed orders by the same instant (`asMs(created_at_epoch)` in
 * PaginationHelper), because the column holds seconds in legacy rows and
 * milliseconds in everything since, alongside each other after an import or a
 * restore. Comparing the stored values instead would read a seconds row as 1970
 * and stop a refresh in the wrong place.
 */
export interface FeedBoundary {
  at: number;
  id: number;
}

export type FeedCursorSide = 'newer' | 'cursor' | 'older';

export function feedBoundaryOf(row: { created_at_epoch: number; id: number } | undefined): FeedBoundary | null {
  return row && Number.isFinite(row.created_at_epoch) ? { at: epochMs(row.created_at_epoch), id: row.id } : null;
}

/**
 * `newer` rows extend a refreshed window, `cursor` is the row the window ended
 * at, and `older` is past it: the refreshed list keeps everything up to and
 * including the cursor row, as the feed's (instant DESC, id DESC) order defines.
 */
export function feedCursorSide(
  row: { created_at_epoch: number; id: number },
  boundary: FeedBoundary,
): FeedCursorSide {
  const at = epochMs(row.created_at_epoch);
  if (at < boundary.at || (at === boundary.at && row.id < boundary.id)) return 'older';
  return at === boundary.at && row.id === boundary.id ? 'cursor' : 'newer';
}
