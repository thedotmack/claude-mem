import { Fragment, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRightIcon, ChevronRightIcon, RotateCwIcon } from 'lucide-react'
import { FocusArtworkImage } from '@/components/focus-artwork'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { needsYou, type Request } from '@/data'
import { formatPromptDay } from '@/lib/prompt-time'
import { displayTime } from '@/lib/display-time'
import { interpolate, useI18n } from '@/lib/i18n'
import { focusOverview, type FocusOverviewRow } from '@/live/focus-overview'
import { DEFAULT_CLOUD_SYNC_OFFER } from '../../../../../shared/setup-funnel.ts'
import type { RevealSets, SetupExtraction, SetupRecentPrompt, SetupScanAgent } from '../setup-data'
import { promptStamp, recordedNextStepText } from '../setup-reveal'
import { joinNames, offerPriceWords } from '../format'
import { PageHeading, SetupActions, SetupButton, SetupRefusal, ToolMark, type SetupBack } from './shared'

// The rows below repeat the selection My Work's focus board made (first areas, show all) so setup can draw rows instead
// of its scaled-down board. The board was deleted in design pass Phase 7 (Focus areas lists every kept area on its
// Current tab); the numbers stay setup's own, each with its reason.

/**
 * Areas before "Show all <n> focus areas": three, as Codex's setup-found screen lists. Reason (content-priority):
 * measured 2026-11-29 on the sample at 1440×900, the headline takes two rows and a row is 82px, so with three rows the
 * trial's buttons end at about 850px of 900; a fourth row pushed them to 933px, off the first screen.
 */
export const FOCUS_OVERVIEW_FIRST_AREAS = 3
/**
 * Requests named in an area's folded work, and in the "still being sorted" list, before "<n> more in My Work": three,
 * as My Work's board card named. Reason (progressive-disclosure): the fold previews the work and counts the rest, which
 * My Work lists in full.
 */
const FOCUS_OVERVIEW_REQUESTS_NAMED = 3

/** A few requests by title, with the rest counted (FOCUS_OVERVIEW_REQUESTS_NAMED). */
function NamedRequests({ requests, ...props }: { requests: Request[]; id?: string; 'aria-labelledby'?: string; className?: string }) {
  const { t } = useI18n()
  return (
    <ul {...props}>
      {requests.slice(0, FOCUS_OVERVIEW_REQUESTS_NAMED).map((request) => <li key={request.id}>{request.title ?? t('New request')}</li>)}
      {requests.length > FOCUS_OVERVIEW_REQUESTS_NAMED && <li className="reveal-more-count">{interpolate(t('{count} more in My Work'), { count: requests.length - FOCUS_OVERVIEW_REQUESTS_NAMED })}</li>}
    </ul>
  )
}

/** No logged-in agent yet: the prompts themselves, counted per agent and quoted as typed. The cards follow in My Work. */
function PromptsOnly({ agents, recentPrompts }: { agents: SetupScanAgent[]; recentPrompts: SetupRecentPrompt[] }) {
  const { t } = useI18n()
  return (
    <div className="reveal-sets">
      <section className="reveal-set is-landed" aria-labelledby="reveal-prompts">
        <h2 id="reveal-prompts">{t('Conversations')}</h2>
        <ol>
          {agents.map((agent) => (
            <li key={agent.id} className="reveal-card">
              <ToolMark id={agent.id} name={agent.label} />
              <div>
                <p className="title">{agent.label}</p>
                <p className="meta tabular">{interpolate(t('{count} messages'), { count: agent.prompts.toLocaleString('en-US') })}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      {recentPrompts.length > 0 && (
        <section className="reveal-set is-landed" aria-labelledby="reveal-latest">
          <h2 id="reveal-latest">{t('Latest')}</h2>
          <ol>
            {recentPrompts.map((prompt) => (
              <li key={`${prompt.agent}-${prompt.at}`} className="reveal-card">
                <span className="lead-icon" aria-hidden="true">“</span>
                <div>
                  <p className="quote">“{prompt.text}”</p>
                  <p className="meta">{displayTime(formatPromptDay(promptStamp(prompt.at)))}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}

/** One fact on an area's row: its words, and the tone of the fact that needs the person. */
interface AreaFact { words: string; attention?: boolean }

/**
 * One focus area as a row (design pass Phase 12, Codex's `.listrow` in setup-found): a small version of its picture, the
 * name and its recorded counts. The whole row opens the area's work in place, as the card does in Claude D21 (there is
 * no area page to open during setup): no "Explore this focus" or "Work & evidence" button of its own. The row is the
 * fold's button inside the area's heading, so its name stays a heading and the row is one 44px+ target.
 */
function AreaRow({ row, workLoading, incomplete }: { row: FocusOverviewRow; workLoading: boolean; incomplete: boolean }) {
  const { t } = useI18n()
  const { area, requests: work, needsYou: waiting, working: moving } = row
  const active = work.filter((request) => !request.closed)
  const next = active.find(needsYou) ?? active.find((request) => request.state === 'working')
  const nextText = next ? recordedNextStepText(next, t) : null
  // Requests already linked to this area count even while others are still being connected or could not be read.
  const facts: AreaFact[] = [
    ...(area.status === 'suggested' ? [{ words: t('Suggested focus') }] : []),
    { words: workLoading && active.length === 0 ? t('Connecting work…') : interpolate(active.length === 1 ? t('{count} request') : t('{count} requests'), { count: active.length }) },
    ...(waiting > 0 ? [{ words: interpolate(waiting === 1 ? t('{count} needs you') : t('{count} need you'), { count: waiting }), attention: true }] : []),
    ...(moving > 0 ? [{ words: interpolate(t('{count} working'), { count: moving }) }] : []),
    ...(incomplete ? [{ words: t('Some work could not be read') }] : []),
  ]
  return (
    <li className="reveal-area">
      <Collapsible>
        <h3 className="reveal-area-heading">
          <CollapsibleTrigger className="reveal-area-row">
            <span className="reveal-thumb" aria-hidden="true">
              <FocusArtworkImage area={area} />
            </span>
            <span className="reveal-area-text">
              <span className="reveal-area-name text-row-title">{area.name}</span>
              <span className="reveal-area-meta tabular">
                {facts.map((fact, index) => <Fragment key={fact.words}>
                  {index > 0 && <span className="reveal-area-sep" aria-hidden="true">·</span>}
                  <span className={fact.attention ? 'is-attention' : undefined}>{fact.words}</span>
                </Fragment>)}
              </span>
            </span>
            <ChevronRightIcon className="reveal-area-chevron" aria-hidden="true" />
          </CollapsibleTrigger>
        </h3>
        <CollapsibleContent className="reveal-evidence">
          <p className="reveal-goal">{area.goal ?? area.about ?? t('A recurring thread in your work.')}</p>
          {area.quotes[0] && <blockquote>“{area.quotes[0].quote}”<cite>{displayTime(formatPromptDay(area.quotes[0].at))}</cite></blockquote>}
          {!area.quotes.length && area.evidence && <p>{area.evidence}</p>}
          {area.timesAsked !== null && <p>{interpolate(t('Mentioned {count} times in the reviewed prompts'), { count: area.timesAsked })}</p>}
          {nextText && <p className="reveal-next">{nextText}</p>}
          {active.length > 0 ? <NamedRequests requests={active} />
            : <p>{incomplete ? t('Some requests could not be read. The work shown may be incomplete.') : workLoading ? t('Work is still being connected to this area.') : t('No linked requests yet. Focus areas can appear before their work is sorted.')}</p>}
          {area.asks.length > 0 && <p>{interpolate(area.asks.length === 1 ? t('{count} recorded ask · not linked to a request yet') : t('{count} recorded asks · not linked to requests yet'), { count: area.asks.length })}</p>}
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/**
 * The areas this scan found, as rows (design pass Phase 12, Codex D15): the first ones in the owner's order, "Show all
 * {count} focus areas", and the requests still being sorted. The kept areas when there are any, else the suggested ones
 * (a first scan suggests every area it finds). Finding an area, the suggested areas beside kept ones and "What else came
 * through" live in the app. Reading them never starts inference.
 */
function FocusAreaRows({ listed, sorting, loading, workLoading, incomplete, emptyMessage }: {
  listed: FocusOverviewRow[]; sorting: Request[]; loading: boolean; workLoading: boolean; incomplete: boolean; emptyMessage?: string
}) {
  const { t } = useI18n()
  const sortingIds = useId()
  const [showAll, setShowAll] = useState(false)
  const [showSorting, setShowSorting] = useState(false)
  const visible = showAll ? listed : listed.slice(0, FOCUS_OVERVIEW_FIRST_AREAS)
  const showAllLink = listed.length > FOCUS_OVERVIEW_FIRST_AREAS
  return (
    <section className="reveal-areas" aria-labelledby="reveal-areas-heading" aria-busy={loading}>
      <h2 id="reveal-areas-heading" className="sr-only">{t('Your focus areas')}</h2>
      {loading && visible.length === 0 ? <div className="reveal-areas-empty" role="status"><p>{t('Finding the threads in your work…')}</p></div>
        : visible.length === 0 ? <p className="reveal-areas-empty">{emptyMessage ?? t('No focus areas found in this scan. You can continue setup and review your work later.')}</p>
          : <ol className="reveal-area-list">{visible.map((row) => <AreaRow key={row.area.id} row={row} workLoading={workLoading} incomplete={incomplete} />)}</ol>}
      {(showAllLink || sorting.length > 0) && <div className="reveal-links">
        {showAllLink && <SetupButton look="text" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? t('Show priority areas') : interpolate(t('Show all {count} focus areas'), { count: listed.length })}</SetupButton>}
        {/* A link like the others on this line: it opens the requests not in a focus area yet, below the line. */}
        {sorting.length > 0 && (
          <SetupButton look="text" id={`${sortingIds}-trigger`} className="reveal-sorting" aria-expanded={showSorting} aria-controls={`${sortingIds}-list`} onClick={() => setShowSorting(!showSorting)}>
            <span className="tabular">{interpolate(t('{count} still being sorted'), { count: sorting.length })}</span>
          </SetupButton>
        )}
      </div>}
      {showSorting && sorting.length > 0 && <NamedRequests id={`${sortingIds}-list`} aria-labelledby={`${sortingIds}-trigger`} className="reveal-sorting-list" requests={sorting} />}
    </section>
  )
}

/** The first payoff is the same saved focus areas as My Work. Areas and their work land independently. */
export function RevealScreen({ agents, reveal, extraction, uploadedAgents, recentPrompts, hostedNotice, scanComplete = false, installedAgentCount = 0, skipped = false, back, onContinue, onStartTrial, busy, refusal }: {
  agents: SetupScanAgent[]; reveal: RevealSets; extraction: SetupExtraction | null; uploadedAgents: string[] | null; recentPrompts: SetupRecentPrompt[]; hostedNotice?: string | null
  scanComplete?: boolean
  installedAgentCount?: number
  /** The person skipped the scan after it stopped. */
  skipped?: boolean
  back?: SetupBack | null
  onContinue: () => void
  onStartTrial?: () => void
  busy?: boolean
  /**
   * The trial's storage choice could not be saved: the page's alert (setup-page.tsx), shown right above the trial's
   * button, which sends it again ("Retry saving choice").
   */
  refusal?: ReactNode
}) {
  const { t, locale } = useI18n()
  // The results came only from the tools the person chose to upload.
  const withPrompts = agents.filter((agent) => agent.prompts > 0 && (!uploadedAgents || uploadedAgents.includes(agent.id)))
  const promptCount = withPrompts.reduce((sum, agent) => sum + agent.prompts, 0)
  // The person kept everything local and no earlier run left results: say that instead of promising knowledge that
  // was never built. This reads the recorded answer, because an upload can also come back with nothing to show.
  const hasResults = !!(reveal.focusAreas?.length || reveal.goalCount || reveal.workCount || reveal.ruleCount || reveal.requests?.length)
  const promptsOnly = extraction?.state === 'waiting-for-agent' && !hasResults
  const finished = extraction?.state === 'ok' || extraction?.state === 'failed'
  const hasHistory = agents.some(agent => agent.prompts > 0) || recentPrompts.length > 0
  const keptLocal = uploadedAgents?.length === 0 && hasHistory && !hasResults
  const freshInstall = scanComplete && !hasHistory && !hasResults && !reveal.requestReadErrorCount
    && extraction?.state !== 'running' && extraction?.state !== 'failed'
  const overview = useMemo(() => focusOverview(reveal.focusAreas ?? [], reveal.requests ?? []), [reveal.focusAreas, reveal.requests])
  // The kept areas when there are any, else the suggested ones (FocusAreaRows); the headline counts the same rows.
  const listed = overview.areas.length ? overview.areas : overview.suggested
  const incomplete = (reveal.requestReadErrorCount ?? 0) > 0
  // The trial the button starts is the default offer (setup-page.tsx), so its words take that offer's price.
  const trialOfferWords = offerPriceWords(DEFAULT_CLOUD_SYNC_OFFER)
  const trialRow = useRef<HTMLDivElement>(null)
  const firstArea = reveal.focusAreas?.find(area => area.name.trim())?.name
  const nextSessionCopy = freshInstall
    ? t('With Cloud Sync, your next agent can pick up where you left off, even on another device.')
    : t('Pick up your next session in another agent or on another device.')
  const continueRow = onStartTrial ? (
    <div className="reveal-trial">
      <p>{firstArea ? interpolate(t('Pick up {area} in another agent or on another device.'), { area: firstArea })
        : hasResults || promptCount > 0 ? t('Pick up this work in another agent or on another device.')
        : nextSessionCopy}</p>
      <small>{interpolate(t('No card needed for your first {days} days. Continue for {price}/month if you choose.'), trialOfferWords)}{' '}
        {t('Sync saved prompts, memories and summaries to your private account, along with Work View groups, progress, reviews and published links.')}</small>
      {refusal && <SetupRefusal row={trialRow}>{refusal}</SetupRefusal>}
      <SetupActions ref={trialRow} back={back} after={<SetupButton look="text" disabled={busy} onClick={onContinue}>{t('Annual or local setup')}</SetupButton>}>
        <SetupButton busy={busy} onClick={onStartTrial}>
          {refusal ? <><RotateCwIcon aria-hidden="true" />{t('Retry saving choice')}</>
            : <>{interpolate(t('Try Cloud Sync free for {days} days'), trialOfferWords)} <ArrowRightIcon aria-hidden="true" /></>}
        </SetupButton>
      </SetupActions>
    </div>
  ) : (
    <SetupActions back={back}>
      <SetupButton onClick={onContinue}>{t('Continue')} <ArrowRightIcon aria-hidden="true" /></SetupButton>
    </SetupActions>
  )
  if (freshInstall || keptLocal || ((hostedNotice || skipped) && !hasResults)) {
    const title = freshInstall && installedAgentCount > 0
      ? interpolate(installedAgentCount === 1 ? t('{count} agent is set up') : t('{count} agents are set up'), { count: installedAgentCount })
      : t('Start with your next session')
    return (
      <section aria-labelledby="reveal-title">
        <PageHeading id="reveal-title" title={title}
          lead={hostedNotice ? t(hostedNotice) : t('Your agents can build memory as you work.')} />
        {continueRow}
      </section>
    )
  }
  const agentNames = withPrompts.map((agent) => agent.label)
  const agentsJoined = locale === 'zh-CN'
    ? (agentNames.length < 2 ? agentNames.join('') : `${agentNames.slice(0, -1).join('、')} 和 ${agentNames[agentNames.length - 1]}`)
    : locale === 'ko' || locale === 'fr' ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(agentNames)
    : joinNames(agentNames)

  const leadText = promptCount > 0
    ? interpolate(t('{count} messages from {agents}'), {
        count: promptCount.toLocaleString(locale === 'fr' ? locale : 'en-US'),
        agents: agentsJoined,
      })
    : undefined

  // The takeaway (design pass Phase 12, Claude D21): how many focus areas the scan found, once there are any.
  const title = listed.length > 0
    ? interpolate(listed.length === 1 ? t('We found {count} focus area in your work.') : t('We found {count} focus areas in your work.'), { count: listed.length })
    : t('Your recent work')
  // The areas, "Show all", and the way on, right under the headline in every case (design pass Phase 12, Codex D15).
  return (
    <section aria-labelledby="reveal-title">
      <PageHeading id="reveal-title" title={title} lead={hostedNotice ? undefined : leadText} />
      {hostedNotice && <p className="scan-status" role="status">{t(hostedNotice)}</p>}
      {extraction?.state === 'failed' && <p className="reveal-notice" role="status">{t('Couldn’t finish connecting your work. You can continue with what’s here.')}</p>}
      {incomplete && <p className="reveal-notice" role="status">{t('Some requests could not be read. The work shown may be incomplete.')}</p>}
      {promptsOnly && <p className="reveal-notice" role="status">{t('Your conversations are saved. Focus areas need an available agent; you can continue setup now.')}</p>}
      {promptsOnly ? <PromptsOnly agents={withPrompts} recentPrompts={recentPrompts} />
        : <FocusAreaRows listed={listed} sorting={overview.sorting.filter((request) => !request.closed)} loading={reveal.focusAreas == null && !finished}
          workLoading={reveal.workCount === null && !finished} incomplete={incomplete}
          emptyMessage={!finished ? undefined : extraction?.state === 'failed' ? t('No focus areas were saved before this stopped. Continue setup to use your saved conversations.') : t('No focus areas found in this scan. You can continue setup and review your work later.')} />}
      {continueRow}
    </section>
  )
}
