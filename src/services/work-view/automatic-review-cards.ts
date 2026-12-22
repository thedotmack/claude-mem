import type { ReviewStackAutomaticSource, ReviewStackCard } from '../../shared/review-stack.js';
import { currentOwnerMove, normalizeRequestStatus, reviewIsNewerThanLifecycle } from '../../ui/my-work/src/live/status-normalization.js';
import type { WorkViewHumanRequest, WorkViewLifecycle, WorkViewWorkProduct } from '../../ui/my-work/src/live/work-view-api-types.js';
import { cardId, focusIdFor, hexDigest } from './review-stack-schema.js';
import { sharedProjectKey, sharedPublishedUrl } from './shared-projection.mjs';

interface Product extends WorkViewWorkProduct {
  productId?: string;
  atEpoch?: number;
  sourceRef?: { kind: string; id: number; index?: number };
}
type RequestFacts = Partial<Omit<WorkViewHumanRequest, 'workProduct' | 'lifecycle'>> & {
  id: string; projects?: string[]; workProduct?: Product[]; lifecycle?: Partial<WorkViewLifecycle> | null;
};
interface SnapshotFacts {
  humanRequests?: RequestFacts[];
  focusAreas?: { focusAreaId: string; name: string }[];
}

/** Do not let a filename/title double as a bearer link or a machine-local path in the projected card. */
function label(value: string | undefined | null, limit: number): string {
  if (!value) return '';
  const text = value.trim().replace(/\s+/g, ' ');
  if (!sharedProjectKey(text) || /(?:^|[\s("'=])(?:~?\/\S|[a-z]:[\\/]|file:)/i.test(text)) return '';
  for (const url of text.match(/https?:\/\/[^\s<>]+/gi) ?? []) if (!sharedPublishedUrl(url)) return '';
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
}

function localAsset(product: Product): string | undefined {
  const ref = product.sourceRef;
  if (product.available !== true || product.availability === 'origin-only' || !ref || !Number.isSafeInteger(ref.id) || ref.id <= 0) return;
  if (ref.kind === 'deliverable' && product.deliverable && product.url) {
    const prefix = `/api/deliverables/${ref.id}/`;
    if (!product.url.startsWith(prefix)) return;
    const encoded = product.url.slice(prefix.length);
    try {
      const name = decodeURIComponent(encoded);
      if (name && name !== '.' && name !== '..' && !/[\\/\x00-\x1f\x7f]/u.test(name) && encodeURIComponent(name) === encoded) return product.url;
    } catch { /* Invalid filename encoding is never an openable source. */ }
  } else if (['observation', 'work-state'].includes(ref.kind) && Number.isSafeInteger(ref.index) && ref.index! >= 0) {
    const href = `/api/work-view/file/${ref.kind}/${ref.id}/${ref.index}`;
    if (href === product.fileUrl) return href;
  }
}

// Existing action records accept weekly- plus 64 hex digits. For a projected card, the first
// half identifies its kind and source request; the other half identifies the decision or URL.
// This keeps no copy of yesterday's question, URL or authorization in a user's swipe history.
const sourceToken = (id: string) => hexDigest(JSON.stringify(['review-request', id])).slice(0, 30);
function projectedId(kind: 'decision' | 'link', id: string, key: string) {
  return 'weekly-' + (kind === 'decision' ? 'a1' : 'a2') + sourceToken(id) + hexDigest(key).slice(0, 32);
}

function* projectedRequests(snapshot: SnapshotFacts) {
  const areas = new Map((snapshot.focusAreas ?? []).map(area => [area.focusAreaId, area.name]));
  for (const request of snapshot.humanRequests ?? []) {
    const focus = label(areas.get(request.focusAreaId ?? ''), 64) || label(request.projects?.[0], 64) || 'My Work';
    // A fallback title cut from an opening user prompt may be imported personal history.
    const title = label(request.humanCopy?.title ?? (request.titleSource && request.titleSource !== 'original-human-request' ? request.title : ''), 140);
    const requestId = label(request.id, 2000) === request.id ? request.id : undefined;
    yield { request, focus, title, requestId };
  }
}

/** Only currently visible, linkable requests can authorize a retired item's user-authored history. */
export function automaticReviewSources(snapshot: SnapshotFacts): ReviewStackAutomaticSource[] {
  const sources: ReviewStackAutomaticSource[] = [];
  for (const {requestId, title, focus} of projectedRequests(snapshot)) {
    if (requestId) sources.push({id:requestId, title, focus});
  }
  return sources;
}

export function historyCardResolver(sources: readonly ReviewStackAutomaticSource[]) {
  const current = new Map(sources.map(source => [sourceToken(source.id), source]));
  return (id: string, at: number): ReviewStackCard | undefined => {
    const parts = /^weekly-(a[12])([a-f0-9]{30})[a-f0-9]{32}$/.exec(id);
    const source = parts && current.get(parts[2]);
    if (!source) return;
    const decision = parts[1] === 'a1';
    return {
      id, key:id, historical:true, requestId:source.id, createdAt:at,
      ...(decision && {category:'decision'}), title:source.title || (decision ? 'Decision' : 'Deliverable'),
      focus:source.focus, focusId:focusIdFor(source.focus), context:source.focus,
      what:decision ? 'This decision is no longer waiting for review.' : 'This link is no longer listed on the request.',
    };
  };
}

function requestDecision(request: RequestFacts, focus: string, title: string, requestId: string | undefined): ReviewStackCard | undefined {
  if (request.review?.checked) return;
  const items = request.items ?? [];
  const updated = request.updatedAtEpoch ?? items.reduce((latest, item) => Math.max(latest, item.lastUpdateEpoch || 0), 0);
  const progress = request.progress && reviewIsNewerThanLifecycle(request.progress, request.lifecycle) ? request.progress : null;
  if (progress?.state === 'shipped' || progress?.state === 'abandoned') return;
  const move = currentOwnerMove(progress, updated);
  const status = normalizeRequestStatus({
    items, lifecycle: request.lifecycle?.explicit ? { explicit: true, status: request.lifecycle.status ?? null, complete: request.lifecycle.complete } : null,
    checked: false, ownerMoveRecorded: !!move,
    progressState: progress?.state,
    // A fresh owner review, or an explicit work-state status, must still cover this version of the request.
    progressPercent: Date.parse(progress?.reviewedThrough ?? '') >= updated ? progress?.percent : null,
  }, updated);
  if (status !== 'needs-you' && status !== 'needs-review' && status !== 'done') return;
  const next = label(move?.what ?? items.find(item => item.nextStep?.text)?.nextStep?.text, 360);
  const what = next || (status === 'needs-you' ? 'This request is waiting for your input.' : 'Review the completed work for this request.');
  // Refresh timestamps and rewritten summaries must not resurrect the same decision. Status-only checks
  // cover the request's content, so a newly delivered version can be reviewed independently.
  const outputs = new Set<string>();
  if (!next) for (const product of request.workProduct ?? []) {
    if (['commit', 'branch'].includes(product.kind.toLowerCase())) continue;
    const identity = product.productId || sharedPublishedUrl(product.url);
    if (identity) outputs.add(identity);
  }
  const key = 'auto-decision:' + hexDigest(JSON.stringify([request.id, next || [status, [...outputs].sort()]]));
  return {
    key, id: projectedId('decision', request.id, key), ...(requestId && { requestId }), category: 'decision', focus, focusId: focusIdFor(focus),
    title: title || 'Review request', what, context: label(progress?.summary, 360) || focus,
    createdAt: Math.max(0, Date.parse(move?.since ?? '') || updated),
  };
}

/** Use the full account/device-scoped request snapshot, before the overview limits each request to three products.
 * Projected cards carry only display facts. Swipe events persist the same opaque identities on either surface. */
export function automaticReviewCards(snapshot: SnapshotFacts, { localFiles = false } = {}): ReviewStackCard[] {
  const cards = new Map<string, ReviewStackCard>();
  for (const {request, focus, title, requestId} of projectedRequests(snapshot)) {
    const decision = requestDecision(request, focus, title, requestId);
    if (decision) cards.set(decision.id, decision);
    for (const product of request.workProduct ?? []) {
      if (['commit', 'branch'].includes(product.kind.toLowerCase())) continue;
      const file = /^local_[a-f0-9]{64}$/.test(product.productId ?? '');
      const source = file ? null : sharedPublishedUrl(product.url);
      if (!file && !source?.startsWith('https://')) continue;
      if (product.available === false && product.availability !== 'origin-only') continue;
      const localSource = file && localFiles ? localAsset(product) : undefined;
      const key = file ? 'auto-file:' + product.productId : 'auto-link:' + hexDigest(source!);
      const name = label(product.title, 140) || (source ? new URL(source).hostname : 'File');
      const kind = label(product.kind, 64) || 'file';
      const card: ReviewStackCard = {
        key, id: file ? cardId(key) : projectedId('link',request.id,key), focus, focusId: focusIdFor(focus), ...(requestId && { requestId }),
        title: name, what: title || kind, context: focus, createdAt: Number.isSafeInteger(product.atEpoch) && product.atEpoch! > 0 ? product.atEpoch! : 0,
        ...(source && { source }),
        ...(localSource && { localSource }),
      };
      const raster = /\.(?:png|jpe?g|webp)$/i;
      if (kind === 'image' && localSource && raster.test(product.sourceRef?.kind === 'deliverable' ? localSource : name)) card.localPreview = localSource;
      if (source && kind === 'image' && raster.test(new URL(source).pathname)) card.preview = source;
      const existing = cards.get(key);
      // A second request quoting an already reviewed link must not replace its source or its swipe history.
      // Prefer the first dated publication. Undated references follow dated ones; ties use stable request identity.
      // Files already have their own stable ID and retain the newest available metadata.
      const rank = (entry: ReviewStackCard) => file ? -entry.createdAt : entry.createdAt || Infinity;
      if (!existing || rank(card) < rank(existing) ||
        (rank(card) === rank(existing) && (card.requestId ?? card.id) < (existing.requestId ?? existing.id))) {
        cards.set(key, card);
      }
    }
  }
  return [...cards.values()];
}
