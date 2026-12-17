// My Rules (design pass Phase 10; Codex D10, Claude D13, D15, D16): how the owner wants work done, as one page with three
// tabs (live/rules-page.ts RULES_TABS), each its own address (`?view=rules&tab=`). In use: the rules that apply today,
// one row each under its scope, off rules last; a row opens in place to its When and Then, its switch, Edit, who set it
// and why. Suggestions: one learned rule at a time with its scope, how often it was said and one quote, then Approve,
// Edit first and Reject; every decision made while the tab is shown keeps its result line with Undo, and Up next waits
// beside it.
// Dismissed: the rules the owner rejected, each with Undo. Under each tab, quiet links open the rules file's preview
// (and, on Suggestions, what the strength bars mean). The right rail is gone: its file card is the preview, its learning
// run numbers are on Machine and sync (Phase 4), and where an edit is saved is said by each save's own line.
import { recordedTimeWords } from '@/lib/display-time'
import { getLocale, t, useI18n, interpolate } from '@/lib/i18n'
import { uiMessage, renderUiMessage, type UiMessage } from '../../../ui-message'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRightIcon, BookMarkedIcon, CheckIcon, ChevronRightIcon, CircleCheckIcon, CircleXIcon, CopyIcon, FileTextIcon, ListFilterIcon, MergeIcon, PencilIcon, PlusIcon, RefreshCwIcon, Undo2Icon, XIcon, type LucideIcon } from 'lucide-react'
import { Confirmation, ConfirmationAccepted, ConfirmationAction, ConfirmationActions, ConfirmationRejected, ConfirmationRequest, ConfirmationTitle } from '@/components/ai-elements/confirmation'
import { InlineCitation, InlineCitationCard, InlineCitationCardBody, InlineCitationCardTrigger, InlineCitationText } from '@/components/ai-elements/inline-citation'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FieldHelperText, Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { API_PROVIDER_GUIDE_URL, requestCountWords, type Translate } from '@/components/bits'
import { DECISION_CARD_BODY, STICKY_ABOVE_BOTTOM_BAR, SwipeHint, SwipeToDecide } from '@/components/swipe-to-decide'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { ErrorDetails } from '@/components/error-details'
import { focusViewHeading, useHeadingTakesFocusWhenLayoutChanges } from '@/components/app-shell'
import { MoreQuotesFold } from '@/components/more-quotes'
import { FindBox, LeadLine, PageTab, PageTabs, QuietButton, RowMark, RowWords } from '@/components/page-controls'
import { PagedList } from '@/components/request-rows'
import { useRulesTabHref } from '@/lib/place-link'
import { useIsPhone } from '@/lib/swipe-to-decide'
import { cn } from '@/lib/utils'
import { lowerFirst, ruleLineWords, ruleScopeWords } from '@/lib/rule-words'
import { isWaitingForAgentReason } from '../../../../shared/work-view-refresh-reasons.ts'
import { Req } from '@/spec/req'
import { SAMPLE_DEVICES } from '@/data'
import { type RuleChangeRecord, type RuleSaveOutcome, useStore, useWorkModel, useWorkspace } from '@/store'
import { RULE_CHANGED_SINCE_EDIT } from '@/store/slices/rules-slice'
import { compareRuleScopes, RULE_TIERS, ruleElementId, type OwnerRule, type RuleChange, type RuleQuote, type RuleRecord, type RuleRecordFact, type RuleScope, type RuleStatus, type RuleTier } from '@/data-rules'
import { addedRuleFromSave, currentRuleDecisions, ruleUndoIsCurrent, ruleVersion, type RuleDecision } from '@/live/rule-actions'
import { currentIn, inShownOrder, keepShownOrder, upNextAfter } from '@/live/rule-queue'
import { filePatterns } from '../../../../services/work-view/rule-files.mjs'
import { activeMergeGroups, canMergeRules, mergeVersion, previewRules, distinctQuoteCount, fileConditionError, MAX_RULES_PER_MERGE, mergedWording, rankSuggestions, similarMergeCandidates, toggleMergeSource, OPENING_RULES_TAB, RULES_TAB_OF_STATUS, RULES_TAB_WORDS, RULES_TABS, rulesInTab, rulesTabCounts, type RulesTab } from '@/live/rules-page'
import { matchesWords } from '@/live/find-work'
import { recordedTime } from '@/live/to-work-model'
import type { AutoRefresh, RuleSaveResult } from '@/live/work-data-source'

// ---------- Derived facts ----------

/** A rule's scope from the loaded scopes. Fails fast: the mapper only lets through rules whose scope is listed. */
function useRuleScope(scopeId: string): RuleScope {
  const scope = useWorkModel().ruleScopes.find((entry) => entry.id === scopeId)
  if (!scope) throw new Error(`No rule scope ${scopeId}`)
  return scope
}
const scopeHeading = (scope: RuleScope) => scope.tier === 'everywhere' ? 'Everywhere' : scope.tier === 'project' ? `In ${scope.name}` : scope.name
/** A scope's heading in MY-RULES.md, as renderRulesFile (work-view/my-rules.mjs) writes it. */
const rulesFileHeading = (scope: RuleScope) => scope.tier === 'situation' ? `Situation: ${scope.name}` : scopeHeading(scope)
const displayScope = (scope: RuleScope) => ruleScopeWords(scope, t)

/** Strength (§14): times seen × how recent. Shown as three bars and a word, never as a raw score. */
const strengthScore = (rule: OwnerRule) => rule.timesSeen / (1 + rule.latestDaysAgo / 7)
/** A rule's strength in words. The one definition: the bars, their words and "Evidence strength" use it. */
const RULE_STRENGTHS = ['strong', 'steady', 'light'] as const
type RuleStrength = (typeof RULE_STRENGTHS)[number]
const RULE_STRENGTH_WORDS: Record<RuleStrength, string> = { strong: 'Strong', steady: 'Steady', light: 'Light' }
/** How many of the meter's three bars are lit. */
const RULE_STRENGTH_BARS: Record<RuleStrength, number> = { strong: 3, steady: 2, light: 1 }
/** What each strength means, said from R14.14's bands below ("Evidence strength"). */
const RULE_STRENGTH_MEANING: Record<RuleStrength, (t: Translate) => string> = {
  strong: (t) => t('About four times or more lately.'),
  steady: (t) => t('Two or three times lately, or more a while ago.'),
  light: (t) => t('Once, or a few times long ago.'),
}
// R14.14's bands, unchanged: a score of 4 is about four sightings this week; 1.5 is one this week, or a few weeks ago.
const strengthOf = (rule: OwnerRule): RuleStrength => { const score = strengthScore(rule); return score >= 4 ? 'strong' : score >= 1.5 ? 'steady' : 'light' }
const byStrength = (a: OwnerRule, b: OwnerRule) => strengthScore(b) - strengthScore(a)

/** A decided suggestion's marks: an icon and an edge colour as well as words (c-ai-confirmation M1). */
const RULE_DECISION_MARK: Record<RuleDecision, { icon: LucideIcon; iconClass: string; edge: string }> = {
  approved: { icon: CircleCheckIcon, iconClass: 'text-shipped-foreground', edge: 'border-shipped-border' },
  rejected: { icon: CircleXIcon, iconClass: 'text-muted-foreground', edge: 'border-control-edge' },
}
/** What a screen reader hears once a decision is saved. */
const RULE_DECISION_HEARD: Record<RuleDecision, (t: Translate) => string> = { approved: (t) => t('Approved {name}'), rejected: (t) => t('Rejected {name}') }

const RULE_STATUS_WORDS: Record<RuleStatus, string> = { on: 'On', off: 'Off', suggested: 'Suggested', replaced: 'Replaced', dismissed: 'Rejected' }
const setByText = (rule: OwnerRule) => t(rule.setBy === 'owner' ? 'Set by you' : rule.setBy === 'approved' ? 'Learned, approved by you' : 'Learned, not approved yet')
const sourceText = (rule: OwnerRule) => rule.source === 'you' ? t('From your own instructions.') : interpolate(t('Found by {source}.'), { source: rule.source })
/** Spell out file conditions on screen. The file preview keeps the literal syntax. */
const ruleLine = (rule: Pick<OwnerRule, 'when' | 'then'>) => {
  const paths = filePatterns(rule.when)
  return paths?.length ? interpolate(t('For files matching {paths}, {then}'), { paths: paths.join(', '), then: rule.then.trim() }) : ruleLineWords(rule, t)
}
/** A rule named in a receipt or a spoken line: its "then", in quotes, without its full stop. */
const ruleName = (rule: Pick<OwnerRule, 'then'>) => `“${lowerFirst(rule.then).replace(/\.$/, '')}”`

function ruleReceipt(source: string, values: UiMessage['values']) {
  const message = uiMessage(source, values)
  return { text: renderUiMessage(message, source => source), message }
}

function renderRuleReceipt(record: Pick<RuleChangeRecord, 'text'> & { message?: UiMessage }) {
  return record.message ? renderUiMessage(record.message, t) : record.text
}

/** Where focus can land after a press: the element that has it draws the focus ring. */
const FOCUS_TARGET = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

// ---------- Small pieces ----------

/** Status in the same state language as My Work (§6): on reads as shipped, off as idle. */
function RuleStatusBadge({ rule, justApproved }: { rule: OwnerRule; justApproved: boolean }) {
  const label = justApproved ? t('Approved just now') : t(RULE_STATUS_WORDS[rule.status])
  return (
    <Req ids={['R14.3', 'R6.2']}>
      <span className={cn('inline-flex items-center gap-1.5 font-medium', rule.status === 'on' ? 'text-shipped-foreground' : 'text-muted-foreground')}>
        <span className={cn('size-1.5 rounded-full', rule.status === 'on' ? 'bg-shipped-foreground' : 'bg-idle-foreground')} />
        {label}
      </span>
    </Req>
  )
}

/** The three-step strength meter; the words beside it (or its own, for a screen reader) carry the strength. */
function StrengthBars({ strength }: { strength: RuleStrength }) {
  const lit = RULE_STRENGTH_BARS[strength]
  return (
    <span className="flex shrink-0 items-end gap-0.5" aria-hidden="true">
      {[1, 2, 3].map((step) => <span key={step} className={cn('w-1 rounded-full', step === 1 ? 'h-1.5' : step === 2 ? 'h-2' : 'h-2.5', step <= lit ? 'bg-current' : 'bg-idle-border')} />)}
    </span>
  )
}

/**
 * A rule's time as My Rules shows it: the reader's words for a recorded time, from its ISO instant (`atIso`) where the
 * model has one (V3: never the mapper's English), or "Time not recorded" in the reader's language for a missing one
 * (the mapper's null, or an older worker's English for it, read by recordedTime; G19). `form` as recordedTimeWords.
 */
const ruleTimeWords = (at: string | null, atIso?: string, form: 'time' | 'time-or-day' = 'time') => {
  const time = recordedTime(at)
  return time === null ? t('Time not recorded') : recordedTimeWords(atIso, time, form)
}

/**
 * What a rule's record counts, worded per source (the count is its `timesSeen`), and what its latest time is: a learned
 * rule's count is how many requests showed it (request-progress SKILL.md, `supportCount`) or how many of the owner's
 * prompts said it (owner-goals SKILL.md, `times_asked`), and its time when it was last seen; a rule the owner wrote
 * records no count, only when it was written (WorkViewRoutes ownRule).
 */
const RULE_SEEN_WORDS: Record<OwnerRule['source'], { count: ((count: number, t: Translate) => string) | null; latest: (t: Translate) => string }> = {
  'request-progress': { count: requestCountWords, latest: (t) => t('Last seen {date}') },
  'owner-goals': { count: (count, t) => interpolate(t(count === 1 ? '{count} prompt' : '{count} prompts'), { count }), latest: (t) => t('Last seen {date}') },
  you: { count: null, latest: (t) => t('Written {date}') },
}
/** A rule's count and latest time as its record says them (Codex's "171 mentions · Last seen Nov 15"), in tabular figures. */
function seenFacts(rule: OwnerRule) {
  const words = RULE_SEEN_WORDS[rule.source]
  const latest = recordedTime(rule.latestAt)
  return [
    words.count?.(rule.timesSeen, t),
    latest === null ? null : interpolate(words.latest(t), { date: recordedTimeWords(rule.latestAtIso, latest, 'time-or-day') }),
  ].filter(Boolean).join(' · ')
}

/** Strength in human terms: the meter, the word, then what the record counts and when it was last seen (§14). */
function Strength({ rule }: { rule: OwnerRule }) {
  return (
    <Req ids={['R14.14', 'R14.7']}>
      <span className="inline-flex items-center gap-1.5">
        <StrengthBars strength={strengthOf(rule)} />
        <span className="tabular">{[t(RULE_STRENGTH_WORDS[strengthOf(rule)]), seenFacts(rule)].filter(Boolean).join(' · ')}</span>
      </span>
    </Req>
  )
}

/** What a quote's source row calls it: a prompt you typed, or a line of your instructions file. */
const QUOTE_WHERE_WORDS: Record<RuleQuote['where'], string> = { prompt: 'Your prompt', 'CLAUDE.md': 'Your instructions file' }
/** The kind request-progress gave the preference, in words the page already uses (c-ai-inline-citation F6). */
const QUOTE_KIND_WORDS: Record<RuleQuote['kind'], string> = { directive: 'Instruction', correction: 'Correction', praise: 'Praise', frustration: 'Frustration' }

/** A record's kind, in words. */
const RULE_RECORD_KIND_WORDS: Record<RuleRecord['kind'], string> = { Prompt: 'Prompt', Review: 'Review', 'Goals run': 'Goals run', Instructions: 'Instructions' }
/** What a mapped record is, in words (Phase 0: the mapper's English is not shown as data). `{quote}`: the prompt in full. */
const RULE_RECORD_FACT_WORDS: Record<RuleRecordFact, string> = {
  'your-prompt': '“{quote}”',
  'build-story': 'request-progress · build story',
  'written-here': 'Written in My Rules on this computer',
  'saved-here': 'Saved in My Rules on this computer',
}
/** A record's text: the words for what it is, else its own label (sample records, and workers before 16.0.0: G19). */
const recordText = (record: RuleRecord) => !record.fact || (record.fact === 'your-prompt' && !record.said)
  ? record.label
  : interpolate(t(RULE_RECORD_FACT_WORDS[record.fact]), { quote: record.said ?? '' })

/**
 * The rows behind a quote's time chip (c-ai-inline-citation M3): kind, text and time, every quote in full (no "…"), then
 * the records that are not those quotes. A prompt record is the same prompt as the quote typed at its time, so it is
 * not repeated under a doubled "Prompt: Your prompt:" (F4); the whole list stays under Source records.
 */
function sourceRows(rule: OwnerRule, current: RuleQuote) {
  const quoteTimes = new Set(rule.quotes.map((quote) => quote.at))
  return [
    ...rule.quotes.map((quote, index) => ({ key: `quote:${index}`, kind: t(QUOTE_WHERE_WORDS[quote.where]), text: `“${quote.quote}”`, at: quote.at, atIso: quote.atIso, current: quote === current })),
    ...rule.records.filter((record) => !(record.kind === 'Prompt' && quoteTimes.has(record.at)))
      .map((record) => ({ key: `record:${record.kind}:${record.label}:${record.at}`, kind: t(RULE_RECORD_KIND_WORDS[record.kind]), text: recordText(record), at: record.at, atIso: record.atIso, current: false })),
  ]
}

/**
 * One dated quote (Codex's `.quote`): the owner's words, then where they were said and when, the time a button that
 * opens where the rule came from (G10).
 */
function Quote({ quote, rule }: { quote: RuleQuote; rule: OwnerRule }) {
  const titleId = useId()
  const [open, setOpen] = useState(false)
  const unknown = t('Unknown')
  const date = rule.status === 'suggested' && quote.atIso
    ? new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(quote.atIso))
    : ruleTimeWords(quote.at, quote.atIso)
  return (
    <Req ids={['R14.3', 'R14.8']}>
      <blockquote className="space-y-1.5 border-l-2 border-goal-border pl-4 text-base text-muted-foreground">
        <InlineCitation>
          <InlineCitationText className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{quote.quote}”</InlineCitationText>
        </InlineCitation>
        <footer className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption">
          <cite className="not-italic">{t(QUOTE_WHERE_WORDS[quote.where])}</cite>
          <span aria-hidden="true">·</span>
          <InlineCitationCard open={open} onOpenChange={setOpen}>
            <InlineCitationCardTrigger sources={[date]} className="mono-number ml-0 w-fit">
              <span className="sr-only">{t('Source records')}</span>
            </InlineCitationCardTrigger>
            <InlineCitationCardBody aria-labelledby={titleId} align="start" className="w-[min(36rem,calc(100vw-2rem))] p-0">
              <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
                <p id={titleId} className="section-label">{t('Source records')}</p>
                <Button variant="ghost" size="icon-sm" aria-label={t('Close')} onClick={() => setOpen(false)}><XIcon /></Button>
              </div>
              <table className="w-full text-xs">
                <tbody>
                  {sourceRows(rule, quote).map((row) => (
                    <tr key={row.key} aria-current={row.current || undefined} className={cn('border-b last:border-b-0 align-top', row.current && 'bg-muted')}>
                      <th scope="row" className="w-28 px-4 py-2 text-left font-medium text-muted-foreground">
                        {row.kind}
                        {row.current && <span className="block font-normal">{interpolate(t('This quote · {kind}'), { kind: t(QUOTE_KIND_WORDS[quote.kind]) })}</span>}
                      </th>
                      <td className="py-2 pr-3 text-foreground">{row.text}</td>
                      <td className="mono-number py-2 pr-4 text-right whitespace-nowrap text-muted-foreground">{ruleTimeWords(row.at, row.atIso)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </InlineCitationCardBody>
          </InlineCitationCard>
          {rule.status === 'suggested' && (
            <span data-slot="quote-origin" className="basis-full [overflow-wrap:anywhere]">
              {interpolate(t('Project {project} · Folder {folder} · Conversation ID {id}'), {
                project: quote.project?.trim() || unknown, folder: quote.folder?.trim() || unknown, id: quote.conversationId?.trim() || unknown,
              })}
              {quote.promptId != null && <> · {interpolate(t('Prompt {id}'), { id: quote.promptId })}</>}
            </span>
          )}
        </footer>
      </blockquote>
    </Req>
  )
}

/** Saving a long rule can omit evidence even while this computer still has the original story. */
export function RuleEvidenceNotice({ rule }: { rule: OwnerRule }) {
  const count = rule.quotesOmitted ?? 0
  if (count === 0) return null
  return <p className="text-xs text-review-foreground">{interpolate(t(count === 1
    ? '{count} supporting quote could not fit in this saved rule. Other devices may show fewer quotes.'
    : '{count} supporting quotes could not fit in this saved rule. Other devices may show fewer quotes.'), { count })}</p>
}

/** Each quote once (c-rules-rule-block M1). */
export function RuleEvidence({ rule }: { rule: OwnerRule }) {
  return <div className="space-y-3">
    {rule.quotes.length ? rule.quotes.map((quote, index) => <Quote key={index} quote={quote} rule={rule} />)
      : <p className="text-xs text-muted-foreground">{t(rule.source === 'you'
        ? 'You wrote this rule in My Rules, so there are no quotes behind it.'
        : 'No supporting quotes are available on this computer.')}</p>}
  </div>
}

/** Third layer of disclosure: the records the rule was built from (§14), folded to one row with its count (M2). */
function SourceRecords({ rule }: { rule: OwnerRule }) {
  if (rule.records.length === 0) return null
  return (
    <Req ids={['R14.8']}>
      <Collapsible>
        <CollapsibleFoldTrigger count={interpolate(t(rule.records.length === 1 ? '{count} record' : '{count} records'), { count: rule.records.length })}>{t('Source records')}</CollapsibleFoldTrigger>
        <CollapsibleContent>
          <table className="mt-2 w-full text-xs text-muted-foreground">
            <tbody>
              {rule.records.map((record) => (
                <tr key={`${record.kind}:${record.label}:${record.at}`} className="border-b last:border-b-0 align-top">
                  <th scope="row" className="w-24 py-1.5 pr-3 text-left font-medium text-foreground/80">{t(RULE_RECORD_KIND_WORDS[record.kind])}</th>
                  <td className="py-1.5 pr-3">{recordText(record)}</td>
                  <td className="mono-number py-1.5 text-right whitespace-nowrap">{ruleTimeWords(record.at, record.atIso)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CollapsibleContent>
      </Collapsible>
    </Req>
  )
}

// ---------- Where changes are saved (§13.5, decision 7) ----------

const HERE = SAMPLE_DEVICES.find((device) => device.syncedMinutesAgo === 0)!
/** Machine names as one list in the reader's language ("A and B", "A et B"), not joined with an English word. */
const machineList = (names: string[]) => new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names)
/** Says where a change is written and how it reaches the other machines. Never claims more than that. */
const savedWhere = (mode: 'home' | 'web', sample: boolean) => !sample
  ? mode === 'web'
    ? t('Saved in your cloud viewer as a work-state record. It syncs to your computers, and each rebuilds MY-RULES.md when it pulls it')
    : t('Saved on this computer as a work-state record. MY-RULES.md is rebuilt here, and the record syncs with the rest of your work state')
  : mode === 'web'
    ? interpolate(t('Saved from the web as a “web” device record. {machines} pull it on their next sync and rebuild MY-RULES.md'), { machines: machineList(SAMPLE_DEVICES.map((device) => device.name)) })
    : interpolate(t('Saved on {name}. MY-RULES.md is rebuilt here, and the change syncs to {machines}'), { name: HERE.name, machines: machineList(SAMPLE_DEVICES.filter((device) => device.id !== HERE.id).map((device) => device.name)) })

// ---------- In use ----------

interface RuleActions {
  saving: boolean
  onToggle: (rule: OwnerRule, on: boolean) => void
  onEdit: (rule: OwnerRule) => void
  onMerge: (rule: OwnerRule) => void
}

/** The last switch of a rule, shown on that rule with its Undo (c-rules-rule-block F6). */
interface ToggleResult { ruleId: string; on: boolean; canUndo: boolean; onUndo: () => void }

/** True when `rule` was replaced, directly or through a chain, by `targetId`. */
function chainReaches(rules: OwnerRule[], rule: OwnerRule, targetId: string): boolean {
  if (!rule.replacedBy) return false
  if (rule.replacedBy.ruleId === targetId) return true
  const next = rules.find((other) => other.id === rule.replacedBy!.ruleId)
  return next ? chainReaches(rules, next, targetId) : false
}

/** The rules a rule replaced, directly or through a chain, each with when it was replaced (a replaced rule's one place). */
function EarlierVersions({ replaces }: { replaces: OwnerRule[] }) {
  if (replaces.length === 0) return null
  return (
    <Req ids={['R14.4']}>
      <div data-slot="earlier-versions" className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">{t('Earlier versions it replaced')}</p>
        <ul className="space-y-1 text-xs text-muted-foreground">
          {replaces.map((earlier) => {
            const until = recordedTime(earlier.replacedBy!.at)
            return <li key={earlier.id}>{ruleLine(earlier)} · {until === null ? t('until a time not recorded') : interpolate(t('until {time}'), { time: recordedTimeWords(earlier.replacedBy!.atIso, until, 'time-or-day') })}</li>
          })}
        </ul>
      </div>
    </Req>
  )
}

/**
 * One rule in use (Codex's `.listrow`): its mark, its Then and under it its When (and "Off" when it is off), plain words
 * with no "Always" label (Claude D16). The whole row is a button that opens it in place to its switch, Edit, its strength
 * and who set it, then why: its quotes, the earlier versions it replaced and where it came from.
 */
function RuleRow({ rule, replaces, justApproved, highlighted, toggled, actions, canMerge }: { rule: OwnerRule; canMerge: boolean; replaces: OwnerRule[]; justApproved: boolean; highlighted: boolean; toggled: ToggleResult | null; actions: RuleActions }) {
  const titleId = useId()
  const off = rule.status === 'off'
  const paths = filePatterns(rule.when)
  const condition = paths?.length ? interpolate(t('Matching files · {paths}'), { paths: paths.join(', ') })
    : rule.when ? interpolate(t('When {when}'), { when: rule.when }) : null
  const meta = [condition, off ? t(RULE_STATUS_WORDS.off) : null].filter(Boolean).join(' · ')
  return (
    <Req ids={['R14.3', 'R14.9', 'R10.2', 'R10.5']}>
      <Collapsible asChild>
        <li id={ruleElementId(rule.id)} data-rule-row={rule.id} data-rule-status={rule.status}
          className={cn('rounded-sm motion-safe:transition-colors motion-safe:duration-700', highlighted && 'bg-accent')}>
          <CollapsibleTrigger asChild>
            <Button variant="bare" className="group/rule flex min-h-16 w-full items-center gap-2 rounded-sm px-1 py-3 text-left font-normal hover-enabled:bg-muted md:gap-4 md:py-4">
              <RowMark icon={BookMarkedIcon} />
              <RowWords title={rule.then} meta={meta || null} titleId={titleId} />
              <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]/rule:rotate-90" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pb-4 pl-1 sm:pl-15">
            <Req ids={['R14.9', 'R11.1']}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {/* One hit area: the word and the switch (D b19 M395). The switch is named by its rule; the word shows
                    its state, which the switch already says to a screen reader. */}
                <Label className="gap-2 text-xs">
                  <span aria-hidden="true"><RuleStatusBadge rule={rule} justApproved={justApproved} /></span>
                  <Switch aria-labelledby={titleId} checked={!off} onCheckedChange={(next) => actions.onToggle(rule, next)} disabled={actions.saving} />
                </Label>
                <Button variant="outline" size="sm" onClick={() => actions.onEdit(rule)} disabled={actions.saving}><PencilIcon />{t('Edit rule')}</Button>
                {canMerge && <Button variant="outline" size="sm" onClick={() => actions.onMerge(rule)} disabled={actions.saving}><MergeIcon />{t('Merge with another rule')}</Button>}
              </div>
            </Req>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"><Strength rule={rule} /><span>{setByText(rule)}</span></p>
            {toggled && (
              <div data-slot="rule-toggle-result" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-control-edge/55 bg-surface px-3 py-1.5 text-xs">
                <p className="min-w-0 flex-1">{toggled.on ? t('Turned on. Agents load it again from their next session.') : t('Turned off. Agents stop loading it from their next session.')}</p>
                <Button variant="outline" size="sm" onClick={toggled.onUndo} disabled={!toggled.canUndo}><Undo2Icon />{t('Undo')}</Button>
              </div>
            )}
            <RuleEvidenceNotice rule={rule} />
            <p className="section-label">{t('Why')}</p>
            <RuleEvidence rule={rule} />
            <EarlierVersions replaces={replaces} />
            <SourceRecords rule={rule} />
            <p className="text-xs text-muted-foreground">{sourceText(rule)}</p>
          </CollapsibleContent>
        </li>
      </Collapsible>
    </Req>
  )
}

/** Within a scope: rules that are on first, then those turned off (plan Phase 10), each by strength (§14). */
const inUseOrder = (a: OwnerRule, b: OwnerRule) => Number(a.status === 'off') - Number(b.status === 'off') || byStrength(a, b)

/**
 * One scope's section of In use: its tier word (a repo or a situation), its heading, and how many of its rules are on
 * and off, whatever the find words show (they change only which rows are listed), then its rows. Named by its heading
 * through an id of its own: a scope's id can hold spaces (a situation's name), which aria-labelledby would split.
 */
function ScopeSection({ scope, rulesOfScope, children }: { scope: RuleScope; rulesOfScope: OwnerRule[]; children: ReactNode }) {
  const headingId = useId()
  const on = rulesOfScope.filter((rule) => rule.status === 'on').length
  const off = rulesOfScope.length - on
  const tierLabel = RULE_TIERS.find((tier) => tier.tier === scope.tier)!.label
  return (
    <Req ids={['R14.5', 'R14.6', 'R14.7']}>
      <section aria-labelledby={headingId} data-rules-scope={scope.id}>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-1 border-b border-border pb-3 md:mb-1">
          <div>
            {scope.tier !== 'everywhere' && <p className="text-xs text-muted-foreground">{t(tierLabel)}</p>}
            <h2 id={headingId} className="text-section-title-phone md:text-section-title">{displayScope(scope)}</h2>
          </div>
          <p className="text-xs font-medium text-muted-foreground tabular md:text-sm">
            {interpolate(t(on === 1 ? '{count} active rule' : '{count} active rules'), { count: on })}{off > 0 && interpolate(t(' · {count} off'), { count: off })}
          </p>
        </div>
        <ul className="divide-y divide-input">{children}</ul>
      </section>
    </Req>
  )
}

/**
 * In use (Codex's `rules`): "Find a rule in use" and Add rule, then one section per scope (everywhere, then each repo,
 * then each situation, each tier by name: R14.5, data-rules.ts compareRuleScopes) with how many of its rules are on,
 * one row per rule. The find words are in the address (`?q=`, store/slices/view-slice.ts), so Back to My Rules draws
 * the same rows.
 */
function InUseTab({ rules, inUse, approvedNow, highlighted, toggled, actions, onAdd, onMerge }: {
  rules: OwnerRule[]; inUse: OwnerRule[]; approvedNow: Set<string>; highlighted: string | null; toggled: ToggleResult | null; actions: RuleActions; onAdd: () => void; onMerge: (sources: OwnerRule[], into: OwnerRule) => void
}) {
  // A worker from before merging sends no version to check a merge against, so it gets no Merge button.
  const { ruleScopes, sourceKind } = useWorkModel()
  const words = useStore((state) => state.view.rulesWords) ?? ''
  const searching = words.trim() !== ''
  const shown = inUse.filter((rule) => !searching || matchesWords(words, rule.when, rule.then))
  const scopes = [...ruleScopes].sort(compareRuleScopes)
  const groups = activeMergeGroups(inUse)
  // What a screen reader hears as the words change: how many rules match. One region, mounted with the tab.
  const heard = !searching ? '' : interpolate(t(shown.length === 1 ? '{count} result' : '{count} results'), { count: shown.length })
  return (
    <div className="space-y-6 md:space-y-8">
      <div className="flex flex-wrap items-center gap-2.5">
        <FindBox label={t('Find a rule in use')} words={words} onWords={(next) => useStore.getState().setRulesWords(next)} className="basis-full sm:basis-0 sm:flex-1" />
        {/* Outlined: the page's one solid button is Approve on Suggestions (page-07 M3, G1). */}
        <Req ids={['R14.9']}><Button variant="outline" onClick={onAdd}><PlusIcon />{t('Add rule')}</Button></Req>
      </div>
      {groups.length > 0 && !searching && (
        <Collapsible data-slot="similar-rules-panel">
          {/* Closed until asked for, so the rules stay first on the tab however many groups there are. */}
          <CollapsibleFoldTrigger>{interpolate(t('Similar active rules ({count})'), { count: groups.length })}</CollapsibleFoldTrigger>
          <CollapsibleContent>
          <PagedList items={groups} keyOf={(sources) => sources[0].id} renderItem={(sources) => (
              <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
                  <p className="font-medium text-muted-foreground">{displayScope(scopes.find((scope) => scope.id === sources[0].scopeId)!)}</p>
                  {sources.some(entry => entry.similarTo?.some(hint => hint.semantic && sources.some(other => other.id === hint.ruleId))) && (
                    <p className="text-muted-foreground">{t('These rules may mean the same thing. Compare the requirements before merging.')}</p>
                  )}
                  {sources.map((entry, index) => (
                    <div key={entry.id} className="flex items-start gap-2">
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">{interpolate(t('Rule {n}'), { n: index + 1 })}</span>
                      <p className="text-foreground leading-relaxed">{ruleLine(entry)}</p>
                    </div>
                  ))}
                </div>
                <Button variant="outline" size="sm" disabled={actions.saving} onClick={() => onMerge(sources, sources[0])}>
                  <MergeIcon />{t('Review merge')}
                </Button>
              </div>
          )} />
          </CollapsibleContent>
        </Collapsible>
      )}
      {inUse.length === 0 ? (
        <Req ids={['R12.1']}><p className="text-muted-foreground">{t('No rules in use yet. Approve a suggestion or add one of your own.')}</p></Req>
      ) : shown.length === 0 ? (
        <Empty className="border bg-card/60"><EmptyHeader><EmptyTitle>{interpolate(t('No rule in use matches “{words}”.'), { words: words.trim() })}</EmptyTitle></EmptyHeader></Empty>
      ) : scopes.map((scope) => {
        const inScope = shown.filter((rule) => rule.scopeId === scope.id).sort(inUseOrder)
        if (inScope.length === 0) return null
        return (
          <ScopeSection key={scope.id} scope={scope} rulesOfScope={inUse.filter((rule) => rule.scopeId === scope.id)}>
            {inScope.map((rule) => <RuleRow key={rule.id} rule={rule} canMerge={(sourceKind === 'sample' || !!rule.mergeVersion) && rules.some((other) => canMergeRules(rule, other))} replaces={rules.filter((other) => other.status === 'replaced' && chainReaches(rules, other, rule.id))}
              justApproved={approvedNow.has(rule.id)} highlighted={highlighted === rule.id} toggled={toggled?.ruleId === rule.id ? toggled : null} actions={actions} />)}
          </ScopeSection>
        )
      })}
      <p role="status" className="sr-only">{heard}</p>
    </div>
  )
}

// ---------- Suggestions ----------

type Decision = RuleDecision

/** What a suggestion's record counts and when it was last seen (seenFacts), after its strength bars. */
function SuggestionFacts({ rule }: { rule: OwnerRule }) {
  const strength = strengthOf(rule)
  return (
    <Req ids={['R14.14']}>
      <p data-slot="suggestion-facts" className="flex items-center gap-2 text-sm text-muted-foreground tabular">
        <span className={strength === 'strong' ? 'text-foreground' : undefined}><StrengthBars strength={strength} /></span>
        <span className="sr-only">{t(RULE_STRENGTH_WORDS[strength])}</span>
        <span>{seenFacts(rule)}</span>
      </p>
    </Req>
  )
}

/**
 * The suggestion shown (Codex's `.decisionbox`, c-rules-suggestion-card): its scope and where it sits among those
 * waiting, the rule as one statement, how often it was said, one quote with the rest folded, then Approve (the page's
 * one solid button, G1), Edit first and Reject, and one line saying what each does. On phones the buttons stick above
 * the bottom bar inside the part below the statement, so they never cover it. While a save is under way they wait, with
 * a line saying for what (G16).
 */
function SuggestionCard({ rule, allRules, position, total, saving, onDecide, onEdit, onMerge }: {
  rule: OwnerRule; allRules: OwnerRule[]; position: number; total: number; saving: boolean; onDecide: (decision: Decision) => void; onEdit: () => void; onMerge: (sources: OwnerRule[], into: OwnerRule) => void
}) {
  const scope = useRuleScope(rule.scopeId)
  const savingReasonId = useId()
  const [first, ...more] = rule.quotes
  const waits = saving ? { 'aria-disabled': true, 'aria-describedby': savingReasonId } as const : {}
  const [match] = similarMergeCandidates(rule, allRules)
  const quoteCount = distinctQuoteCount(rule)
  return (
    <Req ids={['R14.2', 'R14.3', 'R14.8', 'R14.9']}>
      <Confirmation id={`decide-${rule.id}`} data-slot="rule-suggestion-card" approval={{ id: rule.id }} state="approval-requested"
        className="gap-0 border-border px-4.5 py-4.5 text-base shadow-panel md:px-7 md:py-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span data-slot="rule-scope" className="inline-flex items-center gap-2 font-medium"><BookMarkedIcon aria-hidden="true" className="size-4.5" />{displayScope(scope)}</span>
          <span className="tabular">{interpolate(t('{position} of {total} suggestions'), { position, total })}</span>
        </div>
        <h2 tabIndex={-1} data-suggestion-focus="" className={cn('mt-3 mb-4 max-w-statement rounded-sm text-statement-phone [overflow-wrap:anywhere] md:mb-5 md:text-statement', FOCUS_TARGET)}>{ruleLine(rule)}</h2>
        <div className={DECISION_CARD_BODY}>
          <SuggestionFacts rule={rule} />
          <p data-slot="suggestion-rationale" className="text-sm text-muted-foreground">
            {quoteCount === 0 ? t('No supporting quotes are available on this computer.')
              : interpolate(t(quoteCount === 1 ? '{count} distinct quote is available here.' : '{count} distinct quotes are available here.'), { count: quoteCount })}
            {' '}{rule.timesSeen <= 1 || quoteCount === 1
              ? t('This may have been a one-time request. Should it apply again?')
              : t('Check whether this should be a standing rule before approving it.')}
          </p>
          {match && (
            <div data-slot="similar-rule-hint" className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs space-y-1.5">
              <p className="font-medium text-foreground">
                {match.semantic ? t('These rules may mean the same thing. Compare the requirements before merging.')
                  : interpolate(t('Similar to an existing rule ({pct}% match)'), { pct: Math.round(match.score * 100) })}
              </p>
              <p className="text-muted-foreground">{displayScope(scope)} · {ruleLine(match.other)}</p>
            </div>
          )}
          <RuleEvidenceNotice rule={rule} />
          {first && <Quote quote={first} rule={rule} />}
          {more.length > 0 && <MoreQuotesFold count={more.length}><div className="space-y-3">{more.map((quote, index) => <Quote key={index} quote={quote} rule={rule} />)}</div></MoreQuotesFold>}

          <ConfirmationRequest>
            <Req ids={['R11.1']}>
              {/* Below the md width the buttons stick just above the pinned bottom bar while the card is on screen, so
                  the bar never covers Approve or Reject (page-07 F7, D9; STICKY_ABOVE_BOTTOM_BAR). */}
              <ConfirmationActions className={cn('mt-2 w-full flex-wrap justify-start self-stretch border-t pt-4', STICKY_ABOVE_BOTTOM_BAR)}>
                {/* 12px sides on phones keep the three on one 44px row at 390px. */}
                <ConfirmationAction className="max-sm:px-3" onClick={() => onDecide('approved')} {...waits}><CheckIcon />{t('Approve')}</ConfirmationAction>
                {match && (
                  <ConfirmationAction variant="outline" className="max-sm:px-3" onClick={() => onMerge([match.other, rule], match.other)} {...waits}><MergeIcon />{t('Merge with similar')}</ConfirmationAction>
                )}
                <ConfirmationAction variant="outline" className="max-sm:px-3" onClick={onEdit} {...waits}><PencilIcon />{t('Edit first')}</ConfirmationAction>
                <ConfirmationAction variant="ghost" className="max-sm:px-3" onClick={() => onDecide('rejected')} {...waits}><XIcon />{t('Reject')}</ConfirmationAction>
                {saving && <p id={savingReasonId} data-slot="decision-waits-for" className="basis-full text-xs text-muted-foreground">{t('Saving your last change. These buttons work again once it’s saved.')}</p>}
              </ConfirmationActions>
            </Req>
            <p className="text-xs text-muted-foreground">{t('Approve adds it to MY-RULES.md. Reject stops it being suggested. Both can be undone.')}</p>
          </ConfirmationRequest>
        </div>
      </Confirmation>
    </Req>
  )
}

/**
 * A decision made while the tab is shown, shrunk at once to its result (c-ai-confirmation M1, M4): an icon and an edge
 * colour as well as words, the whole rule it is about (never cut), and Show it (an approved rule, on In use) and Undo as
 * 44px outlined buttons, each described by the rule's words, so the results' buttons are told apart. No timer and no
 * sparks. The newest takes focus when the last waiting suggestion is decided.
 */
function DecisionResult({ rule, decision, saving, onUndo, onShow }: { rule: OwnerRule; decision: Decision; saving: boolean; onUndo: () => void; onShow: () => void }) {
  const scope = useRuleScope(rule.scopeId)
  const savingReasonId = useId()
  const ruleWordsId = useId()
  const { icon: Mark, iconClass, edge } = RULE_DECISION_MARK[decision]
  return (
    <Confirmation approval={{ id: rule.id, approved: decision === 'approved' }} state="approval-responded" data-slot="decision-result" data-decision={decision}
      tabIndex={-1} data-suggestion-result="" className={cn('flex-row flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-4 py-2.5', edge, FOCUS_TARGET)}>
      <Mark aria-hidden="true" className={cn('size-5 shrink-0', iconClass)} />
      <div className="min-w-0 flex-1 basis-48">
        <ConfirmationAccepted>
          <ConfirmationTitle className="block text-sm font-medium text-shipped-foreground">{interpolate(t('Approved. It’s now under {scope} and in MY-RULES.md.'), { scope: displayScope(scope) })}</ConfirmationTitle>
        </ConfirmationAccepted>
        <ConfirmationRejected>
          <ConfirmationTitle className="block text-sm font-medium text-foreground">{t('Rejected. It won’t be suggested again; undo it here or on Dismissed.')}</ConfirmationTitle>
        </ConfirmationRejected>
        <p id={ruleWordsId} data-slot="decided-rule" className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{ruleLine(rule)}</p>
      </div>
      <div className="flex gap-2">
        {decision === 'approved' && <Button variant="outline" onClick={onShow} aria-describedby={ruleWordsId}><ArrowRightIcon />{t('Show it')}</Button>}
        <Button variant="outline" onClick={onUndo} aria-disabled={saving || undefined} aria-describedby={saving ? `${ruleWordsId} ${savingReasonId}` : ruleWordsId}><Undo2Icon />{t('Undo')}</Button>
      </div>
      {saving && <p id={savingReasonId} className="basis-full text-xs text-muted-foreground">{t('Saving your last change. Undo works again once it’s saved.')}</p>}
    </Confirmation>
  )
}

/** One waiting suggestion as a row (Codex's `.sidebox .listrow`): the rule on one or more lines; a press makes it the card. */
function SuggestionRow({ rule, onShow }: { rule: OwnerRule; onShow: () => void }) {
  return (
    <Button variant="bare" onClick={onShow} data-slot="queue-row" data-rule-id={rule.id}
      className="flex w-full items-center gap-2 rounded-sm px-1 py-3.25 text-left text-row-title hover-enabled:bg-muted">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{ruleLine(rule)}</span>
      <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
    </Button>
  )
}

// The rows "Up next" shows beside the card: two, as Codex's rule-review draws them; "See all suggestions" shows the rest.
const UP_NEXT_ROWS = 2

/**
 * Up next (Codex's `.sidebox`), a part of the page of its own: the next two suggestions, then "See all suggestions",
 * which lists every other waiting one, 50 at a time (G4). A press on a row makes it the card.
 */
function UpNext({ others, onShow }: { others: OwnerRule[]; onShow: (ruleId: string) => void }) {
  const headingId = useId()
  const [allAsked, setAllAsked] = useState(false)
  // Every other suggestion only while there are more than Up next shows (decisions can leave two or fewer).
  const all = allAsked && others.length > UP_NEXT_ROWS
  const rows = all ? others : others.slice(0, UP_NEXT_ROWS)
  return (
    <aside aria-labelledby={headingId} data-up-next="" className="rounded-xl border border-border bg-card px-4.5 py-4 shadow-panel md:px-5.75 md:py-4.75">
      <h2 id={headingId} className="mb-2 text-card-title-phone md:text-card-title">{all ? interpolate(t('All other suggestions · {count}'), { count: others.length }) : t('Up next')}</h2>
      {all
        ? <PagedList items={rows} keyOf={(rule) => rule.id} renderItem={(rule) => <SuggestionRow rule={rule} onShow={() => onShow(rule.id)} />} />
        : <ul className="divide-y divide-input">{rows.map((rule) => <li key={rule.id}><SuggestionRow rule={rule} onShow={() => onShow(rule.id)} /></li>)}</ul>}
      {others.length > UP_NEXT_ROWS && (
        <Button variant="link" size="sm" aria-expanded={all} onClick={() => setAllAsked(!all)} className="mt-1 h-auto gap-1.5 px-1 md:not-pointer-coarse:min-h-9">
          {all ? t('Show fewer') : t('See all suggestions')}<ArrowRightIcon aria-hidden="true" className={cn(all && 'rotate-180')} />
        </Button>
      )}
    </aside>
  )
}

/** The Suggestions tab's focus target: the card's statement, else the newest result, else the line saying none waits. */
const suggestionsFocusTarget = (section: Element | null) =>
  section?.querySelector<HTMLElement>('[data-suggestion-focus]') ?? section?.querySelector<HTMLElement>('[data-suggestion-result]') ?? section?.querySelector<HTMLElement>('[data-suggestions-empty]') ?? null
const focusSuggestionsTarget = (section: Element | null) => suggestionsFocusTarget(section)?.focus()
/** A rule's row on In use: the button that opens it (RuleRow). */
const ruleRowButton = (ruleId: string) => document.getElementById(ruleElementId(ruleId))?.querySelector<HTMLElement>(':scope > button') ?? null

/**
 * Suggestions (Codex's `rule-review`): every decision made while the tab is shown as its result with its Undo, newest
 * first (as Phase 7's Suggested keeps its results: they go when the person leaves the tab; the saved rows are the truth,
 * and Dismissed keeps a rejected rule's Undo); the suggestion shown (the first waiting, strongest first, unless the
 * person picked another; held by its id, so a live update never swaps it under the reader: quality M1); and Up next
 * beside it. With none waiting, one line says so. Focus moves once the tab has redrawn after a press: to the next
 * suggestion's statement, else the newest result. On phones the card swipes: right approves, left rejects.
 */
function SuggestionsTab({ allRules, waiting, decisionsNewestFirst, saving, onDecide, onUndo, onEdit, onMerge, onShow }: {
  allRules: OwnerRule[]; waiting: OwnerRule[]; decisionsNewestFirst: { rule: OwnerRule; decision: Decision }[]; saving: boolean
  onDecide: (rule: OwnerRule, decision: Decision) => Promise<boolean>; onUndo: (rule: OwnerRule) => Promise<boolean>
  onEdit: (rule: OwnerRule) => void; onMerge: (sources: OwnerRule[], into: OwnerRule) => void; onShow: (rule: OwnerRule) => void
}) {
  const isPhone = useIsPhone()
  const sectionRef = useRef<HTMLDivElement>(null)
  // The decisions saved while this tab is shown: each saved decision is a new record in the store (rules-slice.ts), so
  // one that is not the record the tab mounted with was made here, an Edit first approval included.
  const savedDecisions = useStore((state) => state.rules.savedDecisions)
  const [savedWhenShown] = useState(() => savedDecisions)
  const decided = decisionsNewestFirst.filter(({ rule }) => savedDecisions[rule.id] !== savedWhenShown[rule.id])
  // Which suggestion the card shows; null: the first one waiting.
  const [pointer, setPointer] = useState<string | null>(null)
  // The order the person first saw, kept across live updates; suggestions new to the list join after the card shown
  // (live/rule-queue.ts). Both are adjusted while drawing, React's pattern for state that follows a prop: keepShownOrder
  // returns the same order when nothing is new, so this settles in one extra pass at most.
  const [shownOrder, setShownOrder] = useState<readonly string[]>([])
  const [lastShownId, setLastShownId] = useState<string | null>(null)
  const order = keepShownOrder(shownOrder, waiting, lastShownId)
  if (order !== shownOrder) setShownOrder(order)
  const shown = inShownOrder(order, waiting)
  const current = currentIn(order, shown, pointer)
  const currentId = current?.id ?? null
  if (currentId !== null && currentId !== lastShownId) setLastShownId(currentId)
  const others = upNextAfter(shown, current, shown.length)

  // Focus after a press moves once the tab has redrawn; a failed save asks for nothing, so focus stays on the button.
  const [focusAsks, setFocusAsks] = useState(0)
  const askFocus = () => setFocusAsks((count) => count + 1)
  useEffect(() => { if (focusAsks > 0) focusSuggestionsTarget(sectionRef.current) }, [focusAsks])
  // A live update that takes away the card while focus was in it puts focus on the tab's target, not the page body.
  const focusWasInside = useRef(false)
  useEffect(() => {
    if (focusWasInside.current && document.activeElement === document.body) focusSuggestionsTarget(sectionRef.current)
  }, [currentId, decided.length])

  const decide = async (rule: OwnerRule, decision: Decision) => {
    setPointer(rule.id)
    if (await onDecide(rule, decision)) askFocus()
  }
  // The undone suggestion is the card again once the undo is saved (not before: the card would jump while it saves).
  const undo = async (rule: OwnerRule) => {
    if (!(await onUndo(rule))) return
    setPointer(rule.id)
    askFocus()
  }
  const show = (ruleId: string) => { setPointer(ruleId); askFocus() }
  // Keyed by rule: a new suggestion's card opens with its folds closed (quality L5).
  const card = current && (
    <SuggestionCard key={current.id} rule={current} allRules={allRules} position={shown.indexOf(current) + 1} total={shown.length} saving={saving}
      onDecide={(decision) => void decide(current, decision)} onEdit={() => onEdit(current)} onMerge={onMerge} />
  )
  return (
    <Req ids={['R14.2', 'R12.3', 'R12.2']}>
      <div ref={sectionRef} className={cn('grid items-start gap-5', others.length > 0 && 'lg:grid-cols-panels lg:gap-7')}
        onFocus={() => { focusWasInside.current = true }}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) focusWasInside.current = false }}>
        <div className="min-w-0 space-y-3">
          {decided.map(({ rule, decision }) => (
            <DecisionResult key={rule.id} rule={rule} decision={decision} saving={saving} onUndo={() => void undo(rule)} onShow={() => onShow(rule)} />
          ))}
          {current ? (
            <div className="space-y-2">
              {isPhone ? (
                <SwipeToDecide key={current.id} disabled={saving}
                  right={{ word: t('Approve'), swipeFurther: t('Swipe further to approve'), letGo: t('Let go to approve'), icon: CheckIcon, onDecide: () => void decide(current, 'approved') }}
                  left={{ word: t('Reject'), swipeFurther: t('Swipe further to reject'), letGo: t('Let go to reject'), icon: XIcon, onDecide: () => void decide(current, 'rejected') }}>
                  {card}
                </SwipeToDecide>
              ) : card}
              {/* Under the card on phones, so the statement starts higher on the first screen. */}
              {isPhone && <SwipeHint>{t('Swipe right to approve, left to reject. Or use the buttons.')}</SwipeHint>}
            </div>
          ) : (
            <Req ids={['R12.1']}>
              <p tabIndex={-1} data-suggestions-empty="" className={cn('rounded-sm text-muted-foreground', FOCUS_TARGET)}>{t('Nothing waiting. New suggestions show up here after the next learning run.')}</p>
            </Req>
          )}
        </div>
        {others.length > 0 && <UpNext others={others} onShow={show} />}
      </div>
      <CloseToRejected />
    </Req>
  )
}

/**
 * Suggestions held back because they read like a rule the owner rejected (my-rules.mjs buildRules): how many, and under
 * the fold their words and the rejected rule's, so none goes missing unseen. Undo on Dismissed brings them back too.
 */
function CloseToRejected() {
  const held = useWorkModel().rulesLearning?.closeToRejected ?? []
  if (held.length === 0) return null
  return (
    <Collapsible data-slot="close-to-rejected" className="mt-5">
      <CollapsibleFoldTrigger className="text-xs font-normal text-muted-foreground">
        {interpolate(held.length === 1 ? t('Not shown: {count} suggestion close to a rule you rejected') : t('Not shown: {count} suggestions close to rules you rejected'), { count: held.length })}
      </CollapsibleFoldTrigger>
      <CollapsibleContent>
        <ul className="divide-y divide-input">
          {held.map((item) => <li key={item.ruleId} className="px-1 py-3"><RowWords title={ruleLine(item)} meta={`${t(RULE_STATUS_WORDS.dismissed)}: ${item.rejectedThen}`} /></li>)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

// ---------- Dismissed ----------

/** One rejected rule: the whole rule (shown nowhere else), its scope when it is not everywhere, and Undo. */
function DismissedRow({ rule, saving, savingReasonId, onUndo }: { rule: OwnerRule; saving: boolean; savingReasonId: string; onUndo: () => void }) {
  const scope = useRuleScope(rule.scopeId)
  const textId = useId()
  return (
    <li data-dismissed-rule={rule.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-3.5 md:py-4">
      <span id={textId} className="min-w-0 flex-1 basis-56"><RowWords title={ruleLine(rule)} meta={scope.tier === 'everywhere' ? null : displayScope(scope)} /></span>
      <Button variant="outline" onClick={onUndo} aria-describedby={saving ? `${textId} ${savingReasonId}` : textId} aria-disabled={saving || undefined}><Undo2Icon />{t('Undo')}</Button>
    </li>
  )
}

/**
 * Dismissed (Codex's `rules-dismissed`): the rules the owner rejected, strongest first, each with Undo, which puts it
 * back in Suggestions. Its row and its Undo go once that is saved, so focus moves to the Undo of the row that took its
 * place, else to the line over the list (or, with none left, the line saying so), never the page body (WCAG 2.4.3).
 */
function DismissedTab({ dismissed, saving, onUndo }: { dismissed: OwnerRule[]; saving: boolean; onUndo: (rule: OwnerRule) => Promise<boolean> }) {
  const savingReasonId = useId()
  const tabRef = useRef<HTMLDivElement>(null)
  // Where the undone row stood, once its Undo is saved; the tab has redrawn without it when the effect runs.
  const undoneAt = useRef<number | null>(null)
  const [focusAsks, setFocusAsks] = useState(0)
  useEffect(() => {
    const index = undoneAt.current
    undoneAt.current = null
    if (index === null) return
    const tab = tabRef.current
    ;(tab?.querySelectorAll<HTMLElement>('[data-dismissed-rule] button')[index] ?? tab?.querySelector<HTMLElement>('[data-dismissed-focus]'))?.focus()
  }, [focusAsks])
  const shown = [...dismissed].sort(byStrength)
  const undo = async (rule: OwnerRule, index: number) => {
    if (!(await onUndo(rule))) return
    undoneAt.current = index
    setFocusAsks((count) => count + 1)
  }
  return (
    <div ref={tabRef} className="space-y-2">
      {shown.length === 0
        ? <Req ids={['R12.1']}><p tabIndex={-1} data-dismissed-focus="" className={cn('rounded-sm text-muted-foreground', FOCUS_TARGET)}>{t('No rejected rules. A suggestion you reject is listed here, with Undo.')}</p></Req>
        : <>
          <p tabIndex={-1} data-dismissed-focus="" className={cn('rounded-sm text-sm text-muted-foreground', FOCUS_TARGET)}>{t('Undo puts a rule back in Suggestions.')}</p>
          <ul className="divide-y divide-input border-t border-border">
            {shown.map((rule, index) => <DismissedRow key={rule.id} rule={rule} saving={saving} savingReasonId={savingReasonId} onUndo={() => void undo(rule, index)} />)}
          </ul>
          {saving && <p id={savingReasonId} className="text-xs text-muted-foreground">{t('Saving your last change. Undo works again once it’s saved.')}</p>}
        </>}
    </div>
  )
}

// ---------- The rules file and what strength means ----------

const SET_BY_ORDER: Record<OwnerRule['setBy'], number> = { owner: 0, approved: 1, learned: 2 }

/** The rules file as claude-mem writes it (my-rules.mjs renderRulesFile): approved rules that are on, by scope, set by you first, then strength. */
function rulesFileLines(rules: OwnerRule[], scopes: RuleScope[]) {
  const loaded = previewRules(rules)
  // The file is agent input, not UI chrome: keep its headings and whitespace verbatim.
  const ordered = [...scopes].sort(compareRuleScopes)
  return [
    { text: '# My Rules', ruleId: null as string | null },
    { text: '', ruleId: null },
    { text: 'How I want agents to work. Written by claude-mem from the rules I set or approved in My Rules.', ruleId: null },
    ...ordered.flatMap((scope) => {
      // The mapped model has only whole-day recency; sub-day ordering needs the original timestamps.
      const inScope = loaded.filter((rule) => rule.scopeId === scope.id).sort((a, b) => SET_BY_ORDER[a.setBy] - SET_BY_ORDER[b.setBy] || byStrength(a, b))
      return inScope.length ? [{ text: '', ruleId: null }, { text: `## ${rulesFileHeading(scope)}`, ruleId: null }, { text: '', ruleId: null }, ...inScope.map((rule) => ({ text: rule.when ? `- When ${rule.when}: ${lowerFirst(rule.then)}` : `- ${rule.then}`, ruleId: rule.id }))] : []
    }),
  ]
}

/** What the last copy did, worded for people. One definition; the buttons and the spoken line read it. */
type CopyOutcome = 'copied' | 'failed'
const COPY_OUTCOME_WORDS: Record<CopyOutcome, string> = { copied: 'Copied', failed: 'Could not copy. Select the text and copy it yourself.' }

/**
 * Copies text to the clipboard and remembers how it went until the next copy (no timer). A page that is not a secure
 * context (plain http at a LAN address, with the worker bound beyond localhost) has no `navigator.clipboard` at all:
 * the call throws before it returns a promise, so it is awaited inside the try and lands in the same "Could not copy"
 * as a refusal (PR #6210 review: the buttons showed nothing).
 */
function useCopy() {
  const [outcome, setOutcome] = useState<{ what: string; outcome: CopyOutcome } | null>(null)
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setOutcome({ what, outcome: 'copied' })
    } catch (error: unknown) {
      console.warn('[my-rules] copy failed', error)
      setOutcome({ what, outcome: 'failed' })
    }
  }
  return { copied: (what: string) => outcome?.what === what ? outcome.outcome : null, copy, reset: () => setOutcome(null) }
}

/**
 * "Preview rules file" (decision 7; c-rules-agent-file and c-ai-artifact): the MY-RULES.md claude-mem writes, with its
 * path to copy, how many rules it holds, whether Claude Code loads it (and the way to load it when it does not), then
 * the file itself with the lines changed this visit marked, and Copy. The file card of the old right rail.
 */
function RulesFileDialog({ rules, changed, open, onOpenChange }: { rules: OwnerRule[]; changed: Set<string>; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { mode } = useWorkspace()
  const { sourceKind, ruleScopes, rulesFile } = useWorkModel()
  const [loadError, setLoadError] = useState<string | null>(null)
  const { copied, copy, reset } = useCopy()
  const loaded = previewRules(rules).length
  const lines = rulesFileLines(rules, ruleScopes)
  const path = rulesFile?.path ?? '~/.claude-mem/MY-RULES.md'
  const instructionsPath = rulesFile?.instructionsPath ?? '~/.claude/CLAUDE.md'
  const load = () => { setLoadError(null); useStore.getState().loadRulesInClaudeCode().catch((error: unknown) => setLoadError(error instanceof Error ? error.message : String(error))) }
  const pathCopied = copied('path')
  const fileCopied = copied('file')
  return (
    <Req ids={['D7']}>
      <Dialog open={open} onOpenChange={(next) => { if (!next) reset(); onOpenChange(next) }}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="font-mono text-base [overflow-wrap:anywhere]">{path}</DialogTitle>
            <DialogDescription>
              {interpolate(t('Rebuilt from the synced rule records, so every machine gets the same file{mode}. Claude Code imports it from {path}. Suggested rules are not in it until you approve them.'), { mode: mode === 'web' ? t(' once it pulls your web changes') : '', path: instructionsPath })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <p className="text-sm font-medium tabular">{interpolate(t(loaded === 1 ? '{count} rule you set or approved' : '{count} rules you set or approved'), { count: loaded })}</p>
            <p className="text-xs text-muted-foreground">{t('claude-mem writes this file and loads it with your user-level instructions, never a project’s files.')}</p>
            {rulesFile?.loadedInClaudeCode && sourceKind !== 'sample' && <p className="text-xs text-muted-foreground">{interpolate(t('Loaded in Claude Code from {path}.'), { path: instructionsPath })}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void copy('path', path)}>{pathCopied === 'copied' ? <CheckIcon /> : <CopyIcon />}{pathCopied === 'copied' ? t(COPY_OUTCOME_WORDS.copied) : t('Copy path')}</Button>
            <Button variant="outline" size="sm" onClick={() => void copy('file', lines.map((line) => line.text).join('\n'))}>{fileCopied === 'copied' ? <CheckIcon /> : <CopyIcon />}{fileCopied === 'copied' ? t(COPY_OUTCOME_WORDS.copied) : t('Copy')}</Button>
            <p className="mono-number ml-auto text-xs text-muted-foreground">{interpolate(t('{rules} · {lines}'), { rules: interpolate(t(loaded === 1 ? '{count} rule' : '{count} rules'), { count: loaded }), lines: interpolate(t(lines.length === 1 ? '{count} line' : '{count} lines'), { count: lines.length }) })}</p>
          </div>
          {(pathCopied === 'failed' || fileCopied === 'failed') && <p role="alert" className="text-xs text-destructive">{t(COPY_OUTCOME_WORDS.failed)}</p>}
          {rulesFile && !rulesFile.loadedInClaudeCode && sourceKind !== 'cloud' && (
            <div className="space-y-1.5">
              <Button variant="outline" size="sm" onClick={load}>{t('Load my rules into Claude Code')}</Button>
              <p className="text-xs text-muted-foreground">{interpolate(t('Only rules you approved are loaded. Adds one line to {path}.'), { path: instructionsPath })}</p>
              {/* G17: plain words; the raw cause under Details. */}
              {loadError && (
                <div role="alert" data-slot="rules-load-failed" className="space-y-1">
                  <p className="text-xs text-attention-foreground">{t('Your rules were not loaded into Claude Code.')}</p>
                  <ErrorDetails cause={loadError} />
                </div>
              )}
            </div>
          )}
          {/* Line numbers in their own column (not copied with the text); lines wrap at 100 characters (F3). At most half
              the window tall (index.css --spacing-rules-file-preview, with its reason). */}
          <ol aria-label={t('File preview')} className="max-h-rules-file-preview overflow-auto rounded-lg border border-terminal-border bg-terminal py-3 font-mono text-[0.8125rem] leading-relaxed text-terminal-foreground">
            {lines.map((line, index) => {
              const changedNow = !!line.ruleId && changed.has(line.ruleId)
              return (
                <li key={index} className={cn('grid grid-cols-[3rem_minmax(0,100ch)] gap-x-3 pr-4', changedNow && 'bg-shipped/30')}>
                  <span aria-hidden="true" className="text-right text-terminal-foreground/60 tabular-nums select-none">{index + 1}</span>
                  <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text || ' '}{changedNow && <span className="sr-only"> ({t('Changed just now')})</span>}</span>
                </li>
              )
            })}
          </ol>
          {sourceKind === 'sample' && <p className="text-xs text-muted-foreground">{t('Wireframe: this preview is built from the page’s sample state; nothing is written to disk.')}</p>}
        </DialogContent>
      </Dialog>
    </Req>
  )
}

/** "Evidence strength": what the three bars on a suggestion mean (R14.14's bands). */
function EvidenceStrengthDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Evidence strength')}</DialogTitle>
          <DialogDescription>{t('The bars beside a suggestion count the requests or prompts it was seen in, worth less the longer ago it was last seen: half after a week.')} {t('Repeated requests alone cannot tell you whether a rule should always apply.')}</DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 text-sm">
          {RULE_STRENGTHS.map((strength) => (
            <div key={strength} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <dt className="flex items-center gap-2 font-medium"><StrengthBars strength={strength} />{t(RULE_STRENGTH_WORDS[strength])}</dt>
              <dd className="text-muted-foreground">{RULE_STRENGTH_MEANING[strength](t)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}

// ---------- Editor ----------

/** `scopeId` is a loaded scope's id, or NEW_PROJECT / NEW_SITUATION with `newScopeName`. */
interface Draft { id: string | null; scopeId: string; newScopeName: string; when: string; then: string; approving: boolean; expectedRuleVersion?: string | null; mergeSourceIds?: string[]; sourceVersions?: string[]; mergeIntoId?: string }
const FILE_EXAMPLE = 'files: src/foo/**, tests/*.ts'
const NEW_SCOPE: Record<string, RuleTier> = { 'new:project': 'project', 'new:situation': 'situation' }

function draftToRule(draft: Draft, scopes: RuleScope[]): NonNullable<RuleChange['rule']> {
  const newTier = NEW_SCOPE[draft.scopeId]
  if (newTier) return { scopeTier: newTier, scopeName: draft.newScopeName.trim(), when: draft.when.trim(), then: draft.then.trim() }
  const scope = scopes.find((entry) => entry.id === draft.scopeId)
  if (!scope) throw new Error(`No rule scope ${draft.scopeId}`)
  return { scopeTier: scope.tier, scopeName: scope.name, when: draft.when.trim(), then: draft.then.trim() }
}

/** True once the person typed or chose something the draft did not start with: closing then asks first (D b8 M173). */
const draftChanged = (draft: Draft, start: Draft) => draft.scopeId !== start.scopeId || draft.newScopeName !== start.newScopeName || draft.when !== start.when || draft.then !== start.then

/**
 * Add, edit, or edit-then-approve a rule (§14: people set rules too; c-rules-rule-editor): three fields of one shape
 * with ≥3:1 edges, examples as helper lines under the fields (the owner's own rules, R12.1), "Then" marked required,
 * a "Reads as" line, Cancel beside Save, and Save disabled with its reason while "Then" is empty (G16). A failed save
 * says so in plain words, with the raw cause under Details (G17). `onCloseAutoFocus` places focus when the button that
 * opened the editor is gone (an approved suggestion's card is redrawn as the next one's).
 */
function RuleEditor({ draft, start, error, saving, onChange, onClose, onSave, onCloseAutoFocus }: {
  draft: Draft | null; start: Draft | null; error: string | null; saving: boolean
  onChange: (draft: Draft) => void; onClose: () => void; onSave: () => void; onCloseAutoFocus: (event: Event) => void
}) {
  return (
    <Req ids={['R14.9', 'R13.7']}>
      <Dialog open={draft !== null} onOpenChange={(open) => { if (!open && !saving) onClose() }}>
        {draft && (
          <DialogContent hasUnsavedText={!!start && draftChanged(draft, start)} onCloseAutoFocus={onCloseAutoFocus} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
            {/* Mounted per opening, so the editor opens clean every time (quality M2: the "Then" error carried over). */}
            <RuleEditorFields draft={draft} error={error} saving={saving} onChange={onChange} onSave={onSave} />
          </DialogContent>
        )}
      </Dialog>
    </Req>
  )
}

function RuleEditorFields({ draft, error, saving, onChange, onSave }: { draft: Draft; error: string | null; saving: boolean; onChange: (draft: Draft) => void; onSave: () => void }) {
  const { mode } = useWorkspace()
  const { sourceKind, rules, ruleScopes } = useWorkModel()
  const reasonId = useId()
  const thenHelpId = useId()
  const whenHelpId = useId()
  const newTier = NEW_SCOPE[draft.scopeId]
  // Use the owner's own examples for ordinary conditions, and literal syntax for file patterns.
  const ownRules = rules.filter((rule) => rule.status === 'on' || rule.status === 'off')
  const ownThens = ownRules.map((rule) => rule.then)
  const whenExample = ownRules.find((rule) => rule.when && filePatterns(rule.when) === null)?.when
  const tier = newTier ?? ruleScopes.find((scope) => scope.id === draft.scopeId)?.tier
  const fileError = fileConditionError(draft.when, tier, t)
  const scopeNameExample = newTier && ruleScopes.find((scope) => scope.tier === newTier)?.name
  const isMerging = Array.isArray(draft.mergeSourceIds)
  const mergeSources = isMerging
    ? draft.mergeSourceIds!.map((id) => rules.find((entry) => entry.id === id)).filter((entry): entry is OwnerRule => Boolean(entry))
    : []
  const target = mergeSources.find((entry) => entry.id === draft.mergeIntoId)
  const sourcesChanged = isMerging && (!target || mergeSources.length !== draft.mergeSourceIds!.length ||
    mergeSources.some((entry, i) => mergeVersion(entry) !== draft.sourceVersions?.[i] ||
      (entry !== target && !canMergeRules(target, entry))))
  const candidates = target && !sourcesChanged && mergeSources.length < MAX_RULES_PER_MERGE
    ? rules.filter((entry) => canMergeRules(target, entry) && !draft.mergeSourceIds!.includes(entry.id))
    : []
  const recommended = new Set(mergeSources.flatMap((src) => similarMergeCandidates(src, candidates).map(({ other }) => other.id)))
  const sourceScope = (entry: OwnerRule) => displayScope(ruleScopes.find((scope) => scope.id === entry.scopeId)!)
  const toggleSource = (picked: OwnerRule) => {
    if (sourcesChanged) return
    const selection = target && toggleMergeSource(mergeSources, target, draft.then, picked)
    if (selection) onChange({ ...draft, ...selection, sourceVersions: selection.mergeSourceIds.map((id) =>
      id === picked.id ? mergeVersion(picked) : draft.sourceVersions![draft.mergeSourceIds!.indexOf(id)]) })
  }
  const [example, setExample] = useState(0)
  const [thenLeftEmpty, setThenLeftEmpty] = useState(false)
  const thenEmpty = !draft.then.trim()
  const scopeNameMissing = !!newTier && !draft.newScopeName.trim()
  const needsMoreToMerge = isMerging && mergeSources.length < 2
  const waitsFor = sourcesChanged ? t('The source rules changed. Close this window and select them again.')
    : needsMoreToMerge ? t('Pick at least two rules to merge.')
    : thenEmpty ? t('Save waits for the “Then” part: what the agent should do.')
    : scopeNameMissing ? (newTier === 'project' ? t('Save waits for the repo’s name.') : t('Save waits for the situation’s name.'))
    : draft.then.trim().length > 600 ? t('Shorten the instruction to 600 characters or fewer.')
    : fileError
  return (
    <>
      <DialogHeader>
        <DialogTitle>{isMerging ? interpolate(t('Merge {count} rules'), { count: mergeSources.length }) : draft.approving ? t('Edit, then approve') : draft.id ? t('Edit rule') : t('Add a rule')}</DialogTitle>
        <DialogDescription>{isMerging ? t('Only rules with the same scope and condition can merge. Unselected rules stay unchanged.') : t('Write it the way you’d say it. Saving puts it in MY-RULES.md, which loads with your user-level instructions from the next session.')}</DialogDescription>
      </DialogHeader>
      <fieldset className="grid min-w-0 gap-4" disabled={saving}>
        {isMerging && (
          <div data-slot="merge-sources-box" className="rounded-lg border border-border bg-muted/35 p-3 space-y-2">
            <p className="text-xs font-medium text-foreground">{interpolate(t('Merging these rules ({count})'), { count: mergeSources.length })}</p>
            <ul className="space-y-2">
              {mergeSources.map((src, index) => (
                <li key={src.id} className="flex flex-col items-start justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-2 text-xs sm:flex-row">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{interpolate(t('Rule {n}'), { n: index + 1 })}</span>
                      <span className="text-muted-foreground">{sourceScope(src)}</span>
                    </div>
                    <p className="text-foreground leading-relaxed [overflow-wrap:anywhere]">{ruleLine(src)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" variant="outline" size="xs" onClick={() => onChange({ ...draft, scopeId: src.scopeId, when: src.when, then: src.then })}>
                      {t('Use this wording')}
                    </Button>
                    {mergeSources.length > 1 && (
                      <Button type="button" variant="ghost" size="xs" aria-label={interpolate(t('Remove {rule} from merge'), { rule: src.then })} onClick={() => toggleSource(src)}>
                        <XIcon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {recommended.size > 0 && (
              <div data-slot="merge-recommendations" className="space-y-1.5 text-xs">
                <p className="font-medium">{t('Similar rules you can add')}</p>
                {candidates.filter((entry) => recommended.has(entry.id)).map((entry) => (
                  <div key={entry.id} className="flex items-center justify-between gap-2">
                    <p className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="text-muted-foreground">{sourceScope(entry)} · </span>
                      {ruleLine(entry)}
                    </p>
                    <Button type="button" size="xs" variant="outline" aria-label={interpolate(t('Add {rule} to merge'), { rule: entry.then })} onClick={() => toggleSource(entry)}>
                      <PlusIcon />{t('Add')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {candidates.length > recommended.size && (
              <Select value="" onValueChange={(nextId) => {
                const picked = candidates.find((entry) => entry.id === nextId)
                if (picked) toggleSource(picked)
              }}>
                <SelectTrigger className="w-full text-xs">
                  <SelectValue placeholder={t('Add another rule to merge…')} />
                </SelectTrigger>
                <SelectContent>
                  {candidates.filter((entry) => !recommended.has(entry.id)).map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {sourceScope(candidate)} · {candidate.then.slice(0, 72)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
        <div className="grid gap-1.5"><Label htmlFor="rule-scope">{t('Applies')}</Label>
          <Select value={draft.scopeId} onValueChange={(scopeId) => onChange({ ...draft, scopeId })}>
            <SelectTrigger id="rule-scope" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {RULE_TIERS.map(({ tier, label }) => (
                <SelectGroup key={tier}>
                  <SelectLabel>{t(label)}</SelectLabel>
                  {ruleScopes.filter((scope) => scope.tier === tier).map((scope) => <SelectItem key={scope.id} value={scope.id}>{scope.tier === 'everywhere' ? t('Everywhere') : scope.name}</SelectItem>)}
                  {tier !== 'everywhere' && <SelectItem value={`new:${tier}`}>{tier === 'project' ? t('A new repo…') : t('A new situation…')}</SelectItem>}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
        {newTier && (
          <div className="grid gap-1.5"><Label htmlFor="rule-scope-name" required>{newTier === 'project' ? t('Repo') : t('Situation')}</Label>
            <Input id="rule-scope-name" required value={draft.newScopeName} onChange={(event) => onChange({ ...draft, newScopeName: event.target.value })} aria-describedby={scopeNameExample ? `${whenHelpId}-scope` : undefined} />
            {scopeNameExample && <FieldHelperText id={`${whenHelpId}-scope`}>{interpolate(t('Example: {example}'), { example: scopeNameExample })}</FieldHelperText>}
          </div>
        )}
        <div className="grid gap-1.5"><Label htmlFor="rule-when" optional>{t('When')}</Label>
          <Input id="rule-when" value={draft.when} onChange={(event) => onChange({ ...draft, when: event.target.value })} aria-describedby={whenHelpId} error={fileError} />
          <FieldHelperText id={whenHelpId}>
            {tier === 'project' || fileError
              ? interpolate(t('Use paths relative to the project root, like “{example}”. List only exact paths or patterns with *, ** or ?, separated by commas.'), { example: FILE_EXAMPLE })
              : <>{whenExample && interpolate(t('Example: {example}'), { example: whenExample })} {t('Choose a repo to limit this rule to specific files.')}</>}
          </FieldHelperText>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="rule-then" required>{isMerging ? t('Edit combined wording') : t('Then')}</Label>
          <Textarea id="rule-then" required rows={3} value={draft.then} aria-describedby={ownThens.length ? thenHelpId : undefined}
            error={thenLeftEmpty && thenEmpty ? t('Say what the agent should do. This part is required.') : undefined}
            onChange={(event) => onChange({ ...draft, then: event.target.value })}
            onBlur={() => setThenLeftEmpty(true)} />
          {ownThens.length > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <FieldHelperText id={thenHelpId} className="min-w-0">{interpolate(t('Example: {example}'), { example: ownThens[example % ownThens.length] })}</FieldHelperText>
              {ownThens.length > 1 && <Button variant="link" size="xs" className="h-auto px-0 text-xs" onClick={() => setExample((index) => index + 1)}>{t('Another example')}</Button>}
            </div>
          )}
        </div>
        {!thenEmpty && (
          <div className="grid gap-1.5">
            <p className="section-label">{isMerging ? t('Final wording after merge') : t('Reads as')}</p>
            <p data-slot="rule-reads-as" className="[overflow-wrap:anywhere] rounded-lg border border-control-edge/55 bg-muted/40 px-3.5 py-2.5 text-sm">{ruleLine(draft)}</p>
          </div>
        )}
        {/* G17: plain words; the raw cause (the worker's reason, or a scope the page no longer lists) under Details. */}
        {error && (
          <div role="alert" data-slot="rule-save-failed" className="space-y-1">
            <FieldHelperText tone="error">{t('The rule was not saved.')}</FieldHelperText>
            <ErrorDetails cause={error} />
          </div>
        )}
      </fieldset>
      <DialogFooter className="gap-3 sm:flex-wrap sm:items-center">
        <p className="text-xs text-muted-foreground sm:mr-auto">{sourceKind === 'cloud' ? t('Saves in your cloud viewer as a work-state record; it syncs to your computers.') : sourceKind !== 'sample' ? t('Saves on this computer as a work-state record.') : mode === 'web' ? t('Saves from the web; every machine pulls it down.') : interpolate(t('Saves on {name} and syncs to your other machines.'), { name: HERE.name })}</p>
        <DialogClose asChild><Button variant="outline">{t('Cancel')}</Button></DialogClose>
        <Button onClick={onSave} busy={saving} busyLabel={t('Saving…')} aria-disabled={waitsFor ? true : undefined} aria-describedby={waitsFor ? reasonId : undefined}>
          {draft.mergeSourceIds?.length ? t('Merge rules') : draft.approving ? t('Save and approve') : t('Save rule')}
        </Button>
        {waitsFor && <p id={reasonId} data-slot="save-waits-for" className="basis-full text-xs text-muted-foreground sm:text-right">{waitsFor}</p>}
      </DialogFooter>
    </>
  )
}

// ---------- Page ----------

/**
 * No story and no saved rules yet: say so, and how to get learned rules, instead of showing anything made up. When
 * the rules cannot be read: plain words, Try again (a fresh read), and the raw cause under Details (G17).
 */
export function NoRulesYet({ onAdd, readError, refresh }: { onAdd: () => void; readError: string | null; refresh: AutoRefresh | null }) {
  const [reading, setReading] = useState(false)
  const waiting = refresh?.state === 'waiting-for-agent'
  const description = waiting
    ? t('Rule learning is waiting for an agent. Sign in to a supported agent on the worker machine, or add a rule yourself.')
    : t('claude-mem learns how you like to work from your requests on its own. You can also add one.')
  const readAgain = () => { setReading(true); void useStore.getState().retryWorkRead().finally(() => setReading(false)) }
  return (
    <Req ids={['R12.1']}>
      <Empty className="border bg-card/60">
        <EmptyHeader>
          <EmptyTitle>{readError ? t('Can’t read your rules right now') : t('No rules yet')}</EmptyTitle>
          <EmptyDescription>{readError ? t('My Rules could not read your saved rules. Nothing was changed; they show here again once the read works.') : description}</EmptyDescription>
          {/* Waiting for an agent: the runner's own sentence for why (#5535: the "why" in sight), then where to set My
              Work up to refresh through an API provider instead (#6214). The review's whole state is on Machine and
              sync (design pass Phase 4). */}
          {!readError && waiting && isWaitingForAgentReason(refresh?.error) && <EmptyDescription>{interpolate(t('Waiting to review: {reason}'), { reason: t(refresh.error) })}</EmptyDescription>}
          {!readError && waiting && (
            <EmptyDescription>
              <a href={API_PROVIDER_GUIDE_URL} target="_blank" rel="noopener noreferrer">
                {t('Configure My Work to use an API provider')}
              </a>
            </EmptyDescription>
          )}
        </EmptyHeader>
        <EmptyContent className="items-center gap-3">
          {readError
            ? <>
              <Button busy={reading} busyLabel={t('Reading…')} onClick={readAgain}><RefreshCwIcon />{t('Try again')}</Button>
              <div className="w-full max-w-md text-left"><ErrorDetails cause={readError} /></div>
            </>
            : <Button onClick={onAdd}><PlusIcon />{t('Add rule')}</Button>}
        </EmptyContent>
      </Empty>
    </Req>
  )
}

/** One tab: a link to its address, its words and how many rules it shows. */
function RulesTabLink({ tab, current, count }: { tab: RulesTab; current: boolean; count: number }) {
  const href = useRulesTabHref(tab)
  return <PageTab href={href} onPress={() => useStore.getState().showRulesTab(tab)} current={current} label={RULES_TAB_WORDS[tab](t)} count={count} data-rules-tab={tab} />
}

// A shown rule keeps its highlight 1.8 s: the smooth scroll to a rule far down the page takes up to about 1 s, and the
// highlight then stays long enough to spot the rule. Only the background changes; nothing folds or moves.
const SHOWN_HIGHLIGHT_MS = 1800

export function MyRules() {
  useI18n()
  const { mode } = useWorkspace()
  const { sourceKind, rules, ruleScopes, rulesLearning, rulesReadError, refresh } = useWorkModel()
  const sample = sourceKind === 'sample'
  const tab = useStore((state) => state.view.rulesTab) ?? OPENING_RULES_TAB
  // A tab whose press went with the tab it sat in (Show it on Suggestions) leaves focus to the page's heading at least.
  useHeadingTakesFocusWhenLayoutChanges(tab)
  // Saves, their receipts and Undo live in the store (rules-slice.ts), so live updates and leaving the page keep them.
  const { savedDecisions, history, changedIds, saving, saveError } = useStore.use.rules()
  const { runRuleSave, undoLastRuleChange, setRuleSaveError } = useStore.getState()
  // A decision shows as decided only while the rule is still the version that decision saved.
  const decisions = useMemo(() => currentRuleDecisions(rules, savedDecisions), [rules, savedDecisions])
  // The decisions of this visit, newest first: the store keeps them in the order they were saved (a rule's id is never
  // an integer-like key, so the object keeps that order; an Undo deletes its entry and a new decision adds it last).
  // Suggestions shows those made while it is shown; In use marks a rule approved on this visit.
  const decided = useMemo(() => Object.keys(savedDecisions).reverse().flatMap((ruleId) => {
    const decision = decisions[ruleId]
    const rule = rules.find((entry) => entry.id === ruleId)
    return decision && rule ? [{ rule, decision }] : []
  }), [savedDecisions, decisions, rules])
  const changed = useMemo(() => new Set(changedIds), [changedIds])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [draftStart, setDraftStart] = useState<Draft | null>(null)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [fileOpen, setFileOpen] = useState(false)
  const [strengthOpen, setStrengthOpen] = useState(false)
  // What a screen reader hears once a decision, or its Undo, is saved. One line, out of sight.
  const [heard, setHeard] = useState('')
  // The last change, with its receipt and Undo, shows only on the tab it was made on (RuleChangeRecord.madeOnTab), so
  // the Undo beside it always undoes what that tab shows.
  const lastChange = history.at(-1) ?? null
  const receipt = lastChange?.madeOnTab === tab ? lastChange : null
  const canUndoLast = !!lastChange?.undo && !!lastChange.ruleId && ruleUndoIsCurrent(lastChange.ruleId, lastChange.expectedVersion, rules)
  // An Undo whose line goes with it (the receipt above the tab, a rule's switch result) leaves focus on the rule it
  // undid where the tab shows it (its row on In use, its Undo on Dismissed), else on the page's heading: never the page
  // body (WCAG 2.4.3). A refused or failed Undo keeps its line, and focus stays on its button.
  const undoneRuleId = useRef<string | null>(null)
  const [undoFocusAsks, setUndoFocusAsks] = useState(0)
  useEffect(() => {
    const ruleId = undoneRuleId.current
    undoneRuleId.current = null
    if (ruleId === null || (document.activeElement !== null && document.activeElement !== document.body)) return
    const target = ruleRowButton(ruleId) ?? document.querySelector<HTMLElement>(`[data-dismissed-rule="${CSS.escape(ruleId)}"] button`)
    if (target) target.focus()
    else focusViewHeading()
  }, [undoFocusAsks])
  const undoLastChange = async () => {
    const ruleId = lastChange?.ruleId ?? null
    await undoLastRuleChange()
    undoneRuleId.current = ruleId
    setUndoFocusAsks((count) => count + 1)
  }

  const counts = rulesTabCounts(rules)
  const inUse = rulesInTab(rules, 'in-use')
  const waiting = rankSuggestions(rulesInTab(rules, 'suggestions'), strengthScore)
  const dismissed = rulesInTab(rules, 'dismissed')
  const approvedNow = new Set(decided.filter(({ decision }) => decision === 'approved').map(({ rule }) => rule.id))
  // The last switch of a rule, while it is still the latest change: shown on that rule with its Undo.
  const toggled: ToggleResult | null = lastChange?.ruleId && (lastChange.undo?.action === 'turn-on' || lastChange.undo?.action === 'turn-off')
    ? { ruleId: lastChange.ruleId, on: lastChange.undo.action === 'turn-off', canUndo: !saving && canUndoLast, onUndo: () => void undoLastChange() }
    : null

  /**
   * Saves one change from the page and says whether it was saved; a refusal shows above the tab. The receipt describes
   * the rule as the save returned it.
   */
  const save = (change: RuleChange, describe: (saved: RuleSaveResult) => RuleSaveOutcome): Promise<boolean> =>
    runRuleSave(change, describe).then((saved) => saved !== null, (error: unknown) => { setRuleSaveError(error instanceof Error ? error.message : String(error)); return false })
  // A rule in use, shown on In use: its row scrolled to once the tab has drawn it, lit for a moment, and its button
  // given focus (Show it, which had it, went with Suggestions: WCAG 2.4.3).
  const rowToFocus = useRef<string | null>(null)
  const [rowFocusAsks, setRowFocusAsks] = useState(0)
  useEffect(() => {
    const ruleId = rowToFocus.current
    rowToFocus.current = null
    if (ruleId !== null) ruleRowButton(ruleId)?.focus({ preventScroll: true })
  }, [rowFocusAsks])
  const showRule = (ruleId: string) => {
    useStore.getState().showRulesTab(OPENING_RULES_TAB, { elementId: ruleElementId(ruleId) })
    rowToFocus.current = ruleId
    setRowFocusAsks((count) => count + 1)
    setHighlighted(ruleId)
    setTimeout(() => setHighlighted(null), SHOWN_HIGHLIGHT_MS)
  }
  const headingFor = (scopeId: string, scopes: RuleScope[]) => { const scope = scopes.find((entry) => entry.id === scopeId); return scope ? scope.tier === 'everywhere' ? uiMessage('Everywhere') : scope.name : uiMessage('its scope') }
  const savedRule = (saved: RuleSaveResult, rule: OwnerRule) => saved.model.rules.find((entry) => entry.id === rule.id) ?? rule

  // A decision keeps no receipt above the tab: its result line on Suggestions is where it shows, with its Undo.
  const decide = async (rule: OwnerRule, decision: Decision) => {
    const saved = await save({ action: decision === 'approved' ? 'approve' : 'dismiss', ruleId: rule.id }, () => ({ decision: { ruleId: rule.id, decision }, change: null }))
    if (saved) setHeard(interpolate(RULE_DECISION_HEARD[decision](t), { name: ruleName(rule) }))
    return saved
  }
  const undoDecision = async (rule: OwnerRule) => {
    const saved = await save({ action: 'restore-suggestion', ruleId: rule.id }, () => ({ decision: { ruleId: rule.id, decision: null }, change: null }))
    if (saved) setHeard(interpolate(t('Put {name} back in Suggestions'), { name: ruleName(rule) }))
    return saved
  }
  // Dismissed's Undo: the rule goes back to Suggestions, with a receipt on Dismissed whose Undo rejects it again.
  const restore = (rule: OwnerRule) => save({ action: 'restore-suggestion', ruleId: rule.id }, (saved) => ({
    decision: { ruleId: rule.id, decision: null },
    change: { ...ruleReceipt('Put {name} back in Suggestions', { name: ruleName(savedRule(saved, rule)) }), ruleId: rule.id, undo: { action: 'dismiss', ruleId: rule.id }, madeOnTab: 'dismissed' },
  }))
  // The button that opened the editor, and the rule its save wrote, so focus can go somewhere sensible when that button
  // is gone at close.
  const draftOpener = useRef<Element | null>(null)
  const draftSavedRuleId = useRef<string | null>(null)
  const openDraft = (next: Draft) => { draftOpener.current = document.activeElement; draftSavedRuleId.current = null; setDraftError(null); setDraft(next); setDraftStart(next) }
  // The button that opened the editor can be gone at close (quality M5): an approved suggestion's card is redrawn as
  // the next one's, an edited rule moved to another scope is redrawn there closed, and Add rule on "No rules yet" goes
  // with that screen. Focus goes to the Suggestions tab's target (the next statement, else the newest result), else the
  // saved rule's row, else (left to the dialog) the page's heading: never the page body.
  const placeFocusAfterEditor = (event: Event) => {
    const opener = draftOpener.current
    const savedRuleId = draftSavedRuleId.current
    draftOpener.current = null
    draftSavedRuleId.current = null
    if (!opener || opener.isConnected) return
    const content = document.querySelector('[data-rules-content]')
    const target = (content?.getAttribute('data-rules-content') === 'suggestions' ? suggestionsFocusTarget(content) : null)
      ?? (savedRuleId === null ? null : ruleRowButton(savedRuleId))
    if (!target) return
    event.preventDefault()
    target.focus()
  }
  const actions: RuleActions = {
    saving,
    onToggle: (rule, on) => save({ action: on ? 'turn-on' : 'turn-off', ruleId: rule.id },
      (saved) => ({ change: { ...ruleReceipt(on ? 'Turned on {name}' : 'Turned off {name}', { name: ruleName(savedRule(saved, rule)) }), ruleId: rule.id, undo: { action: on ? 'turn-off' : 'turn-on', ruleId: rule.id }, madeOnTab: 'in-use' } })),
    onEdit: (rule) => openDraft({ id: rule.id, scopeId: rule.scopeId, newScopeName: '', when: rule.when, then: rule.then, approving: false, expectedRuleVersion: ruleVersion(rule) }),
    onMerge: (rule) => openDraft({ id: rule.id, scopeId: rule.scopeId, newScopeName: '', when: rule.when, then: rule.then, approving: false, mergeSourceIds: [rule.id], sourceVersions: [mergeVersion(rule)], mergeIntoId: rule.id }),
  }
  const closeDraft = () => { setDraft(null); setDraftStart(null) }
  const saveDraft = async () => {
    if (!draft || saving || !draft.then.trim() || (NEW_SCOPE[draft.scopeId] && !draft.newScopeName.trim())) return
    if (Array.isArray(draft.mergeSourceIds) && draft.mergeSourceIds.length < 2) return
    setDraftError(null)
    let rule: NonNullable<RuleChange['rule']>
    try { rule = draftToRule(draft, ruleScopes) } catch (error) { setDraftError(error instanceof Error ? error.message : String(error)); return }
    const before = draft.id ? rules.find((entry) => entry.id === draft.id) : undefined
    const previousRule = before && { ...draftToRule({ ...draft, scopeId: before.scopeId, when: before.when, then: before.then }, ruleScopes) }
    const change: RuleChange = draft.mergeSourceIds?.length
      ? { action: 'merge', sourceRuleIds: draft.mergeSourceIds, sourceVersions: draft.sourceVersions, intoRuleId: draft.mergeIntoId, rule }
      : draft.id
        ? { action: draft.approving ? 'approve' : 'edit', ruleId: draft.id, rule, expectedRuleVersion: draft.expectedRuleVersion }
        : { action: 'add', rule }
    const describe = (saved: RuleSaveResult): RuleSaveOutcome => {
      if (draft.mergeSourceIds?.length) {
        const mergedId = saved.savedRuleId ?? draft.mergeIntoId ?? null
        const named = (mergedId ? saved.model.rules.find((entry) => entry.id === mergedId) : undefined) ?? rule
        draftSavedRuleId.current = mergedId
        return { change: { ...ruleReceipt('Merged into {name}', { name: ruleName(named) }), ruleId: mergedId, undo: null, madeOnTab: 'in-use' } }
      }
      // Edited, then approved: a decision like Approve, shown as its result line on Suggestions.
      if (draft.id && draft.approving) return { change: null, decision: { ruleId: draft.id, decision: 'approved' } }
      if (draft.id) {
        const named = saved.model.rules.find((entry) => entry.id === draft.id) ?? rule
        draftSavedRuleId.current = draft.id
        return { change: { ...ruleReceipt('Edited {name}', { name: ruleName(named) }), ruleId: draft.id, undo: { action: 'edit', ruleId: draft.id, rule: previousRule }, madeOnTab: 'in-use' } }
      }
      // The worker names the rule it saved; an older one leaves only a unique match to go on, never the first new row.
      const added = addedRuleFromSave(saved.model, rules, rule, saved.savedRuleId ?? undefined)
      draftSavedRuleId.current = added?.id ?? null
      return { change: added
        ? { ...ruleReceipt('Added {name} under {scope}', { name: ruleName(added), scope: headingFor(added.scopeId, saved.model.ruleScopes) }), ruleId: added.id, undo: { action: 'dismiss', ruleId: added.id }, madeOnTab: 'in-use' }
        : { ...ruleReceipt('Saved {name}', { name: ruleName(rule) }), ruleId: null, undo: null, madeOnTab: 'in-use' } }
    }
    try {
      if (await runRuleSave(change, describe)) {
        if (draft.id && draft.approving) setHeard(interpolate(t('Edited and approved {name}'), { name: ruleName(rule) }))
        closeDraft()
      }
    } catch (error) {
      setDraftError(error instanceof Error ? error.message : String(error))
    }
  }
  const startAdding = () => openDraft({ id: null, scopeId: 'everywhere', newScopeName: '', when: '', then: '', approving: false })
  const startMerging = (sources: OwnerRule[], into: OwnerRule) => {
    if (sources.some((entry) => entry !== into && !canMergeRules(into, entry))) return
    openDraft({
      id: into.id,
      scopeId: into.scopeId,
      newScopeName: '',
      when: into.when,
      then: mergedWording(sources),
      approving: false,
      mergeSourceIds: sources.map((entry) => entry.id),
      sourceVersions: sources.map(mergeVersion),
      mergeIntoId: into.id,
    })
  }
  const editor = <RuleEditor draft={draft} start={draftStart} error={draftError} saving={saving} onChange={setDraft} onClose={closeDraft} onSave={() => void saveDraft()} onCloseAutoFocus={placeFocusAfterEditor} />

  if (rulesReadError || (!sample && rules.length === 0 && !rulesLearning)) {
    return (
      <div className="space-y-5">
        <NoRulesYet onAdd={startAdding} readError={rulesReadError} refresh={refresh} />
        {editor}
      </div>
    )
  }

  const content: Record<RulesTab, () => ReactNode> = {
    'in-use': () => <InUseTab rules={rules} inUse={inUse} approvedNow={approvedNow} highlighted={highlighted} toggled={toggled} actions={actions} onAdd={startAdding} onMerge={startMerging} />,
    suggestions: () => <SuggestionsTab allRules={rules} waiting={waiting} decisionsNewestFirst={decided} saving={saving} onDecide={decide} onUndo={undoDecision} onShow={(rule) => showRule(rule.id)}
      onEdit={(rule) => openDraft({ id: rule.id, scopeId: rule.scopeId, newScopeName: '', when: rule.when, then: rule.then, approving: true, expectedRuleVersion: ruleVersion(rule) })}
      onMerge={startMerging} />,
    dismissed: () => <DismissedTab dismissed={dismissed} saving={saving} onUndo={restore} />,
  }
  return (
    <Req ids={['R4.6', 'R7.3']}>
      <div className="space-y-5 md:space-y-6">
        <Req ids={['R12.3', 'R12.2']}><LeadLine>{t('How you want work done across focus areas.')}</LeadLine></Req>
        <PageTabs label={t('My Rules views')}>
          {RULES_TABS.map((entry) => <RulesTabLink key={entry} tab={entry} current={entry === tab} count={counts[entry]} />)}
        </PageTabs>

        {/* G17: plain words; a raw cause (the worker's reason) under Details. The store's own refusal of a stale Undo is
            written for people, so it is the line itself. */}
        {saveError && (
          <div role="alert" data-slot="rule-change-failed" className="space-y-1 border-l-2 border-attention-border py-1 pl-3 text-xs">
            <p className="text-attention-foreground">{saveError === RULE_CHANGED_SINCE_EDIT ? t(RULE_CHANGED_SINCE_EDIT) : t('The rule change was not saved.')}</p>
            {saveError !== RULE_CHANGED_SINCE_EDIT && <ErrorDetails cause={saveError} />}
          </div>
        )}
        {receipt && (
          <Req ids={['R13.7', 'D7']}>
            <div role="status" data-slot="rule-receipt" className="space-y-1 border-l-2 border-shipped-border py-1 pl-3 text-xs">
              <p className="flex items-start gap-1.5 font-medium text-shipped-foreground"><CheckIcon className="mt-px size-3.5 shrink-0" />{renderRuleReceipt(receipt)}.</p>
              <p className="text-muted-foreground">{savedWhere(mode, sample)}.{sample && <span className="italic">{' '}{t('Wireframe: not actually written.')}</span>}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={() => setFileOpen(true)}>{t('View in MY-RULES.md')}</Button>
                {rules.some((rule) => rule.id === receipt.ruleId && RULES_TAB_OF_STATUS[rule.status] === OPENING_RULES_TAB) && <Button variant="outline" size="sm" onClick={() => showRule(receipt.ruleId!)}>{t('Show the rule')}</Button>}
                {/* A merge has no Undo, so it shows none. */}
                {receipt.undo && <Button variant="outline" size="sm" onClick={() => void undoLastChange()} disabled={saving || !canUndoLast}>{t('Undo')}</Button>}
              </div>
            </div>
          </Req>
        )}

        {/* The tab shown, a region named by its tab. */}
        <section aria-label={RULES_TAB_WORDS[tab](t)} data-rules-content={tab}>{content[tab]()}</section>

        {/* A group, not a landmark: both open a dialog on the page; neither goes anywhere. */}
        <div role="group" aria-label={t('More about your rules')} className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-border pt-1.75 md:mt-6.5">
          {tab === 'suggestions' && <QuietButton onPress={() => setStrengthOpen(true)}><ListFilterIcon aria-hidden="true" />{t('Evidence strength')}</QuietButton>}
          <QuietButton onPress={() => setFileOpen(true)}><FileTextIcon aria-hidden="true" />{t('Preview rules file')}</QuietButton>
        </div>
        <p role="status" data-slot="rules-heard" className="sr-only">{heard}</p>

        <RulesFileDialog rules={rules} changed={changed} open={fileOpen} onOpenChange={setFileOpen} />
        <EvidenceStrengthDialog open={strengthOpen} onOpenChange={setStrengthOpen} />
        {editor}
      </div>
    </Req>
  )
}
