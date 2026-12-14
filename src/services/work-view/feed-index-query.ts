import type { FeedAsset, FeedDefinition, FeedEntry, FeedEvidenceRef, FeedScopes, FeedSeen } from '../../shared/work-feed.js';
import { canonicalJson } from '../sync/CanonicalContent.js';

export function feedRequestKey(ref: FeedEvidenceRef): string {
  return canonicalJson(ref.kind === 'group' ? {kind:ref.kind,key:ref.key} : ref);
}

export type FeedIndexRecord = {
  [K in keyof FeedValues]: { kind: K; key: string; writer: string; revision: string; value: FeedValues[K]; seenRevision?: string }
}[keyof FeedValues];
interface FeedValues {
  'feed-asset': FeedAsset;
  'feed-definition': FeedDefinition;
  'feed-entry': FeedEntry;
  'feed-seen': FeedSeen;
}
export type FeedIndexKind = keyof FeedValues;
export type ScopeFilter = 'project' | 'agent' | 'person' | 'focus' | 'instruction';
export type FeedFilters = Partial<Record<ScopeFilter | 'type', string | string[]>> & { since?: number; until?: number };
export interface FeedIndexOptions {
  deviceId: string;
  kind: FeedIndexKind;
  readerId?: string;
  /** Current worker policy. Source folders remain private to the local grant check. */
  excludedProjects?: string;
  authorize: (record: FeedIndexRecord) => boolean;
  /** Legacy conversation keys may themselves be private locators. Check such a source locally. */
  authorizeLocalSession?: (id: number) => boolean;
  filters?: FeedFilters;
  /** Invoked once inside the same transaction as row and source selection. */
  /** A live turn only examines this many candidate heads, even if most have been revoked. */
  candidateLimit?: number;
  /** Internal candidate position for bounded live instruction selection. */
  visitCandidate?: (key:string) => void;
  /** A custom definition ORs IDs within a dimension and ANDs across dimensions. */
  matchingScopes?: FeedScopes;
  rankSignals?: () => { requests:Record<string,number>; focus:Record<string,number> };
  before?: string | null;
  limit?: number;
}
export interface FeedPage { items: FeedIndexRecord[]; nextCursor: string | null }

// Cursors contain only the last item the principal was allowed to see. They
// carry no access rights; every query repeats the current authorization.
export function encodeFeedCursor(atEpoch: number, key: string, rank?: number): string {
  return Buffer.from(JSON.stringify(rank === undefined ? [atEpoch,key] : [rank,atEpoch,key])).toString('base64url');
}
export function decodeFeedCursor(before?: string | null, ranked = false): {atEpoch:number; key:string; rank?:number} | null {
  if (before == null) return null;
  if (before.length <= 6000 && /^[A-Za-z0-9_-]+$/.test(before)) {
    try {
      const tuple = JSON.parse(Buffer.from(before, 'base64url').toString('utf8'));
      if (!Array.isArray(tuple) || tuple.length !== (ranked ? 3 : 2)) throw new Error();
      const rank = ranked ? tuple.shift() : undefined;
      if (ranked && (!Number.isSafeInteger(rank) || rank < 0)) throw new Error();
      if (tuple.length === 2 && Number.isSafeInteger(tuple[0]) && tuple[0] >= 0
        && typeof tuple[1] === 'string' && tuple[1].length > 0 && tuple[1].length <= 1024
        && encodeFeedCursor(tuple[0],tuple[1],rank) === before) return {atEpoch:tuple[0], key:tuple[1], ...(ranked ? {rank} : {})};
    } catch { /* Malformed cursors all produce the same error. */ }
  }
  throw new TypeError('Invalid work feed cursor');
}
export function feedRecordTime(record: FeedIndexRecord): number {
  if (record.kind === 'feed-entry') return record.value.createdAt;
  if (record.kind === 'feed-asset') return record.value.eventAt;
  return 0;
}
