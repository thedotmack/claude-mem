// Requests as rows in their state groups (decision G4): the Team columns, with Idle and Shipped folded. And Requests' own
// one-line rows (RequestListRow), which Requests, its By agent, the home page's lists beside its lead card and a focus
// area's lists draw. Self-contained, so any layout can mount them (plan rule 12).
import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { AgentIcon, NextMove, STATE_LABEL, STATE_SURFACE, StateBadge, StateWords } from '@/components/bits'
import { SplitFlapText } from '@/components/split-flap'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger } from '@/components/ui/collapsible'
import { TablePageFooter } from '@/components/ui/table'
import { recordedTimeWords } from '@/lib/display-time'
import { interpolate, useI18n } from '@/lib/i18n'
import { usePagedRows } from '@/lib/paged-rows'
import { placeLinkPress } from '@/lib/place-link'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { cn } from '@/lib/utils'
import { LINE_ROWS_PER_PAGE, requestSections, type CardGroup } from '@/live/card-groups'
import { hasOwnTitle, requestTitle, type Request } from '@/data'
import { focusAreaPlaceWords } from '@/live/to-focus-model'
import { recordedStart } from '@/live/to-work-model'
import { Req } from '@/spec/req'
import { useFreshlyUpdated, useStore, useWorkModel } from '@/store'

/** "Show 50 more · 68 left": the next page of one-line rows (G4, live/card-groups.ts LINE_ROWS_PER_PAGE). */
export function ShowMoreRows({ left, onShowMore }: { left: number; onShowMore: () => void }) {
  const { t } = useI18n()
  if (left === 0) return null
  return (
    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onShowMore}>
      {interpolate(t('Show {count} more · {left} left'), { count: Math.min(LINE_ROWS_PER_PAGE, left), left })}
    </Button>
  )
}

/** A group's dot and name, as its heading or its fold row shows it. */
export function GroupLabel({ group }: { group: CardGroup }) {
  const { t } = useI18n()
  return <span className="inline-flex items-center gap-2"><span aria-hidden="true" className={cn('size-2 rounded-full', group.dot)} />{t(group.label)}</span>
}

/**
 * One state group of rows (G4). Idle and Shipped are one fold row, "Idle · 118" with its chevron (the shared fold row,
 * G5), until opened; Needs you and Working are open under a heading with their count. Opened, a group draws its rows 50
 * at a time ("Show 50 more · 68 left"). Nothing folds by itself.
 */
export function RequestGroup({ group, members, renderRow, heading: Heading = 'h3' }: { group: CardGroup; members: Request[]; renderRow: (request: Request) => ReactNode; heading?: 'h3' | 'h4' }) {
  const paged = usePagedRows(members.length, !group.folds)
  const rows = (
    <>
      <ul id={paged.listId} className="divide-y divide-border/70">
        {members.slice(0, paged.shown).map((request) => <li key={request.id} data-list-row="">{renderRow(request)}</li>)}
      </ul>
      <ShowMoreRows left={paged.left} onShowMore={paged.showMore} />
    </>
  )
  if (!group.folds) {
    return (
      <section aria-labelledby={`${paged.listId}-heading`} data-request-group={group.id} className="space-y-1">
        <Heading id={`${paged.listId}-heading`} className="flex items-center gap-2 px-1 pt-1 text-sm font-semibold tracking-tight">
          <GroupLabel group={group} /><span className="font-normal text-muted-foreground mono-number">{members.length}</span>
        </Heading>
        {rows}
      </section>
    )
  }
  return (
    <Collapsible open={paged.open} onOpenChange={paged.setOpen} data-line-section={group.id}>
      <Heading>
        <CollapsibleFoldTrigger count={<span className="mono-number">{members.length}</span>}><GroupLabel group={group} /></CollapsibleFoldTrigger>
      </Heading>
      <CollapsibleContent className="space-y-1 pt-1">{rows}</CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Requests in their state groups (G4) when the board is attention-first with every request; sorted another way or
 * filtered, one list in that order, 50 rows at a time, with "Showing 50 of 197" (TablePageFooter) once a page is not
 * enough. `renderRow` draws one request.
 */
export function RequestGroups({ requests, grouped, renderRow, heading = 'h3' }: { requests: Request[]; grouped: boolean; renderRow: (request: Request) => ReactNode; heading?: 'h3' | 'h4' }) {
  const paged = usePagedRows(requests.length, true)
  if (grouped) {
    return <div className="space-y-3">{requestSections(requests).map(({ group, members }) => <RequestGroup key={group.id} group={group} members={members} renderRow={renderRow} heading={heading} />)}</div>
  }
  return (
    <div>
      <ul id={paged.listId} className="divide-y divide-border/70">
        {requests.slice(0, paged.shown).map((request) => <li key={request.id} data-list-row="">{renderRow(request)}</li>)}
      </ul>
      {paged.left > 0 && <TablePageFooter className="px-2" shownCount={paged.shown} totalCount={requests.length} pageSize={LINE_ROWS_PER_PAGE} onShowMore={paged.showMore} />}
    </div>
  )
}

/**
 * A request's status in a Team column (c-work-list-view, c-split-flap): at rest the state badge (D b26 #4),
 * its mark and word. When the screen sees a status change, the departures-board tiles riffle into the new word inside
 * the same badge, then the word rests again: only the newest change does, only while its request is "just updated"
 * (the store's FRESHLY_UPDATED_FOR_MS), never on the first draw (a first model has no changes), and never under reduced
 * motion, read as it is now (a setting changed while the page is open counts), where the badge simply changes its word.
 * So one live model that changes several requests moves one thing in Team: this riffle (rule 8). Every other changed
 * row, the riffling one too, shows the still "just updated" mark
 * (index.css .just-updated-mark), never a glow. A screen reader hears the word either way.
 */
export function ListStatus({ request }: { request: Request }) {
  const { t } = useI18n()
  const reduceMotion = usePrefersReducedMotion()
  const flipping = useStore((state) => {
    const newest = state.work.latestChange
    return state.work.freshlyUpdatedIds.has(request.id) && newest?.requestId === request.id && newest.kind === 'state' && newest.to === request.state
  })
  return (
    <Req ids={['R4.4']}>
      {!flipping || reduceMotion ? <StateBadge state={request.state} /> : (
        <StateBadge state={request.state}>
          <SplitFlapText text={t(STATE_LABEL[request.state])} tileClassName={STATE_SURFACE[request.state]} />
        </StateBadge>
      )}
    </Req>
  )
}

/**
 * The row's own button, stretched over the whole row by its ::after (the row is the positioned box), with its focus
 * ring drawn there, so a press anywhere on the row opens the request; the agent's mark sits above it (z-[1]).
 */
const ROW_TARGET_CLASS_NAME = 'after:absolute after:inset-0 after:rounded-lg focus-visible:border-transparent focus-visible:ring-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50'

/**
 * One request in a Team column (pages/requests.tsx TeamBoard): the whole row opens it (its button, stretched over the
 * row), its title, its status, and its next step ("—" when none is recorded, G3). The agent's mark sits above the
 * stretched button, so its tooltip stays reachable without a control inside a control: a row is two Tab stops, the mark
 * (G10: a tooltip trigger is a Tab stop) and the row. 44px tall on touch through the Button's own rule (plan rule 6). A
 * row whose record just changed shows the still "just updated" mark (ListStatus says why it does not glow).
 *
 * Two layouts of the same parts, in the order they are seen (and read, and reached by Tab):
 * - one line: the mark, then the title cut to one line beside the status, the next step under them;
 * - `titleOnItsOwnLine` (Team columns): the whole title on a line of its own as wide as the row,
 *   wrapping, as HEAD's Team and By agent cards showed it (rule 2); under it the status, then the next step beside it
 *   or, when they do not fit side by side, under it; then the mark (with the tool's name in Team). Nothing shares the
 *   title's line, so a narrow column cannot squeeze it: in a 202px Team column at 768px the mark, the name and the
 *   status beside it left the title 0px and stacked the status letter by letter (measured on the owner's data and in
 *   sample mode, 2026-11-17).
 */
export function RequestRow({ request, onOpen, showAgentName = false, titleOnItsOwnLine = false }: {
  request: Request; onOpen: (request: Request) => void
  /**
   * The tool's name printed beside the agent's mark (Team columns: HEAD's Team cards printed it, rule 2). A name past
   * the mark's room ends in an ellipsis with the whole identity in the mark's tooltip, as everywhere AgentIcon prints it.
   */
  showAgentName?: boolean
  /** The whole title on a line of its own, wrapping (Team columns); left out, one line. */
  titleOnItsOwnLine?: boolean
}) {
  const { t } = useI18n()
  const fresh = useFreshlyUpdated(request.id)
  const title = requestTitle(request, t)
  const titleTone = !request.title && 'text-muted-foreground'
  const rowClassName = cn('relative min-w-0 rounded-lg px-2.5 py-2 hover:bg-surface', titleOnItsOwnLine ? 'space-y-1.5' : 'space-y-1', fresh && 'just-updated-mark')
  const freshWords = fresh && <span className="sr-only">{t('Just updated')}</span>
  if (titleOnItsOwnLine) {
    return (
      <div data-request-row={request.state} data-just-updated={fresh || undefined} className={rowClassName}>
        {/* Borderless, so the title is exactly as wide as the row's content (the bare button keeps a 1px clear edge). */}
        <Button variant="bare" data-row-target="" data-request-opener={request.id} onClick={() => onOpen(request)} className={cn('flex w-full flex-col items-stretch gap-1.5 border-0 text-sm', ROW_TARGET_CLASS_NAME)}>
          <span data-row-title="" className={cn('font-medium wrap-break-word', titleTone)}>{title}</span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <ListStatus request={request} />
            {/* The step whole, wrapping as the title does (HEAD's By agent cards showed it whole; rule 2). */}
            <NextMove next={request.next} whenMissing="dash" layout="lines" className="basis-full" />
          </span>
          {freshWords}
        </Button>
        <span className="relative z-[1] flex w-fit max-w-full"><AgentIcon agentId={request.agentId} showName={showAgentName} /></span>
      </div>
    )
  }
  return (
    <div data-request-row={request.state} data-just-updated={fresh || undefined} className={rowClassName}>
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="relative z-[1]"><AgentIcon agentId={request.agentId} showName={showAgentName} /></span>
        <Button variant="bare" data-row-target="" data-request-opener={request.id} onClick={() => onOpen(request)} className={cn('min-w-0 flex-1 flex-col items-stretch gap-1 text-sm', ROW_TARGET_CLASS_NAME)}>
          <span className="flex min-w-0 items-center gap-2">
            <span data-row-title="" className={cn('min-w-0 flex-1 truncate font-medium', titleTone)}>{title}</span>
            <ListStatus request={request} />
          </span>
          <NextMove next={request.next} whenMissing="dash" layout="line" />
          {freshWords}
        </Button>
      </div>
    </div>
  )
}

/**
 * What a request row says under its name: the focus area it sits in (Requests, Home), or when it started (a focus
 * area's page, whose rows all sit in that area; Codex's `.rowmeta`). The one list: each row words it from a Record.
 */
export type RowUnder = 'area' | 'started'

/**
 * One request on Requests (Codex's `.listrow`): its plain name (requestTitle: a request still being named says so,
 * never its prompt), under it its focus area ("Not sorted yet" until a review places it) or, on an area's page, when it
 * started in the reader's clock (`under`), its state's mark and word at the right, then the arrow. The whole row is a
 * link to the request (`?request=`: a new tab, a copied link), and a plain press opens it over the page. At least 64px
 * tall, so every row is a whole touch target on a phone. No timer, no progress and no agent: By agent names the agent
 * once, over its rows. `showState={false}` where the list's heading already names every row's state (the home page's
 * "Also working").
 */
export function RequestListRow({ request, href, onOpen, showState = true, under = 'area' }: { request: Request; href: string; onOpen: (request: Request) => void; showState?: boolean; under?: RowUnder }) {
  const { t } = useI18n()
  const { focusAreas } = useWorkModel()
  const named = hasOwnTitle(request)
  const underWords: Record<RowUnder, () => string> = {
    area: () => focusAreaPlaceWords(request.focusAreaId, focusAreas, t),
    // From its instant in the reader's clock, else its recorded words said in the reader's words (an older model's), as
    // the request page says a start (live/to-work-model.ts recordedStart); none recorded says so.
    started: () => { const words = recordedStart(request.startedAt); return words || request.startedAtIso ? recordedTimeWords(request.startedAtIso, words ?? '') : t('Start not recorded') },
  }
  return (
    // R16.5: under its name, the area it sits in, Other, or "Not sorted yet" until a refresh places it (under="area").
    <Req ids={['R2.1', 'R2.6', 'R16.5']}>
      <a href={href} data-request-opener={request.id} data-requests-row={request.state} onClick={placeLinkPress(() => onOpen(request))}
        className="flex min-h-16 w-full items-center gap-3 rounded-sm px-1 py-4 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 md:gap-4">
        <span className="min-w-0 flex-1">
          <span data-row-title="" className={cn('block text-row-title [overflow-wrap:anywhere]', !named && 'text-muted-foreground')}>{requestTitle(request, t)}</span>
          <span data-row-under={under} className="mt-1 block text-sm text-muted-foreground">{underWords[under]()}</span>
        </span>
        {showState && <StateWords state={request.state} />}
        <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
      </a>
    </Req>
  )
}

/**
 * Things as rows under one hairline each, 50 at a time (live/card-groups.ts LINE_ROWS_PER_PAGE); "Show 50 more" puts
 * focus on the first row it added (lib/paged-rows.ts). Requests' rows, By agent's groups and a focus area's lists.
 */
export function PagedList<Item>({ items, keyOf, renderItem }: { items: Item[]; keyOf: (item: Item) => string; renderItem: (item: Item) => ReactNode }) {
  const paged = usePagedRows(items.length, true)
  return (
    <div className="space-y-2">
      <ul id={paged.listId} className="divide-y divide-border border-t border-border">
        {items.slice(0, paged.shown).map((item) => <li key={keyOf(item)} data-list-row="">{renderItem(item)}</li>)}
      </ul>
      {paged.left > 0 && <div className="border-t border-border pt-2"><ShowMoreRows left={paged.left} onShowMore={paged.showMore} /></div>}
    </div>
  )
}
