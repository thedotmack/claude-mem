// Suggested, Focus areas' second tab (design pass Phase 7; Codex D11, Claude D06): one suggested area at a time, as the
// rule review does (My Rules): its name, the goal it proposes, what it covers, then the owner's own words, then Keep
// area and Dismiss, with Rename and Merge under More actions. A decision shrinks at once to its one-line result with
// Undo (through restore-suggestion) above the next suggestion, and every decision of the visit keeps its line, newest
// first (R16.4: a dismissed area shows nowhere else, so its line is the way back); a rename leaves it waiting and shows
// in the page's change bar, with Undo back to the old name. The other suggestions wait beside it, any of them one press
// from being the one shown. On phones the suggestion swipes like My Rules' rule: right keeps, left dismisses.
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRightIcon, CheckIcon, ChevronRightIcon, CircleCheckIcon, CircleXIcon, MergeIcon, PencilIcon, Undo2Icon, XIcon, type LucideIcon } from 'lucide-react'
import { Confirmation, ConfirmationAccepted, ConfirmationAction, ConfirmationActions, ConfirmationRejected, ConfirmationRequest, ConfirmationTitle } from '@/components/ai-elements/confirmation'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger } from '@/components/ui/collapsible'
import { AreaEditDialog, type AreaEdit, type FocusChanges } from '@/components/focus-changes'
import { Quotes } from '@/components/focus-header'
import { MoreQuotesFold } from '@/components/more-quotes'
import { DECISION_CARD_BODY, STICKY_ABOVE_BOTTOM_BAR, SwipeHint, SwipeToDecide } from '@/components/swipe-to-decide'
import { interpolate, t, useI18n } from '@/lib/i18n'
import { READING_MEASURE } from '@/lib/reading-measure'
import { useIsPhone } from '@/lib/swipe-to-decide'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import type { FocusArea } from '@/data'
import type { FocusOverviewRow } from '@/live/focus-overview'
import { suggestionEditDecision, type SuggestionDecision } from '@/live/to-focus-model'
import { useStore, useWorkModel } from '@/store'

type Decision = SuggestionDecision
/** A decided area's result line, in words (the merged one names where it went). */
const DECISION_WORDS: Record<Decision, string> = {
  kept: 'Kept. It’s in your focus areas now.',
  merged: 'Merged into {name}. Its requests show there now.',
  dismissed: 'Dismissed. It won’t be suggested again, and its requests are sorted again.',
}
/** A decided area's marks: an icon and an edge colour as well as words (c-ai-confirmation M1). */
const DECISION_MARK: Record<Decision, { icon: LucideIcon; iconClass: string; edge: string; kept: boolean }> = {
  kept: { icon: CircleCheckIcon, iconClass: 'text-shipped-foreground', edge: 'border-shipped-border', kept: true },
  merged: { icon: CircleCheckIcon, iconClass: 'text-shipped-foreground', edge: 'border-shipped-border', kept: true },
  dismissed: { icon: CircleXIcon, iconClass: 'text-muted-foreground', edge: 'border-control-edge', kept: false },
}
/** What a screen reader hears once a decision is saved: the change, as the page's change bar words it (focus-change-message.ts). */
const DECISION_HEARD: Record<Decision, (name: string, into: string) => string> = {
  kept: (name) => interpolate(t('Kept “{name}”'), { name }),
  merged: (name, into) => interpolate(t('Merged “{name}” into “{into}”'), { name, into }),
  dismissed: (name) => interpolate(t('Dismissed “{name}”'), { name }),
}
/** Why the system suggested an area, when it recorded no evidence of its own. */
const SOURCE_TEXT: Record<FocusArea['source'], string> = {
  'owner-goals': 'owner-goals found it in your prompts', clustering: 'several Other requests read as steps of it',
  promotion: 'one request held several separate asks', seed: 'it was set up from how your requests were sorted before', owner: 'you wrote it',
}

/** Where focus can land after a press: the element that has it draws the focus ring. */
const FOCUS_TARGET = 'rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * The suggestion shown (Codex's `.suggestion` panel, c-suggested-suggestion-card): its name as the card's heading with
 * where it sits among those waiting, the goal it proposes at a readable width, how many requests and unstarted asks it
 * holds and what it covers; below a rule, the owner's latest words (or why it was suggested, when none were recorded),
 * the rest of the quotes folded, then Keep area (the page's one solid button, G1), Dismiss, and More actions (Rename,
 * Merge), with one line saying what Keep and Dismiss do. On phones the buttons stick above the bottom bar inside the
 * part below the name and goal, so they never cover them. While a save is under way they wait, with a line saying for
 * what (G16).
 */
function SuggestionCard({ row, position, total, saving, onKeep, onDismiss, onEdit }: {
  row: FocusOverviewRow; position: number; total: number; saving: boolean
  onKeep: () => void; onDismiss: () => void; onEdit: (edit: AreaEdit) => void
}) {
  const { area, requests } = row
  const savingReasonId = useId()
  const [first, ...more] = area.quotes
  const waits = saving ? { 'aria-disabled': true, 'aria-describedby': savingReasonId } as const : {}
  const placed = requests.filter((request) => !request.closed).length
  return (
    <Req ids={['R16.4']}>
      <Confirmation id={`suggested-${area.id}`} data-slot="suggested-area-card" approval={{ id: area.id }} state="approval-requested"
        className="gap-0 border-border px-4.5 py-4.5 text-base shadow-panel md:px-7 md:py-6">
        <div className="flex items-baseline justify-between gap-4">
          <h2 tabIndex={-1} data-suggestion-focus="" className={cn('text-section-title-phone [overflow-wrap:anywhere] md:text-section-title', FOCUS_TARGET)}>{area.name}</h2>
          <span className="shrink-0 text-sm text-muted-foreground tabular">{interpolate(t('{position} of {total}'), { position, total })}</span>
        </div>
        {area.goal && <p data-slot="area-goal" className={cn(READING_MEASURE, 'mt-2 text-base text-muted-foreground md:text-lg')}>{area.goal}</p>}
        <p className="mt-2 text-sm text-muted-foreground tabular">
          {interpolate(t(placed === 1 ? '{count} request' : '{count} requests'), { count: placed })}
          {area.asks.length > 0 && <> · {interpolate(t(area.asks.length === 1 ? '{count} unstarted ask' : '{count} unstarted asks'), { count: area.asks.length })}</>}
        </p>
        {area.about && <p data-slot="area-about" className={cn(READING_MEASURE, 'mt-2 text-sm')}><span className="font-medium text-muted-foreground">{t('What it covers:')}</span> {area.about}</p>}
        <div aria-hidden="true" className="my-4 h-px bg-input md:my-5" />

        <div className={DECISION_CARD_BODY}>
          {first ? (
            <>
              <p className="text-sm font-medium text-muted-foreground">{t('Your latest words')}</p>
              <Quotes quotes={[first]} />
              {more.length > 0 && <MoreQuotesFold count={more.length}><Quotes quotes={more} /></MoreQuotesFold>}
            </>
          ) : (
            <p className={cn(READING_MEASURE, 'text-sm text-muted-foreground')}>{interpolate(t('Why it’s suggested: {reason}'), { reason: area.evidence ?? `${t(SOURCE_TEXT[area.source])}.` })}</p>
          )}

          <ConfirmationRequest>
            <Req ids={['R11.1']}>
              {/* Below the md width the buttons stay above the pinned bottom bar while the card is on screen (D9). */}
              <Collapsible className={cn('w-full space-y-2 pt-2', STICKY_ABOVE_BOTTOM_BAR)}>
                <ConfirmationActions className="w-full flex-wrap justify-start self-stretch">
                  <ConfirmationAction onClick={onKeep} {...waits}><CheckIcon />{t('Keep area')}</ConfirmationAction>
                  <ConfirmationAction variant="outline" onClick={onDismiss} {...waits}><XIcon />{t('Dismiss')}</ConfirmationAction>
                  <CollapsibleFoldTrigger className="w-auto">{t('More actions')}</CollapsibleFoldTrigger>
                </ConfirmationActions>
                <CollapsibleContent className="flex flex-wrap gap-2">
                  <ConfirmationAction variant="outline" onClick={() => onEdit({ kind: 'rename', area })} {...waits}><PencilIcon />{t('Rename')}</ConfirmationAction>
                  <ConfirmationAction variant="outline" onClick={() => onEdit({ kind: 'merge', area })} {...waits}><MergeIcon />{t('Merge')}</ConfirmationAction>
                </CollapsibleContent>
                {saving && <p id={savingReasonId} data-slot="decision-waits-for" className="text-xs text-muted-foreground">{t('Saving your last change. These buttons work again once it’s saved.')}</p>}
              </Collapsible>
            </Req>
            <p className="text-xs text-muted-foreground">{t('Keep adds it to your focus areas. Dismiss stops it being suggested. Both can be undone.')}</p>
          </ConfirmationRequest>
        </div>
      </Confirmation>
    </Req>
  )
}

/**
 * A decision of this visit, shrunk at once to its one-line result (c-aceternity-sparkles M1-M2, c-ai-confirmation M1): a
 * check or a cross and an edge colour as well as words, the whole name (never cut), then Show it and Undo as 44px
 * outlined buttons. No timer and no sparks. The newest takes focus when the last waiting suggestion is decided. The
 * name is a line of the result, not a heading: the result is no part of the page of its own.
 */
function DecidedArea({ area, decision, saving, onUndo, onShow }: { area: FocusArea; decision: Decision; saving: boolean; onUndo: () => void; onShow: () => void }) {
  const { focusAreas } = useWorkModel()
  const savingReasonId = useId()
  const { icon: Mark, iconClass, edge, kept } = DECISION_MARK[decision]
  const mergedInto = area.mergedInto ? focusAreas.find((entry) => entry.id === area.mergedInto)?.name : null
  return (
    <Req ids={['R16.4']}>
      <Confirmation id={`suggested-${area.id}`} data-slot="suggested-area-card" data-decision={decision} approval={{ id: area.id, approved: kept }} state="approval-responded"
        tabIndex={-1} data-suggestion-result=""
        className={cn('flex-row flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5', edge, FOCUS_TARGET, 'rounded-xl')}>
        <Mark aria-hidden="true" className={cn('size-5 shrink-0', iconClass)} />
        <div className="min-w-0 flex-1 basis-48">
          <p data-slot="decided-area-name" className="text-sm font-semibold [overflow-wrap:anywhere]">{area.name}</p>
          <ConfirmationAccepted>
            <ConfirmationTitle className="block text-xs text-shipped-foreground">{interpolate(t(DECISION_WORDS[decision]), { name: mergedInto ?? t('another area') })}</ConfirmationTitle>
          </ConfirmationAccepted>
          <ConfirmationRejected>
            <ConfirmationTitle className="block text-xs text-muted-foreground">{t(DECISION_WORDS[decision])}</ConfirmationTitle>
          </ConfirmationRejected>
        </div>
        <div className="flex gap-2">
          {kept && <Button variant="outline" onClick={onShow}><ArrowRightIcon />{t('Show it')}</Button>}
          <Button variant="outline" onClick={onUndo} aria-disabled={saving || undefined} aria-describedby={saving ? savingReasonId : undefined}><Undo2Icon />{t('Undo')}</Button>
        </div>
        {saving && <p id={savingReasonId} className="basis-full text-xs text-muted-foreground">{t('Saving your last change. Undo works again once it’s saved.')}</p>}
      </Confirmation>
    </Req>
  )
}

/** The other suggestions waiting (Codex's `.sidebox`), a part of the page of their own: each one row, a press makes it the one shown. */
function OtherSuggestions({ rows, onShow }: { rows: FocusOverviewRow[]; onShow: (focusAreaId: string) => void }) {
  const headingId = useId()
  return (
    <aside aria-labelledby={headingId} data-other-suggestions="" className="rounded-xl border border-border bg-card px-4.5 py-4 shadow-panel md:px-5.75 md:py-4.75">
      <h2 id={headingId} className="mb-2 text-card-title-phone md:text-card-title">{t('Other suggestions')}</h2>
      <ul className="divide-y divide-input">
        {rows.map(({ area }) => (
          <li key={area.id}>
            <Button variant="bare" onClick={() => onShow(area.id)} data-other-suggestion={area.id}
              className="flex w-full items-center gap-2 rounded-sm px-1 py-3.25 text-left text-row-title hover-enabled:bg-muted">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{area.name}</span>
              <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
            </Button>
          </li>
        ))}
      </ul>
    </aside>
  )
}

/** A decision made on this visit: the area and what was decided. */
interface Decided { focusAreaId: string; decision: Decision }

/**
 * The tab: every decision of this visit as its result with its Undo, newest first; the suggestion shown (the first
 * waiting, in the order the areas are ranked, unless the person picked another); and the other suggestions beside it;
 * with none waiting, one line saying so. `suggested` is the page's overview of the suggested areas (pages/focus-areas.tsx).
 * Decisions made here stay with their Undo until the person leaves the tab; the saved rows are the truth. Focus moves
 * once the tab has redrawn after a press: to the next suggestion's name, else the newest result. One status line, out of
 * sight, says the last decision once it is saved, and the undo once that is.
 */
export function SuggestedTab({ changes, suggested }: { changes: FocusChanges; suggested: FocusOverviewRow[] }) {
  useI18n()
  const { focusAreas } = useWorkModel()
  const isPhone = useIsPhone()
  const [decided, setDecided] = useState<readonly Decided[]>([])
  const [shownId, setShownId] = useState<string | null>(null)
  const [edit, setEdit] = useState<AreaEdit | null>(null)
  const [heard, setHeard] = useState('')
  const waiting = suggested.filter((row) => !decided.some((entry) => entry.focusAreaId === row.area.id))
  const current = waiting.find((row) => row.area.id === shownId) ?? waiting[0] ?? null
  const others = waiting.filter((row) => row !== current)
  const results = decided.flatMap(({ focusAreaId, decision }) => {
    const area = focusAreas.find((entry) => entry.id === focusAreaId)
    return area ? [{ area, decision }] : []
  })
  const sectionRef = useRef<HTMLDivElement>(null)
  const [focusAsks, setFocusAsks] = useState(0)
  const askFocus = () => setFocusAsks((count) => count + 1)
  useEffect(() => {
    if (focusAsks === 0) return
    const section = sectionRef.current
    ;(section?.querySelector<HTMLElement>('[data-suggestion-focus]') ?? section?.querySelector<HTMLElement>('[data-suggestion-result]'))?.focus()
  }, [focusAsks])
  // The newest decision first; an area decided again (after its Undo) moves to the top. A merge names the area it went
  // into, from the change saved (the area's own row may not say it yet).
  const record = (area: FocusArea, decision: Decision, intoFocusAreaId: string | null = null) => {
    setDecided((previous) => [{ focusAreaId: area.id, decision }, ...previous.filter((entry) => entry.focusAreaId !== area.id)])
    setShownId(null)
    setHeard(DECISION_HEARD[decision](area.name, focusAreas.find((entry) => entry.id === intoFocusAreaId)?.name ?? t('another area')))
    askFocus()
  }
  const decide = async (area: FocusArea, decision: Extract<Decision, 'kept' | 'dismissed'>) => {
    if (await changes.apply({ action: decision === 'kept' ? 'keep' : 'dismiss', focusAreaId: area.id }, { record: false })) record(area, decision)
  }
  // The undone suggestion is the one shown again once the undo is saved (not before: the card would jump while it saves).
  // The other decisions keep their lines and their Undo.
  const undo = async (area: FocusArea) => {
    if (!(await changes.apply({ action: 'restore-suggestion', focusAreaId: area.id }, { record: false }))) return
    setDecided((previous) => previous.filter((entry) => entry.focusAreaId !== area.id))
    setShownId(area.id)
    setHeard(interpolate(t('Put “{name}” back in Suggested'), { name: area.name }))
    askFocus()
  }
  const show = (focusAreaId: string) => { setShownId(focusAreaId); askFocus() }
  // Keyed by area: a new suggestion's card opens with its folds closed.
  const card = current && (
    <SuggestionCard key={current.area.id} row={current} position={waiting.indexOf(current) + 1} total={waiting.length} saving={changes.saving}
      onKeep={() => void decide(current.area, 'kept')} onDismiss={() => void decide(current.area, 'dismissed')} onEdit={setEdit} />
  )
  return (
    <Req ids={['R16.4', 'R12.3', 'R12.2']}>
      <div ref={sectionRef} className={cn('grid items-start gap-5', others.length > 0 && 'lg:grid-cols-panels lg:gap-7')}>
        <div className="min-w-0 space-y-3">
          {results.map(({ area, decision }) => (
            <DecidedArea key={area.id} area={area} decision={decision} saving={changes.saving}
              onUndo={() => void undo(area)} onShow={() => useStore.getState().goToFocus(area.mergedInto ?? area.id)} />
          ))}
          {current ? (
            <>
              {isPhone && <SwipeHint>{t('Swipe right to keep, left to dismiss. Or use the buttons.')}</SwipeHint>}
              {/* On phones the suggestion swipes, through the same handlers as its buttons. */}
              {isPhone ? (
                <SwipeToDecide disabled={changes.saving}
                  right={{ word: t('Keep'), swipeFurther: t('Swipe further to keep'), letGo: t('Let go to keep'), icon: CheckIcon, onDecide: () => void decide(current.area, 'kept') }}
                  left={{ word: t('Dismiss'), swipeFurther: t('Swipe further to dismiss'), letGo: t('Let go to dismiss'), icon: XIcon, onDecide: () => void decide(current.area, 'dismissed') }}>
                  {card}
                </SwipeToDecide>
              ) : card}
            </>
          ) : (
            <Req ids={['R12.1']}>
              <p className="text-muted-foreground">{t('Nothing waiting. New suggestions show up here after the next refresh.')}</p>
            </Req>
          )}
        </div>
        {others.length > 0 && <OtherSuggestions rows={others} onShow={show} />}
        <p role="status" data-slot="suggested-heard" className="sr-only">{heard}</p>
        <AreaEditDialog edit={edit} changes={changes} onClose={() => setEdit(null)} ownUndo={(change) => suggestionEditDecision(change) !== null}
          onSaved={(change) => {
            const decision = suggestionEditDecision(change)
            const area = decision && change.focusAreaId ? focusAreas.find((entry) => entry.id === change.focusAreaId) : undefined
            if (decision && area) record(area, decision, change.intoFocusAreaId ?? null)
          }} />
      </div>
    </Req>
  )
}
