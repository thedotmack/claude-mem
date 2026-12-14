// Portable work identities and bounded disclosures. Authorization is evaluated
// separately against the current owner and every source at read/write time.
export const WORK_FEED_KINDS = ['feed-entry', 'feed-asset', 'feed-definition', 'feed-seen'] as const;
export type WorkFeedKind = typeof WORK_FEED_KINDS[number];
const kinds = new Set<string>(WORK_FEED_KINDS);
export const isWorkFeedKind = (kind: string): kind is WorkFeedKind => kinds.has(kind);
export const WORK_FEED_SCOPE_KEYS = ['projectIds', 'agentIds', 'personIds', 'focusIds', 'instructionIds'] as const;
export const FEED_ATTRIBUTION_SCOPES = /* @__PURE__ */ WORK_FEED_SCOPE_KEYS.filter(key => key !== 'instructionIds');
export type FeedScopes = Record<typeof WORK_FEED_SCOPE_KEYS[number], string[]>;

export const LIBRARY_CAPTURE_SIGNALS = ['write','declaration','attachment','publish'] as const;
export const FEED_ASSET_TYPES = ['image', 'pdf', 'video', 'audio', 'slides', 'document', 'web', 'text', 'spreadsheet', 'other'] as const;
export type FeedAssetType = typeof FEED_ASSET_TYPES[number];
export const FEED_ASSET_TYPE_LABELS: Record<FeedAssetType, string> = {
  image: 'Image', pdf: 'PDF', video: 'Video', audio: 'Audio', slides: 'Slides', document: 'Document',
  web: 'Web page', text: 'Text', spreadsheet: 'Spreadsheet', other: 'Other file',
};

// The collector reports availability for this version. A later verification
// can move any unavailable version to available, or withdraw a representation.
export const FEED_ASSET_AVAILABILITY = ['origin-only', 'available', 'missing', 'denied', 'unsupported', 'failed', 'unresolved'] as const;
export type FeedAssetAvailability = typeof FEED_ASSET_AVAILABILITY[number];
export const FEED_ASSET_AVAILABILITY_LABELS: Record<FeedAssetAvailability, string> = {
  'origin-only': 'Available on the source device', available: 'Available', missing: 'Source missing',
  denied: 'Source access denied', unsupported: 'Preview unavailable for this format', failed: 'Conversion failed',
  unresolved: 'Availability unconfirmed',
};

export const FEED_ROW_EVIDENCE_KINDS = ['observation', 'summary', 'prompt', 'work-state'] as const;
export type FeedEvidenceRef =
  | { kind: typeof FEED_ROW_EVIDENCE_KINDS[number]; device: string; row: string }
  | { kind: 'session'; conversation: string }
  | { kind: 'group'; key: string; revision: string; valueHash?: string }
  | { kind: 'progress'; key: string; revision: string; facet?: undefined; valueHash?: string }
  | { kind: 'progress'; key: string; revision: string; facet: 'milestone'; index: number }
  | { kind: 'progress'; key: string; revision: string; facet: 'outcome' }
  | { kind: 'rule'; key: string; revision: string; device: string; row: string }
  | { kind: 'asset'; key: string };

export interface FeedEntry {
  id: string;
  originDeviceId: string;
  cause: string;
  purpose: string;
  createdAt: number;
  authorId?: string;
  headline: string;
  body: string;
  request: FeedEvidenceRef;
  evidence: FeedEvidenceRef[];
  assetIds: string[];
  scopes: FeedScopes;
  /** Definitions visible during authorship, independent of which instruction matched. */
  /** Verified interactive prompts at this entry's origin, pinned to their source revisions. */
  ownerDirections?: Array<{source:{kind:'prompt';device:string;row:string};revision:string}>;
  /** Exact immutable inspection facts supporting this delivery update. */
  deliveryFacts?: Array<{assetId:string; digest:string}>;
  definitionGrants?: Array<{ id: string; revision: string; valueHash: string }>;
  ownerAction?: { approvalBy?:string; text: string; evidence: FeedEvidenceRef[] };
  continuation?: FeedEvidenceRef;
}

export interface FeedAsset {
  id: string;
  originDeviceId: string;
  sourceEventId: string;
  producerId?: string;
  captureSignal?: typeof LIBRARY_CAPTURE_SIGNALS[number];
  outputSlot: string;
  version: string;
  title: string;
  assetType: FeedAssetType;
  eventAt: number;
  provenance: FeedEvidenceRef[];
  scopes: FeedScopes;
  contentHash?: string;
  representation?: { id: string; recipe: string };
  availability: FeedAssetAvailability;
  failureReason?: string;
  inspectionRefs: FeedEvidenceRef[];
  /** The origin verified the first provenance prompt against this exact revision and text. */
  requestBinding?: Pick<import('./delivery-inspection.js').DeliveryInspection, 'requestRevision' | 'requestHash'>;
  requestBindingReason?: import('./delivery-inspection.js').RequestBindingReason;
  inspection?: import('./delivery-inspection.js').DeliveryInspection;
}

export interface FeedDefinition { id: string; ownerId: string; instruction: string; scopes: FeedScopes }
export interface FeedSeen { readerId: string; entryId: string; seenRevision: string }
