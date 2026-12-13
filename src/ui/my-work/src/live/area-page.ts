// What a focus area's page shows (pages/focus-area.tsx; design pass Phase 8, Codex D04 and D05, Claude D07 to D10):
// the area's requests, whether it opens into sub focus cards, what each card holds, which requests are "More in
// <area>", and which of the address's details (`?tab=`, `?sub=`) apply. The one rule: the page, the shell (App.tsx, for
// the column and the heading) and the store (store/slices/view-slice.ts, to rewrite an address that names what the page
// does not show) all ask it. Pure, with .ts imports, so the store's and node's tests load it. It reads recorded
// placements only (each request's area and sub focus, as the worker serves them); it never groups by words.
import { isWorkingNow, needsYou, OTHER_FOCUS_AREA_ID, quoteTimeKey, startedTimestamp, type FocusArea, type FocusAsk, type Request, type SubFocus } from '../data.ts'
import { createFocusAreaResolver } from './to-focus-model.ts'
import { SUB_FOCUS_MIN_CARDS, SUB_FOCUS_MIN_REQUESTS } from '../../../../services/work-view/sub-focus-rules.mjs'

/**
 * The area page's tabs besides Sub focus, its first (`?tab=`; none is Sub focus): All requests. The one list: the route
 * reads and writes only these, and the page draws its tabs from it.
 */
export const AREA_TABS = ['all'] as const
export type AreaTab = (typeof AREA_TABS)[number]

/**
 * `?sub=` for the area's requests in no card, "More in <area>". Any other value names a sub focus by its id, which the
 * worker makes `sf_` and random bytes (my-focus.mjs newSubFocusId), so no sub focus is ever named this.
 */
export const MORE_IN_AREA = 'more'

/** One sub focus card: the sub focus, its open requests, the one request it shows by name, and how many work or wait on you. */
export interface SubFocusCard {
  subFocus: SubFocus
  /** Its open requests (the served requests whose subFocusId names it), in the area's order. */
  members: Request[]
  /** The request the card names: the working one, else the one started most recently (leadRequest). */
  lead: Request
  working: number
  needYou: number
}

/** A focus area's requests as its page shows them. */
export interface AreaRequests {
  /** Its open requests. A closed request (every item dropped) shows only when the list is asked for the closed ones. */
  open: Request[]
  closed: Request[]
  /**
   * Its sub focus cards, in the order the sub focuses were first written (the worker's): each sub focus that holds
   * SUB_FOCUS_MIN_REQUESTS or more open requests, and only when SUB_FOCUS_MIN_CARDS or more do. Empty otherwise: the area
   * opens straight to its list (docs/design/focus-areas.md, "Sub focuses").
   */
  cards: SubFocusCard[]
  /** Its open requests in no card ("More in <area>"): ungrouped, or in a sub focus too small to be a card. Empty without cards. */
  more: Request[]
}

/** The request a sub focus card names (Codex D04): the working one, else the one started most recently. */
export function leadRequest(members: readonly Request[]): Request {
  const newestFirst = (a: Request, b: Request) => startedTimestamp(b) - startedTimestamp(a)
  return [...members.filter(isWorkingNow)].sort(newestFirst)[0] ?? [...members].sort(newestFirst)[0]
}

/** The requests placed in an area (or Other), following merges as every page does (to-focus-model.ts), closed ones too. */
export function requestsPlacedIn(focusAreaId: string, focusAreas: readonly FocusArea[], requests: readonly Request[]): Request[] {
  const resolveArea = createFocusAreaResolver(focusAreas)
  return requests.filter((request) => resolveArea(request.focusAreaId) === focusAreaId)
}

/** An area's page from the requests placed in it: its open and closed requests, its cards and More. Other has no sub focuses. */
export function areaRequests(area: Pick<FocusArea, 'subFocuses'> | null, placed: readonly Request[]): AreaRequests {
  const open = placed.filter((request) => !request.closed)
  const closed = placed.filter((request) => !!request.closed)
  const subFocusesBigEnoughForCards = (area?.subFocuses ?? []).flatMap((subFocus): SubFocusCard[] => {
    const members = open.filter((request) => request.subFocusId === subFocus.id)
    return members.length < SUB_FOCUS_MIN_REQUESTS ? [] : [{ subFocus, members, lead: leadRequest(members), working: members.filter(isWorkingNow).length, needYou: members.filter(needsYou).length }]
  })
  if (subFocusesBigEnoughForCards.length < SUB_FOCUS_MIN_CARDS) return { open, closed, cards: [], more: [] }
  const carded = new Set(subFocusesBigEnoughForCards.map((card) => card.subFocus.id))
  return { open, closed, cards: subFocusesBigEnoughForCards, more: open.filter((request) => !request.subFocusId || !carded.has(request.subFocusId)) }
}

/**
 * The sub focuses a merge or a move can go to (components/sub-focus-dialog.tsx), each with how many open requests it
 * holds here: every live sub focus of the area but `exclude` (the one merged, or the request's own), the cards' first in
 * their order, then the rest in the worker's order (no card: their requests sit under More).
 */
export function subFocusTargets(area: Pick<FocusArea, 'subFocuses'>, requests: AreaRequests, exclude: string | null | undefined): { subFocus: SubFocus; open: number }[] {
  const carded = new Set(requests.cards.map((card) => card.subFocus.id))
  const targets = (area.subFocuses ?? []).filter((subFocus) => subFocus.id !== exclude)
    .map((subFocus) => ({ subFocus, open: requests.open.filter((request) => request.subFocusId === subFocus.id).length }))
  return [...targets.filter((target) => carded.has(target.subFocus.id)), ...targets.filter((target) => !carded.has(target.subFocus.id))]
}

/** Where on an area's page a list stands: the whole area, one card's sub focus, or More. */
export type AreaListPlace = { kind: 'area' } | { kind: 'sub'; card: SubFocusCard } | { kind: 'more' }

/** The requests a list on the area's page holds: the open ones, or with `closed` the closed ones, in that place. */
export function requestsAt(requests: AreaRequests, place: AreaListPlace, closed: boolean): Request[] {
  const pool = closed ? requests.closed : requests.open
  if (place.kind === 'area') return pool
  if (place.kind === 'sub') return pool.filter((request) => request.subFocusId === place.card.subFocus.id)
  const carded = new Set(requests.cards.map((card) => card.subFocus.id))
  return pool.filter((request) => !request.subFocusId || !carded.has(request.subFocusId))
}

/** One area's page as the address asks for it, each detail read only where it applies. */
export interface AreaShown {
  /** The area; null on Other's page, which is no area. */
  area: FocusArea | null
  requests: AreaRequests
  /** `?tab=all`: only on an area with cards, and not on a sub focus page or More. */
  tab: AreaTab | null
  /** `?sub=`: a card's sub focus, More while it holds requests, else none (the area shows). */
  sub: SubFocusCard | typeof MORE_IN_AREA | null
  /**
   * Whether the page shows a list of requests, so its status, closed choice and find words (`?status=`, `?closed=1`,
   * `?q=`) apply: a sub focus page, More, All requests, an area with no cards and Other do; an area's cards and an empty
   * area's box do not.
   */
  list: boolean
}

/**
 * The area page an address names: `focusAreaId` is the area shown (an area or Other; store/slices/view-slice.ts
 * shownFocusAreaId), `tab` and `sub` the address's. A sub focus that is no card (none of its requests are open here, or
 * fewer than a card holds) or a More with nothing in it reads as none: the link opens the area (Phase 2: a link to a sub
 * focus with no members opens its area). A tab on an area that opens to its list reads as none too.
 */
export function areaShown(focusAreaId: string, focusAreas: readonly FocusArea[], requests: readonly Request[], tab: AreaTab | null, sub: string | null): AreaShown {
  const area = focusAreaId === OTHER_FOCUS_AREA_ID ? null : focusAreas.find((entry) => entry.id === focusAreaId) ?? null
  const shown = areaRequests(area, requestsPlacedIn(focusAreaId, focusAreas, requests))
  const card = sub !== null && sub !== MORE_IN_AREA ? shown.cards.find((entry) => entry.subFocus.id === sub) ?? null : null
  const subShown = card ?? (sub === MORE_IN_AREA && shown.more.length > 0 ? MORE_IN_AREA : null)
  const tabShown = subShown === null && shown.cards.length > 0 ? tab : null
  const empty = area !== null && shown.open.length === 0 && shown.closed.length === 0
  const list = subShown !== null || (shown.cards.length > 0 ? tabShown !== null : !empty)
  return { area, requests: shown, tab: tabShown, sub: subShown, list }
}

/** A shown sub focus as the address writes it: its id, MORE_IN_AREA, or null. */
export const areaSubId = (sub: AreaShown['sub']): string | null => sub === null || sub === MORE_IN_AREA ? sub : sub.subFocus.id

/**
 * What "Copy prompt" copies for an ask nobody has started (Codex D05): the owner's own words, its newest quote, when it
 * has one, else its title. Use the full recorded date: a goals window can span December and January.
 */
export function askWords(ask: Pick<FocusAsk, 'title' | 'quotes'>): string {
  const newest = [...ask.quotes].sort((a, b) => quoteTimeKey(b).localeCompare(quoteTimeKey(a)))[0]
  return newest?.quote.trim() || ask.title
}
