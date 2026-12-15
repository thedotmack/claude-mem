import { createHash } from 'node:crypto';
import { canonicalJson } from '../sync/CanonicalContent.js';
import type { FeedEntry } from '../../shared/work-feed.js';

export const feedDigest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const liveFeedCausePrefix = (device: string, receipts: readonly string[]) =>
  feedDigest([device,[...receipts].sort()]) + '.';

export function deliveredAssetForPersonScope(entry: FeedEntry): string | undefined {
  if (!entry.scopes.personIds.length) return;
  if (entry.deliveryFacts) return entry.deliveryFacts[0].assetId;
  const ref = entry.continuation;
  // A viewing-copy announcement was caused by that file alone. Other
  // updates can link the same file while carrying an independent actor.
  if (ref?.kind === 'asset' && entry.cause.startsWith(liveFeedCausePrefix(entry.originDeviceId,[feedDigest(ref)]))) return ref.key;
}
