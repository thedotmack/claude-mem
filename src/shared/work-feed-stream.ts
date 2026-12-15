// Wire contract for the reader and the worker. A cursor belongs to a single
// replica and grant. An invalidated cursor requires a fresh authorized page.
import type { FeedAsset, FeedDefinition, FeedEntry, FeedEvidenceRef, FeedSeen } from './work-feed.js';

interface FeedValues {
  'feed-entry': FeedEntry;
  'feed-asset': FeedAsset;
  'feed-definition': FeedDefinition;
  'feed-seen': FeedSeen;
}

export interface FeedRecordDetail {
  sources: Array<{ref:FeedEvidenceRef;href:string}>;
  contentHref?: string;
  originHref?: string;
  originalAsk?: string;
  reviewer?: string;
  reviewCardId?: string;
}

export type FeedIndexKind = keyof FeedValues;
export type FeedIndexRecord = {
  [K in FeedIndexKind]: {kind: K; key: string; writer: string; revision: string; value: FeedValues[K]; seenRevision?: string; rank?: number; detail?: FeedRecordDetail}
    & (K extends 'feed-definition' ? {editToken?: string} : {})
}[FeedIndexKind];

export const FEED_COLLECTIONS = {entries: 'feed-entry', assets: 'feed-asset', definitions: 'feed-definition'} as const;
export type FeedCollection = keyof typeof FEED_COLLECTIONS;
export const FEED_STREAM_EVENTS = {batch: 'feed-batch', reset: 'feed-reset', ready: 'feed-ready'} as const;

export interface FeedStreamPage {
  items: FeedIndexRecord[];
  nextCursor: string | null;
  watermark: string;
}

export interface FeedStreamBatch {
  /** Present for a replacement ranked page, including an empty one. */
  page?: {nextCursor:string|null};
  upserts: FeedIndexRecord[];
  removed: string[];
}

export interface FeedStreamReady {
  watermark: string;
  upstreamLive: boolean;
}
