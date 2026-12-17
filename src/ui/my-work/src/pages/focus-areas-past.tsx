// Past focus, Focus areas' third tab (design pass Phase 7; Codex D12, Claude D17): what the owner asked for, month by
// month, as each owner-goals run saved it, one row a month with its headline ask and its prompt count; opening a month
// shows its asks and the owner's quotes. A month closing archives its asks; it doesn't mean they were done. The areas
// marked done follow the months, or one line when there are none, and the build story is one link away.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarDaysIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, HistoryIcon, RefreshCwIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import type { Translate } from '@/components/bits'
import { ErrorDetails } from '@/components/error-details'
import { Quotes } from '@/components/focus-header'
import { QuietLink, SortSelect } from '@/components/page-controls'
import { clockDay } from '@/lib/display-time'
import { interpolate, t, useI18n } from '@/lib/i18n'
import { placeLinkPress, useFocusHref, usePageHref } from '@/lib/place-link'
import { READING_MEASURE } from '@/lib/reading-measure'
import { cn } from '@/lib/utils'
import { timesLabel } from '@/lib/words'
import { Req } from '@/spec/req'
import type { CurrentPeriod, FocusArea, PastPeriod } from '@/data'
import { keptFocusAreas } from '@/live/focus-overview'
import { ASKS_SHOWN_FIRST, doneAreasInOrder, MONTH_ORDERS, monthsInOrder, type MonthOrder } from '@/live/past-focus'
import { resolveFocusAreaId } from '@/live/to-focus-model'
import { useStore, useWorkModel } from '@/store'

/** Each order of the month list, in words. */
const MONTH_ORDER_WORDS: Record<MonthOrder, (t: Translate) => string> = {
  newest: (t) => t('Newest first'),
  busiest: (t) => t('Busiest first'),
}

/** A row of the month list or of the done areas (Codex's `.listrow`): its mark, its title over its quiet line, then what sits at its end. */
const ROW_CLASS_NAME = 'flex w-full items-center gap-2 rounded-sm border-x-0 border-t-0 border-b border-input px-0.5 py-3.25 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 md:gap-4 md:px-1 md:py-4.25'

/** The parts of a row: its mark (Codex's `.sketch-icon`), its title and quiet line, and its end. */
function RowParts({ mark, markClassName, title, meta, end }: { mark: ReactNode; markClassName?: string; title: string; meta: ReactNode; end: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className={cn('grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4.5', markClassName)}>{mark}</span>
      <span className="min-w-0 flex-1">
        <span data-slot="row-title" className="block text-row-title">{title}</span>
        <span className="mt-1 block text-caption text-muted-foreground md:text-sm">{meta}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1 text-caption whitespace-nowrap text-muted-foreground tabular md:gap-2 md:text-sm">{end}</span>
    </>
  )
}

/** A month's prompt count, in the reader's figures. */
function PromptCount({ count }: { count: number }) {
  const { locale } = useI18n()
  return <span data-slot="month-prompt-count">{interpolate(t(count === 1 ? '{count} prompt' : '{count} prompts'), { count: count.toLocaleString(locale) })}</span>
}

/**
 * The current run (Codex: the first row, its mark green): its window, "Current period" and the first area in the
 * owner's order today, and its prompts. It is still open, so it opens Current, the areas it is about.
 */
function CurrentMonthRow({ period, topArea }: { period: CurrentPeriod; topArea: FocusArea | null }) {
  const href = usePageHref('focus')
  return (
    <a href={href} data-slot="month-row" data-current-month="" onClick={placeLinkPress(() => useStore.getState().goToPage('focus'))} className={ROW_CLASS_NAME}>
      <RowParts mark={<CalendarDaysIcon />} markClassName="bg-place-active text-place-active-foreground" title={period.label}
        meta={topArea ? <>{t('Current period')}<span aria-hidden="true" className="px-1.5">·</span>{topArea.name}</> : t('Current period')}
        end={<><PromptCount count={period.promptCount} /><ChevronRightIcon aria-hidden="true" className="size-4.5" /></>} />
    </a>
  )
}

/** One ask of a month: its rank, title, area chip and how often it was asked; its quote opens from the row (M3). */
function AskRow({ entry, rank }: { entry: PastPeriod['areas'][number]; rank: number }) {
  const times = entry.timesAsked === 1 ? t(timesLabel(1)) : interpolate(t('asked {times}×'), { times: entry.timesAsked })
  const row = (
    <>
      <span className="mono-number w-5 shrink-0 text-xs text-muted-foreground">{rank}</span>
      <span className="min-w-0 flex-1 basis-48 text-sm">{entry.title}</span>
      <Badge variant="outline" className="font-normal">{entry.label}</Badge>
      <span className="mono-number shrink-0 text-xs text-muted-foreground">{times}</span>
    </>
  )
  if (!entry.quote) return <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2">{row}</li>
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="bare" className="group/ask flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-1 py-2 hover-enabled:bg-surface">
            {row}
            <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]/ask:rotate-180" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pb-2 pl-8"><Quotes quotes={[entry.quote]} /></CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/**
 * One saved month (Codex's month row): closed, its window, its headline ask and its prompts; opened, under the row, its
 * counts, a three-line summary with "Read all" (32em: a real summary measured 77 characters a line at 34em, so 32em
 * keeps it under 75), then the first asks as rows with their area chip and "Show all N". The summary is the
 * owner-goals run's own words, shown as written.
 */
function PastMonthRow({ period }: { period: PastPeriod }) {
  const { locale } = useI18n()
  const [open, setOpen] = useState(false)
  const [readAll, setReadAll] = useState(false)
  const [allAsks, setAllAsks] = useState(false)
  const [summaryClipped, setSummaryClipped] = useState(false)
  const summaryRef = useRef<HTMLParagraphElement>(null)
  const [top] = period.areas
  // "Read all" only when three lines do not hold the whole summary.
  useLayoutEffect(() => {
    const summary = summaryRef.current
    if (open && summary && !readAll) setSummaryClipped(summary.scrollHeight > summary.clientHeight + 1)
  }, [open, readAll, period.headline])
  const shownAsks = allAsks ? period.areas : period.areas.slice(0, ASKS_SHOWN_FIRST)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button variant="bare" data-slot="month-row" className={cn('group/month', ROW_CLASS_NAME)}>
          <RowParts mark={<CalendarDaysIcon />} title={period.label} meta={<span data-slot="month-top-ask">{top?.title ?? t('No asks saved this month')}</span>}
            end={<><PromptCount count={period.promptCount} /><ChevronRightIcon aria-hidden="true" className="size-4.5 motion-safe:transition-transform group-data-[state=open]/month:rotate-90" /></>} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 border-b border-input pt-3 pb-4 md:pl-14">
        <p className="text-xs text-muted-foreground tabular">{interpolate(t('Archived · {count} prompts · {areas}'), { count: period.promptCount.toLocaleString(locale), areas: interpolate(t(period.areas.length === 1 ? '{count} area' : '{count} areas'), { count: period.areas.length }) })}</p>
        {period.headline && (
          <div className="space-y-1">
            <p className="section-label">{t('The month in short')}</p>
            <p ref={summaryRef} className={cn(READING_MEASURE, 'text-sm text-foreground/85', !readAll && 'line-clamp-3')}>{period.headline}</p>
            {(summaryClipped || readAll) && (
              <Button variant="link" size="xs" className="h-auto px-0" aria-expanded={readAll} onClick={() => setReadAll((all) => !all)}>{readAll ? t('Show less') : t('Read all')}</Button>
            )}
          </div>
        )}
        {period.areas.length > 0 && (
          <div className="space-y-1">
            <p className="section-label">{t('What you asked for most')}</p>
            <ol className="divide-y border-y">{shownAsks.map((entry, index) => <AskRow key={entry.title} entry={entry} rank={index + 1} />)}</ol>
            {period.areas.length > ASKS_SHOWN_FIRST && (
              <Button variant="link" size="xs" className="h-auto px-0" aria-expanded={allAsks} onClick={() => setAllAsks((all) => !all)}>
                {allAsks ? t('Show fewer') : interpolate(t('Show all {count}'), { count: period.areas.length })}
              </Button>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('No request reviews cover this month, so it shows what you asked for, not what moved.')}</p>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Monthly history (Codex's `past-focus`): its heading with the order (newest first, or busiest first), then one row per
 * month, the current run first when newest first. Only the months saved show: a past month is written by an owner-goals
 * run, never made here. Each month keeps its own open, "Read all" and "Show all" state when the order changes (quality
 * M3): keyed by id. The order is in the address (store/slices/view-slice.ts), so Back brings it again.
 */
function MonthlyHistory({ currentPeriod, pastPeriods, topArea }: { currentPeriod: CurrentPeriod; pastPeriods: PastPeriod[]; topArea: FocusArea | null }) {
  const order: MonthOrder = useStore((state) => state.view.monthsOrder) ?? 'newest'
  const months = monthsInOrder<{ id: string; promptCount: number; row: ReactNode }>(
    { id: 'current-month', promptCount: currentPeriod.promptCount, row: <CurrentMonthRow period={currentPeriod} topArea={topArea} /> },
    pastPeriods.map((period) => ({ id: period.id, promptCount: period.promptCount, row: <PastMonthRow period={period} /> })),
    order,
  )
  return (
    <section aria-labelledby="monthly-history-heading" className="space-y-3 md:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="monthly-history-heading" className="text-section-title-phone md:text-section-title">{t('Monthly history')}</h2>
        <SortSelect label={t('Order of the months')} value={order} choices={MONTH_ORDERS} wordsOf={(choice) => MONTH_ORDER_WORDS[choice](t)} onChange={(next) => useStore.getState().setMonthsOrder(next)} />
      </div>
      <ul className="border-t border-border">{months.map((month) => <li key={month.id}>{month.row}</li>)}</ul>
    </section>
  )
}

/**
 * One area marked done (Codex: completed areas with their date): its name, the day it was marked done when the worker
 * sends it (the row that marked it done: a later rename or goal edit does not move it, my-focus.mjs), through the shared
 * formatter, and how many of its requests shipped. It opens its page, with its requests.
 */
function DoneAreaRow({ area, shipped }: { area: FocusArea; shipped: number }) {
  const { locale } = useI18n()
  const href = useFocusHref(area.id)
  // "Oct 30", with the year when it is not this year's, and the full stamp for screen readers (no tooltip inside a link).
  const day = area.doneAt ? clockDay(area.doneAt) : null
  return (
    <a href={href} data-slot="done-area-card" onClick={placeLinkPress(() => useStore.getState().goToFocus(area.id))} className={ROW_CLASS_NAME}>
      <RowParts mark={<CheckIcon />} markClassName="bg-shipped text-shipped-foreground" title={area.name}
        meta={<>
          {t('Done')}
          {day && <><span aria-hidden="true" className="px-1.5">·</span><time dateTime={area.doneAt ?? undefined} className="mono-number"><span aria-hidden="true">{day.short}</span><span className="sr-only">{day.full}</span></time></>}
          <span aria-hidden="true" className="px-1.5">·</span>{interpolate(t('{count} shipped'), { count: shipped.toLocaleString(locale) })}
        </>}
        end={<ChevronRightIcon aria-hidden="true" className="size-4.5" />} />
    </a>
  )
}

/**
 * The areas marked done, after the months (Codex D12, Claude D17), the most recently done first; with none, one line
 * says how to mark an area done, not a box at the top.
 */
function DoneAreas() {
  const { locale } = useI18n()
  const { focusAreas, requests } = useWorkModel()
  const done = doneAreasInOrder(focusAreas)
  const shippedIn = (id: string) => requests.filter((request) => request.state === 'shipped' && resolveFocusAreaId(request.focusAreaId, focusAreas) === id).length
  if (done.length === 0) return <p data-slot="no-done-areas" className="text-sm text-muted-foreground">{t('No area is marked done yet. When an area is finished, mark it done from the “…” menu on its page, and it shows here.')}</p>
  return (
    <section aria-labelledby="done-areas-heading" className="space-y-3 md:space-y-4">
      <h2 id="done-areas-heading" className="flex items-baseline gap-2 text-section-title-phone md:text-section-title">{t('Done areas')}<span className="mono-number text-sm font-normal text-muted-foreground">{done.length.toLocaleString(locale)}</span></h2>
      <ul className="border-t border-border">{done.map((area) => <li key={area.id}><DoneAreaRow area={area} shipped={shippedIn(area.id)} /></li>)}</ul>
    </section>
  )
}

/**
 * The months could not be read (G17): plain words, the raw cause under Details, and Try again, which reads them again
 * only when pressed (no automatic retry).
 */
function MonthsReadFailure({ cause }: { cause: string }) {
  const [reading, setReading] = useState(false)
  const readAgain = () => { setReading(true); void useStore.getState().retryWorkRead().finally(() => setReading(false)) }
  return (
    <div data-slot="months-read-failed" className="flex w-full max-w-md flex-col items-center gap-3">
      <Button variant="outline" busy={reading} busyLabel={t('Reading…')} onClick={readAgain}><RefreshCwIcon />{t('Try again')}</Button>
      <div className="w-full text-left"><ErrorDetails cause={cause} /></div>
    </div>
  )
}

/** The tab: the months (or why there are none), the areas marked done, then the way to the build story. */
export function PastFocusTab() {
  useI18n()
  const { currentPeriod, pastPeriods, goalsReadError, focusAreas, buildStory } = useWorkModel()
  const storyHref = usePageHref('build-story')
  // The current run names the first kept area today, not a saved month's top area.
  const topArea = keptFocusAreas(focusAreas)[0] ?? null
  return (
    <Req ids={['R16.7', 'R12.1']}>
      <div className="space-y-8 md:space-y-10">
        {currentPeriod ? <MonthlyHistory currentPeriod={currentPeriod} pastPeriods={pastPeriods} topArea={topArea} /> : (
          <Empty className="border bg-card/60">
            <EmptyHeader>
              <EmptyTitle>{goalsReadError ? t("Can’t read your past months right now") : t("Nothing here yet")}</EmptyTitle>
              <EmptyDescription>
                {goalsReadError ? t('claude-mem could not read your saved months. It rewrites them on its next automatic refresh.') : t("claude-mem reads your recent prompts and fills this in automatically.")}
              </EmptyDescription>
            </EmptyHeader>
            {goalsReadError && <EmptyContent><MonthsReadFailure cause={goalsReadError} /></EmptyContent>}
          </Empty>
        )}
        <DoneAreas />
        {buildStory && (
          <nav aria-label={t('More of your work')} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-1.75">
            <QuietLink href={storyHref} onPress={() => useStore.getState().goToPage('build-story')}><HistoryIcon aria-hidden="true" />{t('Build story')}</QuietLink>
          </nav>
        )}
      </div>
    </Req>
  )
}
