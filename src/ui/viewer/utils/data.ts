import { Observation, Summary, UserPrompt, FeedItem } from '../types';
import { epochMs } from '../../epoch-ms';
import { feedCursorSide, type FeedBoundary } from './feed-boundary';

export function mergeAndDeduplicateByProject<T extends { id: number; project?: string }>(
  liveItems: T[],
  paginatedItems: T[]
): T[] {
  const seen = new Set<number>();
  return [...liveItems, ...paginatedItems].filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** The order of rows of one instant; within a kind the server lists the higher id first. */
const KIND_ORDER: FeedItem['itemType'][] = ['observation', 'summary', 'prompt'];
const byKind = (a: FeedItem['itemType'], b: FeedItem['itemType']) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b);

export function buildFeedItems(
  observations: Observation[],
  summaries: Summary[],
  prompts: UserPrompt[]
): FeedItem[] {
  const combined: FeedItem[] = [
    ...observations.map(o => ({ ...o, itemType: 'observation' as const })),
    ...summaries.map(s => ({ ...s, itemType: 'summary' as const })),
    ...prompts.map(p => ({ ...p, itemType: 'prompt' as const }))
  ];

  // The server pages by the instant a row names (`asMs(created_at_epoch)`); a legacy
  // row stores seconds, so sorting the raw column here would reorder what arrived.
  return combined.sort((a, b) => epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch)
    || byKind(a.itemType, b.itemType) || b.id - a.id);
}

/**
 * How many rows, from the newest, no later page can put a row above. Observations, summaries and prompts page
 * separately, and a page of prompts can reach months further back than a page of observations: rows past the place
 * where a kind with more to load ends wait, or its next page lands above what was already read.
 */
export function settledRowCount(items: FeedItem[], unfinished: { kind: FeedItem['itemType']; loadedTo: FeedBoundary }[]): number {
  const waiting = items.findIndex(item => unfinished.some(({ kind, loadedTo }) => {
    if (item.itemType === kind) return feedCursorSide(item, loadedTo) === 'older';
    const at = epochMs(item.created_at_epoch);
    return at < loadedTo.at || (at === loadedTo.at && byKind(item.itemType, kind) > 0);
  }));
  return waiting === -1 ? items.length : waiting;
}
