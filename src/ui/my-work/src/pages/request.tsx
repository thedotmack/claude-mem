// A request's own page (`?request=<id>`; design pass Phase 9, Codex D07 to D09, Claude D12 and D05). It reads top to
// bottom as what the request is, whose move it is, and what came out of it: the breadcrumb from where it sits (the same
// whichever page it was opened from), its plain name, its summary, its state and stage; the lead box for whose move it
// is (yours, with the action that fits; the agent's, with the recorded next step; or shipped, with what is ready); its
// details beside it; then three doors under it, Conversation, Records and Deliverables (`?part=`), each a page of its
// own. Conversation lists the request's sessions to choose from; one session (`&session=`) shows the owner's words and
// the one reply box, so nothing can be sent before a session is chosen. The page is drawn in place of the page it was
// opened from, whose address it keeps, so Back brings that page back as it was left (store/slices/view-slice.ts).
// What each door holds and where the request sits is live/request-page.ts's to say; this file only draws it.
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  ArrowRightIcon, ArrowUpRightIcon, CheckIcon, ChevronRightIcon, CircleAlertIcon, FileTextIcon, FilesIcon, FolderInputIcon, GitMergeIcon,
  HistoryIcon, MessagesSquareIcon, QuoteIcon, SplitIcon, Undo2Icon, type LucideIcon,
} from 'lucide-react'
import { ChainOfThoughtSteps, ChainOfThoughtSummary } from '@/components/ai-elements/chain-of-thought'
import { QueueItem, QueueItemContent, QueueItemIndicator, QueueList } from '@/components/ai-elements/queue'
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task'
import { SaveButton } from '@/components/save-button'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentIcon, FailureDetails, ProductLink, RecordedTime, STATE_LABEL, StateMark, StateWords } from '@/components/bits'
import { ConversationContinue, namedInPageLanguage } from '@/components/conversation-continue'
import { DeliverableList } from '@/components/deliverable-list'
import { AddProductToReview } from '@/components/add-product-to-review'
import { FocusChangeBar, useFocusChanges, type FocusChanges } from '@/components/focus-changes'
import { OpenFollowUps } from '@/components/open-follow-ups'
import { MediaCountBadge, ObsMediaStrip } from '@/components/observation-media/ObsMedia'
import { requestImages } from '@/components/observation-media/request-images'
import { FindBox, LeadLine, QuietLink } from '@/components/page-controls'
import { SearchablePicker } from '@/components/searchable-picker'
import { myWorkPlace } from '../../../app-places'
import { displayTime, recordedTimeWords } from '@/lib/display-time'
import { formatPromptTime } from '@/lib/prompt-time'
import { getLocale, interpolate, t, useI18n } from '@/lib/i18n'
import { FOCUS_FROM_CODE_CLASS_NAME } from '@/lib/paged-rows'
import { placeLinkPress, useFocusHref, usePageHref, useRequestPartHref, useRequestsHref } from '@/lib/place-link'
import { openTasksFirst } from '@/lib/tasks'
import { useRequestDetail } from '@/lib/use-request-detail'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import { OTHER_FOCUS_AREA_ID, measuredEstimate, requestTitle, type EvidenceKind, type Request, type WorkProductKind } from '@/data'
import { ESTIMATE_PREFIX } from '@/live/measured-estimate'
import { conversationIdChip, conversationKey, conversationNaming } from '@/live/conversation-continuation'
import { nextStepWords } from '@/live/next-step-words'
import { deliverablesOf, latestUpdateSession, recordsMayBeCut, repositoryOf, requestDoors, requestPlacement, sessionOf, type RequestPart } from '@/live/request-page'
import { CHANGED_WHILE_READING_MESSAGE, CHECK_UNDONE_MESSAGE, CHECKED_LOCALLY_MESSAGE, type ReviewResult } from '@/live/review-response'
import { NOT_SORTED_AREA } from '@/live/requests-areas'
import { NOT_SORTED_YET_LABEL, isPlaceableFocusArea, resolveFocusAreaId } from '@/live/to-focus-model'
import { conversationToolWords, evidenceShown, nextStepShown, recordedStart, recordedTaskName, recordedWorkstreamTitle, TIME_NOT_RECORDED } from '@/live/to-work-model'
import { useStore, useWorkModel, useWorkspace } from '@/store'

type Conversation = Request['conversations'][number]

// ---------- Saving: what the person is told ----------

/**
 * What the person is told after a save, worded when it is shown, so it follows the page's language. `cause`: the raw
 * text behind a failed save (the worker's own words, or the browser's error), folded under Details (G17, fix round M1).
 */
type SaveNotice = { tone: 'saved' | 'problem'; words: () => string; cause?: string | null }

/**
 * The size of the page's decision buttons (Mark checked, Undo, Join, Keep separate): the Button's small size, 38px at
 * the desktop root and 44px on touch by its own rule, the sizes c-request-detail-check-action keeps.
 */
const DECISION_ACTION_SIZE = 'sm'

/** Sentences joined by a space, leaving out the ones that do not apply. */
const sentences = (...parts: (string | false | null | undefined)[]) => parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ')

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** What the person is told after the worker answers a check (app.js `saveReview` toasts). */
function noticeFor(result: ReviewResult, checked: boolean, requestId: string, expectedFingerprint?: string): SaveNotice {
  switch (result.outcome) {
    case 'saved': {
      const latest = result.model.requests.find((request) => request.id === requestId)
      const review = latest?.review
      const shared = (result.save?.scope ?? review?.mode) === 'shared'
      const pending = result.save ? result.save.state === 'queued' : review?.pending
      if (shared && review?.conflict) return { tone: 'problem', words: () => sentences(
        t('Your review decision was saved here, but your viewers still have conflicting decisions. Read this version and choose again.'),
        pending && t('The saved decision is waiting to sync.')) }
      if (expectedFingerprint && latest?.contentFingerprint !== expectedFingerprint) return { tone: 'problem', words: () => sentences(
        t('Your review decision was saved for the version you read. The current work changed; review it again.'),
        shared && pending && t('The saved decision is waiting to sync.')) }
      if (shared) return { tone: 'saved', words: () => sentences(
        checked ? t('Checked for this shared version.') : t('Check undone for this shared version.'),
        pending && t('Saved here; waiting to sync to your other viewers.')) }
      if (result.model.sourceKind === 'cloud') return { tone: 'saved', words: () => checked
        ? t('Checked in your cloud viewer only. My Work sharing is off.') : t('Check undone in your cloud viewer only. My Work sharing is off.') }
      return { tone: 'saved', words: () => checked ? t(CHECKED_LOCALLY_MESSAGE) : t(CHECK_UNDONE_MESSAGE) }
    }
    // Nothing was saved: a plain sentence for each answer (M1), with the worker's own words, when it gave any, under Details.
    case 'changed-while-reading': return { tone: 'problem', words: () => t(CHANGED_WHILE_READING_MESSAGE), cause: result.serverMessage }
    case 'refused': return { tone: 'problem', words: () => t('Your review decision was not saved. The worker refused this version as it is.'), cause: result.serverMessage }
    case 'unavailable': return { tone: 'problem', words: () => t('Your review decision was not saved. Local work is unavailable right now.'), cause: result.serverMessage }
  }
}

/**
 * A save's outcome, short and plain at the body size (c-request-detail-check-action F: notices were 12px sentences). A
 * failed save is an alert (it was a quiet status); a saved one is a status. `focusRef`: where focus goes after a save
 * whose button went away with the block it was in (useOutcomeTakesFocusWhenFocusIsLost).
 */
function SaveNoticeLine({ notice, focusRef }: { notice: SaveNotice; focusRef?: Ref<HTMLDivElement> }) {
  return (
    <div ref={focusRef} tabIndex={focusRef ? -1 : undefined} role={notice.tone === 'problem' ? 'alert' : 'status'}
      className={cn('w-full space-y-1 rounded-sm text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50', notice.tone === 'problem' ? 'font-medium text-foreground' : 'text-muted-foreground')}>
      <p>{notice.words()}</p>
      {notice.cause && <FailureDetails cause={notice.cause} />}
    </div>
  )
}

/**
 * After a save on the page, where focus goes when the button pressed went away with the block it was in (a check, an
 * undo, a join): to the line that says what happened, `outcomeLine` (fix round Q2, V8). Focus left on the page body says
 * it was lost. A button that stays (a refused save, a conflict that remains) keeps focus, and so does any place the
 * owner moved to while it saved.
 */
function useOutcomeTakesFocusWhenFocusIsLost() {
  const outcomeLine = useRef<HTMLDivElement>(null)
  const [savesSettled, setSavesSettled] = useState(0)
  useEffect(() => {
    if (savesSettled === 0) return
    const focused = document.activeElement
    if (!focused || focused === document.body) outcomeLine.current?.focus()
  }, [savesSettled])
  return { outcomeLine, saveSettled: () => setSavesSettled((count) => count + 1) }
}

// ---------- The lead box ----------

/**
 * Done, not checked: the request's one decision when it is done and not checked (page-05, G1), with undo. Checking
 * saves this version as checked where the work came from and hands it back to you to ship; it never ships it. The
 * worker refuses a version that changed. After a check the block says when and where it was saved, with Undo beside it
 * (c-request-detail-check-action), and that line takes focus, since the pressed button went with the block it was in.
 * A shared review the worker cannot offer yet draws nothing here: one line under the doors says so
 * (SharedCheckUnavailable, Codex's release-request).
 */
function CheckAction({ request }: { request: Request }) {
  useI18n()
  const { mode } = useWorkspace()
  const { sourceKind, devices } = useWorkModel()
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<SaveNotice | null>(null)
  const { outcomeLine, saveSettled } = useOutcomeTakesFocusWhenFocusIsLost()
  const headingId = useId()
  // Resolves whether the save happened (fix round Q3): a decision saved with a caveat (the viewers still disagree, the
  // work changed while it was read, it waits to sync) is saved, and its button says "Saved"; the caveat is the notice
  // line's. Only a save that saved nothing (refused, unavailable, changed before it saved, no answer) resolves false.
  const save = async (checked: boolean) => {
    setSaving(true)
    let next: SaveNotice
    let saved = false
    try {
      // The version on screen is the one checked; the worker refuses any other.
      const result = await useStore.getState().setRequestChecked(request.id, checked, request.contentFingerprint, request.review?.hash)
      saved = result.outcome === 'saved'
      next = noticeFor(result, checked, request.id, request.contentFingerprint)
    } catch (error) {
      next = { tone: 'problem', words: () => t('Your review decision was not saved.'), cause: messageOf(error) }
    } finally {
      setSaving(false)
    }
    setNotice(next)
    saveSettled()
    return saved
  }
  // While one decision saves, the others wait with aria-disabled (G16), never natively disabled, which would drop focus
  // to the page: the pressed one keeps focus and says it is saving (aria-busy), its siblings wait (fix round Q5).
  const waits = saving || undefined
  const noticeLine = notice && <SaveNoticeLine notice={notice} focusRef={outcomeLine} />
  if (request.review?.available === false) return null
  // Viewers that disagree: the page says so in its words; the worker's own sentence about it (shared-reviews.mjs,
  // English) is folded under Details, whole (G17, fix round R1).
  if (request.review?.conflict) return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-control-edge p-4 text-sm">
      <div role="status" className="basis-full space-y-1">
        <p>{t('Your viewers recorded different review decisions. Read this version, then choose the decision to keep.')}</p>
        <FailureDetails cause={request.review.message} />
      </div>
      {request.state === 'needs-check' && <SaveButton className={buttonVariants({ size: DECISION_ACTION_SIZE })} onClick={() => save(true)} aria-disabled={waits}><CheckIcon />{t('Mark checked')}</SaveButton>}
      <SaveButton className={buttonVariants({ variant: 'ghost', size: DECISION_ACTION_SIZE })} onClick={() => save(false)} aria-disabled={waits}><Undo2Icon />{t('Keep unchecked')}</SaveButton>
      {noticeLine}
    </div>
  )
  if (request.state === 'needs-check') {
    return (
      <Req ids={['R6.2', 'R13.7']}>
        <section aria-labelledby={headingId} data-lead-box="check" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-review-border bg-review px-4.5 py-4 text-sm md:px-5.5 md:py-4.75">
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <h2 id={headingId} className="flex items-center gap-2 font-medium text-review-foreground"><StateMark state="needs-check" />{t(STATE_LABEL['needs-check'])}</h2>
            <p className="text-foreground">{t('Check the work, then mark this version checked. Checking never ships it.')}</p>
          </div>
          <SaveButton className={buttonVariants({ size: DECISION_ACTION_SIZE })} onClick={() => save(true)} aria-disabled={waits}><CheckIcon />{t('Mark checked')}</SaveButton>
          {noticeLine}
        </section>
      </Req>
    )
  }
  if (!request.checkedAt) return noticeLine
  // Where the decision is saved, from the review as the worker has it now, so the words are the same right after the
  // check and after a reload (V8: right after it, the block said where and not when).
  const savedWhere = request.review?.mode === 'shared'
    ? request.review.pending ? t('Saved here; waiting to sync to your other viewers.') : t('Saved as a shared review decision.')
    : sourceKind === 'cloud' ? t('Saved in your cloud viewer only. My Work sharing is off.') : sourceKind !== 'sample' ? t('Saved on this machine only.') : mode === 'web' ? interpolate(t('Saved from the web · syncing to {count} machines (demonstration).'), { count: devices.length }) : t('Saved on this machine (demonstration).')
  return (
    <Req ids={['R6.2', 'R13.7']}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-control-edge bg-surface p-4 text-sm">
        <div ref={outcomeLine} tabIndex={-1} role="status" className="min-w-0 flex-1 basis-60 space-y-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          <p className="flex items-start gap-2 font-medium text-shipped-foreground"><CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="tabular">{interpolate(t('Checked {checkedAt}.'), { checkedAt: recordedTimeWords(request.checkedAtIso, request.checkedAt) })}</span></p>
          <p className="text-muted-foreground">{sentences(savedWhere, t('Shipping is still your call.'))}</p>
        </div>
        <SaveButton className={buttonVariants({ variant: 'outline', size: DECISION_ACTION_SIZE })} onClick={() => save(false)} aria-disabled={waits}><Undo2Icon />{t('Undo')}</SaveButton>
        {notice?.tone === 'problem' && <SaveNoticeLine notice={notice} />}
      </div>
    </Req>
  )
}

/** Each kind's count in words ("21 branches, 10 commits, 2 PRs"); each form is its own t() call. */
const WORK_PRODUCT_COUNT_WORDS: Record<WorkProductKind, (count: number) => string> = {
  PR: (count) => count === 1 ? t('{count} PR') : t('{count} PRs'),
  Commit: (count) => count === 1 ? t('{count} commit') : t('{count} commits'),
  Branch: (count) => count === 1 ? t('{count} branch') : t('{count} branches'),
  Page: (count) => count === 1 ? t('{count} page') : t('{count} pages'),
  Deck: (count) => count === 1 ? t('{count} deck') : t('{count} decks'),
  Doc: (count) => count === 1 ? t('{count} doc') : t('{count} docs'),
  File: (count) => count === 1 ? t('{count} file') : t('{count} files'),
  Link: (count) => count === 1 ? t('{count} link') : t('{count} links'),
}

/** How many of each kind, most first ("2 docs, 1 PR"). */
function countsByKind(products: Request['workProduct']): string {
  const byKind = new Map<WorkProductKind, number>()
  for (const product of products) byKind.set(product.kind, (byKind.get(product.kind) ?? 0) + 1)
  return [...byKind].sort((a, b) => b[1] - a[1]).map(([kind, count]) => interpolate(WORK_PRODUCT_COUNT_WORDS[kind](count), { count })).join(', ')
}

/**
 * A door's address and move (`?part=`): Conversation goes straight to the session when the request has exactly one
 * (plan Phase 9: with one session, the door opens it), every other door to its page.
 */
function useDoor(request: Request): (part: RequestPart) => { href: string; open: () => void } {
  const hrefOf = useRequestPartHref()
  return (part) => {
    const only = part === 'conversation' && request.conversations.length === 1 ? conversationKey(request.conversations[0]) : null
    return { href: hrefOf(part, only), open: () => useStore.getState().showRequestPart(part, only) }
  }
}

/** The lead box's look (Codex's `.nextbox`): the goal family, as Home's lead card. */
const LEAD_BOX_CLASS_NAME = 'space-y-2 rounded-xl border border-goal-border bg-goal px-4.5 py-4 text-goal-heading md:px-5.5 md:py-4.75'

/** The lead box's label row (Codex's `.nextbox .icontext`): its mark, then whose move it is or when it shipped. */
function LeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return <h2 className="flex items-center gap-2 text-base font-medium text-goal-foreground"><Icon aria-hidden="true" className="size-4.5 shrink-0" />{children}</h2>
}

/** A quiet link in the lead box (Codex's `.textbtn`), in the box's own colour: a real address, a plain press moves in the page. */
function LeadLink({ href, onPress, children }: { href: string; onPress: () => void; children: ReactNode }) {
  return <QuietLink href={href} onPress={onPress} className="text-base text-goal-foreground">{children}<ArrowRightIcon aria-hidden="true" /></QuietLink>
}

/**
 * Whose move it is, by the request's state (Codex D07; Claude D12: the drawer leads with the outcome):
 * - your move: "Your move", the recorded sentence, and "Open conversation" to reply (a request done and not checked
 *   leads with the check block instead, CheckAction);
 * - working or idle: whose move the recorded next step says ("Agent's move") and the step, or "A next step hasn't been
 *   recorded.";
 * - shipped: "Shipped {date}", what is ready to open, and "Open {count} deliverables".
 */
function LeadBox({ request }: { request: Request }) {
  useI18n()
  const door = useDoor(request)
  const next = nextStepShown(request.next)
  const step = next.kind === 'step' ? nextStepWords(next, t) : null
  if (request.state === 'needs-check' && request.review?.available !== false) return null
  if (request.state === 'shipped') {
    const deliverables = deliverablesOf(request)
    const opens = door('deliverables')
    return (
      <Req ids={['R5.12']}>
        <section data-lead-box="shipped" className={LEAD_BOX_CLASS_NAME}>
          <LeadLabel icon={CheckIcon}>
            {request.progress.completedAt ? interpolate(t('Shipped {date}'), { date: recordedTimeWords(request.progress.completedAtIso, request.progress.completedAt) }) : t('Shipped')}
          </LeadLabel>
          {deliverables.length > 0 && <p>{interpolate(t('{kinds} ready to open.'), { kinds: countsByKind(deliverables) })}</p>}
          {deliverables.length > 0 && (
            <LeadLink href={opens.href} onPress={opens.open}>{interpolate(t(deliverables.length === 1 ? 'Open {count} deliverable' : 'Open {count} deliverables'), { count: deliverables.length })}</LeadLink>
          )}
        </section>
      </Req>
    )
  }
  const yours = request.state === 'your-move' || request.state === 'needs-check'
  const conversation = door('conversation')
  return (
    <Req ids={['R5.8', 'R6.3']}>
      <section data-lead-box={yours ? 'your-move' : 'agent'} className={LEAD_BOX_CLASS_NAME}>
        <LeadLabel icon={yours ? CircleAlertIcon : ArrowRightIcon}>{yours ? t('Your move') : next.kind === 'step' && next.who === 'human' ? t('Your move') : t('Agent’s move')}</LeadLabel>
        <p data-lead-sentence="">{step ?? t('A next step hasn’t been recorded.')}</p>
        {yours && request.conversations.length > 0 && <LeadLink href={conversation.href} onPress={conversation.open}>{t('Open conversation')}</LeadLink>}
      </section>
    </Req>
  )
}

// ---------- Request details ----------

/** One fact beside the lead box (Codex's `.fact`): its name at the left, its value at the right. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/70 py-2.5 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium tabular">{children}</dd>
    </div>
  )
}

/**
 * When the request will be done at the pace its reviews measured (data.ts measuredEstimate, which checks the readings
 * behind it), in the page's words, or null when no measured pace says.
 */
function estimateWords(request: Request): string | null {
  const estimate = measuredEstimate(request)
  if (!estimate) return null
  return estimate.startsWith(ESTIMATE_PREFIX) ? interpolate(t('at this pace, about {date}'), { date: displayTime(estimate.slice(ESTIMATE_PREFIX.length)) }) : t(estimate)
}

/** The progress the last memory review recorded, as a percent in the page's language, or null when none reviewed it. */
const reviewedPercent = (request: Request) => request.progress.readings > 0 && request.progress.percent !== null
  ? new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(request.progress.percent / 100) : null

/**
 * The request's details (Codex's `.facts`): its progress, with when it will be done at its measured pace when one says,
 * and when it was reviewed (the memory review's, never a guess), the agent on it, who asked (in Team view), when it
 * started and, once shipped, when. No running timer (Codex D07).
 * From 768px they sit beside the lead box; on a phone they fold under "Request details · {percent}" after the doors.
 */
function RequestFacts({ request }: { request: Request }) {
  useI18n()
  const { team } = useWorkspace()
  const started = recordedStart(request.startedAt)
  const percent = reviewedPercent(request)
  const estimate = estimateWords(request)
  return (
    <Req ids={['R3.2', 'R3.6', 'R5.11', 'R5.6', 'R5.3', 'R5.2']}>
      <dl data-request-facts="">
        <Fact label={t('Progress')}>
          {percent ?? t('Not reviewed yet')}
          {estimate && <span data-request-estimate="" className="block text-xs font-normal text-muted-foreground">{estimate}</span>}
        </Fact>
        {request.progress.readings > 0 && <Fact label={t('Reviewed')}><RecordedTime iso={request.progress.reviewedAtIso} words={request.progress.reviewedAt} form="time-or-day" /></Fact>}
        <Fact label={t('Agent')}><span className="inline-flex justify-end"><AgentIcon agentId={request.agentId} /></span></Fact>
        {team && <Fact label={t('Asked by')}>{request.askedBy}</Fact>}
        <Fact label={t('Started')}>{started || request.startedAtIso ? recordedTimeWords(request.startedAtIso, started ?? '') : t('Start not recorded')}</Fact>
        {request.progress.completedAt && <Fact label={t('Shipped')}>{recordedTimeWords(request.progress.completedAtIso, request.progress.completedAt)}</Fact>}
      </dl>
    </Req>
  )
}

// ---------- The doors ----------

/**
 * How many records the request lists, in words. The worker keeps a request's newest records only (request-limits.mjs
 * REQUEST_RECORD_LIMIT); a request that reached that number may have older ones it left out (live/request-page.ts
 * recordsMayBeCut), so it says "Latest 40 records", never a total it does not know.
 */
function recordsCountWords(request: Request): string {
  const count = request.granular.length
  if (recordsMayBeCut(request)) return interpolate(t('Latest {count} records'), { count })
  return interpolate(count === 1 ? t('{count} record') : t('{count} records'), { count })
}

/** Each door's mark, name and count, in words (live/request-page.ts REQUEST_PARTS): a new door fails the typecheck here. */
const DOOR_WORDS: Record<RequestPart, { icon: LucideIcon; name: () => string; count: (request: Request) => string }> = {
  conversation: {
    icon: MessagesSquareIcon,
    name: () => t('Conversation'),
    count: (request) => interpolate(request.conversations.length === 1 ? t('{count} session') : t('{count} sessions'), { count: request.conversations.length }),
  },
  records: {
    icon: FileTextIcon,
    name: () => t('Records'),
    count: (request) => recordsCountWords(request),
  },
  deliverables: {
    icon: FilesIcon,
    name: () => t('Deliverables'),
    count: (request) => { const count = deliverablesOf(request).length; return interpolate(count === 1 ? t('{count} work product') : t('{count} work products'), { count }) },
  },
}

/** How many doors a row holds from 768px (Codex's `.routecards`): two as they come, else three. */
const DOOR_COLUMNS: Record<number, string> = { 2: 'md:grid-cols-2' }

/**
 * "Under this request" (Codex's `.routecards`, D08): a card per door, each a link to its own page with its mark, its
 * name and its count; on a phone a row each, the count at the right. Deliverables only when the request made any, else
 * one line says so; a shipped request's Deliverables first (live/request-page.ts requestDoors).
 */
function RequestDoors({ request }: { request: Request }) {
  useI18n()
  const door = useDoor(request)
  const headingId = useId()
  const doors = requestDoors(request)
  return (
    <section aria-labelledby={headingId} className="space-y-3 md:space-y-3.75">
      <h2 id={headingId} className="text-section-title-phone md:text-section-title">{t('Under this request')}</h2>
      <ul className={cn('grid gap-2.25 md:gap-3', DOOR_COLUMNS[doors.length] ?? 'md:grid-cols-3')}>
        {doors.map((part) => {
          const { icon: Icon, name, count } = DOOR_WORDS[part]
          const { href, open } = door(part)
          return (
            <li key={part} className="min-w-0">
              <a href={href} data-request-door={part} onClick={placeLinkPress(open)}
                className="grid h-full min-h-11 grid-cols-door-row items-center gap-x-3 rounded-xl border border-border bg-card px-3.75 py-3 shadow-panel outline-none hover:border-control-edge focus-visible:ring-3 focus-visible:ring-ring/50 md:flex md:flex-col md:items-stretch md:gap-1 md:rounded-2xl md:px-4.5 md:py-4.25">
                <span className="flex items-center justify-between text-muted-foreground">
                  <Icon aria-hidden="true" className="size-4.5" />
                  <ArrowUpRightIcon aria-hidden="true" className="hidden size-4 md:block" />
                </span>
                <h3 className="text-index-title-phone md:mt-2 md:text-index-title">{name()}</h3>
                <span className="text-sm text-muted-foreground tabular">{count(request)}</span>
              </a>
            </li>
          )
        })}
      </ul>
      {!doors.includes('deliverables') && <p data-no-deliverables="" className="text-sm text-muted-foreground">{t('No deliverables yet.')}</p>}
    </section>
  )
}

// ---------- Below the doors ----------

/** The worker's id for a grouped request (request-projection.mjs): a suggestion names the other request by its group id. */
const groupedRequestId = (groupId: string) => JSON.stringify(['overall-request', groupId])

/** The judge's check score, 0 to 1, as a whole percent in the page's language ("70%", "70 %"). */
const confidencePercent = (confidence: number) => new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(confidence)

/**
 * "May be part of another request" (c-request-detail-suggestion-action): a small label, the other request's title as
 * a link that opens its page (when today's work has it), one plain sentence with the judge's confidence as a percent,
 * and the model's account folded under "How this was decided". Both buttons are neutral, so the page keeps one primary
 * (G1). Joining asks once more before it saves: the worker has no way to undo a join (its suggestions route takes join
 * and not-this only), so the question says so instead of an Undo. The question stays open while Join saves, so Join
 * keeps focus and shows "Saving…" then how it went in place; a failure stays in the question. Once a decision is saved
 * the suggestion goes, and its result line takes focus (fix round Q2).
 */
function SuggestionAction({ request }: { request: Request }) {
  useI18n()
  const { sourceKind, requests } = useWorkModel()
  const [saving, setSaving] = useState(false)
  const [confirmingJoin, setConfirmingJoin] = useState(false)
  const [notice, setNotice] = useState<SaveNotice | null>(null)
  const { outcomeLine, saveSettled } = useOutcomeTakesFocusWhenFocusIsLost()
  const headingId = useId()
  const confirmId = useId()
  const suggestion = request.suggestion
  const noticeLine = notice && <SaveNoticeLine notice={notice} focusRef={outcomeLine} />
  if (!suggestion) return noticeLine
  const suggested = requests.find((other) => other.id === groupedRequestId(suggestion.requestId))
  // Resolves whether the decision was saved (Q3): one saved while the viewers' grouping decisions still conflict is
  // saved, and its button says so; the notice line asks to choose again. A decision that did not save resolves false.
  const save = async (action: 'join' | 'not-this') => {
    // Keep separate is another decision than the question Join asks, so the question closes; Join's stays open.
    if (action === 'not-this') setConfirmingJoin(false)
    setSaving(true)
    try {
      const result = await useStore.getState().answerRequestSuggestion(suggestion, action)
      const shared = result.save?.scope === 'shared'
      const queued = result.save?.state === 'queued'
      const localCopyUpdating = result.save?.localMaterialization === 'pending'
      const conflict = result.model.requests.some((current) => current.suggestion?.conversationKey === suggestion.conversationKey && current.suggestion.sharedConflict)
      // Answered: the question closes, and the result line says what happened.
      setConfirmingJoin(false)
      if (conflict) {
        setNotice({ tone: 'problem', words: () => sentences(t('Your decision was saved here, but grouping decisions still conflict. Read this suggestion and choose again.'),
          shared && queued && t('The saved decision is waiting to sync.'), localCopyUpdating && t("This viewer's local work copy is still updating.")) })
        return true
      }
      setNotice({ tone: 'saved', words: () => sentences(action === 'join' ? t('Joined the request.') : t('Kept these requests separate.'),
        shared ? (queued ? t('Saved here; waiting to sync to your other viewers.') : t('Saved as a shared decision.'))
          : sourceKind === 'cloud' ? t('Saved in your cloud viewer only.') : t('Saved on this machine only.'),
        localCopyUpdating && t("This viewer's local work copy is still updating.")) })
      return true
    } catch (error) {
      setNotice({ tone: 'problem', words: () => t('Your grouping decision was not saved.'), cause: messageOf(error) })
      return false
    } finally {
      setSaving(false)
      saveSettled()
    }
  }
  // While a decision saves, the others wait with aria-disabled (G16, Q5), so the pressed one keeps focus.
  const waits = saving || undefined
  return (
    <section aria-labelledby={headingId} data-request-suggestion="" className="space-y-3 rounded-xl border border-control-edge p-4 text-sm">
      <h2 id={headingId} className="flex items-center gap-2 text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase">
        <GitMergeIcon aria-hidden="true" className="size-4 shrink-0" />{t('May be part of another request')}
      </h2>
      {suggestion.sharedConflict && <p>{t('Your viewers recorded different grouping decisions. Read this suggestion, then choose again to resolve them.')}</p>}
      <p className="flex items-start gap-2 text-base font-medium">
        <ArrowRightIcon aria-hidden="true" className="mt-1 size-4 shrink-0" />
        {/* The title wraps inside the section (V1): the Button base does not shrink, so the link says it may. */}
        {suggested
          ? <Button variant="link" className="h-auto min-w-0 shrink justify-start px-0 text-left text-base break-words whitespace-normal" onClick={() => useStore.getState().openRequestPage(suggested)}>{suggestion.requestTitle}</Button>
          : <span className="min-w-0 break-words">{suggestion.requestTitle}</span>}
      </p>
      {suggestion.confidence !== undefined && (
        <p className="text-muted-foreground tabular">{interpolate(t('Looks like a continuation of that request ({percent} confidence).'), { percent: confidencePercent(suggestion.confidence) })}</p>
      )}
      {suggestion.evidence && (
        <Collapsible>
          <CollapsibleFoldTrigger className="w-auto">{t('How this was decided')}</CollapsibleFoldTrigger>
          <CollapsibleContent><p className="mt-2 rounded-md bg-surface px-3 py-2 font-mono text-xs break-words text-foreground/80">{suggestion.evidence}</p></CollapsibleContent>
        </Collapsible>
      )}
      {/* The save buttons draw their icon in the slot they keep for the spinner and the check, so it is never an empty gap
          at rest (V12): Keep separate, two paths parting; Join, the merge mark this section's heading uses. */}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size={DECISION_ACTION_SIZE} aria-expanded={confirmingJoin} aria-controls={confirmId} aria-disabled={waits}
          onClick={() => setConfirmingJoin((asking) => !asking)}>{t('Join that request')}</Button>
        <SaveButton className={buttonVariants({ variant: 'ghost', size: DECISION_ACTION_SIZE })} icon={<SplitIcon />} onClick={() => save('not-this')} aria-disabled={waits}>{t('Keep separate')}</SaveButton>
      </div>
      <div id={confirmId} hidden={!confirmingJoin} className="space-y-2 rounded-lg border border-control-edge p-3">
        <p>{interpolate(t('Join this work into “{title}”? It can’t be undone from here.'), { title: suggestion.requestTitle })}</p>
        <div className="flex flex-wrap gap-2">
          <SaveButton className={buttonVariants({ variant: 'outline', size: DECISION_ACTION_SIZE })} icon={<GitMergeIcon />} onClick={() => save('join')} aria-disabled={waits}>{t('Join')}</SaveButton>
          <Button variant="ghost" aria-disabled={waits} onClick={() => setConfirmingJoin(false)}>{t('Cancel')}</Button>
        </div>
        {/* A join that did not save: the question stays open, with why, beside the Join that keeps focus. */}
        {confirmingJoin && noticeLine}
      </div>
      {!confirmingJoin && noticeLine}
    </section>
  )
}

/**
 * A shared review the worker cannot offer yet (Codex's release-request `.notice`): one line in the page's words, with
 * the worker's own sentence (shared-reviews.mjs, English) folded under Details, whole (G17, fix round R1). It took a
 * box in the lead's place before.
 */
function SharedCheckUnavailable({ request }: { request: Request }) {
  useI18n()
  if (request.review?.available !== false) return null
  return (
    <Req ids={['R13.7']}>
      <div role="status" data-shared-check-unavailable="" className="space-y-1 rounded-r-lg border-l-3 border-attention-foreground bg-attention px-3.75 py-2.5 text-sm text-attention-foreground">
        <p className="flex items-start gap-2"><CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{t('Checking this shared version is unavailable until its evidence has synced.')}</p>
        <FailureDetails cause={request.review.message} />
      </div>
    </Req>
  )
}

/**
 * "Move to a focus area" (c-request-detail-move-to): puts the request in another area or Other, as the owner's
 * placement (a refresh never overrides it). A searchable list (G15, 31 areas on real data), grouped as the review drew
 * it: the owner's kept areas, then suggested ones, then Other, with a count. A second pick while one move is saving
 * does nothing.
 */
function MoveTo({ request, changes }: { request: Request; changes: FocusChanges }) {
  useI18n()
  const { focusAreas } = useWorkModel()
  const current = resolveFocusAreaId(request.focusAreaId, focusAreas)
  const targets = focusAreas.filter((area) => isPlaceableFocusArea(area) && area.id !== current)
  // Nowhere to move it, or no conversation to file the move under: the worker would refuse, so there is no control.
  if (targets.length === 0 && current === OTHER_FOCUS_AREA_ID) return null
  if (request.canMoveFocus === false) return null
  const choice = (focusAreaId: string, name: string) => ({ value: focusAreaId, label: name, searchWords: [name] })
  const groups = [
    { heading: t('Your focus areas'), choices: targets.filter((area) => area.status === 'kept').map((area) => choice(area.id, area.name)) },
    { heading: t('Suggested'), choices: targets.filter((area) => area.status === 'suggested').map((area) => choice(area.id, area.name)) },
    { choices: current === OTHER_FOCUS_AREA_ID ? [] : [choice(OTHER_FOCUS_AREA_ID, t('Other'))] },
  ]
  const count = groups.reduce((sum, group) => sum + group.choices.length, 0)
  return (
    <Req ids={['R16.6']}>
      <SearchablePicker trigger={<span className="inline-flex items-center gap-1.5"><FolderInputIcon aria-hidden="true" className="size-4" />{changes.saving ? t('Moving…') : t('Move to a focus area')}</span>}
        groups={groups} onChoose={(focusAreaId) => { changes.apply({ action: 'move-request', requestId: request.id, focusAreaId }) }}
        searchPlaceholder={t('Find a focus area')} nothingFound={t('No focus area matches.')} cannotChoose={changes.saving}
        countLine={count === 1 ? interpolate(t('{count} area'), { count }) : interpolate(t('{count} areas · type to narrow'), { count })} />
    </Req>
  )
}

/**
 * The page's foot (Codex's footer links): "Move to a focus area", the last move with its Undo (focus-changes.tsx), and
 * "Request history", which opens the steps and the narrative the last memory review wrote (the drawer's "Build story").
 */
function RequestFoot({ request }: { request: Request }) {
  useI18n()
  // The shared save: a second pick while one move is saving does nothing, and the move shows with Undo.
  const changes = useFocusChanges(`request:${request.id}`)
  const history = request.story.length > 0 || !!request.storyNarrative
  return (
    <footer data-request-foot="" className="border-t border-border pt-3.5">
      <Collapsible className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {/* Sample fixtures change in memory; live requests save as my-focus rows. */}
          <MoveTo request={request} changes={changes} />
          {history && (
            <CollapsibleTrigger asChild>
              <Button variant="link" size="sm" data-request-history="" className="h-auto gap-1.5 px-1 text-base md:not-pointer-coarse:min-h-9"><HistoryIcon aria-hidden="true" />{t('Request history')}</Button>
            </CollapsibleTrigger>
          )}
        </div>
        <FocusChangeBar changes={changes} />
        {history && (
          <Req ids={['R7.2', 'R3.2']}>
            <CollapsibleContent className="space-y-3">
              {request.storyNarrative && <ChainOfThoughtSummary>{request.storyNarrative}</ChainOfThoughtSummary>}
              {request.story.length > 0 && <ChainOfThoughtSteps steps={request.story} />}
            </CollapsibleContent>
          </Req>
        )}
      </Collapsible>
    </footer>
  )
}

// ---------- The head ----------

/** One step of a crumb trail: its words and where it goes (a real address; a plain press moves in the page). */
interface CrumbStep { label: string; href: string; onPress: () => void }

/** A crumb trail (Codex's `.crumbs`, built on the shared Breadcrumb): each step a real link one press back. */
function Crumbs({ steps }: { steps: CrumbStep[] }) {
  return (
    <Breadcrumb data-request-crumb="">
      <BreadcrumbList>
        {steps.flatMap((step, index) => [
          ...(index > 0 ? [<BreadcrumbSeparator key={`separator-${index}`} />] : []),
          <BreadcrumbItem key={index}><BreadcrumbLink href={step.href} onClick={placeLinkPress(step.onPress)} className="[overflow-wrap:anywhere]">{step.label}</BreadcrumbLink></BreadcrumbItem>,
        ])}
      </BreadcrumbList>
    </Breadcrumb>
  )
}

/**
 * Where the request sits, as crumb steps (live/request-page.ts requestPlacement; Codex D07: the same whichever page it
 * was opened from): Focus areas, its area, and its sub focus when the area shows it as a card; Focus areas and Other;
 * or, while it is not sorted yet, Requests and "Not sorted yet", Requests' list of the requests no area holds yet, where
 * it is listed (its open or its closed ones, as it is).
 */
function usePlacementSteps(request: Request): CrumbStep[] {
  const { t } = useI18n()
  const { focusAreas, requests } = useWorkModel()
  const placement = requestPlacement(request, focusAreas, requests)
  const areaId = placement.kind === 'area' ? placement.area.id : OTHER_FOCUS_AREA_ID
  const subId = placement.kind === 'area' ? placement.subFocus?.id ?? null : null
  const focusHref = usePageHref('focus')
  const requestsHref = usePageHref('requests')
  const notSorted = { area: NOT_SORTED_AREA, status: null, closed: request.closed === true }
  const notSortedHref = useRequestsHref(notSorted)
  const areaHref = useFocusHref(areaId)
  const subHref = useFocusHref(areaId, subId)
  const { goToPage, goToFocus, showRequests } = useStore.getState()
  if (placement.kind === 'not-sorted') return [
    { label: t(myWorkPlace('requests').label), href: requestsHref, onPress: () => goToPage('requests') },
    { label: t(NOT_SORTED_YET_LABEL), href: notSortedHref, onPress: () => showRequests(notSorted) },
  ]
  const steps: CrumbStep[] = [{ label: t(myWorkPlace('focus').label), href: focusHref, onPress: () => goToPage('focus') }]
  steps.push({ label: placement.kind === 'area' ? placement.area.name : t('Other'), href: areaHref, onPress: () => goToFocus(areaId) })
  if (subId !== null && placement.kind === 'area' && placement.subFocus) steps.push({ label: placement.subFocus.name, href: subHref, onPress: () => goToFocus(areaId, { sub: subId }) })
  return steps
}

/** The step back to the request itself, from one of its doors. */
function useRequestStep(request: Request): CrumbStep {
  const { t } = useI18n()
  const hrefOf = useRequestPartHref()
  return { label: requestTitle(request, t), href: hrefOf(null), onPress: () => useStore.getState().showRequestPart(null) }
}

/**
 * Where a person came back from, within the same request (App.tsx says so): one of its doors, back on the request, or
 * one of its sessions, back on its Conversation. Focus then returns to that door or that session's row.
 */
export type ReturnedFrom = { door: RequestPart } | { session: string }

/**
 * How the request's pages arrived (App.tsx says so): `arrivedByAMove`, by a move in the page (a row, a door, a session,
 * Back), when their heading takes focus as it draws, not on the page's first draw (a reload, an address opened), where
 * focus stays where the browser puts it; and `returnedFrom`, the door or session a move came back from.
 */
const Arrival = createContext<{ arrivedByAMove: boolean; returnedFrom: ReturnedFrom | null }>({ arrivedByAMove: false, returnedFrom: null })

/** The control a person came back from, where the page shown draws it (a session's row folded away is not drawn). */
function controlReturnedTo(returnedFrom: ReturnedFrom): HTMLElement | null {
  const selector = 'door' in returnedFrom ? `[data-request-door="${CSS.escape(returnedFrom.door)}"]` : `[data-session-row="${CSS.escape(returnedFrom.session)}"]`
  return document.querySelector<HTMLElement>(selector)
}

/**
 * A page's h1 on the request's pages: the view's heading (`data-view-heading`). After a move in the page, the control
 * pressed went with the page it sat in (a list's row, a door, a session's row), so focus would fall to the page body
 * (WCAG 2.4.3): this heading takes it as it draws, so a screen reader hears where it now is; also after the page's code
 * or its detail arrives later than the move. Back from a door or a session, the door or the session's row it came back
 * from takes it instead, where the page draws it, so the next Tab carries on from there (quality finding L1). Never over
 * a control the person already moved to, and without scrolling: the window stays where the move put it.
 */
function PageTitle({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const { arrivedByAMove, returnedFrom } = useContext(Arrival)
  useEffect(() => {
    const focused = document.activeElement
    if (!arrivedByAMove || (focused !== null && focused !== document.body)) return
    ;((returnedFrom ? controlReturnedTo(returnedFrom) : null) ?? heading.current)?.focus({ preventScroll: true })
  }, [arrivedByAMove, returnedFrom])
  return <h1 ref={heading} tabIndex={-1} data-view-heading="" className={cn('rounded-sm text-page-title-phone [overflow-wrap:anywhere] md:text-page-title', muted && 'text-muted-foreground', FOCUS_FROM_CODE_CLASS_NAME)}>{children}</h1>
}

/**
 * The request's own head: its crumbs, which say where it sits (its area, Other, or "Not sorted yet" until a refresh
 * places it: R16.5), its plain name (Claude D05: never its prompt) and its summary, whole.
 */
function RequestHead({ request }: { request: Request }) {
  const { t } = useI18n()
  const steps = usePlacementSteps(request)
  const summary = request.summary ?? request.resolvesTo?.summary
  return (
    <Req ids={['R3.6', 'R2.6', 'R16.5']}>
      <header data-request-head="" className="space-y-3 md:space-y-3.5">
        <Crumbs steps={steps} />
        <PageTitle muted={!(request.title ?? request.resolvesTo?.title)}>{requestTitle(request, t)}</PageTitle>
        {summary && <LeadLine data-request-summary="" className="max-w-reading">{summary}</LeadLine>}
      </header>
    </Req>
  )
}

/** A door's head (Codex's door pages): its crumbs (`steps`), its name and the line under it. */
function PartHead({ steps, title, lead }: { steps: CrumbStep[]; title: string; lead?: ReactNode }) {
  return (
    <header data-request-head="" className="space-y-3 md:space-y-3.5">
      <Crumbs steps={steps} />
      <PageTitle>{title}</PageTitle>
      {lead && <LeadLine>{lead}</LeadLine>}
    </header>
  )
}

/** The crumbs over a door: where the request sits, its nearest step, then the request itself (Codex's door pages). */
function useDoorSteps(request: Request): CrumbStep[] {
  const placement = usePlacementSteps(request)
  return [placement[placement.length - 1], useRequestStep(request)]
}

// ---------- The request ----------

/**
 * The request (Codex's `working-request`, `release-request`, `sweep-request`, `telemetry-request`): its head, its state
 * and stage on one line, the lead box with its details beside it (on a phone, folded after the doors), the doors, the
 * join suggestion when there is one, its open follow-ups, the line about a shared check, and the foot.
 */
function RequestOverview({ request }: { request: Request }) {
  useI18n()
  const detailsId = useId()
  const percent = reviewedPercent(request)
  // A shipped request's stage is Shipped (live/status-normalization.ts presentStatus), which would only say its state again.
  const stageShown = request.state !== 'shipped'
  return (
    <div data-request-part="request" className="space-y-6 md:space-y-8">
      <RequestHead request={request} />
      <div className="grid items-start gap-4 md:grid-cols-request md:gap-8">
        <div className="space-y-3.5">
          <Req ids={['R5.5', 'R6.2']}>
            <p data-request-state={request.state} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
              <StateWords state={request.state} />
              {stageShown && <>
                <span aria-hidden="true" className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">{t(request.stage)}</span>
              </>}
            </p>
          </Req>
          <LeadBox request={request} />
          <CheckAction key={request.id} request={request} />
        </div>
        {/* From the md breakpoint the details sit beside the lead box; under it they fold after the doors (below). The
            stylesheet's breakpoint decides which shows, so the page never types it. */}
        <aside aria-labelledby={detailsId} className="hidden border-l border-border pl-6 md:block">
          <h2 id={detailsId} className="mb-1 text-aside-title">{t('Request details')}</h2>
          <RequestFacts request={request} />
        </aside>
      </div>
      <RequestDoors request={request} />
      <Collapsible className="md:hidden">
        <CollapsibleTrigger asChild>
          <Button variant="link" size="sm" data-request-facts-fold="" className="h-auto gap-1.5 px-1 text-base">
            {percent ? interpolate(t('Request details · {percent}'), { percent }) : t('Request details')}<ChevronRightIcon aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-2"><RequestFacts request={request} /></CollapsibleContent>
      </Collapsible>
      <SuggestionAction key={`suggestion:${request.id}`} request={request} />
      <OpenFollowUps request={request} />
      <SharedCheckUnavailable request={request} />
      <RequestFoot request={request} />
    </div>
  )
}

// ---------- Deliverables ----------

/**
 * Deliverables (`?part=deliverables`, Codex's `release-deliverables`, `sweep-deliverables`; D08): the images its
 * records link, each with whether the agent read it, then one list of what it made that a person opens (files,
 * documents, pages, PRs and links; never its branches or commits, which are Records'), and "Add a deliverable to Review
 * Stack".
 */
function DeliverablesPart({ request }: { request: Request }) {
  const { t } = useI18n()
  const steps = useDoorSteps(request)
  const deliverables = deliverablesOf(request)
  const images = requestImages(request)
  return (
    <div data-request-part="deliverables" className="space-y-5 md:space-y-6">
      <PartHead steps={steps} title={t('Deliverables')}
        lead={interpolate(t(deliverables.length === 1 ? '{count} work product from this request.' : '{count} work products from this request.'), { count: deliverables.length })} />
      <Req ids={['R5.10', 'R5.12']}>
        <div className="space-y-4">
          {images && <ObsMediaStrip media={images} title={requestTitle(request, t)} />}
          {deliverables.length === 0 ? <p className="text-sm text-muted-foreground">{t('No deliverables yet.')}</p> : <DeliverableList products={deliverables} />}
          <AddProductToReview request={request} />
        </div>
      </Req>
    </div>
  )
}

// ---------- Records ----------

/** The first records shown; older ones fold under "N earlier records" (§3: granular content is small and not the focus). */
const RECENT_RECORDS = 5

/**
 * The longer of the two record lists ("N earlier records") scrolls in a box past 24rem: a 1440×900 screen shows about
 * 800px of page under the bar, so the box takes under half of it and the page's own scroll stays in reach. The newest
 * five are never boxed (c-request-detail-records: the mockup shows them whole).
 */
const EARLIER_RECORDS_BOX = 'max-h-96'

/**
 * The records (c-request-detail-records, c-ai-queue): each row has its mark at a fixed size (work a dot, a saved memory
 * a check), its time in a monospace column at the left, its words wrapping in full, and its kind as a word in a small
 * chip. A record's images are in Deliverables' one image strip, so a row counts them instead of drawing them again. A
 * long list scrolls in its box, with a caption that says so (M312).
 */
function Records({ records, boxed = false }: { records: Request['granular']; boxed?: boolean }) {
  return (
    <QueueList className={boxed ? EARLIER_RECORDS_BOX : 'max-h-none'} scrollRegionLabel={t('Latest records')}
      overflowCaption={interpolate(t('{count} records · scroll to read them all'), { count: records.length })}>
      {records.map((record, index) => (
        // On a phone the kind chip goes under the words, so the words keep the row's width; in a box, rows step in
        // from its edge.
        <QueueItem key={`${index}-${record.text}`} data-record-kind={record.kind}
          className="grid grid-cols-[1rem_auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-none border-b border-border/70 px-0 py-2.5 last:border-b-0 hover:bg-transparent in-data-overflowing:px-2.5 sm:grid-cols-[1rem_auto_minmax(0,1fr)_auto]">
          <QueueItemIndicator completed={record.kind === 'memory'}
            className={cn('justify-self-center border-0', record.kind === 'memory' ? 'mt-0.5 flex size-3.5 items-center justify-center bg-muted-foreground text-card' : 'mt-1.5 size-2 bg-muted-foreground')}>
            {record.kind === 'memory' && <CheckIcon aria-hidden="true" className="size-2.5 stroke-3" />}
          </QueueItemIndicator>
          {/* 8.5ch: the longest short time the mapper writes, "12:59 pm", is 8 characters, each 1ch in the mono face, so
              8ch is exactly its width (66.5px of the column's 70.7px at the 17px root, measured); the half character
              keeps it on one line. A Chinese or Korean time is wider (its half-day word is two characters of about 1.7ch
              each) and wraps inside the column, whole: nothing in it is ever cut (fix round R4, request-card-parts test). */}
          <RecordedTime iso={record.atIso} words={record.at} form="time-or-day" className="mono-number w-[8.5ch] text-[0.8125rem] leading-5 text-muted-foreground" />
          <QueueItemContent className="text-sm leading-5 text-foreground/90">
            {record.text}
            {record.media && <> <MediaCountBadge media={record.media} /></>}
          </QueueItemContent>
          <Badge variant="outline" className="col-start-3 justify-self-start font-normal sm:col-start-auto sm:justify-self-auto">{record.kind === 'memory' ? t("memory") : t("work")}</Badge>
        </QueueItem>
      ))}
    </QueueList>
  )
}

/**
 * One of Records' folds past its first screen (decision G5): the shared fold row, with its count at the right, under
 * an h2. Closed, it draws nothing inside.
 */
function RecordsFold({ title, count, children }: { title: string; count?: ReactNode; children: ReactNode }) {
  return (
    <Collapsible>
      <h2><CollapsibleFoldTrigger count={count}>{title}</CollapsibleFoldTrigger></h2>
      <CollapsibleContent className="pt-3 pb-1">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Each source record's kind in the reader's language, before its title in Sources (the mapper sent these as English
 * words in the title, "Observation: …"). Each entry words its own literal text, so the catalog test sees it; a new kind
 * fails the typecheck until it has words here.
 */
const EVIDENCE_KIND_WORDS: Record<EvidenceKind, () => string> = {
  prompt: () => t('Your prompt'),
  'work-state': () => t('Work state'),
  observation: () => t('Observation'),
  summary: () => t('Session summary'),
  session: () => t('Session'),
  record: () => t('Record'),
}

/** A source record's line: its kind's words and its title (an older worker's title that names no kind shows as sent). */
function sourceRecordWords(source: Request['evidence'][number]): string {
  const shown = evidenceShown(source)
  return shown.kind === null ? shown.title : interpolate(t('{kind}: {title}'), { kind: EVIDENCE_KIND_WORDS[shown.kind](), title: shown.title })
}

/** Workstreams' count: tasks done of all, or how many workstreams when none lists a task. */
function workstreamsCount(workstreams: Request['workstreams']): string {
  const tasks = workstreams.flatMap((stream) => stream.tasks)
  if (tasks.length > 0) return interpolate(t('{done} of {total} done'), { done: tasks.filter((task) => task.done).length, total: tasks.length })
  return interpolate(workstreams.length === 1 ? t('{count} workstream') : t('{count} workstreams'), { count: workstreams.length })
}

/**
 * Records (`?part=records`, Codex's `release-records`, `sweep-records`, `working-records`; D08): the work-state updates
 * and observations, newest first, the first five whole and the rest folded; then, folded, the sources it came from, its
 * workstreams with their tasks, and "Repository" with its branches and commits, each one row (Claude D12: they are out of
 * the main list).
 */
function RecordsPart({ request }: { request: Request }) {
  const { t } = useI18n()
  const steps = useDoorSteps(request)
  const headingId = useId()
  const recent = request.granular.slice(0, RECENT_RECORDS)
  const earlier = request.granular.slice(RECENT_RECORDS)
  const repository = repositoryOf(request)
  return (
    <div data-request-part="records" className="space-y-5 md:space-y-6">
      <PartHead steps={steps} title={t('Records')} lead={requestTitle(request, t)} />
      <Req ids={['R3.5']}>
        <section aria-labelledby={headingId} className="space-y-2">
          <div className="flex items-baseline justify-between gap-4 border-b border-border pb-2">
            <h2 id={headingId} className="text-section-title-phone md:text-section-title">{t('Latest records')}</h2>
            <span className="text-sm text-muted-foreground tabular">{recordsCountWords(request)}</span>
          </div>
          {recordsMayBeCut(request) && <p data-records-at-limit="" className="text-sm text-muted-foreground">{t('A request keeps only its newest records, so older ones aren’t listed here.')}</p>}
          {recent.length === 0 ? <p className="text-sm text-muted-foreground">{t('No records yet.')}</p> : <Records records={recent} />}
          {earlier.length > 0 && (
            <Collapsible>
              <CollapsibleFoldTrigger className="mt-2">{interpolate(earlier.length === 1 ? t('{count} earlier record') : t('{count} earlier records'), { count: earlier.length })}</CollapsibleFoldTrigger>
              <CollapsibleContent className="pt-2"><Records records={earlier} boxed /></CollapsibleContent>
            </Collapsible>
          )}
        </section>
      </Req>
      <div className="space-y-2">
        {request.evidence.length > 0 && (
          <Req ids={['R2.2', 'R5.11']}>
            <RecordsFold title={t('Sources')} count={interpolate(request.evidence.length === 1 ? t('{count} source') : t('{count} sources'), { count: request.evidence.length })}>
              <ul className="space-y-1">
                {request.evidence.map((source) => (
                  <li key={source.href === '#' ? source.title : source.href}>
                    <ProductLink href={source.href} className="flex touch-target-size items-center gap-2 text-sm text-muted-foreground md:not-pointer-coarse:min-h-9"><FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />{sourceRecordWords(source)}</ProductLink>
                  </li>
                ))}
              </ul>
            </RecordsFold>
          </Req>
        )}
        {request.workstreams.length > 0 && (
          <Req ids={['R3.4']}>
            <RecordsFold title={t('Workstreams')} count={workstreamsCount(request.workstreams)}>
              <div className="divide-y divide-border/70">
                {request.workstreams.map((stream, index) => (
                  <Task key={`${index}-${stream.title}`} defaultOpen={false} className="py-0.5">
                    {/* A title or name that is not recorded is worded here, in the reader's language. */}
                    <TaskTrigger title={recordedWorkstreamTitle(stream.title) ?? t('Supporting work')} done={stream.tasks.filter((task) => task.done).length} total={stream.tasks.length} />
                    <TaskContent className="pb-3">
                      {openTasksFirst(stream.tasks).map((task, taskIndex) => <TaskItem key={`${taskIndex}-${task.name}`} done={task.done}>{recordedTaskName(task.name) ?? t('Untitled task')}</TaskItem>)}
                    </TaskContent>
                  </Task>
                ))}
              </div>
            </RecordsFold>
          </Req>
        )}
        {repository.length > 0 && (
          <RecordsFold title={t('Repository')} count={countsByKind(repository)}>
            <DeliverableList products={repository} />
          </RecordsFold>
        )}
      </div>
    </div>
  )
}

// ---------- Conversation ----------

/** A session's identity under its name: its tool, its short id, and its time when one is recorded. */
function SessionIdentity({ conversation, conversations }: { conversation: Conversation; conversations: Request['conversations'] }) {
  const { t } = useI18n()
  const naming = conversationNaming(conversation, conversations)
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span>{conversationToolWords(conversation.tool, t)}</span>
      <span aria-hidden="true">·</span>
      <span className="font-mono">{naming.idChip}</span>
      {conversation.at !== TIME_NOT_RECORDED && <><span aria-hidden="true">·</span><RecordedTime iso={conversation.atIso} words={conversation.at} /></>}
    </span>
  )
}

/** One session to choose (Codex's `.listrow`): its saved title or "{tool} conversation", its identity under it, and the arrow. */
function SessionRow({ conversation, conversations }: { conversation: Conversation; conversations: Request['conversations'] }) {
  const hrefOf = useRequestPartHref()
  const key = conversationKey(conversation)
  return (
    <a href={hrefOf('conversation', key)} data-session-row={key} onClick={placeLinkPress(() => useStore.getState().showRequestPart('conversation', key))}
      className="flex min-h-16 w-full items-center gap-3 rounded-sm px-1 py-3.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 md:gap-4">
      <span className="min-w-0 flex-1">
        <span className="block text-row-title [overflow-wrap:anywhere]">{namedInPageLanguage(conversationNaming(conversation, conversations))}</span>
        <span className="mt-1 block text-sm text-muted-foreground"><SessionIdentity conversation={conversation} conversations={conversations} /></span>
      </span>
      <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
    </a>
  )
}

/** Sessions as rows under one hairline each. */
function SessionRows({ sessions, conversations }: { sessions: Conversation[]; conversations: Request['conversations'] }) {
  return (
    <ul className="divide-y divide-border border-t border-border">
      {sessions.map((conversation) => <li key={conversationKey(conversation)}><SessionRow conversation={conversation} conversations={conversations} /></li>)}
    </ul>
  )
}

/** Whether a session matches the find box's words: its name as shown, its short id or its whole session id. */
function sessionMatches(conversation: Conversation, conversations: Request['conversations'], words: string): boolean {
  const naming = conversationNaming(conversation, conversations)
  const needle = words.trim().toLocaleLowerCase()
  return [namedInPageLanguage(naming), naming.idChip, conversation.conversationSessionId].some((text) => text.toLocaleLowerCase().includes(needle))
}

/**
 * Conversation (`?part=conversation`, Codex's `sweep-conversations`; D09): choose the session before writing a reply.
 * A find box (name or id), then, when the request's newest record names one of its sessions, that session first,
 * labelled "Session linked to the latest work update" (live/request-page.ts latestUpdateSession: never guessed from the
 * list's order), then the sessions with a saved title, and the rest folded under "{count} other sessions without a
 * saved title" ("{count} sessions without a saved title" when no session shows above them). Words in the find box list
 * every match.
 */
function ConversationPart({ request }: { request: Request }) {
  const { t } = useI18n()
  const steps = useDoorSteps(request)
  const [words, setWords] = useState('')
  const hrefOf = useRequestPartHref()
  const { conversations } = request
  const latest = latestUpdateSession(request)
  const rest = conversations.filter((conversation) => conversation !== latest)
  const titled = rest.filter((conversation) => conversationNaming(conversation, conversations).recordedTitle !== null)
  const untitled = rest.filter((conversation) => conversationNaming(conversation, conversations).recordedTitle === null)
  const searching = words.trim() !== ''
  const matches = searching ? conversations.filter((conversation) => sessionMatches(conversation, conversations, words)) : []
  const lead = conversations.length === 0 ? t('No session is linked to this request yet.')
    : conversations.length === 1 ? t('Choose the linked session to open or reply.')
      : interpolate(t('Choose one of the {count} linked sessions to open or reply.'), { count: conversations.length })
  return (
    <div data-request-part="conversation" className="space-y-5 md:space-y-6">
      <PartHead steps={steps} title={t('Conversation')} lead={lead} />
      <Req ids={['R2.5', 'R2.2']}>
        <div className="space-y-4">
          {conversations.length > 0 && <FindBox label={t('Find a session by name or ID')} words={words} onWords={setWords} />}
          {searching ? (
            matches.length === 0
              ? <p className="text-sm text-muted-foreground">{interpolate(t('No session matches “{words}”.'), { words: words.trim() })}</p>
              : <SessionRows sessions={matches} conversations={conversations} />
          ) : (
            <>
              {latest && (
                <section data-latest-session={conversationKey(latest)} className="space-y-1.5 rounded-xl border border-border bg-card px-4.5 py-4 shadow-panel md:px-7 md:py-5.5">
                  <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><FileTextIcon aria-hidden="true" className="size-4 shrink-0" />{t('Session linked to the latest work update')}</p>
                  <h2 className="text-panel-title-phone [overflow-wrap:anywhere] md:text-panel-title">{namedInPageLanguage(conversationNaming(latest, conversations))}</h2>
                  <p className="text-muted-foreground"><SessionIdentity conversation={latest} conversations={conversations} /></p>
                  <QuietLink href={hrefOf('conversation', conversationKey(latest))} onPress={() => useStore.getState().showRequestPart('conversation', conversationKey(latest))} className="text-base">
                    {t('Open this conversation')}<ArrowRightIcon aria-hidden="true" />
                  </QuietLink>
                </section>
              )}
              {titled.length > 0 && <SessionRows sessions={titled} conversations={conversations} />}
              {untitled.length > 0 && (
                <Collapsible>
                  <CollapsibleFoldTrigger data-untitled-sessions="">{interpolate(latest || titled.length > 0
                    ? (untitled.length === 1 ? t('{count} other session without a saved title') : t('{count} other sessions without a saved title'))
                    : (untitled.length === 1 ? t('{count} session without a saved title') : t('{count} sessions without a saved title')), { count: untitled.length })}</CollapsibleFoldTrigger>
                  <CollapsibleContent className="pt-2"><SessionRows sessions={untitled} conversations={conversations} /></CollapsibleContent>
                </Collapsible>
              )}
            </>
          )}
        </div>
      </Req>
    </div>
  )
}

/**
 * One session (`?part=conversation&session=<key>`, Codex's `sweep-session`, `working-conversation`; D09): its name, its
 * identity, the owner's own words in this request, whole and as written, line breaks and code kept, up to the worker's
 * own cut (no worker records which prompt belongs to which session, so they are the request's), then the one reply box, named for where the reply goes ("Reply to {name} in {tool}"), with
 * Send, Open in its app, Copy resume command and the folder it runs in (components/conversation-continue.tsx, mounted
 * only here). Only the page this computer's worker serves can continue a conversation; elsewhere no box is drawn.
 */
function SessionView({ request, conversation }: { request: Request; conversation: Conversation }) {
  const { t } = useI18n()
  const canReply = useStore((state) => state.conversationContinuationSource() !== null)
  const conversationHref = useRequestPartHref()('conversation')
  const requestStep = useRequestStep(request)
  const wordsId = useId()
  const replyId = useId()
  const naming = conversationNaming(conversation, request.conversations)
  const name = namedInPageLanguage(naming)
  const tool = conversationToolWords(conversation.tool, t)
  const steps = [requestStep, { label: t('Conversation'), href: conversationHref, onPress: () => useStore.getState().showRequestPart('conversation') }]
  return (
    <div data-request-part="session" data-session={conversationKey(conversation)} className="space-y-5 md:space-y-7">
      <PartHead steps={steps} title={name} lead={<SessionIdentity conversation={conversation} conversations={request.conversations} />} />
      {request.prompts.length > 0 && (
        <Req ids={['R2.2']}>
          <section aria-labelledby={wordsId} data-session-words="" className="space-y-3 rounded-xl border border-border bg-card px-4.5 py-4 shadow-panel md:px-7 md:py-5.5">
            <h2 id={wordsId} className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><QuoteIcon aria-hidden="true" className="size-4 shrink-0" />{t('Your words in this request')}</h2>
            <ul className="space-y-3">
              {request.prompts.map((prompt, index) => (
                <li key={`${index}-${prompt.at}`}>
                  {/* As written: its line breaks, and a code block's indentation, kept (live/to-work-model.ts promptQuote). */}
                  <blockquote className="border-l-2 border-goal-border pl-3.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{prompt.quote}</blockquote>
                  {prompt.at !== TIME_NOT_RECORDED && <p className="mt-1 pl-4 text-xs text-muted-foreground mono-number">{displayTime(formatPromptTime(prompt.at))}</p>}
                </li>
              ))}
            </ul>
          </section>
        </Req>
      )}
      {canReply && (
        <section aria-labelledby={replyId} data-session-reply="" className="space-y-3">
          {/* Where the reply goes: its saved title, or, without one, its short id (its name would only repeat the tool). */}
          <h2 id={replyId} className="text-section-title-phone [overflow-wrap:anywhere] md:text-section-title">{naming.recordedTitle !== null
            ? interpolate(t('Reply to {name} in {tool}'), { name, tool }) : interpolate(t('Reply to session {id} in {tool}'), { id: naming.idChip, tool })}</h2>
          {/* The chip tells it from the other sessions listed with it, as its row did (conversationNaming). */}
          <ConversationContinue platform={conversation.platform} conversationSessionId={conversation.conversationSessionId} toolName={conversation.tool}
            conversationTitle={conversation.title} anotherConversationHasTheSameTitle={naming.idChip !== conversationIdChip(conversation.conversationSessionId, false)} />
        </section>
      )}
    </div>
  )
}

// ---------- Reading the detail ----------

/** How long a failed read waited, in words: the slow-worker state said nothing of it (page-05 F timeout-feedback). */
function waitedWords(waitedMs: number): string {
  const seconds = Math.round(waitedMs / 1000)
  if (seconds < 1) return t('The worker answered in under a second.')
  return interpolate(seconds === 1 ? t('Waited {seconds} second for the worker.') : t('Waited {seconds} seconds for the worker.'), { seconds })
}

/**
 * While the request's detail is read (D b18 M 373: a wait shows the page's shape, not a lone ring): the request's head
 * as the list had it, the words said once, and the shapes of the lead box and the doors, hidden from screen readers.
 * The shapes are still: only the status line's words say it is loading.
 */
function RequestLoading({ request }: { request: Request }) {
  const { t } = useI18n()
  return (
    <div data-request-loading="" className="space-y-6 md:space-y-8">
      <RequestHead request={request} />
      <div aria-busy="true" className="space-y-4">
        <p role="status" className="text-sm text-muted-foreground">{t('Loading request detail…')}</p>
        <Skeleton className="h-28 w-full rounded-xl motion-safe:animate-none md:w-2/3" />
        <div aria-hidden="true" className="grid gap-2.25 md:grid-cols-3 md:gap-3">
          {[0, 1, 2].map((door) => <Skeleton key={door} className="h-14 rounded-xl motion-safe:animate-none md:h-28 md:rounded-2xl" />)}
        </div>
      </div>
    </div>
  )
}

/**
 * The detail could not be read (G17): plain words, how long it waited, the raw cause folded under Details in monospace,
 * and Try again. The request's head as the list had it stays above it.
 */
function RequestDetailFailure({ request, cause, waitedMs, onTryAgain }: { request: Request; cause: string; waitedMs?: number; onTryAgain: () => void }) {
  const { t } = useI18n()
  return (
    <div className="space-y-6 md:space-y-8">
      <RequestHead request={request} />
      <Alert variant="destructive" role="alert">
        <AlertTitle>{t('Could not load this request’s details.')}</AlertTitle>
        <AlertDescription>
          {waitedMs !== undefined && <p className="tabular">{waitedWords(waitedMs)}</p>}
          <FailureDetails cause={cause} />
        </AlertDescription>
        <AlertAction><Button variant="outline" onClick={onTryAgain}>{t('Try again')}</Button></AlertAction>
      </Alert>
    </div>
  )
}

// ---------- The page ----------

/**
 * A request's page and its doors (`?request=`, `&part=`, `&session=`). Real requests come as a compact summary, so the
 * page reads the detail of the version it has (lib/use-request-detail.ts: a newer version keeps the detail read before
 * it on screen, with its read's failure beside it), showing the page's shape meanwhile. A session the request does not
 * list reads as none: its Conversation shows, and the address drops it in place. `arrivedByAMove`: the page came by a
 * move in the page, so its heading takes focus as it draws (PageTitle); `returnedFrom`: the door or session it came back
 * from, which takes focus instead.
 */
export function RequestPage({ request, arrivedByAMove = false, returnedFrom = null }: { request: Request; arrivedByAMove?: boolean; returnedFrom?: ReturnedFrom | null }) {
  const { t } = useI18n()
  const arrival = useMemo(() => ({ arrivedByAMove, returnedFrom }), [arrivedByAMove, returnedFrom])
  const read = useRequestDetail(request)
  const part = useStore((state) => state.view.requestPart)
  const sessionKey = useStore((state) => state.view.requestSession)
  const loaded = read.loaded
  const session = loaded && part === 'conversation' ? sessionOf(loaded, sessionKey) : null
  const unknownSession = loaded !== null && part === 'conversation' && sessionKey !== null && session === null
  useEffect(() => { if (unknownSession) useStore.getState().showRequestPart('conversation', null, { replace: true }) }, [unknownSession])
  if (!loaded) {
    return (
      <Arrival.Provider value={arrival}>
        {read.failure
          ? <RequestDetailFailure request={request} cause={read.failure.message} waitedMs={read.failure.waitedMs ?? undefined} onTryAgain={read.tryAgain} />
          : <RequestLoading request={request} />}
      </Arrival.Provider>
    )
  }
  const newerVersionFailure = read.newerVersionReadFailure !== null && (
    <Alert variant="destructive" role="alert">
      <AlertTitle>{t('Could not load the newest version of this request. This is the version read before it.')}</AlertTitle>
      <AlertDescription><FailureDetails cause={read.newerVersionReadFailure} /></AlertDescription>
      <AlertAction><Button variant="outline" onClick={read.tryAgain}>{t('Try again')}</Button></AlertAction>
    </Alert>
  )
  const shown = part === 'deliverables' ? <DeliverablesPart request={loaded} />
    : part === 'records' ? <RecordsPart request={loaded} />
      : part === 'conversation' ? (session ? <SessionView request={loaded} conversation={session} /> : <ConversationPart request={loaded} />)
        : <RequestOverview request={loaded} />
  return <Arrival.Provider value={arrival}><div data-request-page={loaded.id} className="space-y-5">{newerVersionFailure}{shown}</div></Arrival.Provider>
}
