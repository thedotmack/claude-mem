// A focus area's page (`?focus=<id>`, and Other's; design pass Phase 8, Codex D04, D05 and D14, Claude D07 to D10): the
// drill-down from area to subject to request. The head is the crumb back to Focus areas, the area's name, its goal and
// picture, and the one failure line when the last review failed. An area that holds two or more sub focuses of two or
// more open requests each (live/area-page.ts, the one rule) opens into a card per sub focus and a "More in <area>" row
// for the rest, with an "All requests" tab beside them (`?tab=all`) that lists every open request with status tabs.
// Any other area lists its requests straight away; an empty one says so and offers one way to fill it; Other lists its
// requests with the way to the suggested areas. The asks nobody has started follow in their own section, and the foot
// holds "About this area" and "Area options". A sub focus (or More) is a page of its own (`?sub=`): the crumb Focus areas
// › <area>, its name, how many requests it holds, a find box and a filter over its rows, its "…" with Rename and Merge
// into, and each row's "…" with "Move to another sub focus". The tab, the sub focus and a list's status, closed choice
// and find words are in the address, so reload and Back bring them back; nothing on the page groups requests itself:
// the cards are the sub focuses the worker serves.
import { useMemo, useState, type ReactNode } from 'react'
import { ArrowRightIcon, ArrowUpRightIcon, ChevronRightIcon, FolderIcon, InboxIcon, MergeIcon, MoreHorizontalIcon, PencilIcon, MoveRightIcon, CheckIcon, XIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { useHeadingTakesFocusWhenLayoutChanges } from '@/components/app-shell'
import { requestCountWords, SourceReadAlert, StateMark } from '@/components/bits'
import { focusArtworkFor } from '@/components/focus-artwork'
import { FocusChangeBar, useFocusChanges, type FocusChanges } from '@/components/focus-changes'
import { AreaFoot, FocusBreadcrumb, NotStartedAsks } from '@/components/focus-header'
import { FilterChoice, FindBox, LeadLine, PageTab, PageTabs, QuietLink, RequestFilter } from '@/components/page-controls'
import { PageCrumb } from '@/components/page-crumb'
import { PagedList, RequestListRow } from '@/components/request-rows'
import { ReviewFailedLine } from '@/components/review-failed-line'
import { SharedMark, ShareFocusDialog } from '@/components/share-focus'
import { SubFocusEditDialog, type SubFocusEdit } from '@/components/sub-focus-dialog'
import { FOCUS_FROM_CODE_CLASS_NAME, PagingResetContext } from '@/lib/paged-rows'
import { interpolate, useI18n } from '@/lib/i18n'
import { placeLinkPress, useAreaHref, useAreaListHref, usePageHref, useRequestHref } from '@/lib/place-link'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import { requestTitle, type FocusArea, type Request } from '@/data'
import { AREA_TABS, MORE_IN_AREA, areaShown, areaSubId, requestsAt, type AreaListPlace, type AreaRequests, type AreaShown, type AreaTab, type SubFocusCard } from '@/live/area-page'
import { CARD_GROUPS, underStatus, type CardGroupId } from '@/live/card-groups'
import { matchesWords } from '@/live/find-work'
import { asksToKeepOrDismiss } from '@/live/to-focus-model'
import { canShareArea } from '@/live/to-shared-focus'
import { OTHER_FOCUS_AREA_ID } from '@/data'
import { useStore, useWorkModel } from '@/store'
import { sortRequests } from '@/pages/requests'
import { navWordIn } from '../../../../services/work-view/nav-words.mjs'

// ---------- The head ----------

/**
 * The area's head (Codex's `.area-hero`): the crumb back to Focus areas, the name (the page's h1, where focus goes when
 * what had it leaves the page) with its Suggested or Done mark and its Shared mark, the goal (or, without one, where to
 * write it), and the area's picture at the right unless the artwork is off on Workspace (on a phone, small at the top
 * right). Then a line when the name reuses a page name, the failure line when the last review failed, and a suggested
 * area's Keep and Dismiss (the screen's one solid button, G1).
 */
function AreaHero({ area, changes }: { area: FocusArea; changes: FocusChanges }) {
  const { t } = useI18n()
  const [sharing, setSharing] = useState(false)
  const artwork = useStore((state) => state.view.focusArtwork) !== 'off'
  const navWord = navWordIn(area.name)
  return (
    <Req ids={['R16.2', 'R12.3']}>
      <header data-focus-header="" className="space-y-4 md:space-y-5">
        <PageCrumb to="focus" />
        <div className="relative flex items-start justify-between gap-3 md:items-center md:gap-7.5">
          <div className={cn('min-w-0 flex-1', artwork && 'max-md:pr-17')}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1 tabIndex={-1} data-view-heading="" className={cn('rounded-sm text-page-title-phone [overflow-wrap:anywhere] md:text-page-title', FOCUS_FROM_CODE_CLASS_NAME)}>{area.name}</h1>
              {area.status === 'suggested' && <Badge variant="outline" className="font-normal">{t('Suggested')}</Badge>}
              {area.status === 'done' && <Badge variant="outline" className="border-shipped-border font-normal text-shipped-foreground">{t('Done')}</Badge>}
              <SharedMark focusAreaId={area.id} onOpen={() => setSharing(true)} />
            </div>
            {area.goal
              ? <LeadLine data-area-goal="" className="mt-2.5 max-w-lead-text">{area.goal}</LeadLine>
              : <p className="mt-2.5 text-muted-foreground italic">{t('Write one sentence saying what this area is for (Area options, Edit goal).')}</p>}
          </div>
          {artwork && (
            <span aria-hidden="true" data-area-figure="" className="block h-12.25 w-14.25 shrink-0 overflow-hidden rounded-lg bg-muted max-md:absolute max-md:-top-1.5 max-md:right-0 md:h-32.5 md:w-54.5 md:rounded-2xl">
              <img src={focusArtworkFor(area)} alt="" width={1000} height={667} decoding="async" className="size-full object-cover" onError={(event) => { event.currentTarget.hidden = true }} />
            </span>
          )}
        </div>
        {navWord && <p className="text-sm text-attention-foreground">{interpolate(t('“{name}” reuses the page name “{navWord}”. Rename it so each word means one thing.'), { name: area.name, navWord })}</p>}
        <ReviewFailedLine />
        {asksToKeepOrDismiss(area) && (
          <Req ids={['R16.4']}>
            <div className="flex flex-wrap gap-2">
              <Button aria-disabled={changes.saving || undefined} onClick={() => changes.apply({ action: 'keep', focusAreaId: area.id })}><CheckIcon />{t('Keep')}</Button>
              <Button variant="ghost" aria-disabled={changes.saving || undefined} onClick={() => changes.apply({ action: 'dismiss', focusAreaId: area.id })}><XIcon />{t('Dismiss')}</Button>
            </div>
          </Req>
        )}
        {canShareArea(area) && <ShareFocusDialog area={area} open={sharing} onOpenChange={setSharing} />}
      </header>
    </Req>
  )
}

/** Other's head (Codex's `focus-other`): the crumb, "Other", and how many open requests fit none of the owner's areas. */
function OtherHero({ open }: { open: number }) {
  const { t } = useI18n()
  return (
    <Req ids={['R16.3', 'R12.3']}>
      <header data-focus-header="" className="space-y-4 md:space-y-5">
        <PageCrumb to="focus" />
        <div className="space-y-2.5">
          <h1 tabIndex={-1} data-view-heading="" className={cn('rounded-sm text-page-title-phone md:text-page-title', FOCUS_FROM_CODE_CLASS_NAME)}>{t('Other')}</h1>
          <LeadLine data-area-goal="">{interpolate(t(open === 1 ? '{count} request that fits none of your focus areas.' : '{count} requests that fit none of your focus areas.'), { count: open })}</LeadLine>
        </div>
        <ReviewFailedLine />
      </header>
    </Req>
  )
}

// ---------- The cards ----------

/** How many cards a row holds from 1024px (Codex's `.subgrid`, `.group-2`, `.group-4`): two or four as they come, else three. */
const CARD_COLUMNS: Record<number, string> = { 2: 'lg:grid-cols-2', 4: 'lg:grid-cols-4' }

/**
 * One sub focus card (Codex's `.subcard`): its name with the arrow, the name of one real request in it (the working
 * one, else the one started most recently), then how many open requests it holds and, only when above 0, how many are
 * working and how many need the owner. A card with work moving has the lead colour's tint (Codex's `.highlight`), which
 * a live change sets at once, with no fade (plan rule 8). The whole card is a link to the sub focus page. No icon: none
 * is recorded for a sub focus (plan Phase 8).
 */
function SubFocusCardLink({ card }: { card: SubFocusCard }) {
  const { t } = useI18n()
  const href = useAreaHref()({ sub: card.subFocus.id })
  return (
    <a href={href} data-sub-focus-card={card.subFocus.id} onClick={placeLinkPress(() => useStore.getState().showSubFocus(card.subFocus.id))}
      className={cn('flex h-full min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-3.25 shadow-panel outline-none hover:border-control-edge focus-visible:ring-3 focus-visible:ring-ring/50 md:gap-2.75 md:rounded-2xl md:px-5.25 md:py-5',
        card.working > 0 && 'border-goal-border bg-sub-card-highlight')}>
      <span className="flex items-start justify-between gap-3">
        <span data-sub-focus-name="" className="min-w-0 text-index-title-phone [overflow-wrap:anywhere] md:text-aside-title">{card.subFocus.name}</span>
        <ArrowUpRightIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      </span>
      <span data-sub-focus-lead={card.lead.id} className="text-sm text-muted-foreground [overflow-wrap:anywhere] md:flex-1 md:text-base">{requestTitle(card.lead, t)}</span>
      <span data-sub-focus-counts="" className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-caption text-muted-foreground tabular md:border-t md:border-border/70 md:pt-2.5">
        <span>{requestCountWords(card.members.length, t)}</span>
        {(card.working > 0 || card.needYou > 0) && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-medium">
            {card.working > 0 && <span data-sub-focus-working="" className="inline-flex items-center gap-1.5 text-working-foreground"><StateMark state="working" />{interpolate(t('{count} working'), { count: card.working })}</span>}
            {card.needYou > 0 && <span data-sub-focus-need-you="" className="inline-flex items-center gap-1.5 text-attention-foreground"><StateMark state="your-move" />{interpolate(t(card.needYou === 1 ? '{count} needs you' : '{count} need you'), { count: card.needYou })}</span>}
          </span>
        )}
      </span>
    </a>
  )
}

/** "More in <area>" (Codex's `.more-row`): the open requests in no card, one row with how many, to their own page. */
function MoreRow({ area, count }: { area: FocusArea; count: number }) {
  const { t } = useI18n()
  const href = useAreaHref()({ sub: MORE_IN_AREA })
  return (
    <a href={href} data-more-in-area="" onClick={placeLinkPress(() => useStore.getState().showSubFocus(MORE_IN_AREA))}
      className="flex min-h-11 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 shadow-panel outline-none transition-colors hover:border-control-edge focus-visible:ring-3 focus-visible:ring-ring/50 md:px-4.25 md:py-3.25">
      <FolderIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 font-medium">{interpolate(t('More in {area}'), { area: area.name })}</span>
      <span className="shrink-0 text-sm text-muted-foreground tabular">{requestCountWords(count, t)}</span>
      <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
    </a>
  )
}

/** The Sub focus tab: one card per sub focus, then More when some open requests are in no card. */
function SubFocusCards({ area, areaRequests }: { area: FocusArea; areaRequests: AreaRequests }) {
  const { t } = useI18n()
  return (
    <Req ids={['R12.2', 'R2.1']}>
      <div className="space-y-3 md:space-y-3.75">
        <ul aria-label={t('Sub focuses')} className={cn('grid gap-2.25 md:grid-cols-2 md:gap-3.5', CARD_COLUMNS[areaRequests.cards.length] ?? 'lg:grid-cols-3')}>
          {areaRequests.cards.map((card) => <li key={card.subFocus.id} className="min-w-0"><SubFocusCardLink card={card} /></li>)}
        </ul>
        {areaRequests.more.length > 0 && <MoreRow area={area} count={areaRequests.more.length} />}
      </div>
    </Req>
  )
}

/** Each of the area's tabs besides Sub focus, in words (live/area-page.ts AREA_TABS): a new tab fails the typecheck here. */
const AREA_TAB_WORDS: Record<AreaTab, (t: (english: string) => string) => string> = { all: (t) => t('All requests') }

/**
 * The area's tabs (Codex's `.tabs`): Sub focus, the first, then each of AREA_TABS; All requests counts the open requests
 * the area holds.
 */
function AreaTabs({ areaPage, count }: { areaPage: AreaShown; count: number }) {
  const { t } = useI18n()
  const hrefOf = useAreaHref()
  return (
    <PageTabs label={t('Views')}>
      <PageTab href={hrefOf({})} onPress={() => useStore.getState().showAreaTab(null)} current={areaPage.tab === null} label={t('Sub focus')} data-area-tab="sub-focus" />
      {AREA_TABS.map((tab) => (
        <PageTab key={tab} href={hrefOf({ tab })} onPress={() => useStore.getState().showAreaTab(tab)} current={areaPage.tab === tab} label={AREA_TAB_WORDS[tab](t)} count={count} data-area-tab={tab} />
      ))}
    </PageTabs>
  )
}

// ---------- The lists ----------

/** Each status as Filter offers it (CARD_GROUPS, the boards' one list), in words. */
function useStatusChoices() {
  const { t } = useI18n()
  return CARD_GROUPS.map((group) => ({ value: group.id, label: t(group.label) }))
}

/**
 * Filter on an area's list (components/page-controls.tsx RequestFilter): the status, on a list without status tabs,
 * then the closed requests instead of the open ones and the boards' sort. A status and the closed choice are history
 * entries (Back takes the last one back), as on Requests.
 */
function AreaFilter({ status, statusInFilter, closedExist, closed }: { status: CardGroupId | null; statusInFilter: boolean; closedExist: boolean; closed: boolean }) {
  const { t } = useI18n()
  const statuses = useStatusChoices()
  return (
    <RequestFilter label={t('Filter')} hiding={(statusInFilter && status ? 1 : 0) + (closed ? 1 : 0)} closedExist={closedExist} closed={closed}
      onClosed={(next) => useStore.getState().showAreaList({ closed: next })} data-area-filter="">
      {statusInFilter && <FilterChoice label={t('Status')} value={status} everyWords={t('All')} options={statuses} onChoose={(choice) => useStore.getState().showAreaList({ status: choice })} />}
    </RequestFilter>
  )
}

/**
 * A row with its "…" (a sub focus page's and More's): the request's row, then "Move to another sub focus", which opens
 * the move dialog for it.
 */
function RowWithMenu({ request, href, onMove }: { request: Request; href: string; onMove: (request: Request) => void }) {
  const { t } = useI18n()
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1"><RequestListRow request={request} href={href} under="started" onOpen={useStore.getState().openRequestPage} /></div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" data-row-menu={request.id} className="shrink-0 text-muted-foreground" aria-label={interpolate(t('Change “{title}”'), { title: requestTitle(request, t) })}><MoreHorizontalIcon /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" rowSize="lg">
          <DropdownMenuItem onSelect={() => onMove(request)}><MoveRightIcon />{t('Move to another sub focus')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** One status tab on All requests: a link to its address (the closed choice and the words go with it), its words and count. */
function AreaStatusTab({ status, label, count }: { status: CardGroupId | null; label: string; count: number }) {
  const hrefOf = useAreaListHref()
  const current = useStore((state) => state.view.requestsStatus) === status
  return <PageTab href={hrefOf({ status })} onPress={() => useStore.getState().showAreaList({ status })} current={current} label={label} count={count} data-status-tab={status ?? 'all'} />
}

/**
 * A list on the area's page (Codex's `viewer-requests`, `sub-layout`, `focus-other`): a find box (titles and summaries,
 * in the browser), Filter, the status tabs with their counts where `statusTabs` (the All requests tab: Claude D10's
 * counts) or the status inside Filter elsewhere, then one row per request with when it started under its name, 50 at a
 * time. `aside`: what sits beside Filter (Other's way to the suggested areas). `onMove`: each row's "…" moves it to
 * another sub focus. The words, the status and the closed choice are the address's (Requests' `?q=`, `?status=`,
 * `?closed=1`; store/slices/view-slice.ts), so reload and Back from a request bring them back.
 */
function AreaRequestList({ areaRequests, place, findLabel, statusTabs = false, aside, onMove }: {
  areaRequests: AreaRequests; place: AreaListPlace; findLabel: string; statusTabs?: boolean; aside?: ReactNode; onMove?: (request: Request) => void
}) {
  const { t } = useI18n()
  const words = useStore((state) => state.view.requestsWords) ?? ''
  const status = useStore((state) => state.view.requestsStatus)
  const closed = useStore((state) => state.view.requestsClosed)
  const sort = useStore((state) => state.view.sort)
  const hrefOf = useRequestHref()
  const pool = requestsAt(areaRequests, place, closed)
  const closedExist = requestsAt(areaRequests, place, true).length > 0
  const searching = words.trim() !== ''
  const inStatus = pool.filter(underStatus(status))
  const listed = sortRequests(searching ? inStatus.filter((request) => matchesWords(words, request.title ?? request.resolvesTo?.title, request.summary)) : inStatus, sort)
  // What a screen reader hears as the words change: how many rows match. One region, mounted with the list.
  const heard = !searching ? '' : interpolate(t(listed.length === 1 ? '{count} result' : '{count} results'), { count: listed.length })
  return (
    <div className="space-y-4 md:space-y-4.5">
      <div className="flex flex-wrap items-center gap-2 md:gap-2.5">
        <FindBox label={findLabel} words={words} onWords={(next) => useStore.getState().setRequestsWords(next)} className="basis-full md:basis-0 md:flex-1" />
        <AreaFilter status={status} statusInFilter={!statusTabs} closedExist={closedExist} closed={closed} />
        {aside}
      </div>
      {statusTabs && (
        <PageTabs label={t('Status')}>
          <AreaStatusTab status={null} label={t('All')} count={pool.length} />
          {CARD_GROUPS.map((group) => <AreaStatusTab key={group.id} status={group.id} label={t(group.label)} count={pool.filter(underStatus(group.id)).length} />)}
        </PageTabs>
      )}
      {/* Every paged list starts on its first page again when the words, a choice or the sort changes. */}
      <PagingResetContext.Provider value={JSON.stringify([words, status, closed, sort])}>
        {listed.length === 0 ? (
          <Req ids={['R12.1']}>
            <Empty className="border bg-card/60">
              <EmptyHeader>
                <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
                {searching
                  ? <EmptyTitle>{interpolate(t('No request here matches “{words}”.'), { words: words.trim() })}</EmptyTitle>
                  : <><EmptyTitle>{t('Nothing here')}</EmptyTitle><EmptyDescription>{t('No requests match. New work shows up as soon as an agent writes it.')}</EmptyDescription></>}
              </EmptyHeader>
            </Empty>
          </Req>
        ) : (
          <div data-area-list="">
            <PagedList items={listed} keyOf={(request) => request.id} renderItem={(request) => onMove
              ? <RowWithMenu request={request} href={hrefOf(request.id)} onMove={onMove} />
              : <RequestListRow request={request} href={hrefOf(request.id)} under="started" onOpen={useStore.getState().openRequestPage} />} />
          </div>
        )}
      </PagingResetContext.Provider>
      <p role="status" data-area-list-heard="" className="sr-only">{heard}</p>
    </div>
  )
}

// ---------- The empty area ----------

/**
 * An area with no requests (Codex's `focus-empty`, Claude D09): one compact box with one line and one way to fill it,
 * Requests, where a request's own page moves it here. No tabs, find box, filter or story around it.
 */
function EmptyArea() {
  const { t } = useI18n()
  const href = usePageHref('requests')
  return (
    <Req ids={['R12.1']}>
      <Empty data-empty-area="" className="max-w-2xl items-start border bg-card p-4.5 text-left shadow-panel md:p-8">
        <EmptyHeader className="items-start text-left">
          <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
          <EmptyTitle className="text-panel-title-phone md:text-panel-title">{t('No requests in this area yet.')}</EmptyTitle>
          <EmptyDescription>{t('A refresh places new requests here, or move one here from its page.')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="items-start">
          <Button asChild>
            <a href={href} onClick={placeLinkPress(() => useStore.getState().goToPage('requests'))}>{t('Find a request to move here')}<ArrowRightIcon aria-hidden="true" /></a>
          </Button>
        </EmptyContent>
      </Empty>
    </Req>
  )
}

// ---------- The sub focus page ----------

/**
 * A sub focus's "…" (Phase 2's owner edits): Rename and Merge into another sub focus of the area. Each opens the sub
 * focus dialog; the change bar then shows the saved change.
 */
function SubFocusMenu({ card, onEdit }: { card: SubFocusCard; onEdit: (kind: 'rename' | 'merge') => void }) {
  const { t } = useI18n()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" data-sub-focus-menu="" className="shrink-0" aria-label={interpolate(t('Change {name}'), { name: card.subFocus.name })}><MoreHorizontalIcon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" rowSize="lg" className="min-w-56">
        <DropdownMenuItem onSelect={() => onEdit('rename')}><PencilIcon />{t('Rename')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEdit('merge')}><MergeIcon />{t('Merge into…')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A sub focus page, or More (Codex's `sub-layout`, `group-viewer-*`; Claude D08's three levels): the crumb Focus areas ›
 * <area>, the sub focus's name (or "More in <area>") with its "…", how many open requests it holds, then its list with
 * each row's "Move to another sub focus", and the way to every request of the area.
 */
function SubFocusPage({ area, areaRequests, sub, changes }: { area: FocusArea; areaRequests: AreaRequests; sub: SubFocusCard | typeof MORE_IN_AREA; changes: FocusChanges }) {
  const { t } = useI18n()
  const [edit, setEdit] = useState<SubFocusEdit | null>(null)
  const [allRequests] = AREA_TABS
  const allHref = useAreaHref()({ tab: allRequests })
  const card = sub === MORE_IN_AREA ? null : sub
  const count = requestsAt(areaRequests, card ? { kind: 'sub', card } : { kind: 'more' }, false).length
  return (
    <div className="space-y-5 md:space-y-6">
      <Req ids={['R12.3']}>
        <header data-focus-header="" data-sub-focus-page={card?.subFocus.id ?? MORE_IN_AREA} className="space-y-3 md:space-y-4">
          <FocusBreadcrumb area={area} />
          <div className="flex items-start justify-between gap-3">
            <h1 tabIndex={-1} data-view-heading="" className={cn('min-w-0 rounded-sm text-page-title-phone [overflow-wrap:anywhere] md:text-page-title', FOCUS_FROM_CODE_CLASS_NAME)}>
              {card ? card.subFocus.name : interpolate(t('More in {area}'), { area: area.name })}
            </h1>
            {card && <SubFocusMenu card={card} onEdit={(kind) => setEdit({ kind, area, subFocus: card.subFocus })} />}
          </div>
          <LeadLine data-sub-focus-lead-line="">{interpolate(t(count === 1 ? '{count} request in {area}.' : '{count} requests in {area}.'), { count, area: area.name })}</LeadLine>
        </header>
      </Req>
      <FocusChangeBar changes={changes} />
      <AreaRequestList key={card?.subFocus.id ?? MORE_IN_AREA} areaRequests={areaRequests} place={card ? { kind: 'sub', card } : { kind: 'more' }}
        findLabel={card ? t('Find in this sub focus') : interpolate(t('Find a request in {area}'), { area: area.name })} onMove={(request) => setEdit({ kind: 'move', area, request })} />
      <nav aria-label={t('More of this area')} className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-border pt-1.75">
        <QuietLink href={allHref} onPress={() => useStore.getState().showAreaTab(allRequests)}>
          {interpolate(t(areaRequests.open.length === 1 ? 'All {count} request in {area}' : 'All {count} requests in {area}'), { count: areaRequests.open.length, area: area.name })}<ChevronRightIcon aria-hidden="true" />
        </QuietLink>
      </nav>
      {/* A merged sub focus is gone: its requests' new home opens in its place, in the same history entry (quality finding
          1: Back from it leaves the area's page once, never through copies of it). No card: the area's page shows. */}
      <SubFocusEditDialog edit={edit} areaRequests={areaRequests} changes={changes} onClose={() => setEdit(null)}
        onSaved={(change) => { if (change.action === 'merge-sub-focus' && change.intoSubFocusId) useStore.getState().showSubFocus(change.intoSubFocusId, { replace: true }) }} />
    </div>
  )
}

// ---------- The page ----------

/**
 * A focus area's page (or Other's): what could not be read, then the sub focus page or More when the address names one,
 * else the area's head, the last focus change with its Undo, the cards with their tabs or the list (or the empty box),
 * the asks nobody has started, and the foot. Only the requests placed in the area show (requests not sorted yet show only
 * on Requests).
 */
export function FocusAreaPage({ focusAreaId }: { focusAreaId: string }) {
  const { t } = useI18n()
  const { requests, focusAreas, sourceHealth, otherAsks } = useWorkModel()
  const areaTab = useStore((state) => state.view.areaTab)
  const areaSub = useStore((state) => state.view.areaSub)
  const areaPage = useMemo(() => areaShown(focusAreaId, focusAreas, requests, areaTab, areaSub), [focusAreaId, focusAreas, requests, areaTab, areaSub])
  // This page's saves: a failure made on another area's page, a dialog or a request's page is never offered here (Q-M1).
  const changes = useFocusChanges(`focus:${focusAreaId}`)
  const suggestedHref = usePageHref('suggested')
  const { area, requests: areaRequests, tab, sub } = areaPage
  // The area's page, a sub focus page and More take each other's place (a card, More, the crumb, a merge, Back), and the
  // control pressed goes with the layout it sat in: the new page's heading takes focus (quality finding 2, WCAG 2.4.3).
  useHeadingTakesFocusWhenLayoutChanges(areaSubId(sub))
  const alert = !sourceHealth.connected && <SourceReadAlert error={sourceHealth.error} />
  if (area && sub !== null) return <div className="space-y-5 md:space-y-6">{alert}<SubFocusPage area={area} areaRequests={areaRequests} sub={sub} changes={changes} /></div>
  const empty = areaRequests.open.length === 0 && areaRequests.closed.length === 0
  const shipped = areaRequests.open.filter(underStatus('shipped')).length
  return (
    <div className="space-y-5 md:space-y-6">
      {alert}
      {area ? <AreaHero area={area} changes={changes} /> : <OtherHero open={areaRequests.open.length} />}
      <FocusChangeBar changes={changes} />
      {area && empty ? <EmptyArea />
        : areaRequests.cards.length > 0 && area ? (
          <div className="space-y-4.5 md:space-y-5.5">
            <AreaTabs areaPage={areaPage} count={areaRequests.open.length} />
            <section aria-label={tab === null ? t('Sub focus') : t('All requests')} data-area-content={tab ?? 'sub-focus'}>
              {tab === null ? <SubFocusCards area={area} areaRequests={areaRequests} />
                : <AreaRequestList areaRequests={areaRequests} place={{ kind: 'area' }} findLabel={interpolate(t('Find a request in {area}'), { area: area.name })} statusTabs />}
            </section>
          </div>
        ) : (
          <section aria-label={t('All requests')} data-area-content="list">
            <AreaRequestList areaRequests={areaRequests} place={{ kind: 'area' }} findLabel={area ? interpolate(t('Find a request in {area}'), { area: area.name }) : t('Find in Other')}
              aside={!area && (
                <Button asChild variant="outline">
                  <a href={suggestedHref} onClick={placeLinkPress(() => useStore.getState().goToPage('suggested'))}>{t('Review suggested areas')}<ArrowRightIcon aria-hidden="true" /></a>
                </Button>
              )} />
          </section>
        )}
      <NotStartedAsks asks={area ? area.asks : focusAreaId === OTHER_FOCUS_AREA_ID ? otherAsks : []} />
      {area && <AreaFoot area={area} shipped={shipped} changes={changes} about={!empty} />}
    </div>
  )
}
