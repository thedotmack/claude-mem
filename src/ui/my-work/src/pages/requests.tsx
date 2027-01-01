// Requests (`?view=requests`; design pass Phase 5, Codex D06, Claude D04 and D05): the place to browse every request, so
// Home can stay short. The page says how many requests there are; a find box (titles and summaries, in the browser),
// Filter and sort (an area, the closed requests, the boards' sorts) and By agent; status tabs from the boards' one list
// of groups (live/card-groups.ts CARD_GROUPS), each with its count; then one line per request, its plain name, its focus
// area under it and its state at the right, the whole row the link to it, 50 at a time. The tab, the area, the closed
// choice and the words are in the address (`?status=`, `?area=`, `?closed=1`, `?q=`; store/slices/view-slice.ts), so
// Back brings them back. By agent (`?by=agent`) puts the same requests under each agent (live/agent-board.ts), the
// requests no agent is recorded for in a group of their own and the agents with nothing here folded. With Team view
// on, the list is the Team board's columns. A focus area's page lists its requests with the same rows and sorts
// (pages/focus-area.tsx).
import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRightIcon, ExternalLinkIcon, InboxIcon, ListIcon, PlusIcon, TriangleAlertIcon, UsersIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { LocalTime, NeedsYouPill, RecordedTime, SourceReadAlert, StateMark, type Translate } from '@/components/bits'
import { AgentMark } from '@/components/brand'
import { focusViewHeading, useHeadingTakesFocusWhenLayoutChanges } from '@/components/app-shell'
import { ErrorDetails } from '@/components/error-details'
import { FilterChoice, FindBox, LeadLine, PageTab, PageTabs, RequestFilter } from '@/components/page-controls'
import { PANEL_SURFACE_CLASS_NAME, PANEL_TITLE_CLASS_NAME } from '@/components/panel'
import { PagedList, RequestGroups, RequestListRow, RequestRow, ShowMoreRows } from '@/components/request-rows'
import { RequestReadErrors } from '@/components/request-read-errors'
import { agentOwnRoleWords, deviceName } from '@/lib/agent-words'
import { interpolate, t, useI18n } from '@/lib/i18n'
import { FOCUS_FROM_CODE_CLASS_NAME, PagingResetContext, usePagedRows } from '@/lib/paged-rows'
import { placeLinkPress, useRequestHref, useRequestsHref } from '@/lib/place-link'
import type { RequestsTab } from '@/lib/requests-heading'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import { byAttention, isSubagent, needsYou, startedTimestamp, type Agent as WorkAgent, type LiveState, type Request } from '@/data'
import { agentBoard, countAgentsWithSubagents, type AgentEntry } from '@/live/agent-board'
import { CARD_GROUPS, underStatus, type CardGroupId } from '@/live/card-groups'
import { matchesWords } from '@/live/find-work'
import { NOT_SORTED_AREA, requestsAreaChoices, requestsAreaOf, type RequestsArea } from '@/live/requests-areas'
import { focusAreaPlaceWords } from '@/live/to-focus-model'
import { THIS_COMPUTER, UNRECORDED_AGENT } from '@/live/to-work-model'
import type { TeamBoardMemberColumn } from '@/live/work-data-source'
import { type WorkSort, deviceById, useStore, useWorkModel, useWorkspace } from '@/store'
import { TEAMBRAIN_START_URL } from '../../../viewer/constants/promo'

type SortKey = WorkSort

// ---------- The sorts (Requests, and a focus area's lists; their words are components/page-controls.tsx SORTS) ----------

/** Attention first by default (your move, then to check, then working, idle, shipped); newest first within a state. */
export function sortRequests(requests: Request[], sort: SortKey) {
  const newest = (a: Request, b: Request) => startedTimestamp(b) - startedTimestamp(a)
  return [...requests].sort((a, b) =>
    sort === 'progress' ? (b.progress.percent ?? -1) - (a.progress.percent ?? -1) || newest(a, b)
      : sort === 'started' ? newest(a, b)
        : byAttention(a, b))
}

// ---------- Subagents ----------

/** A subagent's recorded state in words. Finished only on a recorded stop; a quiet subagent stays quiet, never guessed done. */
const AGENT_STATUS_LABEL: Record<NonNullable<WorkAgent['status']>, string> = { working: 'Working', quiet: 'No recent step', finished: 'Finished' }
/** The mark beside each, G11's shapes: working's ring, a hollow ring while quiet, a check once finished. */
const AGENT_STATUS_MARK: Record<NonNullable<WorkAgent['status']>, LiveState> = { working: 'working', quiet: 'idle', finished: 'shipped' }
/** The words' colour for each, the colour of the state whose mark it borrows. */
const AGENT_STATUS_TONE: Record<NonNullable<WorkAgent['status']>, string> = { working: 'text-working-foreground', quiet: 'text-muted-foreground', finished: 'text-shipped-foreground' }

/**
 * "Mark finished" records a stop for a subagent no recorded stop covers. POST /api/work-view/agents/mark-finished
 * appends an agent-lifecycle work-state row, and no route removes one, so My Work cannot undo it: it asks first
 * (c-work-by-agent-view F confirmation-dialogs; it saved on one press). A failure says so in plain words, the worker's
 * message under Details (G17), and the dialog stays open to try again or cancel. Once saved, the button is gone (the
 * stop is recorded), so focus lands on the subagent's status, which now reads Finished (`onMarked`).
 */
function MarkFinishedDialog({ agent, open, onOpenChange, onMarked }: { agent: WorkAgent; open: boolean; onOpenChange: (open: boolean) => void; onMarked: () => void }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const marked = useRef(false)
  const confirm = async () => {
    setSaving(true)
    setError(null)
    try {
      await useStore.getState().markAgentFinished(agent.id)
      marked.current = true
      onOpenChange(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (saving) return; onOpenChange(next); if (!next) setError(null) }}>
      <DialogContent onCloseAutoFocus={(event) => { if (!marked.current) return; event.preventDefault(); marked.current = false; onMarked() }}>
        <DialogHeader>
          <DialogTitle>{t('Mark this subagent finished?')}</DialogTitle>
          <DialogDescription>{t('My Work records that it stopped now. This can’t be undone here; the subagent shows as working again only if it records new work.')}</DialogDescription>
        </DialogHeader>
        {error && (
          <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">{t('The subagent wasn’t marked finished.')}</p>
            <ErrorDetails cause={error} />
          </div>
        )}
        <DialogFooter showCloseButton>
          <Button busy={saving} busyLabel={t('Saving…')} onClick={() => void confirm()}>{t('Mark finished')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A subagent's recorded state with its mark, and "Mark finished" only where no stop is recorded
 * (c-work-by-agent-view M; agent-view.mjs canMarkFinished). The confirm stays mounted after the stop is saved, so it can
 * close and put focus on the status, which shows the focus ring (G16). A stop's time is the reader's clock (the shared
 * LocalTime); an older worker sends it only as text (G19).
 */
function SubagentStatus({ agent }: { agent: WorkAgent }) {
  const statusRef = useRef<HTMLParagraphElement | null>(null)
  const [confirming, setConfirming] = useState(false)
  if (!agent.status) return null
  return (
    <div className="flex min-h-9 items-center justify-between gap-2 px-2.5 text-sm">
      <p ref={statusRef} tabIndex={-1} data-subagent-status="" className={cn('flex min-w-0 items-center gap-1.5 rounded-sm', FOCUS_FROM_CODE_CLASS_NAME, AGENT_STATUS_TONE[agent.status])}>
        <StateMark state={AGENT_STATUS_MARK[agent.status]} />
        <span>{t(AGENT_STATUS_LABEL[agent.status])}</span>
        {agent.status === 'finished' && (agent.finishedAtIso
          ? <LocalTime iso={agent.finishedAtIso} className="text-xs text-muted-foreground" />
          : agent.finishedAt && <RecordedTime iso={agent.finishedAtIso} words={agent.finishedAt} className="text-xs text-muted-foreground" />)}
      </p>
      {agent.canMarkFinished && <Button variant="outline" size="sm" className="shrink-0" onClick={() => setConfirming(true)}>{t('Mark finished')}</Button>}
      <MarkFinishedDialog agent={agent} open={confirming} onOpenChange={setConfirming} onMarked={() => statusRef.current?.focus()} />
    </div>
  )
}

/**
 * What a subagent was launched to do (Agent.launchDescription): its first line, on its row and its card, cut to one
 * line with its whole text in a tooltip on hover, focus and tap (rule 5, G10). Older workers send none, and a launch
 * may record none: such a subagent shows its state only.
 */
function SubagentTask({ agent }: { agent: WorkAgent }) {
  if (!agent.launchDescription) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <p data-subagent-task="" className="min-w-0 truncate rounded-sm text-sm font-normal text-foreground/90">{agent.launchDescription}</p>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">{agent.launchDescription}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Subagents fold under their parent (c-ai-agent M), each with its task, state, Mark finished and its requests as rows
 * like Requests' own (RequestListRow); 50 at a time.
 */
function SubagentsFold({ subagents, onOpen }: { subagents: AgentEntry['subagents']; onOpen: (request: Request) => void }) {
  const paged = usePagedRows(subagents.length, false)
  const hrefOf = useRequestHref()
  return (
    <Collapsible open={paged.open} onOpenChange={paged.setOpen} data-subagents="">
      <CollapsibleFoldTrigger count={<span className="mono-number">{subagents.length}</span>}>{t('Subagents')}</CollapsibleFoldTrigger>
      <CollapsibleContent className="pt-1">
        <ul id={paged.listId} className="ml-3 divide-y divide-border/70 border-l border-control-edge/55">
          {subagents.slice(0, paged.shown).map(({ agent, requests }) => (
            <li key={agent.id} data-list-row="" tabIndex={-1} data-subagent-row={agent.status ?? ''} data-subagent-id={agent.id} className={cn('rounded-sm py-1', FOCUS_FROM_CODE_CLASS_NAME)}>
              {agent.launchDescription && <div className="min-w-0 px-2.5 pt-1"><SubagentTask agent={agent} /></div>}
              <SubagentStatus agent={agent} />
              {requests.map((request) => <RequestListRow key={request.id} request={request} href={hrefOf(request.id)} onOpen={onOpen} />)}
            </li>
          ))}
        </ul>
        <ShowMoreRows left={paged.left} onShowMore={paged.showMore} />
      </CollapsibleContent>
    </Collapsible>
  )
}

// ---------- By agent ----------

/**
 * A fold for what By agent keeps out of the way (c-work-by-agent-view, page-02, G4): one dashed line that says what it
 * holds and "Show them"; opened, the things below it. Nothing folds by itself.
 */
function DashedFold({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-agent-fold={id}>
      <CollapsibleFoldTrigger className="border-dashed" count={open ? t('Hide them') : t('Show them')}>{label}</CollapsibleFoldTrigger>
      <CollapsibleContent className="pt-3">{children}</CollapsibleContent>
    </Collapsible>
  )
}

/** One group of By agent: an agent with its requests (and its subagents), or the requests no agent is recorded for. */
type AgentGroupEntry = { kind: 'agent'; entry: AgentEntry } | { kind: 'unrecorded'; requests: Request[] }

const groupId = (group: AgentGroupEntry) => group.kind === 'agent' ? group.entry.agent.id : UNRECORDED_AGENT.id

/**
 * What tells an agent apart, on one line under its name (§13.2, R13.4): what it works in, the machine it ran on (and
 * how fresh that machine's copy is), and, where another agent would read the same (several sessions in one folder),
 * its short session id, which the mapper sends only then (Agent.sessionShortId). A subagent shows its task instead
 * (SubagentTask, in its group).
 */
function agentWhereWords(agent: WorkAgent, t: Translate): string {
  const device = deviceById(agent.deviceId)
  const machine = [deviceName(device, t), device.syncedMinutesAgo !== 0 ? interpolate(t('synced {minutes} min ago'), { minutes: device.syncedMinutesAgo }) : device.id === THIS_COMPUTER.id ? null : t('this machine')]
  const session = !isSubagent(agent) && agent.sessionShortId ? interpolate(t('Session {id}'), { id: agent.sessionShortId }) : null
  return [agentOwnRoleWords(agent, t), ...machine, session].filter(Boolean).join(' · ')
}

/**
 * One agent's group (Codex's by-agent page): a header that opens it in place, with the agent's mark, its name (a
 * subagent with no recorded parent labelled so), what tells it apart and how many requests it holds here; opened, its
 * requests as Requests' rows, 50 at a time, without the agent repeated on each, and its subagents folded under it. The
 * requests no agent is recorded for are a group of their own, "Agent not recorded" (its mark's tile dashed, as the
 * agent icon's is). `panel`: the first group, open, on a panel of its own with its name as a heading and no mark
 * (Codex's panel); the others are rows under "Other agents".
 */
function AgentGroup({ group, panel = false, onOpen }: { group: AgentGroupEntry; panel?: boolean; onOpen: (request: Request) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(panel)
  const agent = group.kind === 'agent' ? group.entry.agent : UNRECORDED_AGENT
  const requests = group.kind === 'agent' ? group.entry.requests : group.requests
  const total = group.kind === 'agent' ? group.entry.total : group.requests.length
  const subagent = isSubagent(agent)
  const name = group.kind === 'agent' ? agent.name : t(UNRECORDED_AGENT.name)
  const where = group.kind === 'agent' ? agentWhereWords(agent, t) : null
  const header = (
    <CollapsibleTrigger asChild>
      <Button variant="bare" data-agent-header="" className="group/agent flex min-h-16 w-full items-center gap-3 rounded-sm px-1 py-3 hover-enabled:bg-muted md:gap-4">
        {!panel && (
          <span aria-hidden="true" className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground', group.kind === 'unrecorded' && 'border border-dashed border-control-edge')}>
            <AgentMark tool={agent.tool} className="size-5" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', panel ? PANEL_TITLE_CLASS_NAME : 'text-row-title')}>
            <span data-agent-name="">{name}</span>
            {subagent && <Badge variant="outline" className="font-normal text-muted-foreground">{t('Subagent')}</Badge>}
          </span>
          {where && <span data-agent-where="" className="mt-1 block text-sm text-muted-foreground [overflow-wrap:anywhere]">{where}</span>}
        </span>
        <span className="shrink-0 text-sm text-muted-foreground tabular">{interpolate(total === 1 ? t('{count} request') : t('{count} requests'), { count: total })}</span>
        <ChevronRightIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]/agent:rotate-90" />
      </Button>
    </CollapsibleTrigger>
  )
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-agent-group={groupId(group)}
      className={cn(panel && cn(PANEL_SURFACE_CLASS_NAME, 'px-3.5 py-2 md:px-6 md:py-3'))}>
      {panel ? <h2>{header}</h2> : header}
      <CollapsibleContent className={cn('space-y-2 pb-3', panel ? 'pt-2' : 'md:pl-14')}>
        {group.kind === 'agent' && subagent && (
          <>
            {agent.launchDescription && <div className="min-w-0 px-1"><SubagentTask agent={agent} /></div>}
            <SubagentStatus agent={agent} />
          </>
        )}
        {total === 0 && <p className="px-1 text-sm text-muted-foreground">{t('Nothing on it in this view.')}</p>}
        {requests.length > 0 && <RequestListRows requests={requests} onOpen={onOpen} />}
        {group.kind === 'agent' && group.entry.subagents.length > 0 && <SubagentsFold subagents={group.entry.subagents} onOpen={onOpen} />}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Groups as rows under one hairline each, 50 at a time; "Show 50 more" puts focus on the first header it added. */
function AgentGroupRows({ groups, onOpen }: { groups: AgentGroupEntry[]; onOpen: (request: Request) => void }) {
  return <PagedList items={groups} keyOf={groupId} renderItem={(group) => <AgentGroup group={group} onOpen={onOpen} />} />
}

/**
 * By agent (Codex D06's by-agent page, c-work-by-agent-view): the agents with requests here, busiest first
 * (live/agent-board.ts: the most urgent request, then how many, then the model's order). The first is open on its own
 * panel; the others are rows under "Other agents" that open in place, the requests no agent is recorded for first among
 * them as "Agent not recorded" (a group like any agent's, so none is dropped). Then the agents with nothing here,
 * folded to one dashed line that says how many. `words`: only the agents whose name, what tells them apart or task
 * holds them (a subagent's match keeps its parent), and "Agent not recorded" by its own name. Requests in a group are
 * attention first; the board's Sort is not followed here. Nothing glides when a live change moves an agent (rule 8).
 * `empty`: what it says when there is no agent and no request to show at all (Requests' By agent; Home's board says
 * that itself).
 */
export function ByAgentView({ requests, words = '', empty, onOpen }: { requests: Request[]; words?: string; empty?: ReactNode; onOpen: (request: Request) => void }) {
  const { t } = useI18n()
  const { agents } = useWorkModel()
  const headingId = useId()
  const board = agentBoard(agents, [...requests].sort(byAttention))
  const searching = words.trim() !== ''
  const agentMatches = (agent: WorkAgent) => matchesWords(words, agent.name, agentWhereWords(agent, t), agent.launchDescription)
  const entryShown = (entry: AgentEntry) => !searching || agentMatches(entry.agent) || entry.subagents.some((subagent) => agentMatches(subagent.agent))
  const withWork: AgentGroupEntry[] = board.withWork.filter(entryShown).map((entry) => ({ kind: 'agent', entry }))
  const unrecorded: AgentGroupEntry[] = board.unrecorded.length > 0 && (!searching || matchesWords(words, t(UNRECORDED_AGENT.name))) ? [{ kind: 'unrecorded', requests: board.unrecorded }] : []
  const [lead, ...others] = withWork.length > 0 ? [withWork[0], ...unrecorded, ...withWork.slice(1)] : unrecorded
  const idle = board.idle.filter(entryShown)
  const idleAgents = countAgentsWithSubagents(idle)
  return (
    <Req ids={['R4.3', 'R13.2', 'R13.4']}>
      <div className="space-y-8">
        {lead && <AgentGroup key={groupId(lead)} group={lead} panel onOpen={onOpen} />}
        {others.length > 0 && (
          <section aria-labelledby={headingId} className="space-y-3">
            <h2 id={headingId} className="text-section-title-phone md:text-section-title">{t('Other agents')}</h2>
            <AgentGroupRows groups={others} onOpen={onOpen} />
          </section>
        )}
        {idle.length > 0 && (
          <DashedFold id="idle-agents" label={interpolate(idleAgents === 1 ? t('{count} agent has nothing in this view') : t('{count} agents have nothing in this view'), { count: idleAgents })}>
            <AgentGroupRows groups={idle.map((entry) => ({ kind: 'agent', entry }))} onOpen={onOpen} />
          </DashedFold>
        )}
        {!lead && idle.length === 0 && (searching
          ? <p className="text-muted-foreground">{interpolate(t('No agent or session matches “{words}”.'), { words: words.trim() })}</p>
          : empty)}
      </div>
    </Req>
  )
}

// ---------- Team view ----------

/**
 * How many columns the Team board has from 768px (md:grid-cols-3): the review found one person using one of the three
 * (c-work-team-board), so the others are dashed places for teammates.
 */
const TEAM_COLUMNS = 3
const TEAM_COLUMNS_PAGE_SIZE = 12

function TeamMemberColumn({ column }: { column: TeamBoardMemberColumn }) {
  const openTaskCount = column.lists.reduce((sum, list) => sum + (list.closed ? 0 : list.tasks.length), 0)
  const collisionCount = column.lists.reduce((sum, list) => sum + list.tasks.filter((task) => Boolean(task.collisionTitle)).length, 0)
  return (
    <section aria-label={column.displayName} data-team-column={column.displayName} className="min-w-0 space-y-2 rounded-xl border bg-card/60 p-2 shadow-panel">
      <div className="flex flex-wrap items-center gap-2 px-2 pt-1">
        <h3 className="section-label">{column.displayName}</h3>
        <span className="text-xs text-muted-foreground mono-number">{openTaskCount}</span>
        {collisionCount > 0 && (
          <Badge variant="outline" className="border-attention-border bg-attention text-attention-foreground">
            {interpolate(collisionCount === 1 ? t('{count} collision') : t('{count} collisions'), { count: collisionCount })}
          </Badge>
        )}
      </div>
      {column.lists.length === 0 ? (
        <p className="px-2 pb-2 text-sm text-muted-foreground">{t('Nothing here')}</p>
      ) : (
        <div className="space-y-2 px-1 pb-1">
          {column.lists.map((list, listIndex) => (
            <div key={`${list.project}:${list.name}:${listIndex}`} data-team-list={list.closed ? 'closed' : 'open'} className="space-y-1.5 rounded-lg border border-border/70 bg-background/50 p-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" data-team-project="" className="font-normal">{list.project}</Badge>
                <Badge variant={list.closed ? 'secondary' : 'outline'} data-team-list-status="" className="font-normal">
                  {list.closed ? t('Closed') : t('Still open')}
                </Badge>
              </div>
              <p className="text-sm font-medium leading-snug [overflow-wrap:anywhere]">{list.name}</p>
              {list.tasks.length > 0 ? (
                <ul className="divide-y divide-border/60">
                  {list.tasks.map((task, taskIndex) => (
                    <li key={`${task.name}:${taskIndex}`} data-team-task="" className="space-y-1 py-1.5 first:pt-0.5 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{task.name}</span>
                        {task.status && (
                          <Badge variant="secondary" data-team-task-status="" className="shrink-0 font-normal">
                            {task.status}
                          </Badge>
                        )}
                      </div>
                      {task.collisionTitle && (
                        <p data-team-task-collision="" className="flex items-center gap-1 text-xs text-attention-foreground">
                          <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
                          <span>{task.collisionTitle}</span>
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">{t('No open tasks')}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * TeamBrain on the same GUI: one column per person, with collisions called out (§9). Each column follows G4: what needs
 * you and what is working as rows with their next step, Idle and Shipped folded to one line each, 50 rows at a time.
 * Each row shows its whole title on a line of its own and prints its agent's tool name beside the mark, as HEAD's Team
 * cards did (rule 2: nothing removed; a column is 202px wide at 768px, too narrow to share the title's line).
 * With only you on the board, one line says so, what the layout is for and how a teammate joins (the words of
 * docs/public/usage/teambrain.mdx), and the board's other columns are dashed places for teammates (c-work-team-board).
 */
export function TeamBoard({ requests, grouped, onOpen }: { requests: Request[]; grouped: boolean; onOpen: (request: Request) => void }) {
  const { sourceKind, people, teamBoard } = useWorkModel()
  const [columnPage, setColumnPage] = useState(0)
  const hasTeamBoard = Boolean(teamBoard && teamBoard.columns.length > 0)
  const totalColumns = teamBoard?.columns.length ?? 0
  const totalPages = hasTeamBoard ? Math.max(1, Math.ceil(totalColumns / TEAM_COLUMNS_PAGE_SIZE)) : 1
  const safePage = Math.min(columnPage, totalPages - 1)
  const visibleTeammates = hasTeamBoard
    ? teamBoard!.columns.slice(safePage * TEAM_COLUMNS_PAGE_SIZE, (safePage + 1) * TEAM_COLUMNS_PAGE_SIZE)
    : []

  return (
    <Req ids={['R9.2', 'R9.1', 'R9.3']}>
      <div className="space-y-4">
        {sourceKind === 'sample' && !hasTeamBoard && (
          <Alert className="border-attention-border bg-attention text-attention-foreground">
            <TriangleAlertIcon />
            <AlertTitle>{t("Possible collision (sample)")}</AlertTitle>
            <AlertDescription className="text-attention-foreground">{t("Alex and Priya both have agents changing the price forecast page.")}</AlertDescription>
          </Alert>
        )}
        {hasTeamBoard && teamBoard!.findings.length > 0 && (
          <Alert data-team-findings="" className="border-attention-border bg-attention text-attention-foreground">
            <TriangleAlertIcon />
            <AlertTitle>{interpolate(teamBoard!.findings.length === 1 ? t('{count} team alert') : t('{count} team alerts'), { count: teamBoard!.findings.length })}</AlertTitle>
            <AlertDescription className="text-attention-foreground">
              <ul className="space-y-1">
                {teamBoard!.findings.map((finding) => (
                  <li key={finding.id} data-team-finding={finding.id}>
                    <span className="font-medium">{finding.title}</span>
                    {finding.subtitle ? <span>{` — ${finding.subtitle}`}</span> : null}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {!hasTeamBoard && people.length === 1 && (
          <div data-team-note="" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-control-edge/55 bg-card/60 px-4 py-2.5 text-sm">
            <UsersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1">{t('You are the only person here. Each person gets a column, and team owners can invite people from the cloud workspace.')}</p>
            <Button asChild variant="outline" size="sm"><a href={TEAMBRAIN_START_URL} target="_blank" rel="noreferrer">{t('Start team plan')}<ExternalLinkIcon aria-hidden="true" /></a></Button>
          </div>
        )}
        <div className="grid items-start gap-4 md:grid-cols-3">
          {people.map((person) => {
            const asked = requests.filter((request) => request.askedBy === person)
            return (
              <section key={person} aria-label={person} data-team-column={person} className="min-w-0 space-y-2 rounded-xl border bg-card/60 p-2 shadow-panel">
                <div className="flex flex-wrap items-center gap-2 px-2 pt-1">
                  <h3 className="section-label">{person}</h3>
                  <span className="text-xs text-muted-foreground mono-number">{asked.length}</span>
                  <NeedsYouPill count={asked.filter(needsYou).length} />
                </div>
                {asked.length > 0
                  ? <RequestGroups requests={asked} grouped={grouped} heading="h4" renderRow={(request) => <RequestRow request={request} onOpen={onOpen} showAgentName titleOnItsOwnLine />} />
                  : <p className="px-2 pb-2 text-sm text-muted-foreground">{t('Nothing here')}</p>}
              </section>
            )
          })}
          {visibleTeammates.map((col) => (
            <TeamMemberColumn key={`team:${col.userId}`} column={col} />
          ))}
          {!hasTeamBoard && Array.from({ length: Math.max(0, TEAM_COLUMNS - people.length) }, (_, place) => (
            <div key={place} data-team-place="" className="hidden min-h-40 items-start gap-2 rounded-xl border border-dashed border-control-edge p-4 text-sm text-muted-foreground md:flex">
              <PlusIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{t('When a teammate joins, their requests show here.')}
            </div>
          ))}
        </div>
        {hasTeamBoard && totalPages > 1 && (
          <div data-team-pagination="" className="flex items-center justify-between gap-2 pt-1 text-sm text-muted-foreground">
            <span>{interpolate(t('Page {page} of {total}'), { page: safePage + 1, total: totalPages })}</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={safePage === 0} onClick={() => setColumnPage((page) => Math.max(0, page - 1))}>
                {t('Previous')}
              </Button>
              <Button variant="outline" size="sm" disabled={safePage >= totalPages - 1} onClick={() => setColumnPage((page) => Math.min(totalPages - 1, page + 1))}>
                {t('Next')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Req>
  )
}

// ---------- Requests' rows ----------

/** Requests as rows, 50 at a time. */
function RequestListRows({ requests, onOpen }: { requests: Request[]; onOpen: (request: Request) => void }) {
  const hrefOf = useRequestHref()
  return <PagedList items={requests} keyOf={(request) => request.id} renderItem={(request) => <RequestListRow request={request} href={hrefOf(request.id)} onOpen={onOpen} />} />
}

// ---------- The page ----------

/** The page's line under its title (Codex's `.leadtext`). */
function RequestsLead({ children }: { children: ReactNode }) {
  return <LeadLine data-requests-lead="">{children}</LeadLine>
}

/**
 * One status tab (components/page-controls.tsx PageTab): a link to its address (Back brings the last tab back; the
 * area, the closed choice and the words go with it), its words and its count.
 */
function StatusTab({ status, label, count, current }: { status: CardGroupId | null; label: string; count: number; current: boolean }) {
  const href = useRequestsHref({ status })
  return <PageTab href={href} onPress={() => useStore.getState().showRequests({ status })} current={current} label={label} count={count} data-status-tab={status ?? 'all'} />
}

/**
 * The status tabs: All, then each group of the boards' one list (CARD_GROUPS), each with how many requests it holds in
 * this view (the area and closed choices applied, not the words in the find box).
 */
function StatusTabs({ countOf, current }: { countOf: (tab: RequestsTab) => number; current: CardGroupId | null }) {
  const { t } = useI18n()
  return (
    <PageTabs label={t('Status')}>
      <StatusTab status={null} label={t('All')} count={countOf('all')} current={current === null} />
      {CARD_GROUPS.map((group) => <StatusTab key={group.id} status={group.id} label={t(group.label)} count={countOf(group.id)} current={current === group.id} />)}
    </PageTabs>
  )
}

/**
 * Filter and sort (components/page-controls.tsx RequestFilter): which focus area (every one, or one the requests sit in, named as
 * the rows name it), then the closed choice (only when there are closed requests, as the board's Closed filter was) and
 * the boards' sorts. An area and the closed choice are history entries (Back takes the last one back); the sort is the
 * saved display preference.
 */
function FilterAndSort({ areas, area, closedExist, closed }: {
  areas: { value: RequestsArea; label: string }[]; area: RequestsArea | null; closedExist: boolean; closed: boolean
}) {
  const { t } = useI18n()
  return (
    <RequestFilter label={t('Filter and sort')} hiding={(area !== null ? 1 : 0) + (closed ? 1 : 0)} closedExist={closedExist} closed={closed}
      onClosed={(next) => useStore.getState().showRequests({ closed: next })} data-filter-and-sort="">
      <FilterChoice label={t('Focus area')} value={area} everyWords={t('Every focus area')} options={areas} onChoose={(choice) => useStore.getState().showRequests({ area: choice })} />
    </RequestFilter>
  )
}

/** Whether a request sits under a status tab: All holds every one, a group's tab the states of its group (underStatus). */
const underTab = (tab: RequestsTab) => underStatus(tab === 'all' ? null : tab)

/**
 * What the list or By agent says when it has nothing to show (R12.1): that no request is recorded yet, unless the
 * worker could not read the saved work (the alert over the page says so, and nothing more is said under it); that the
 * words match nothing; or that nothing is in this view.
 */
function RequestsEmpty({ words = null }: { words?: string | null }) {
  const { t } = useI18n()
  const { requests, requestReadErrors, sourceHealth } = useWorkModel()
  const noneRecorded = requests.length === 0 && requestReadErrors.length === 0
  if (noneRecorded && !sourceHealth.connected) return null
  return (
    <Req ids={['R12.1']}>
      <Empty className="border bg-card/60">
        <EmptyHeader>
          <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
          {noneRecorded
            ? <><EmptyTitle>{t('No requests recorded yet.')}</EmptyTitle><EmptyDescription>{t('Ask an agent for something and it appears here.')}</EmptyDescription></>
            : words !== null
              ? <EmptyTitle>{interpolate(t('No request here matches “{words}”.'), { words })}</EmptyTitle>
              : <><EmptyTitle>{t('Nothing here')}</EmptyTitle><EmptyDescription>{t('No requests match. New work shows up as soon as an agent writes it.')}</EmptyDescription></>}
        </EmptyHeader>
      </Empty>
    </Req>
  )
}

/**
 * The list (Codex's `requests`, `requests-working`, `requests-idle`): how many requests the tab holds, the find box,
 * Filter and sort and By agent, the status tabs, the requests that could not be read, then the rows (with Team view
 * on, the Team board's columns). The tab, the area, the closed choice and the words are the address's
 * (store/slices/view-slice.ts), so they stay while a request is open over the page, and Back brings them back.
 */
function RequestsList() {
  const { t } = useI18n()
  const { requests, requestReadErrors, focusAreas, teamBoard } = useWorkModel()
  const status = useStore((state) => state.view.requestsStatus)
  const area = useStore((state) => state.view.requestsArea)
  const closed = useStore((state) => state.view.requestsClosed)
  const words = useStore((state) => state.view.requestsWords) ?? ''
  const sort = useStore((state) => state.view.sort)
  const { team } = useWorkspace()
  const openRequestPage = useStore((state) => state.openRequestPage)
  const byAgentHref = useRequestsHref({ by: 'agent' })
  const areaOf = useMemo(() => requestsAreaOf(focusAreas), [focusAreas])
  // The places the requests sit in, each named as its rows name it.
  const areas = useMemo(() => requestsAreaChoices(requests, focusAreas)
    .map((choice) => ({ value: choice, label: focusAreaPlaceWords(choice === NOT_SORTED_AREA ? undefined : choice, focusAreas, t) })), [requests, focusAreas, t])
  const inView = useMemo(() => requests.filter((request) => !!request.closed === closed && (area === null || areaOf(request) === area)), [requests, closed, area, areaOf])
  const countOf = (tab: RequestsTab) => inView.filter(underTab(tab)).length
  const searching = words.trim() !== ''
  const shown = useMemo(() => {
    const inTab = inView.filter(underTab(status ?? 'all'))
    return sortRequests(searching ? inTab.filter((request) => matchesWords(words, request.title ?? request.resolvesTo?.title, request.summary)) : inTab, sort)
  }, [inView, status, searching, words, sort])
  const count = countOf(status ?? 'all')
  const lead = status === null && area === null && !closed
    ? interpolate(t(count === 1 ? '{count} request across your workspace.' : '{count} requests across your workspace.'), { count })
    : interpolate(t(count === 1 ? '{count} request.' : '{count} requests.'), { count })
  // What a screen reader hears as the words change: how many rows match. One region, mounted with the page.
  const heard = !searching ? '' : interpolate(t(shown.length === 1 ? '{count} result' : '{count} results'), { count: shown.length })
  return (
    <Req ids={['R3.3']}>
      <div className="space-y-5 md:space-y-6">
        <RequestsLead>{lead}</RequestsLead>
        <div className="flex flex-wrap items-center gap-2.5">
          <FindBox label={t('Find a request')} words={words} onWords={(next) => useStore.getState().setRequestsWords(next)} className="basis-full md:basis-0 md:flex-1" />
          <FilterAndSort areas={areas} area={area} closedExist={requests.some((request) => request.closed)} closed={closed} />
          <Req ids={['R4.3']}>
            <Button asChild variant="outline">
              <a href={byAgentHref} onClick={placeLinkPress(() => useStore.getState().showRequests({ by: 'agent' }))}><UsersIcon aria-hidden="true" />{t('By agent')}</a>
            </Button>
          </Req>
        </div>
        <StatusTabs countOf={countOf} current={status} />
        {/* Requests that could not be read, once, at the top of the list. */}
        <RequestReadErrors readErrors={requestReadErrors} onAllDismissed={() => focusViewHeading()} />
        {/* Every paged list starts on its first page again when the tab, the words, a choice or the sort changes. */}
        <PagingResetContext.Provider value={JSON.stringify([status, words, area, closed, sort])}>
          <div data-board-view={team ? 'team' : 'list'}>
            {shown.length === 0 && !(team && teamBoard && teamBoard.columns.length > 0) ? <RequestsEmpty words={searching ? words.trim() : null} />
              : team ? <TeamBoard requests={shown} grouped={status === null && sort === 'attention' && !searching} onOpen={openRequestPage} />
                : <RequestListRows requests={shown} onOpen={openRequestPage} />}
          </div>
        </PagingResetContext.Provider>
        <p role="status" data-requests-heard="" className="sr-only">{heard}</p>
      </div>
    </Req>
  )
}

/**
 * By agent (Codex's `by-agent`; the crumb back to Requests is App.tsx's): what to do here, a find box for an agent or
 * session and the way back to the list, the requests that could not be read, then the open requests under their
 * agents (ByAgentView), or what the page says when there is nothing to show.
 */
function RequestsByAgent() {
  const { t } = useI18n()
  const { requests, requestReadErrors } = useWorkModel()
  const openRequestPage = useStore((state) => state.openRequestPage)
  const listHref = useRequestsHref({})
  const [words, setWords] = useState('')
  const open = useMemo(() => requests.filter((request) => !request.closed), [requests])
  return (
    <div className="space-y-5 md:space-y-6">
      <RequestsLead>{t('Open an agent to see its requests.')}</RequestsLead>
      <div className="flex flex-wrap items-center gap-2.5">
        <FindBox label={t('Find an agent or session')} words={words} onWords={setWords} className="basis-full md:basis-0 md:flex-1" />
        <Button asChild variant="outline">
          <a href={listHref} onClick={placeLinkPress(() => useStore.getState().showRequests({}))}><ListIcon aria-hidden="true" />{t('Request list')}</a>
        </Button>
      </div>
      {/* Requests that could not be read, once, above the agents. */}
      <RequestReadErrors readErrors={requestReadErrors} onAllDismissed={() => focusViewHeading()} />
      <PagingResetContext.Provider value={words}>
        <div data-board-view="agents"><ByAgentView requests={open} words={words} empty={<RequestsEmpty />} onOpen={openRequestPage} /></div>
      </PagingResetContext.Provider>
    </div>
  )
}

/**
 * Requests (`?view=requests`): the list, or By agent. When the worker answered but could not read the saved work, that
 * comes first, with Try again (the home page's same alert).
 */
export function Requests() {
  useI18n()
  const { sourceHealth } = useWorkModel()
  const by = useStore((state) => state.view.requestsBy)
  // The list and By agent take each other's place (By agent, Request list, the crumb, Back).
  useHeadingTakesFocusWhenLayoutChanges(by)
  return (
    <div className="space-y-5 md:space-y-6">
      {!sourceHealth.connected && <SourceReadAlert error={sourceHealth.error} />}
      {by === 'agent' ? <RequestsByAgent /> : <RequestsList />}
    </div>
  )
}
