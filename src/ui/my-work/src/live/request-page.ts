// What a request's own page shows (`?request=<id>`; design pass Phase 9, Codex D07 to D09, Claude D12): where it sits,
// its doors and their order, what each door holds, and which session its Conversation leads with. The one rule: the
// page (pages/request.tsx), the shell (App.tsx, for the column) and the store (store/slices/view-slice.ts, for the
// address) all ask it. Pure, with .ts imports, so the store's and node's tests load it. It reads recorded data only:
// the request's placement, its records and conversations as the worker serves them.
import { OTHER_FOCUS_AREA_ID, type FocusArea, type Request, type SubFocus } from '../data.ts'
import { isCardDeliverable, isRepositoryListed } from '../lib/deliverables.ts'
import { MORE_IN_AREA, areaShown } from './area-page.ts'
import { conversationKey } from './conversation-continuation.ts'
import { resolveFocusAreaId } from './to-focus-model.ts'
import { REQUEST_RECORD_LIMIT } from '../../../../services/work-view/request-limits.mjs'

/**
 * The doors under a request (`?part=`; none is the request itself): its Conversation, its Records and its Deliverables
 * (Codex D08). The one list: the route reads and writes only these, the page draws its doors and their pages from it,
 * and the tests take their names from here.
 */
export const REQUEST_PARTS = ['conversation', 'records', 'deliverables'] as const
export type RequestPart = (typeof REQUEST_PARTS)[number]

export const isRequestPart = (value: string | null): value is RequestPart => (REQUEST_PARTS as readonly (string | null)[]).includes(value)

type Product = Request['workProduct'][number]
type Conversation = Request['conversations'][number]

/** What a request made that a person opens (lib/deliverables.ts isCardDeliverable, the card's one rule): its Deliverables. */
export const deliverablesOf = (request: Pick<Request, 'workProduct'>): Product[] => request.workProduct.filter(isCardDeliverable)

/**
 * Its branches and commits: history, so they sit under Records' "Repository", never among the deliverables (Codex D08).
 * A branch whose recorded name is only a shell variable ("$head") names no branch, so it is not listed
 * (lib/deliverables.ts isRepositoryListed).
 */
export const repositoryOf = (request: Pick<Request, 'workProduct'>): Product[] => request.workProduct.filter((product) => !isCardDeliverable(product) && isRepositoryListed(product))

/**
 * Whether the request's records may be cut short, so their count is no total: the worker keeps a request's newest
 * REQUEST_RECORD_LIMIT only (request-limits.mjs). The mapper says so when the worker sent that many (`recordsAtLimit`,
 * even when some had no words to list); a detail an older worker mapped does not, but one that lists that many records
 * reached it all the same.
 */
export const recordsMayBeCut = (request: Pick<Request, 'granular' | 'recordsAtLimit'>): boolean =>
  request.recordsAtLimit === true || request.granular.length >= REQUEST_RECORD_LIMIT

/**
 * The doors in the order the page draws them: Conversation, Records, then Deliverables when the request made any (the
 * page says "No deliverables yet." otherwise); a shipped request's Deliverables first, since what came out of it is
 * what it is opened for (Codex D07).
 */
export function requestDoors(request: Pick<Request, 'state' | 'workProduct'>): RequestPart[] {
  const made = deliverablesOf(request).length > 0
  const doors = REQUEST_PARTS.filter((part) => part !== 'deliverables' || made)
  if (request.state !== 'shipped') return doors
  return [...doors.filter((part) => part === 'deliverables'), ...doors.filter((part) => part !== 'deliverables')]
}

/**
 * Where a request sits, its breadcrumb (Codex D07: the same whichever page it was opened from): a focus area (following
 * merges, as every page does) and, when the area shows it as a card (live/area-page.ts areaShown, the one card rule),
 * its sub focus; Other; or not sorted yet (no live area until the next refresh places it).
 */
export type RequestPlacement = { kind: 'area'; area: FocusArea; subFocus: SubFocus | null } | { kind: 'other' } | { kind: 'not-sorted' }

export function requestPlacement(request: Pick<Request, 'focusAreaId' | 'subFocusId'>, focusAreas: readonly FocusArea[], requests: readonly Request[]): RequestPlacement {
  const placed = resolveFocusAreaId(request.focusAreaId, focusAreas)
  if (placed === OTHER_FOCUS_AREA_ID) return { kind: 'other' }
  const area = placed === null ? undefined : focusAreas.find((entry) => entry.id === placed)
  if (!area) return { kind: 'not-sorted' }
  const sub = request.subFocusId ? areaShown(area.id, focusAreas, requests, null, request.subFocusId).sub : null
  return { kind: 'area', area, subFocus: sub === null || sub === MORE_IN_AREA ? null : sub.subFocus }
}

/** The conversation `key` (conversationKey) names among the request's own, or null when it lists none by that key. */
export function sessionOf(request: Pick<Request, 'conversations'>, key: string | null): Conversation | null {
  return key === null ? null : request.conversations.find((conversation) => conversationKey(conversation) === key) ?? null
}

/**
 * The session the request's newest record was written in, when the request lists it (Codex D09: "Session linked to the
 * latest work update"). The worker lists a request's records newest first (request-projection.mjs activityFor) and names
 * a work-state update's conversation only when a call in it wrote that update itself (agent-view.mjs); the mapper reads
 * it before records with no words are left out (live/to-work-model.ts). Null when the newest record names no
 * conversation, or one the request does not list: never guessed from the order the sessions are listed in.
 */
export function latestUpdateSession(request: Pick<Request, 'latestRecordConversation' | 'conversations'>): Conversation | null {
  const newest = request.latestRecordConversation
  return newest ? sessionOf(request, conversationKey(newest)) : null
}
