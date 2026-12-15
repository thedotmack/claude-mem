import type { FeedPageId as WorkDestination } from '../../../app-places.ts'
import { encodeFeedCursor } from '../../../../shared/work-feed-cursor.ts'
import { FEED_ASSET_TYPE_LABELS, type FeedEvidenceRef, type FeedScopes } from '../../../../shared/work-feed.ts'
import type { FeedIndexRecord, FeedStreamBatch } from '../../../../shared/work-feed-stream.ts'

export type EntryRecord = Extract<FeedIndexRecord, {kind: 'feed-entry'}>
export type AssetRecord = Extract<FeedIndexRecord, {kind: 'feed-asset'}>
export type DefinitionRecord = Extract<FeedIndexRecord, {kind: 'feed-definition'}>

// Feed links select one perspective at a time. Any perspective can open any other.
export const PERSPECTIVES = ['for-you', 'projects', 'people', 'bots', 'focus', 'custom'] as const
export type Perspective = typeof PERSPECTIVES[number]
export const PERSPECTIVE_LABELS: Record<Perspective, string> = {
  'for-you': 'For you', projects: 'Projects', people: 'People', bots: 'Bots', focus: 'Focus', custom: 'Custom',
}
export const DIMENSIONS = {
  project: {label: 'Project', any: 'Any project', choose: 'Choose a project', scope: 'projectIds'},
  person: {label: 'Person', any: 'Any person', choose: 'Choose a person', scope: 'personIds'},
  agent: {label: 'Bot', any: 'Any bot', choose: 'Choose a bot', scope: 'agentIds'},
  focus: {label: 'Focus area', any: 'Any focus area', choose: 'Choose a focus area', scope: 'focusIds'},
} as const satisfies Record<string, {label: string; any: string; choose: string; scope: keyof FeedScopes}>
export type Dimension = keyof typeof DIMENSIONS
export const perspectiveDimension: Partial<Record<Perspective, Dimension>> = {
  projects: 'project', people: 'person', bots: 'agent', focus: 'focus',
}
export const dimensions = Object.keys(DIMENSIONS) as Dimension[]
export const filterFields = [...dimensions, 'since', 'until', 'type', 'instruction'] as const
export type FilterField = typeof filterFields[number]
export type FeedFilters = Partial<Record<FilterField, string>>
export type { FeedPageId as WorkDestination } from '../../../app-places.ts'
export function filterParam(key: string) { return 'wf' + key[0].toUpperCase() + key.slice(1) }

export function readFeedPlace(url: URL) {
  const perspective = PERSPECTIVES.find(p => p === url.searchParams.get('wfPerspective')) ?? 'for-you'
  const filters: FeedFilters = {}
  for (const key of filterFields) {
    const v = url.searchParams.get(filterParam(key))?.trim()
    if (v) filters[key] = v
  }
  return {perspective, filters}
}

export function collectionQuery(filters: FeedFilters, library = false) {
  const query = new URLSearchParams()
  for (const field of dimensions) if (filters[field]) query.set(field, filters[field]!)
  if (library && filters.type && Object.hasOwn(FEED_ASSET_TYPE_LABELS, filters.type)) query.set('type', filters.type)
  if (!library && filters.instruction) query.set('instruction', filters.instruction)
  for (const key of ['since', 'until'] as const) {
    if (!filters[key]) continue
    const day = new Date(filters[key] + 'T00:00:00')
    if (!Number.isFinite(day.getTime())) continue
    if (key === 'until') day.setHours(23, 59, 59, 999)
    query.set(key, String(day.getTime()))
  }
  return query
}

/** A copyable address. Filters survive a same-destination detail visit and Back. */
export function feedHref(url: URL, destination: WorkDestination, options: {
  id?: string; perspective?: Perspective; filters?: FeedFilters; hash?: string
} = {}) {
  const next = new URL(url)
  next.searchParams.delete('entry')
  next.searchParams.delete('asset')
  const crossing = (next.searchParams.get('view') ?? 'feed') !== destination
  if (crossing || options.filters) for (const key of filterFields) next.searchParams.delete(filterParam(key))
  if (crossing) next.searchParams.delete('wfPerspective')
  next.searchParams.set('view', destination)
  if (options.perspective) next.searchParams.set('wfPerspective', options.perspective)
  if (options.filters) for (const key of filterFields) {
    const v = options.filters[key]
    if (v) next.searchParams.set(filterParam(key), v)
  }
  if (options.id) next.searchParams.set(destination === 'feed' ? 'entry' : 'asset', options.id)
  next.hash = options.hash ?? ''
  return next.href
}

export function recordTime(record: FeedIndexRecord) {
  if (record.kind === 'feed-entry') return record.value.createdAt
  if (record.kind === 'feed-asset') return record.value.eventAt
  return 0
}

/** Rank, event time and portable ID are precisely the server's order. A page
 * after a cursor excludes newer arrivals, including rows whose priority rose. */
export type FeedPosition = {rank: number; time: number; key: string}
export function positionOf(r: FeedIndexRecord, ranked: boolean): FeedPosition {
  return {rank: ranked ? r.rank ?? 0 : 0, time: recordTime(r), key: r.key}
}
function compare(a: FeedPosition, b: FeedPosition) {
  return b.rank - a.rank || b.time - a.time || (a.key === b.key ? 0 : a.key < b.key ? 1 : -1)
}
export function mergeFeedBatch(page: {items: FeedIndexRecord[]; nextCursor: string | null; end?: FeedPosition}, batch: FeedStreamBatch,
  ranked: boolean, limit: number, before?: FeedPosition) {
  const rows = new Map(page.items.map(r => [r.key, r]))
  for (const row of batch.upserts) {
    const prior = rows.get(row.key)
    if (prior && BigInt(row.revision) < BigInt(prior.revision)) continue
    if (before && compare(positionOf(row, ranked), before) <= 0) rows.delete(row.key)
    else if (page.nextCursor && page.end && compare(positionOf(row, ranked), page.end) > 0) rows.delete(row.key)
    else rows.set(row.key, row)
  }
  for (const id of batch.removed) rows.delete(id)
  const items = [...rows.values()].sort((a, b) => compare(positionOf(a, ranked), positionOf(b, ranked))).slice(0, limit)
  const last = items.at(-1)
  const more = rows.size > limit || page.nextCursor !== null
  // On a short page with a later unseen page, an arbitrary far-older upsert
  // cannot advance the cursor past those unseen rows.
  return {items, end: last ? positionOf(last, ranked) : page.end, nextCursor: !more ? null : last ? encodeFeedCursor(recordTime(last), last.key, ranked ? last.rank ?? 0 : undefined) : page.nextCursor}
}

const evidenceLabels: Record<FeedEvidenceRef['kind'], string> = {
  observation: 'Observation', summary: 'Session summary', prompt: 'Original request', 'work-state': 'Work list',
  session: 'Conversation', group: 'Request group', progress: 'Progress review', rule: 'Rule', asset: 'Deliverable',
}
export function evidenceLabel(ref: FeedEvidenceRef) {
  if (ref.kind === 'progress' && ref.facet) return ref.facet === 'milestone' ? 'Milestone' : 'Outcome'
  return evidenceLabels[ref.kind]
}

export function shortTime(epoch: number, locale: string) {
  const d = new Date(epoch)
  return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' }) + ' · '
    + d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}
