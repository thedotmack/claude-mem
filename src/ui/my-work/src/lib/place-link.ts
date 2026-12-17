// A link to another place in My Work: a real address (it opens in a new tab, its link can be copied), and a plain
// press moves there in the page, without a reload. The bar's places, the brand, the focus area breadcrumb and the
// links between pages use it.
import type { MouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore, type Section } from '@/store'
import type { ViewState } from '@/store/store-types'
import { NO_OPEN_REQUEST, NO_PAGE_DETAILS, NO_REQUESTS_LIST_DETAILS, areaListChoices, requestsPlace, writeRoute, type AreaListMove, type RequestsMove } from '@/store/slices/view-slice'
import type { AreaTab } from '@/live/area-page'
import type { RequestPart } from '@/live/request-page'
import type { RulesTab } from '@/live/rules-page'

/** A press handler that moves in the page on a plain left click and leaves every other click to the browser. */
export function placeLinkPress(go: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    go()
  }
}

/**
 * The address of a page in My Work, from the page's own address: its `source` is kept, and its `?theme=` while that
 * still sets this visit's theme. The link is drawn again when the visit's theme changes, since picking a theme in the
 * menu takes `?theme=` out of the address (view-slice setTheme); a link drawn before that would keep forcing the old one
 * on a new tab or a copied link.
 */
export function usePageHref(section: Section): string {
  useStore((state) => state.view.themeForThisVisit)
  return writeRoute(new URL(window.location.href), { section, ...NO_OPEN_REQUEST, ...NO_PAGE_DETAILS }).href
}

/**
 * The address of a focus area's page (`?focus=<id>`), or with `sub` of one of its sub focus pages (`&sub=<id>`), from
 * the page's own address as usePageHref keeps it.
 */
export function useFocusHref(focusAreaId: string, sub: string | null = null): string {
  useStore((state) => state.view.themeForThisVisit)
  return writeRoute(new URL(window.location.href), { section: 'work', ...NO_OPEN_REQUEST, ...NO_PAGE_DETAILS, focusChoice: focusAreaId, areaSub: sub }).href
}

/**
 * The address of one of My Rules' tabs (pages/my-rules.tsx), as the store's move there writes it: In use with no `tab`,
 * and none of In use's words on another tab (store/slices/view-slice.ts showRulesTab).
 */
export function useRulesTabHref(tab: RulesTab): string {
  useStore((state) => state.view.themeForThisVisit)
  return writeRoute(new URL(window.location.href), { section: 'rules', ...NO_OPEN_REQUEST, ...NO_PAGE_DETAILS, rulesTab: tab }).href
}

/** The place shown, as an address names it (without the open request), and the visit's theme, which the address carries. */
const placeShown = ({ view }: { view: ViewState }) => ({
  section: view.section, focusChoice: view.focusChoice, findQuery: view.findQuery, requestsStatus: view.requestsStatus, requestsBy: view.requestsBy,
  requestsArea: view.requestsArea, requestsClosed: view.requestsClosed, requestsWords: view.requestsWords,
  focusAreasWords: view.focusAreasWords, focusAreasOrder: view.focusAreasOrder, monthsOrder: view.monthsOrder, areaTab: view.areaTab, areaSub: view.areaSub,
  rulesTab: view.rulesTab, rulesWords: view.rulesWords,
  themeForThisVisit: view.themeForThisVisit,
})

/**
 * The address a move on Requests goes to (pages/requests.tsx: a status tab, By agent, the list): on the list, the list's
 * other details as shown (store/slices/view-slice.ts requestsPlace).
 */
export function useRequestsHref(move: RequestsMove): string {
  const place = useStore(useShallow(placeShown))
  return writeRoute(new URL(window.location.href), { ...requestsPlace({ ...place, ...NO_OPEN_REQUEST }, move), ...NO_OPEN_REQUEST }).href
}

/**
 * The address of a place on the focus area page shown (pages/focus-area.tsx): its tab (null: Sub focus) or a sub focus
 * page (an id, or MORE_IN_AREA; null: the area). Left out, a detail is none, and its list opens with no choices, as the
 * store's move there does (store/slices/view-slice.ts showAreaTab, showSubFocus).
 */
export function useAreaHref(): (move: { tab?: AreaTab | null; sub?: string | null }) => string {
  const place = useStore(useShallow(placeShown))
  return ({ tab = null, sub = null }) => writeRoute(new URL(window.location.href), { ...place, ...NO_REQUESTS_LIST_DETAILS, ...NO_OPEN_REQUEST, areaTab: tab, areaSub: sub }).href
}

/**
 * The address a move on the focus area's list shown goes to (pages/focus-area.tsx: a status tab on All requests): the
 * list's other choices and its words as shown (store/slices/view-slice.ts areaListChoices).
 */
export function useAreaListHref(): (move: AreaListMove) => string {
  const place = useStore(useShallow(placeShown))
  return (move) => writeRoute(new URL(window.location.href), { ...place, ...NO_OPEN_REQUEST, ...areaListChoices(place, move) }).href
}

/**
 * The address of a request's page opened from the page shown (`?request=`, kept with the page's own details, so Back
 * comes back to it), for the rows that are links to their request (components/request-rows.tsx RequestListRow).
 */
export function useRequestHref(): (requestId: string) => string {
  const place = useStore(useShallow(placeShown))
  return (requestId) => writeRoute(new URL(window.location.href), { ...place, ...NO_OPEN_REQUEST, openRequest: { id: requestId, fromLiveFeed: null, fallback: null } }).href
}

/**
 * The address of one of the open request's doors (null: the request itself) and, on its Conversation, of one session
 * (pages/request.tsx), with the address of the page the request was opened from, as the store's move there writes it.
 */
export function useRequestPartHref(): (part: RequestPart | null, session?: string | null) => string {
  const place = useStore(useShallow(placeShown))
  const openRequest = useStore((state) => state.view.openRequest)
  return (part, session = null) => writeRoute(new URL(window.location.href), { ...place, openRequest, requestPart: part, requestSession: session }).href
}
