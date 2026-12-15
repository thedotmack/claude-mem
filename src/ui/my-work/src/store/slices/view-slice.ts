// Where the person is (the URL holds it, so reload and Back/Forward work) and how they like to see My Work
// (persisted: index.ts names the fields).
import { OTHER_FOCUS_AREA_ID } from '../../data.ts'
import { AREA_TABS, areaShown, areaSubId } from '../../live/area-page.ts'
import { isCardGroupId, type CardGroupId } from '../../live/card-groups.ts'
import { isConversationKey } from '../../live/conversation-continuation.ts'
import { isRequestPart } from '../../live/request-page.ts'
import { isRulesTab, OPENING_RULES_TAB } from '../../live/rules-page.ts'
import { FOCUS_AREA_ORDERS } from '../../live/focus-overview.ts'
import { MONTH_ORDERS } from '../../live/past-focus.ts'
import { isThemeChoice, savedThemeChoice, saveThemeChoice, type ThemeChoice } from '../../lib/theme.ts'
import { requestsAreaChoices, type RequestsArea } from '../../live/requests-areas.ts'
import { resolveFocusAreaId } from '../../live/to-focus-model.ts'
import { usageReport } from '../../live/usage.ts'
import { isFeedPage, WORK_VIEW_SECTIONS } from '../../../../../shared/work-view-pages.ts'
import type { MyWorkPlaceId } from '../../../../app-places.ts'
import type { SliceCreator } from '../create-store.ts'
import type { OpenRequest, Page, ScrollTarget, Section, StoreEnvironment, ViewSlice, ViewState } from '../store-types.ts'

/** Whether an address's value is one the list names; any other value, or none, reads as none. */
const isListed = <Value extends string>(list: readonly Value[], value: string | null): value is Value => (list as readonly (string | null)[]).includes(value)

/**
 * How Requests can group its rows instead of listing them (`?by=`): by agent, its only grouping (design pass Phase 5,
 * Codex D06). The one list: the route, the store and the page take it from here.
 */
export const REQUESTS_GROUPINGS = ['agent'] as const
export type RequestsGrouping = typeof REQUESTS_GROUPINGS[number]

/**
 * Requests' list details, in the address on its list only (design pass Phase 5; Phase 3: "Filters live in the URL so
 * Back restores them"): the status tab (`?status=`, a CARD_GROUPS id; none is All), the focus area (`?area=`, a
 * RequestsArea), the closed requests instead of the open ones (`?closed=1`) and the find box's words (`?q=`). Requests'
 * sort is not one: it is the saved display preference the old board shares (`view.sort`).
 */
type RequestsListDetails = Pick<ViewState, 'requestsStatus' | 'requestsArea' | 'requestsClosed' | 'requestsWords'>
/** No list's details: a move to another list (an area's tab, a sub focus, another page) starts its list with none. */
export const NO_REQUESTS_LIST_DETAILS: RequestsListDetails = { requestsStatus: null, requestsArea: null, requestsClosed: false, requestsWords: null }
type RequestsDetails = RequestsListDetails & Pick<ViewState, 'requestsBy'>
/** `?closed=` while the closed requests are shown; any other value reads as the open ones. */
const CLOSED_FLAG = '1'

/**
 * The one rule for Requests' details: none on any other page, and none of the list's beside a grouping (By agent has no
 * status tabs and no Filter and sort, so its address never names one). A focus area's page (and Other's) lists its
 * requests with the same status, closed choice and find words (design pass Phase 8: its list's choices live in the
 * address, so reload and Back bring them back), and never an area (the page is one) or a grouping. Whether its page
 * shows a list for them is live/area-page.ts areaShown's to say, once the work is read (reconcileFocusChoice).
 */
function requestsDetailsShown(section: Section, focusChoice: string | null, details: RequestsDetails): RequestsDetails {
  if (section === 'work' && focusChoice !== null) {
    const { requestsStatus, requestsClosed, requestsWords } = details
    return { ...NO_REQUESTS_LIST_DETAILS, requestsStatus, requestsClosed, requestsWords, requestsBy: null }
  }
  if (section !== 'requests') return { ...NO_REQUESTS_LIST_DETAILS, requestsBy: null }
  if (details.requestsBy !== null) return { ...NO_REQUESTS_LIST_DETAILS, requestsBy: details.requestsBy }
  const { requestsStatus, requestsArea, requestsClosed, requestsWords } = details
  return { requestsStatus, requestsArea, requestsClosed, requestsWords, requestsBy: null }
}

/**
 * Focus areas' details, each in the address on its tab only (design pass Phase 7; Phase 3: "Filters live in the URL so
 * Back restores them", as on Requests): Current's find words (`?q=`) and order (`?order=`, a FOCUS_AREA_ORDERS id; none
 * is Priority order), and Past focus's order of the months (`?order=`, a MONTH_ORDERS id; none is Newest first).
 */
type FocusAreasDetails = Pick<ViewState, 'focusAreasWords' | 'focusAreasOrder' | 'monthsOrder'>
const NO_FOCUS_AREAS_DETAILS: FocusAreasDetails = { focusAreasWords: null, focusAreasOrder: null, monthsOrder: null }

/**
 * A focus area's page details (design pass Phase 8), in the address on an area's page only: its tab (`?tab=`, an
 * AREA_TABS id; none is Sub focus) and its sub focus (`?sub=`, a sub focus id or MORE_IN_AREA; none is the area). A
 * sub focus page has no tab. Which ones the page shows is live/area-page.ts areaShown's to say, once the work is read
 * (reconcileFocusChoice rewrites an address naming one the page does not show).
 */
type AreaDetails = Pick<ViewState, 'areaTab' | 'areaSub'>
const NO_AREA_DETAILS: AreaDetails = { areaTab: null, areaSub: null }

/** The one rule for an area's details: none off an area's page, and no tab beside a sub focus. */
function areaDetailsShown(section: Section, focusChoice: string | null, { areaTab, areaSub }: AreaDetails): AreaDetails {
  if (section !== 'work' || focusChoice === null) return NO_AREA_DETAILS
  return areaSub !== null ? { areaTab: null, areaSub } : { areaTab, areaSub: null }
}

/**
 * The open request's details (design pass Phase 9), in the address with a request only: its door (`?part=`, a
 * REQUEST_PARTS id; none is the request itself) and, on its Conversation, the one session shown (`?session=`, a
 * conversation key; none lists the sessions). Whether the request lists that session is the page's to say, once its
 * detail is read (pages/request.tsx).
 */
type RequestDetails = Pick<ViewState, 'requestPart' | 'requestSession'>
const NO_REQUEST_DETAILS: RequestDetails = { requestPart: null, requestSession: null }

/** The one rule for a request's details: none without a request, and a session on its Conversation only. */
function requestDetailsShown(requestOpen: boolean, { requestPart, requestSession }: RequestDetails): RequestDetails {
  if (!requestOpen || requestPart === null) return NO_REQUEST_DETAILS
  return { requestPart, requestSession: requestPart === 'conversation' ? requestSession : null }
}

/**
 * My Rules' details (design pass Phase 10), in the address on My Rules only: its tab (`?tab=`, a RULES_TABS id; none is
 * In use, the tab it opens on, so `tab=in-use` reads as none too and In use has one address) and, on In use, the words in
 * "Find a rule in use" (`?q=`).
 */
type RulesDetails = Pick<ViewState, 'rulesTab' | 'rulesWords'>
const NO_RULES_DETAILS: RulesDetails = { rulesTab: null, rulesWords: null }

/** The one rule for My Rules' details: none off My Rules, In use as none, and the find words on In use only. */
function rulesDetailsShown(section: Section, { rulesTab, rulesWords }: RulesDetails): RulesDetails {
  if (section !== 'rules') return NO_RULES_DETAILS
  const tab = rulesTab === OPENING_RULES_TAB ? null : rulesTab
  return { rulesTab: tab, rulesWords: tab === null ? rulesWords : null }
}

interface Route extends RequestsDetails, FocusAreasDetails, AreaDetails, RequestDetails, RulesDetails {
  page: Page; section: Section; focusChoice: string | null; requestId: string | null; theme: ThemeChoice | null; findQuery: string | null
}

/** The part of the view an address names. */
export type RoutePlace = Pick<ViewState, 'section' | 'focusChoice' | 'openRequest' | 'findQuery'> & RequestsDetails & FocusAreasDetails & AreaDetails & RequestDetails & RulesDetails

/** No page's own details: what a move to a page (the bar's places, a link between pages) starts with. */
export const NO_PAGE_DETAILS: Omit<RoutePlace, 'section' | 'openRequest'> = { focusChoice: null, findQuery: null, ...NO_REQUESTS_LIST_DETAILS, requestsBy: null, ...NO_FOCUS_AREAS_DETAILS, ...NO_AREA_DETAILS, ...NO_REQUEST_DETAILS, ...NO_RULES_DETAILS }

/** No request open: a move to another page (the bar's places, a crumb, a link between pages) leaves the request's page. */
export const NO_OPEN_REQUEST: Pick<RoutePlace, 'openRequest' | 'requestPart' | 'requestSession'> = { openRequest: null, ...NO_REQUEST_DETAILS }

/**
 * A move on Requests: `by` its grouping (none is the list); on the list a status tab (null is All), an area (null is
 * every area) and the closed requests or the open ones. Left out, a list detail stays as it is shown.
 */
export interface RequestsMove { by?: RequestsGrouping | null; status?: CardGroupId | null; area?: RequestsArea | null; closed?: boolean }

/**
 * Where a move on Requests goes. On its list, from its list, the details the move names replace the shown ones and the
 * others stay (a status tab keeps the area, the closed choice and the words). From another page or from By agent the
 * list opens with only what the move names, and By agent has none of the list's details.
 */
export function requestsPlace(shown: RoutePlace, { by = null, status, area, closed }: RequestsMove): Omit<RoutePlace, 'openRequest'> {
  const kept = shown.section === 'requests' && shown.requestsBy === null ? shown : NO_REQUESTS_LIST_DETAILS
  return {
    ...NO_PAGE_DETAILS, section: 'requests',
    ...requestsDetailsShown('requests', null, {
      requestsBy: by,
      requestsStatus: status === undefined ? kept.requestsStatus : status,
      requestsArea: area === undefined ? kept.requestsArea : area,
      requestsClosed: closed ?? kept.requestsClosed,
      requestsWords: kept.requestsWords,
    }),
  }
}

/** A move on a focus area's list: its status (null: All) and the closed requests or the open ones. Left out, it stays as shown. */
export interface AreaListMove { status?: CardGroupId | null; closed?: boolean }

/** The list's choices a move on a focus area's list leaves: what the move names replaced, the rest (and the words) as shown. */
export function areaListChoices(shown: Pick<RoutePlace, 'requestsStatus' | 'requestsClosed'>, { status, closed }: AreaListMove): Pick<RoutePlace, 'requestsStatus' | 'requestsClosed'> {
  return { requestsStatus: status === undefined ? shown.requestsStatus : status, requestsClosed: closed ?? shown.requestsClosed }
}

/** Addresses from before the bar: the two places on the home page that had their own address are pages now. */
const OLD_HOME_ANCHOR_PAGES: Record<string, Section> = { '#focus-areas': 'focus', '#all-requests': 'requests' }

/** Where a move to a page scrolls: every page opens from its top (Focus areas is a page of its own since Phase 6). */
const PAGE_TOP: ScrollTarget = { to: 'top' }

/**
 * `?setup=1` is the installer handoff; `?view=` a page other than My Work; `?focus=` an area; `?request=` the open
 * request; `?theme=` the theme for this visit; `?q=` the words typed in Find work, in Requests' find box or in Focus
 * areas' Current find box (empty, or on any other page, they read as none). On Requests, `?by=` its grouping
 * (REQUESTS_GROUPINGS), and on its list `?status=`, `?area=` and `?closed=1` (RequestsListDetails); a value no list
 * names reads as none, and an area no request sits in reads as none once the work is read (reconcileRequestsDetails).
 * On Current and on Past focus, `?order=` the order chosen (FocusAreasDetails); a value its list does not name reads as
 * none. On an area's page, `?tab=` its tab (AREA_TABS) and `?sub=` a sub focus or More (AreaDetails); a tab no list
 * names reads as none, and a sub focus the page does not show reads as none once the work is read (reconcileFocusChoice).
 * Its list takes Requests' `?status=`, `?closed=1` and `?q=` (requestsDetailsShown), read as on Requests.
 * With `?request=`, `?part=` the request's door (REQUEST_PARTS) and on its Conversation `?session=` one session's
 * conversation key (RequestDetails); a door no list names, or a value no conversation key has, reads as none.
 * On My Rules, `?tab=` its tab (RULES_TABS; In use, and a tab no list names, read as none) and on In use `?q=` the words
 * in its find box (RulesDetails).
 * `/#focus-areas` and `/#all-requests`, the home page's anchors before the bar, read as `?view=focus` and
 * `?view=requests`. A page's other details (a tab, a filter) join the address in the design pass phase that first
 * reads them, each typed from its one definition.
 */
export function readRoute(url: URL): Route {
  const view = url.searchParams.get('view') as Section | null
  const oldAnchorPage = !view && !url.searchParams.get('focus') ? OLD_HOME_ANCHOR_PAGES[url.hash] ?? null : null
  const legacyHome = url.searchParams.get('source') === 'sample' || url.searchParams.has('request') || url.searchParams.has('focus')
  const section = view && WORK_VIEW_SECTIONS.includes(view) ? view : oldAnchorPage ?? (legacyHome ? 'work' : 'feed')
  const focusChoice = section === 'work' ? url.searchParams.get('focus') || null : null
  const theme = url.searchParams.get('theme')
  const by = url.searchParams.get('by')
  const status = url.searchParams.get('status')
  const order = url.searchParams.get('order')
  const tab = url.searchParams.get('tab')
  const part = url.searchParams.get('part')
  const session = url.searchParams.get('session')
  const requestId = isFeedPage(section) ? null : url.searchParams.get('request') || null
  return {
    page: url.searchParams.get('setup') === '1' ? 'setup' : 'app',
    section,
    focusChoice,
    requestId,
    // G8: `?theme=` wins over the saved choice for this visit only (view.themeForThisVisit; never saved).
    theme: isThemeChoice(theme) ? theme : null,
    findQuery: section === 'find' ? url.searchParams.get('q') || null : null,
    ...requestsDetailsShown(section, focusChoice, {
      requestsBy: isListed(REQUESTS_GROUPINGS, by) ? by : null,
      requestsStatus: isCardGroupId(status) ? status : null,
      requestsArea: url.searchParams.get('area') || null,
      requestsClosed: url.searchParams.get('closed') === CLOSED_FLAG,
      requestsWords: url.searchParams.get('q') || null,
    }),
    focusAreasWords: section === 'focus' ? url.searchParams.get('q') || null : null,
    focusAreasOrder: section === 'focus' && isListed(FOCUS_AREA_ORDERS, order) ? order : null,
    monthsOrder: section === 'past-focus' && isListed(MONTH_ORDERS, order) ? order : null,
    ...areaDetailsShown(section, focusChoice, { areaTab: isListed(AREA_TABS, tab) ? tab : null, areaSub: url.searchParams.get('sub') || null }),
    ...requestDetailsShown(requestId !== null, { requestPart: isRequestPart(part) ? part : null, requestSession: isConversationKey(session) ? session : null }),
    ...rulesDetailsShown(section, { rulesTab: isRulesTab(tab) ? tab : null, rulesWords: url.searchParams.get('q') || null }),
  }
}

/** The same URL with the route's params; every other param (`source`, `theme`) is kept, and an old home anchor dropped. */
export function writeRoute(url: URL, view: RoutePlace): URL {
  const next = new URL(url)
  const set = (name: string, value: string | null) => { if (value) next.searchParams.set(name, value); else next.searchParams.delete(name) }
  const sample = url.searchParams.get('source') === 'sample'
  const implicitWork = view.section === 'work' && (sample || view.focusChoice !== null || view.openRequest !== null)
  set('view', implicitWork || (view.section === 'feed' && !sample) ? null : view.section)
  for (const key of [...next.searchParams.keys()]) {
    if (key === 'entry' || key === 'asset' || key.startsWith('wf')) next.searchParams.delete(key)
  }
  if (view.section !== 'review-stack' || view.openRequest) next.searchParams.delete('card')
  set('focus', view.section === 'work' ? view.focusChoice : null)
  const requests = requestsDetailsShown(view.section, view.focusChoice, view)
  set('status', requests.requestsStatus)
  set('by', requests.requestsBy)
  set('area', requests.requestsArea)
  set('closed', requests.requestsClosed ? CLOSED_FLAG : null)
  set('request', view.openRequest?.id ?? null)
  const rules = rulesDetailsShown(view.section, view)
  set('q', view.section === 'find' ? view.findQuery : view.section === 'focus' ? view.focusAreasWords : view.section === 'rules' ? rules.rulesWords : requests.requestsWords)
  set('order', view.section === 'focus' ? view.focusAreasOrder : view.section === 'past-focus' ? view.monthsOrder : null)
  const area = areaDetailsShown(view.section, view.focusChoice, view)
  set('tab', view.section === 'rules' ? rules.rulesTab : area.areaTab)
  set('sub', area.areaSub)
  const request = requestDetailsShown(view.openRequest !== null, view)
  set('part', request.requestPart)
  set('session', request.requestSession)
  next.hash = ''
  return next
}

/**
 * The bar's place each page sits under, which the bar marks. Workspace and Machine and sync sit under the bar's "…"
 * and Find work under its own Find work link, which mark themselves (components/app-bar.tsx), so no place is marked
 * there. Suggested and Past focus are Focus areas' tabs, and Build story is reached from Past focus (design pass Phase 7).
 */
const PLACE_OF_SECTION: Record<Section, MyWorkPlaceId | null> = {
  feed: 'feed',
  library: 'library',
  work: 'work',
  focus: 'focus',
  suggested: 'focus',
  'past-focus': 'focus',
  'build-story': 'focus',
  requests: 'requests',
  'review-stack': 'review-stack',
  rules: 'rules',
  workspace: null,
  machine: null,
  find: null,
}

/**
 * The place the bar marks for this view (none on a page reached from the bar's utilities): a request's page sits under
 * Requests (Codex's request mockups), whichever page it was opened from; a focus area's page (and Other's) under Focus areas.
 */
export function activePlace(view: Pick<ViewState, 'section' | 'focusChoice' | 'openRequest'>): MyWorkPlaceId | null {
  if (view.openRequest) return 'requests'
  if (view.section === 'work' && view.focusChoice) return 'focus'
  return PLACE_OF_SECTION[view.section]
}

export const createViewSlice = (environment: StoreEnvironment): SliceCreator<ViewSlice> => (set, get) => {
  const route = readRoute(new URL(environment.href()))
  let openReported = false
  // Every scroll ask gets a sequence number this store never used, so a new ask always differs from an old one.
  let scrollAsks = 0
  const scrollAsk = (target: ScrollTarget) => ({ sequence: ++scrollAsks, target })
  // Where the page opens, once it has drawn (ask 1): where the person left this history entry scrolled, when they come
  // back to it by a reload or by Back from another site; else where the browser opens it, at its top.
  const openedScrolledTo = environment.savedScrollY()
  const openingScroll: ScrollTarget | null = openedScrolledTo !== null ? { to: 'position', y: openedScrolledTo } : null

  /**
   * Shows the next place and records it in the URL. Showing another section is counted with the section it left. A move
   * with `scroll` asks the page to scroll there once it has drawn.
   */
  const navigate = (change: Partial<RoutePlace>, { replace = false, scroll }: { replace?: boolean; scroll?: ScrollTarget } = {}) => {
    const previous = get().view.section
    set((state) => {
      Object.assign(state.view, change)
      if (scroll) state.view.scrollAsk = scrollAsk(scroll)
    })
    const next = get().view.section
    if (environment.reportsUsage && next !== previous) environment.sendUsage(usageReport(next, previous))
    const current = new URL(environment.href())
    const url = writeRoute(current, get().view)
    if (url.href !== current.href) environment.writeUrl(url, replace)
  }

  const requestInFeed = (id: string) => {
    const load = get().work.load
    return load.state === 'loaded' ? load.model.requests.find((request) => request.id === id) ?? null : null
  }

  return {
    view: {
      page: route.page,
      section: route.section,
      focusChoice: route.focusChoice,
      openRequest: route.requestId ? { id: route.requestId, fromLiveFeed: null, fallback: null } : null,
      requestPart: route.requestPart,
      requestSession: route.requestSession,
      findQuery: route.findQuery,
      requestsStatus: route.requestsStatus,
      requestsBy: route.requestsBy,
      requestsArea: route.requestsArea,
      requestsClosed: route.requestsClosed,
      requestsWords: route.requestsWords,
      focusAreasWords: route.focusAreasWords,
      focusAreasOrder: route.focusAreasOrder,
      monthsOrder: route.monthsOrder,
      areaTab: route.areaTab,
      areaSub: route.areaSub,
      rulesTab: route.rulesTab,
      rulesWords: route.rulesWords,
      scrollAsk: openingScroll ? scrollAsk(openingScroll) : null,
      workspace: { mode: 'home', team: false, connected: false },
      showSpec: false,
      // The choice saved for My Work and Memory (src/ui/theme-choice.ts), else the system; `?theme=` sits beside it.
      theme: savedThemeChoice(environment.storage ?? undefined),
      themeForThisVisit: route.theme,
      sort: 'attention',
      // The areas' pictures open compact (page-01): on Home's and Focus areas' cards, an area's header and Find work.
      // Workspace changes it, and a saved choice wins.
      focusArtwork: 'compact',
    },

    goToPage: (page, options) => navigate({ section: page, ...NO_PAGE_DETAILS, ...NO_OPEN_REQUEST },
      { scroll: options?.elementId ? { to: 'element', elementId: options.elementId } : PAGE_TOP }),
    // With `sub`, the page it lands on is the one the work shows, as showSubFocus's is.
    goToFocus: (focusAreaId, options) => {
      navigate({ section: 'work', ...NO_PAGE_DETAILS, ...NO_OPEN_REQUEST, focusChoice: focusAreaId, areaSub: options?.sub ?? null }, { scroll: PAGE_TOP })
      if (options?.sub) get().reconcileFocusChoice()
    },
    // A status tab, an area or the closed choice is a new history entry (Back brings the last one back) and leaves the
    // window where it is: they sit at the list's top. Another page, or the list and By agent changing places, opens
    // from the top.
    showRequests: (move) => {
      const { section, requestsBy } = get().view
      const sameLayout = section === 'requests' && requestsBy === (move.by ?? null)
      navigate({ ...requestsPlace(get().view, move), ...NO_OPEN_REQUEST }, sameLayout ? {} : { scroll: { to: 'top' } })
    },
    // Each word typed replaces the address instead of adding a history entry: Back leaves Find work, not one letter.
    setFindQuery: (query) => navigate({ findQuery: query === '' ? null : query }, { replace: true }),
    // The same for Requests' find box, on its list.
    setRequestsWords: (words) => navigate({ requestsWords: words === '' ? null : words }, { replace: true }),
    // And for Current's find box. An order chosen on Current or Past focus is a history entry, as a filter on Requests
    // is (Back takes the last choice back), and leaves the window where it is: the choice sits at the list's top.
    setFocusAreasWords: (words) => navigate({ focusAreasWords: words === '' ? null : words }, { replace: true }),
    setFocusAreasOrder: (order) => navigate({ focusAreasOrder: order }),
    setMonthsOrder: (order) => navigate({ monthsOrder: order }),
    // An area's tab is a history entry, as a status tab on Requests is, and leaves the window where it is: the tabs sit
    // over the list. A sub focus (or More) is a page of its own: a history entry that opens from its top, and Back
    // brings the area back where it was left. Each opens its list with no status, closed choice or words.
    showAreaTab: (tab) => navigate({ areaTab: tab, areaSub: null, ...NO_REQUESTS_LIST_DETAILS }),
    // A tab of My Rules is a history entry, as an area's tab is, and on My Rules leaves the window where it is: the tabs
    // sit over the rules. From another page it opens My Rules from its top. In use is written as none, so it has the
    // bar's address; another tab drops In use's words.
    showRulesTab: (tab, options) => {
      const fromAnotherPage = get().view.section !== 'rules' || get().view.openRequest !== null
      navigate({ section: 'rules', ...NO_PAGE_DETAILS, ...NO_OPEN_REQUEST, ...rulesDetailsShown('rules', { rulesTab: tab, rulesWords: null }) },
        options?.elementId ? { scroll: { to: 'element', elementId: options.elementId } } : fromAnotherPage ? { scroll: PAGE_TOP } : {})
    },
    // Each word replaces the address instead of adding a history entry, as Current's find box does.
    setRulesWords: (words) => navigate({ rulesWords: words === '' ? null : words }, { replace: true }),
    // The page it lands on is the one the work shows: a sub focus that is no card (one just merged away) opens the area.
    showSubFocus: (sub, options) => {
      navigate({ areaSub: sub, areaTab: null, ...NO_REQUESTS_LIST_DETAILS }, { scroll: PAGE_TOP, replace: options?.replace ?? false })
      get().reconcileFocusChoice()
    },
    // A status or the closed choice on an area's list is a history entry and leaves the window where it is, as on Requests.
    showAreaList: (move) => navigate(areaListChoices(get().view, move)),

    // A request's page is a new page: a history entry that opens from its top, keeping the address of the page it was
    // opened from, so Back brings that page back where it was left (lib/scroll-ask.ts).
    openRequestPage: (request) => {
      const open: OpenRequest = { id: request.id, fromLiveFeed: requestInFeed(request.id) !== null, fallback: request }
      navigate({ openRequest: open, ...NO_REQUEST_DETAILS }, { scroll: PAGE_TOP })
    },
    // A door, and a session on Conversation, are pages of their own too: Back goes to the door, then to the request.
    showRequestPart: (part, session = null, options) => navigate(requestDetailsShown(get().view.openRequest !== null, { requestPart: part, requestSession: session }),
      { scroll: PAGE_TOP, replace: options?.replace ?? false }),

    // The page shows the current state of today's requests; older goal-only requests show as they were passed.
    // A request that leaves the live feed leaves its page for the page it was opened from (its agent and device may
    // have left the model with it), and is forgotten, so its page never comes back by itself if it later returns.
    reconcileOpenRequest: () => {
      const open = get().view.openRequest
      if (!open || get().work.load.state !== 'loaded') return
      const live = requestInFeed(open.id)
      if (live && open.fromLiveFeed !== true) set((state) => { state.view.openRequest = { ...open, fromLiveFeed: true } })
      else if (!live && open.fromLiveFeed !== false) navigate(NO_OPEN_REQUEST, { replace: true })
    },

    // An area's address whose area this work does not show (dismissed, or not in it) shows the home page, so the
    // address becomes the home page's too: the address, the h1 and the bar's marked place then agree. Runs on every
    // model and after Back or Forward; a request's page, if one is open, stays.
    // On an area's page, an address whose tab or sub focus the page does not show (a sub focus with no card, a merged or
    // unknown one, More with nothing in it, a tab on an area that opens to its list; live/area-page.ts areaShown) is
    // rewritten in place to the page shown, so a link to a sub focus that has no requests opens its area; the list that
    // shows then starts with no status, closed choice or words. A status, closed choice or words where the page shows
    // no list (its cards, the empty area's box) go too.
    reconcileFocusChoice: () => {
      const { section, focusChoice, areaTab, areaSub, requestsStatus, requestsClosed, requestsWords } = get().view
      const load = get().work.load
      if (load.state !== 'loaded' || focusChoice === null) return
      const focusAreaId = shownFocusAreaId({ section, focusChoice }, load.model.focusAreas)
      if (focusAreaId === null) { navigate({ focusChoice: null, ...NO_AREA_DETAILS, ...NO_REQUESTS_LIST_DETAILS }, { replace: true }); return }
      const listChosen = requestsStatus !== null || requestsClosed || requestsWords !== null
      if (areaTab === null && areaSub === null && !listChosen) return
      const shown = areaShown(focusAreaId, load.model.focusAreas, load.model.requests, areaTab, areaSub)
      const placeRewritten = shown.tab !== areaTab || areaSubId(shown.sub) !== areaSub
      const listGoes = listChosen && (placeRewritten || !shown.list)
      if (placeRewritten || listGoes) {
        navigate({ areaTab: shown.tab, areaSub: areaSubId(shown.sub), ...(listGoes ? NO_REQUESTS_LIST_DETAILS : {}) }, { replace: true })
      }
    },

    // On Requests, once the work is read, an area no request sits in (merged away, dismissed, or never one) reads as
    // every area. Then an address that names what the page does not apply (a status beside By agent, a value no list
    // names, that area) is rewritten in place to the page's own, so the address never claims a filter that is off.
    // Runs on every model and after Back or Forward; a fragment (the skip link's) is kept.
    reconcileRequestsDetails: () => {
      const { section, requestsArea } = get().view
      if (section !== 'requests') return
      const load = get().work.load
      if (load.state === 'loaded' && requestsArea !== null && !requestsAreaChoices(load.model.requests, load.model.focusAreas).includes(requestsArea)) {
        set((state) => { state.view.requestsArea = null })
      }
      const current = new URL(environment.href())
      const written = writeRoute(current, get().view)
      if (written.search === current.search) return
      written.hash = current.hash
      environment.writeUrl(written, true)
    },

    showUrl: () => {
      const next = readRoute(new URL(environment.href()))
      const savedScrollY = environment.savedScrollY()
      const open = get().view.openRequest
      const previous = get().view.section
      set((state) => {
        state.view.section = next.section
        state.view.focusChoice = next.focusChoice
        state.view.openRequest = !next.requestId ? null : open?.id === next.requestId ? open : { id: next.requestId, fromLiveFeed: null, fallback: null }
        state.view.requestPart = next.requestPart
        state.view.requestSession = next.requestSession
        state.view.findQuery = next.findQuery
        state.view.requestsStatus = next.requestsStatus
        state.view.requestsBy = next.requestsBy
        state.view.requestsArea = next.requestsArea
        state.view.requestsClosed = next.requestsClosed
        state.view.requestsWords = next.requestsWords
        state.view.focusAreasWords = next.focusAreasWords
        state.view.focusAreasOrder = next.focusAreasOrder
        state.view.monthsOrder = next.monthsOrder
        state.view.areaTab = next.areaTab
        state.view.areaSub = next.areaSub
        state.view.rulesTab = next.rulesTab
        state.view.rulesWords = next.rulesWords
        // Back and Forward land where the person left that page, once it has drawn again (App.tsx, lib/scroll-ask.ts).
        if (savedScrollY !== null) state.view.scrollAsk = scrollAsk({ to: 'position', y: savedScrollY })
      })
      if (environment.reportsUsage && next.section !== previous) environment.sendUsage(usageReport(next.section, previous))
      get().reconcileOpenRequest()
      get().reconcileFocusChoice()
      get().reconcileRequestsDetails()
    },

    startSetup: () => {
      const url = new URL(environment.href())
      url.searchParams.set('setup', '1')
      environment.writeUrl(url, true)
      if (environment.reportsUsage) environment.sendUsage(usageReport('setup', get().view.section))
      set((state) => { state.view.page = 'setup' })
    },

    finishSetup: () => {
      const url = new URL(environment.href())
      url.searchParams.delete('setup')
      const section = url.searchParams.get('source') === 'sample' ? 'work' : 'feed'
      environment.writeUrl(writeRoute(url, { section, ...NO_PAGE_DETAILS, ...NO_OPEN_REQUEST }), true)
      environment.scrollToTop()
      if (environment.reportsUsage) environment.sendUsage(usageReport(section, 'setup'))
      set((state) => { Object.assign(state.view, { page: 'app', section, ...NO_PAGE_DETAILS, ...NO_OPEN_REQUEST }) })
    },

    // One count for the page the viewer opened on. StrictMode runs effects twice in development; the flag keeps
    // that to one call on this store. The sender also drops a second open in the same document, because a rebuilt
    // store (a new closure, `openReported` false again) is what repeated `{event:'opened'}` for view=work while
    // switches stayed rare: the effect was `useEffect(reportOpen, [reportOpen])`, so a new action identity posted again.
    reportOpen: () => {
      if (!environment.reportsUsage || openReported) return
      openReported = true
      const { page, section } = get().view
      environment.sendUsage(usageReport(page === 'setup' ? 'setup' : section, null))
    },

    setWorkspace: (change) => set((state) => { Object.assign(state.view.workspace, change) }),
    setShowSpec: (showSpec) => set((state) => { state.view.showSpec = showSpec }),
    setTheme: (theme) => {
      // `?theme=` only starts a visit (G8). A choice made in the menu is saved, so the address stops overriding it;
      // otherwise a reload would bring back the address's theme. The address changes first: the places' links are
      // drawn again when the visit's theme changes (lib/place-link.ts), and they read the address as it is then.
      const url = new URL(environment.href())
      if (url.searchParams.has('theme')) {
        url.searchParams.delete('theme')
        environment.writeUrl(url, true)
      }
      // Saved under the key Memory reads too, so Memory opens in it (design pass Phase 11).
      saveThemeChoice(theme, environment.storage ?? undefined)
      set((state) => { state.view.theme = theme; state.view.themeForThisVisit = null })
    },
    setSort: (sort) => set((state) => { state.view.sort = sort }),
    setFocusArtwork: (focusArtwork) => set((state) => { state.view.focusArtwork = focusArtwork }),
  }
}

/** The theme the page draws (G8 order): `?theme=` for this visit, else the saved choice (which defaults to the system). */
export function themeChoiceInUse(view: Pick<ViewState, 'theme' | 'themeForThisVisit'>): ThemeChoice {
  return view.themeForThisVisit ?? view.theme
}

/** The area My Work shows: an area merged away shows its target, a dismissed one every request. */
export function shownFocusAreaId(view: Pick<ViewState, 'section' | 'focusChoice'>, focusAreas: Parameters<typeof resolveFocusAreaId>[1]): string | null {
  if (view.section !== 'work') return null
  return view.focusChoice === OTHER_FOCUS_AREA_ID ? view.focusChoice : resolveFocusAreaId(view.focusChoice, focusAreas)
}
