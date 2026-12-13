import { displayTime } from '@/lib/display-time'
// A focus area page's parts (pages/focus-area.tsx; design pass Phase 8, Codex D04 and D05, Claude D07 to D10): the
// breadcrumb from Focus areas, the asks nobody has started ("Not started", each with the day asked and Copy prompt), and
// the page's foot: "About this area" (why it is here, how often and when it was asked, what shipped, what belongs in
// it, sharing) and "Area options" (Rename, Edit goal, Move up and down, Merge into, Share, Mark done or Back in focus).
// Quotes, the owner's words with their times, are shared with Past focus and Suggested.
import { useId, useState, type ReactNode } from 'react'
import { AlignLeftIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, CircleHelpIcon, CopyIcon, Link2Icon, MergeIcon, MoreHorizontalIcon, PencilIcon } from 'lucide-react'
import { interpolate, useI18n } from '@/lib/i18n'
import { InlineCitationQuote } from '@/components/ai-elements/inline-citation'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { usePagedRows } from '@/lib/paged-rows'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import { quoteTimeKey, type FocusArea, type FocusAsk, type Quote } from '@/data'
import { useStore, useWorkModel } from '@/store'
import { placeLinkPress, useFocusHref, usePageHref } from '@/lib/place-link'
import { myWorkPlace } from '../../../app-places'
import { formatPromptDay, formatPromptTime } from '@/lib/prompt-time'
import { AreaEditDialog, type AreaEdit, type FocusChanges } from './focus-changes'
import { describeFocusChange } from './focus-change-message'
import { ShareFocusDialog, SharingFold } from './share-focus'
import { FailureDetails } from './bits'
import { PANEL_SURFACE_CLASS_NAME } from './panel'
import { SaveButton } from './save-button'
import { ShowMoreRows } from './request-rows'
import { canShareArea } from '@/live/to-shared-focus'
import { askWords } from '@/live/area-page'

/**
 * Where a sub focus page is (Codex's `.crumbs`, built on the shared Breadcrumb; Claude D08's three levels): Focus areas,
 * named as the bar names it (src/ui/app-places.ts), then the area, each a real link one press back (it opens in a new
 * tab too); the page's own title is the third level. An area's own page has the one-step crumb (components/page-crumb.tsx).
 */
export function FocusBreadcrumb({ area }: { area: { id: string; name: string } }) {
  const { t } = useI18n()
  const href = usePageHref('focus')
  const areaHref = useFocusHref(area.id)
  return (
    <Breadcrumb data-focus-crumb="">
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink href={href} onClick={placeLinkPress(() => useStore.getState().goToPage('focus'))}>{t(myWorkPlace('focus').label)}</BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem>
          <BreadcrumbLink href={areaHref} onClick={placeLinkPress(() => useStore.getState().goToFocus(area.id))}>{area.name}</BreadcrumbLink>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}

/**
 * The owner's words, each with the minute they typed it (c-focus-header-quotes M2): the quote, then its time in one
 * right-hand column, monospace, on the 12-hour clock (they were 24-hour, in the body face, at uneven places); on a phone
 * the time sits under its quote. Past focus, Suggested and an area's "About this area" show quotes the same way.
 */
export function Quotes({ quotes }: { quotes: Quote[] }) {
  return (
    <Req ids={['R16.2', 'R5.11']}>
      <ul data-slot="quotes" className="space-y-2">
        {quotes.map((quote) => (
          <li key={quoteTimeKey(quote) + quote.quote} className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline">
            <InlineCitationQuote className="border-border text-foreground/80 not-italic">“{quote.quote}”</InlineCitationQuote>
            <time data-slot="quote-time" className="pl-3 text-xs whitespace-nowrap text-muted-foreground mono-number sm:pl-0 sm:text-right">{displayTime(formatPromptTime(quote.at))}</time>
          </li>
        ))}
      </ul>
    </Req>
  )
}

/**
 * The area router's evidence as separate lines (c-focus-header F9): a list of quoted prompts ("'a'; 'b'; 'c'", up to
 * 300 characters on one line) splits at its semicolons, one prompt a line; any other sentence stays whole.
 */
function evidenceLines(evidence: string): string[] {
  const parts = evidence.split(/;\s+/).map((part) => part.trim())
  const quoted = (part: string) => /^['"‘“].*['"’”][.!?]?$/.test(part)
  return parts.length > 1 && parts.every(quoted) ? parts : [evidence.trim()]
}

/**
 * One ask nobody has started (Codex D05, `focus-releases`' "Not started"): its words as a heading, the day it was last
 * asked (and how often, when more than once) and that no request covers it yet, then "Copy prompt", which copies the
 * owner's own words (the ask's newest quote, else its title; live/area-page.ts askWords) to paste into an agent:
 * nothing on this page can start a request. A refused copy says so, with the browser's reason under Details.
 */
function NotStartedAsk({ ask }: { ask: FocusAsk }) {
  const { t } = useI18n()
  const titleId = useId()
  const [copyRefused, setCopyRefused] = useState<string | null>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(askWords(ask))
      setCopyRefused(null)
      return true
    } catch (error) {
      // The browser refused the clipboard (no permission, or an insecure page): the line says what to do instead.
      setCopyRefused(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  const asked = ask.latestAt ? interpolate(t('Asked {date}'), { date: displayTime(formatPromptDay(ask.latestAt)) }) : null
  return (
    <li data-list-row="" data-not-started-ask={ask.id} className="py-3.5 first:pt-0 last:pb-0 md:py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h3 id={titleId} className="text-row-title [overflow-wrap:anywhere] md:text-index-title">{ask.title}</h3>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            {asked && <><span className="tabular">{asked}</span><span aria-hidden="true">·</span></>}
            {ask.timesAsked > 1 && <><span className="tabular">{interpolate(t('asked {times}×'), { times: ask.timesAsked })}</span><span aria-hidden="true">·</span></>}
            <span>{t('No request covers it yet')}</span>
          </p>
        </div>
        <SaveButton className={cn(buttonVariants({ variant: 'link', size: 'sm' }), 'shrink-0 px-1')} icon={<CopyIcon />} aria-describedby={titleId}
          // The row's line under it says a refused copy, as an alert, so the button says nothing then: heard once (V6).
          savingLabel={t('Copying…')} savedLabel={t('Copied')} notSavedLabel={null} onClick={copy}>{t('Copy prompt')}</SaveButton>
      </div>
      {copyRefused !== null && (
        <div className="pt-1 text-xs text-muted-foreground">
          <p role="alert">{t('Could not copy. Select the ask to copy it.')}</p>
          <FailureDetails cause={copyRefused} />
        </div>
      )}
    </li>
  )
}

/**
 * The asks owner-goals found that no request covers (Codex D05): their own section under the cards or the list, its
 * heading "Not started", then one panel with a row each. Every ask shows; a list past one page draws 50 rows at a time
 * (G4) with "Show 50 more · N left".
 */
export function NotStartedAsks({ asks }: { asks: FocusAsk[] }) {
  const { t } = useI18n()
  const headingId = useId()
  const paged = usePagedRows(asks.length, true)
  if (asks.length === 0) return null
  return (
    <Req ids={['R16.2', 'R6.3', 'R12.2']}>
      <section aria-labelledby={headingId} data-not-started-asks="" className="space-y-3 md:space-y-3.75">
        <h2 id={headingId} className="text-section-title-phone md:text-section-title">{t('Not started')}</h2>
        <div className={cn(PANEL_SURFACE_CLASS_NAME, 'px-4.5 py-4.5 md:px-8 md:py-6.5')}>
          <ul id={paged.listId} className="divide-y divide-border">
            {asks.slice(0, paged.shown).map((ask) => <NotStartedAsk key={ask.id} ask={ask} />)}
          </ul>
          <ShowMoreRows left={paged.left} onShowMore={paged.showMore} />
        </div>
      </section>
    </Req>
  )
}

/** A quiet link on the page's foot (Codex's `.textbtn`), as a button that opens something in place. Its other props pass on. */
const FOOT_BUTTON_CLASS_NAME = 'h-auto gap-1.5 px-1 text-sm md:not-pointer-coarse:min-h-9'

/**
 * Rename, Edit goal, Move up / down (the owner's saved order), Merge into…, Share…, then Mark done on its own, last
 * (c-focus-header-area-menu): rows under small labels, Move up and Move down saying where the area sits in the saved
 * order ("2 of 23"), Rename and Edit goal with their own marks, and Mark done with a line saying where the area goes
 * and, where the change bar can undo it (the Undo the bar offers, focus-change-message.ts), that it can be undone right
 * after. Done, Move up and Move down save at once; the change bar above the page then shows the change with its Undo.
 * Opened from "Area options" on the page's foot (Codex D04).
 */
function AreaMenu({ area, changes, onEdit, onShare }: { area: FocusArea; changes: FocusChanges; onEdit: (edit: AreaEdit) => void; onShare: () => void }) {
  const { t } = useI18n()
  const { focusAreas, requests } = useWorkModel()
  // The owner's order covers kept areas only (the worker refuses anything else), all of them at once, as Focus areas lists them.
  const order = focusAreas.filter((entry) => entry.status === 'kept' && !entry.mergedInto).map((entry) => entry.id)
  const at = order.indexOf(area.id)
  const swap = (other: number) => { const next = [...order]; [next[at], next[other]] = [next[other], next[at]]; changes.apply({ action: 'reorder', focusAreaIds: next }) }
  const position = at >= 0 ? <span className="mono-number">{interpolate(t('{position} of {count}'), { position: at + 1, count: order.length })}</span> : null
  // The change bar's Undo for Mark done, worked out the way the bar works it out: only then does the line promise it.
  const undoable = area.status !== 'done' && describeFocusChange({ action: 'done', focusAreaId: area.id }, focusAreas, requests).undo !== null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="link" size="sm" data-area-options="" className={FOOT_BUTTON_CLASS_NAME} aria-disabled={changes.saving || undefined}>
          <MoreHorizontalIcon aria-hidden="true" />{t('Area options')}
        </Button>
      </DropdownMenuTrigger>
      {/* 44px rows on every pointer (page-03's area decision), the size the menu primitive offers for it. */}
      <DropdownMenuContent align="start" rowSize="lg" className="min-w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('Name and goal')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onEdit({ kind: 'rename', area })}><PencilIcon />{t('Rename')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onEdit({ kind: 'edit-goal', area })}><AlignLeftIcon />{t('Edit goal')}</DropdownMenuItem>
        </DropdownMenuGroup>
        {at >= 0 && <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('Order')}</DropdownMenuLabel>
            <DropdownMenuItem disabled={at === 0} hint={position} onSelect={() => swap(at - 1)}><ArrowUpIcon />{t('Move up')}</DropdownMenuItem>
            <DropdownMenuItem disabled={at === order.length - 1} hint={position} onSelect={() => swap(at + 1)}><ArrowDownIcon />{t('Move down')}</DropdownMenuItem>
          </DropdownMenuGroup>
        </>}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('Organise')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onEdit({ kind: 'merge', area })}><MergeIcon />{t('Merge into…')}</DropdownMenuItem>
          {canShareArea(area) && <DropdownMenuItem onSelect={onShare}><Link2Icon />{t('Share…')}</DropdownMenuItem>}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('Finish')}</DropdownMenuLabel>
          {area.status === 'done'
            ? <DropdownMenuItem onSelect={() => changes.apply({ action: 'keep', focusAreaId: area.id })}><CheckIcon />{t('Back in focus')}</DropdownMenuItem>
            : (
              <DropdownMenuItem data-mark-done="" className="items-start" onSelect={() => changes.apply({ action: 'done', focusAreaId: area.id })}>
                <CheckIcon className="mt-0.5" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span>{t('Mark done')}</span>
                  <span className="text-xs text-muted-foreground">{undoable ? t('Moves it to Past focus. You can undo this right after.') : t('Moves it to Past focus.')}</span>
                </span>
              </DropdownMenuItem>
            )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One part of "About this area": a small heading and what it holds. */
function AboutPart({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">{heading}</h3>
      {children}
    </div>
  )
}

/**
 * "About this area" opened (Codex's `about-viewer`): why the area is here (the owner's words with their times, or for an
 * area with none the router's evidence, a line each), what belongs in it as the router recorded it, how often and when
 * it was asked and how many of its open requests shipped, and its sharing. Each part shows only when it is recorded.
 */
function AboutArea({ area, shipped, onOpenSharing }: { area: FocusArea; shipped: number; onOpenSharing: () => void }) {
  const { t } = useI18n()
  const lines = area.quotes.length === 0 && area.evidence ? evidenceLines(area.evidence) : []
  const asked = area.timesAsked !== null && area.latestAt
    ? interpolate(t('{times}, last {date}'), { times: area.timesAsked === 1 ? t('asked once') : interpolate(t('asked {times}×'), { times: area.timesAsked }), date: displayTime(formatPromptDay(area.latestAt)) })
    : null
  return (
    <Req ids={['R16.2']}>
      <div data-about-area="" className={cn(PANEL_SURFACE_CLASS_NAME, 'space-y-5 px-4.5 py-4.5 md:px-7 md:py-6')}>
        {(area.quotes.length > 0 || lines.length > 0) && (
          <AboutPart heading={t('Why it’s here')}>
            {area.quotes.length > 0 ? <>
              <Quotes quotes={area.quotes} />
              <p className="text-xs text-muted-foreground">{t('Your own words, from the prompts you typed.')}</p>
            </> : (
              <ul data-slot="evidence-lines" className="space-y-1.5 text-sm text-foreground/80">
                {lines.map((line, index) => <li key={index} className="border-l-2 border-border pl-3 [overflow-wrap:anywhere]">{line}</li>)}
              </ul>
            )}
          </AboutPart>
        )}
        {area.about && <AboutPart heading={t('What belongs here')}><p className="max-w-lead-text text-sm text-foreground/80">{area.about}</p></AboutPart>}
        <p data-about-facts="" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground tabular">
          {asked && <span>{asked}</span>}
          <span>{interpolate(t('{count} shipped'), { count: shipped })}</span>
        </p>
        {canShareArea(area) && <SharingFold focusAreaId={area.id} onOpenSharing={onOpenSharing} />}
      </div>
    </Req>
  )
}

/**
 * The page's foot (Codex's `.quietlinks`): "About this area", which opens what the area's header used to hold in place
 * under it, and "Area options", the area's menu. The dialogs they open (Rename, Edit goal, Merge, Share) live here.
 * `about={false}`: an area with no requests shows its options only (Codex's `focus-empty`).
 */
export function AreaFoot({ area, shipped, changes, about = true }: { area: FocusArea; shipped: number; changes: FocusChanges; about?: boolean }) {
  const { t } = useI18n()
  const [edit, setEdit] = useState<AreaEdit | null>(null)
  const [sharing, setSharing] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const aboutId = useId()
  return (
    <Req ids={['R16.2', 'R12.3']}>
      <Collapsible open={aboutOpen} onOpenChange={setAboutOpen} className="space-y-3">
        <nav aria-label={t('About and options')} data-area-foot="" className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-border pt-1.75">
          {about && (
            <CollapsibleTrigger asChild>
              <Button variant="link" size="sm" aria-controls={aboutId} data-about-trigger="" className={FOOT_BUTTON_CLASS_NAME}><CircleHelpIcon aria-hidden="true" />{t('About this area')}</Button>
            </CollapsibleTrigger>
          )}
          <AreaMenu area={area} changes={changes} onEdit={setEdit} onShare={() => setSharing(true)} />
        </nav>
        {about && <CollapsibleContent id={aboutId}><AboutArea area={area} shipped={shipped} onOpenSharing={() => setSharing(true)} /></CollapsibleContent>}
      </Collapsible>
      <AreaEditDialog edit={edit} changes={changes} onClose={() => setEdit(null)} />
      {canShareArea(area) && <ShareFocusDialog area={area} open={sharing} onOpenChange={setSharing} />}
    </Req>
  )
}
