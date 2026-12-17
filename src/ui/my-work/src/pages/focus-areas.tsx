// Focus areas (design pass Phase 7; Codex D03, D11, D12, Claude D06, D17): the owner's areas, the suggestions waiting
// on them and what came before, as one page with three tabs (lib/page-frame.ts FOCUS_AREAS_TABS), each its own address:
// Current (`?view=focus`, the bar's Focus areas), Suggested (`?view=suggested`) and Past focus (`?view=past-focus`).
// Current is the kept areas in the owner's order, one card each, with a find box and a sort; Other and the requests
// still being sorted follow as quiet links. Suggested reviews one suggestion at a time (pages/focus-areas-suggested.tsx)
// and Past focus lists the saved months and the areas marked done (pages/focus-areas-past.tsx). The last focus change,
// made here or on an area's page (Mark done takes an area off Current), shows with its Undo above every tab.
import { lazy, Suspense, useMemo, type ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { Spinner } from '@/components/ui/spinner'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { SourceReadAlert, type Translate } from '@/components/bits'
import { FocusChangeBar, useFocusChanges } from '@/components/focus-changes'
import { focusArtworkFor } from '@/components/focus-artwork'
import { FindBox, LeadLine, PageTab, PageTabs, QuietLink, SortSelect } from '@/components/page-controls'
import { interpolate, useI18n } from '@/lib/i18n'
import { FOCUS_AREAS_TABS, type FocusAreasTab } from '@/lib/page-frame'
import { placeLinkPress, useFocusHref, usePageHref, useRequestsHref } from '@/lib/place-link'
import { Req } from '@/spec/req'
import { OTHER_FOCUS_AREA_ID } from '@/data'
import { matchesWords } from '@/live/find-work'
import { FOCUS_AREA_ORDERS, focusAreasInOrder, focusOverview, type FocusAreaOrder, type FocusOverview, type FocusOverviewRow } from '@/live/focus-overview'
import { NOT_SORTED_AREA } from '@/live/requests-areas'
import { useStore, useWorkModel } from '@/store'

const SuggestedTab = lazy(() => import('@/pages/focus-areas-suggested').then((module) => ({ default: module.SuggestedTab })))
const PastFocusTab = lazy(() => import('@/pages/focus-areas-past').then((module) => ({ default: module.PastFocusTab })))

/** Each tab's words: its label in the tabs and the line under the page's title (the h1 is the page's, app-bar.tsx). */
const TAB_WORDS: Record<FocusAreasTab, { label: (t: Translate) => string; lead: (t: Translate) => string }> = {
  focus: { label: (t) => t('Current'), lead: (t) => t('Your areas in priority order.') },
  suggested: { label: (t) => t('Suggested'), lead: (t) => t('Review a proposed goal alongside the words that led to it.') },
  'past-focus': { label: (t) => t('Past focus'), lead: (t) => t('Revisit what you asked for in an earlier period.') },
}

/** Each order of the Current tab, in words. */
const ORDER_WORDS: Record<FocusAreaOrder, (t: Translate) => string> = {
  priority: (t) => t('Priority order'),
  'needs-you': (t) => t('Needs you first'),
}

/** One tab: a link to its page, its words and, for Current and Suggested, how many areas it holds. */
function FocusAreasTabLink({ tab, current, count }: { tab: FocusAreasTab; current: boolean; count?: number }) {
  const { t } = useI18n()
  const href = usePageHref(tab)
  return <PageTab href={href} onPress={() => useStore.getState().goToPage(tab)} current={current} label={TAB_WORDS[tab].label(t)} count={count} data-focus-areas-tab={tab} />
}

/**
 * One kept area (Codex's `.area-index`): its place in the owner's order, its picture (unless the artwork is off on
 * Workspace), its name and how many open requests it holds, with how many need the owner when any do (the order
 * "Needs you first" sorts by it), then the arrow. The whole card is a link to the area's page.
 */
function AreaCard({ row, position, artwork }: { row: FocusOverviewRow; position: number; artwork: boolean }) {
  const { t } = useI18n()
  const href = useFocusHref(row.area.id)
  const open = row.requests.filter((request) => !request.closed).length
  return (
    <a href={href} data-focus-area-card={row.area.id} onClick={placeLinkPress(() => useStore.getState().goToFocus(row.area.id))}
      className="flex min-h-19.5 items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.75 shadow-panel outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-24.75 md:gap-3.75 md:p-4">
      <span data-area-position="" className="min-w-4 font-terminal text-xs text-muted-foreground tabular md:min-w-5 md:text-caption">{String(position).padStart(2, '0')}</span>
      {artwork && (
        <span aria-hidden="true" className="block h-12 w-12.25 shrink-0 overflow-hidden rounded-lg bg-muted md:h-15 md:w-17">
          <img src={focusArtworkFor(row.area)} alt="" width={1000} height={667} loading="lazy" decoding="async" className="size-full object-cover" onError={(event) => { event.currentTarget.hidden = true }} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-index-title-phone [overflow-wrap:anywhere] md:text-index-title">{row.area.name}</span>
        <span className="mt-1.5 block text-sm text-muted-foreground tabular">
          {interpolate(t(open === 1 ? '{count} request' : '{count} requests'), { count: open })}
          {row.needsYou > 0 && <span className="text-attention-foreground"> · {interpolate(t(row.needsYou === 1 ? '{count} needs you' : '{count} need you'), { count: row.needsYou })}</span>}
        </span>
      </span>
      <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
    </a>
  )
}

/**
 * Current (Codex's `focus-index`): a box that finds an area by its name or goal, the sort ("Priority order", the
 * owner's, or "Needs you first"), then one card per kept area, two across from 768px. Other follows as a quiet link
 * when it holds open requests, and the open requests not sorted into an area yet as one more, to them on Requests.
 * The words and the order are in the address (store/slices/view-slice.ts), so Back from an area's page draws the same
 * list the window was scrolled on.
 */
function CurrentAreas({ overview }: { overview: FocusOverview }) {
  const { t } = useI18n()
  const { requestReadErrors } = useWorkModel()
  const artwork = useStore((state) => state.view.focusArtwork) !== 'off'
  const words = useStore((state) => state.view.focusAreasWords) ?? ''
  const order: FocusAreaOrder = useStore((state) => state.view.focusAreasOrder) ?? 'priority'
  const searching = words.trim() !== ''
  // Each area keeps its place in the owner's order as its number, whatever the order shown or the words typed.
  const positions = new Map(overview.areas.map((row, index) => [row.area.id, index + 1]))
  const shown = focusAreasInOrder(overview.areas, order).filter((row) => !searching || matchesWords(words, row.area.name, row.area.goal))
  const otherOpen = overview.other.filter((request) => !request.closed).length
  const sortingOpen = overview.sorting.filter((request) => !request.closed).length
  const otherHref = useFocusHref(OTHER_FOCUS_AREA_ID)
  const sortingHref = useRequestsHref({ area: NOT_SORTED_AREA })
  // What a screen reader hears as the words change: how many areas match. One region, mounted with the tab.
  const heard = !searching ? '' : interpolate(t(shown.length === 1 ? '{count} result' : '{count} results'), { count: shown.length })
  return (
    <div id="focus-areas" className="space-y-3 md:space-y-4.5">
      {overview.areas.length > 0 && (
        <div className="flex flex-wrap items-center gap-2.5">
          <FindBox label={t('Find a focus area')} words={words} onWords={(next) => useStore.getState().setFocusAreasWords(next)} className="basis-full md:basis-0 md:flex-1" />
          <SortSelect label={t('Order of the areas')} value={order} choices={FOCUS_AREA_ORDERS} wordsOf={(choice) => ORDER_WORDS[choice](t)} onChange={(next) => useStore.getState().setFocusAreasOrder(next)} />
        </div>
      )}
      {requestReadErrors.length > 0 && <p className="text-sm text-muted-foreground">{t('Some requests could not be read. The work shown may be incomplete.')}</p>}
      {overview.areas.length === 0 ? (
        <Req ids={['R12.1']}><p className="text-muted-foreground">{t('No focus areas yet. Keep working and check back after a refresh.')}</p></Req>
      ) : shown.length === 0 ? (
        <Empty className="border bg-card/60"><EmptyHeader><EmptyTitle>{interpolate(t('No focus area matches “{words}”.'), { words: words.trim() })}</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {shown.map((row) => <li key={row.area.id} className="flex flex-col *:flex-1"><AreaCard row={row} position={positions.get(row.area.id)!} artwork={artwork} /></li>)}
        </ul>
      )}
      {(otherOpen > 0 || sortingOpen > 0) && (
        <nav aria-label={t('More of your work')} className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-border pt-1.75 md:mt-6.5">
          {otherOpen > 0 && (
            <QuietLink href={otherHref} onPress={() => useStore.getState().goToFocus(OTHER_FOCUS_AREA_ID)}>
              {interpolate(t(otherOpen === 1 ? 'Other · {count} request' : 'Other · {count} requests'), { count: otherOpen })}<ChevronRightIcon aria-hidden="true" />
            </QuietLink>
          )}
          {sortingOpen > 0 && (
            <QuietLink href={sortingHref} onPress={() => useStore.getState().showRequests({ area: NOT_SORTED_AREA })}>
              {interpolate(t('{count} still being sorted'), { count: sortingOpen })}<ChevronRightIcon aria-hidden="true" />
            </QuietLink>
          )}
        </nav>
      )}
      <p role="status" className="sr-only">{heard}</p>
    </div>
  )
}

/** While a tab's code arrives (Suggested and Past focus load on first use): the tabs stay usable above it. */
function TabLoading() {
  const { t } = useI18n()
  return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner className="size-4" />{t('Loading…')}</p>
}

/**
 * The page: what could not be read (with Try again), the line under the title, the tabs with how many areas Current and
 * Suggested hold, the last focus change with its Undo, then the tab shown. The areas' overview is read once here, for
 * the counts, Current and Suggested.
 */
export function FocusAreas({ tab }: { tab: FocusAreasTab }) {
  const { t } = useI18n()
  const { focusAreas, requests, sourceHealth } = useWorkModel()
  const changes = useFocusChanges('focus-areas')
  const overview = useMemo(() => focusOverview(focusAreas, requests), [focusAreas, requests])
  // Past focus shows no count: Codex's tabs draw none there (its months are recorded, and the tab lists them).
  const counts: Record<FocusAreasTab, number | undefined> = { focus: overview.areas.length, suggested: overview.suggested.length, 'past-focus': undefined }
  const content: Record<FocusAreasTab, () => ReactNode> = {
    focus: () => <CurrentAreas overview={overview} />,
    suggested: () => <SuggestedTab changes={changes} suggested={overview.suggested} />,
    'past-focus': () => <PastFocusTab />,
  }
  return (
    <div className="space-y-5 md:space-y-6">
      {!sourceHealth.connected && <SourceReadAlert error={sourceHealth.error} />}
      <LeadLine>{TAB_WORDS[tab].lead(t)}</LeadLine>
      <PageTabs label={t('Focus areas views')}>
        {FOCUS_AREAS_TABS.map((entry) => <FocusAreasTabLink key={entry} tab={entry} current={entry === tab} count={counts[entry]} />)}
      </PageTabs>
      <FocusChangeBar changes={changes} />
      {/* The tab shown, a region named by its tab. */}
      <section aria-label={TAB_WORDS[tab].label(t)} data-focus-areas-content={tab}>
        <Suspense fallback={<TabLoading />}>{content[tab]()}</Suspense>
      </section>
    </div>
  )
}
