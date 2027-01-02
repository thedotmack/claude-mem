import { AlertTriangleIcon, ArrowRightIcon, CheckIcon, ExternalLinkIcon, InfoIcon } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { interpolate, useI18n } from '@/lib/i18n'
import { CMEM_ACCOUNT_URL } from '../../../../../shared/setup-funnel.ts'
import {
  CMEM_CONNECT_FINISH_URL,
  CMEM_TEAMBRAIN_CONNECT_URL,
  type DetectedCodingAgent,
  type HistoryImportProgress,
  type RemoteAgentConnectReceipt,
  type SetupFailure,
  type SetupHistory,
  type SetupTool,
} from '../setup-data'
import type { HistoryImportStatus, MemoryBranch } from '../setup-flow'
import { CopyText, PageHeading, PrivateWorkViewLink, SetupActions, SetupButton, SetupError, ToolMark, type SetupBack } from './shared'

/**
 * What the panel says about the last run, one entry per run state the page shows (setup-funnel.ts has the one list;
 * `idle`, no run yet, shows only the offer), so a new state fails the typecheck here until it has words. The English
 * text is the catalog key.
 */
const IMPORT_RUN_WORDS: Record<HistoryImportProgress['state'], string> = {
  // Seen here only after a reload while the worker still sends: Stop import beside it ends that run, and Import full
  // history shows its progress again.
  running: 'An import is already running.',
  stopped: 'You stopped the import.',
  // The import persists observations only (gap G2), so the receipt counts those and nothing else.
  done: '{count} memories imported to your CMEM account · Ready to search.',
  // Not the person's Stop: cmem.ai refused a batch, or a batch could not be sent.
  failed: 'The import couldn’t finish.',
}

/** Counts as the setup screens write them. */
const number = (value: number) => value.toLocaleString('en-US')

/**
 * A run the person stopped (E9): how far it got, what was on its way when they stopped, and how to go on. "Sent" counts
 * every memory cmem.ai answered for, including any it skipped because it already had them or could not read them, so
 * this line says sent, never that they all reached the account.
 */
function ImportStopped({ result }: { result: HistoryImportProgress }) {
  const { t } = useI18n()
  const unconfirmed = result.unconfirmed
  return (
    <div className="history-stopped" role="status">
      <p className="history-stopped-title">{t(IMPORT_RUN_WORDS.stopped)}</p>
      {result.sent !== undefined && result.total !== undefined && (
        <p className="tabular">{interpolate(t('{sent} of {total} memories were sent before you stopped.'), { sent: number(result.sent), total: number(result.total) })}</p>
      )}
      {unconfirmed !== undefined && (
        <p className="tabular">{unconfirmed === 1 ? t('1 more was on its way when you stopped. cmem.ai may have saved it.')
          : interpolate(t('{count} more were on their way when you stopped. cmem.ai may have saved some of them.'), { count: number(unconfirmed) })}</p>
      )}
      <p>{t('Nothing was deleted on this computer or in your account. Importing again skips memories already there.')}</p>
    </div>
  )
}

/**
 * What a finished run did. cmem.ai answers each batch with how many memories it wrote and how many it skipped, and it
 * skips both the ones it already has and the ones it cannot read without saying which (history-import.ts `skipped`),
 * so only the written ones are called added. A run that wrote every memory it sent says so in one line, as before E9.
 * A run that skipped some (Continue after a Stop sends the stopped run's memories again, and cmem.ai skips the ones it
 * has) says what it added and what the others were, so the person can tell their history is there.
 */
function ImportReceipt({ result }: { result: HistoryImportProgress | null }) {
  const { t } = useI18n()
  const imported = result?.imported ?? 0
  const skipped = result?.skipped ?? 0
  const sent = result?.sent
  if (!skipped || sent === undefined) return <p className="history-done tabular" role="status">{interpolate(t(IMPORT_RUN_WORDS.done), { count: number(imported) })}</p>
  return (
    <div className="history-done" role="status">
      <p className="tabular">{interpolate(t('This import added {imported} of {sent} memories to your CMEM account · Ready to search.'), { imported: number(imported), sent: number(sent) })}</p>
      <p className="history-done-rest tabular">{skipped === 1 ? t('The other 1 was already there, or cmem.ai couldn’t read it.')
        : interpolate(t('The other {count} were already there, or cmem.ai couldn’t read them.'), { count: number(skipped) })}</p>
    </div>
  )
}

const isPlanRefusal = (result: HistoryImportProgress) => result.errorStatus === 402 || result.errorStatus === 403

function importFailureCheck(result: HistoryImportProgress, t: (key: string) => string): string {
  if (!isPlanRefusal(result)) return t('Try adding your saved memories again. Your account keeps each memory once.')
  return result.errorMessage
    ? interpolate(t('Your CMEM account’s plan doesn’t include importing saved memories: {reason}'), { reason: result.errorMessage })
    : t('Your CMEM account’s plan doesn’t include importing saved memories.')
}

function HistoryPanel({ history, status, result, stopping, onImport, onStop }: {
  history: SetupHistory; status: HistoryImportStatus; result: HistoryImportProgress | null
  /** A Stop sent from here (a run found running after a reload) is on its way. */
  stopping: boolean
  onImport: () => void; onStop: () => void
}) {
  const { t } = useI18n()
  const [permission, setPermission] = useState(false)
  const planRefused = result?.state === 'failed' && isPlanRefusal(result)
  return (
    <section className="panel is-memory history-panel" aria-labelledby="history-title">
      <h2 id="history-title">{t('Bring your existing memory')}</h2>
      <p>{t('Add memories Claude-Mem already saved for your projects to your account.')}</p>
      {status === 'complete' ? <ImportReceipt result={result} /> : (
        <>
          <p className="history-count tabular">{interpolate(t('{projects} projects · {sessions} sessions · {observations} memories'), { projects: history.projects, sessions: history.sessions, observations: number(history.observations) })}</p>
          {/* The last run, as the worker reports it. */}
          {result?.state === 'failed' && (
            <SetupError
              title={t(IMPORT_RUN_WORDS.failed)}
              check={importFailureCheck(result, t)}
              detail={result.error}
              action={planRefused ? (
                <a className="secondary" href={CMEM_ACCOUNT_URL} target="_blank" rel="noopener noreferrer">
                  {t('Open CMEM account')}<ExternalLinkIcon aria-hidden="true" />
                </a>
              ) : undefined}
            />
          )}
          {result?.state === 'stopped' && <ImportStopped result={result} />}
          {/* A run found running (after a reload): Stop is right here, with no tick box; the box below is for a start. */}
          {result?.state === 'running' && (
            <div className="history-running">
              <p className="history-done" role="status">{t(IMPORT_RUN_WORDS.running)}</p>
              <SetupButton look="outline" busy={stopping} busyLabel={t('Stopping…')} onClick={onStop}>{t('Stop import')}</SetupButton>
            </div>
          )}
          {result?.state === 'done' && <ImportReceipt result={result} />}
          <label className="history-permission">
            <input type="checkbox" checked={permission} onChange={(event) => setPermission(event.target.checked)} />
            <span>{t('Add saved memories from all my projects to my CMEM account.')}</span>
          </label>
          <div className="history-actions">
            {/* Outlined: the screen's one navy button is Continue. Dimmed, it still reads at 4.5:1 and says what it waits for. */}
            <SetupButton look="outline" className="import-button" aria-disabled={!permission || undefined} aria-describedby={permission ? undefined : 'history-import-hint'} onClick={onImport}>{t('Add saved memories')}</SetupButton>
            {!permission && <p id="history-import-hint" className="setup-hint"><InfoIcon aria-hidden="true" />{t('Tick the box above to turn this on.')}</p>}
          </div>
        </>
      )}
    </section>
  )
}

function receiptLabel(receipt: RemoteAgentConnectReceipt, t: (key: string) => string): string {
  switch (receipt.status) {
    case 'connected': return t('Connected')
    case 'updated': return t('Updated')
    case 'preserved_custom': return t('Custom config kept')
    case 'needs_oauth': return t('Sign in via OAuth')
    case 'skipped_jsonc': return t('Skipped (JSONC comments)')
    default: return t('Manual setup needed')
  }
}

function AutoConnectCodingAgentsCard({
  agents,
  checkedIds,
  onToggleAll,
  onToggleOne,
  allChecked,
  results,
  connecting,
  connectError,
  onConnectNow,
}: {
  agents: DetectedCodingAgent[]
  checkedIds: string[]
  onToggleAll: (checked: boolean) => void
  onToggleOne: (id: string, checked: boolean) => void
  allChecked: boolean
  results: RemoteAgentConnectReceipt[] | null
  connecting: boolean
  connectError: SetupFailure | null
  onConnectNow: () => void
}) {
  const { t } = useI18n()
  const receiptById = new Map((results ?? []).map((r) => [r.id, r]))
  const allCheckedConnected =
    checkedIds.length > 0 &&
    checkedIds.every((id) => {
      const r = receiptById.get(id)
      return r?.status === 'connected' || r?.status === 'updated' || r?.status === 'preserved_custom'
    })
  const showConnectButton = Boolean(connectError) || (!allCheckedConnected && !connecting)
  return (
    <section className="finish-auto-connect" aria-labelledby="auto-connect-title">
      <label className="finish-auto-connect-master">
        <input
          type="checkbox"
          name="auto-connect-all"
          checked={allChecked}
          disabled={connecting}
          onChange={(event) => onToggleAll(event.target.checked)}
        />
        <span>
          <strong id="auto-connect-title">
            {interpolate(t('Connect all detected coding agents ({count} found)'), { count: agents.length })}
          </strong>
          <small>{t('Automatically adds your read-only CMEM cloud server without overwriting your local setup.')}</small>
        </span>
      </label>
      <ul className="finish-auto-connect-list" aria-label={t('Agents found on this computer')}>
        {agents.map((agent) => {
          const receipt = receiptById.get(agent.id)
          const isOk = receipt?.status === 'connected' || receipt?.status === 'updated' || receipt?.status === 'preserved_custom'
          const showFallback = receipt && (receipt.status === 'failed' || receipt.status === 'skipped_jsonc') && receipt.fallbackCommand
          return (
            <li key={agent.id} className="finish-auto-connect-item">
              <label className="finish-auto-connect-row">
                <input
                  type="checkbox"
                  name="remote-coding-agent"
                  value={agent.id}
                  checked={checkedIds.includes(agent.id)}
                  disabled={connecting}
                  onChange={(event) => onToggleOne(agent.id, event.target.checked)}
                />
                <ToolMark id={agent.id} name={agent.name} />
                <span className="finish-auto-connect-name">{agent.name}</span>
                {receipt && (
                  <span
                    className={isOk ? 'finish-receipt finish-receipt-ok' : 'finish-receipt finish-receipt-warn'}
                    role="status"
                  >
                    {isOk ? <CheckIcon aria-hidden="true" /> : <AlertTriangleIcon aria-hidden="true" />}
                    {receiptLabel(receipt, t)}
                  </span>
                )}
              </label>
              {showFallback && (
                <div className="finish-receipt-fallback">
                  {receipt.reason && <p className="finish-receipt-reason">{receipt.reason}</p>}
                  <CopyText
                    text={receipt.fallbackCommand!}
                    label={t('Copy command')}
                    copiedStatus={t('Command copied.')}
                    notCopiedStatus={t('Select and copy the command above.')}
                    className="connection-copy"
                    statusClassName="connection-status"
                  />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {connectError && <SetupError title={t('Couldn’t connect your coding agents.')} failure={connectError} />}
      {connecting && (
        <p className="finish-auto-connect-status" role="status">{t('Connecting…')}</p>
      )}
      {showConnectButton && (
        <div className="finish-auto-connect-actions">
          <SetupButton
            look="outline"
            busy={connecting}
            busyLabel={t('Connecting…')}
            aria-disabled={checkedIds.length === 0 || connecting || undefined}
            onClick={onConnectNow}
          >
            {t('Connect now')}
          </SetupButton>
        </div>
      )}
    </section>
  )
}

/**
 * Step 6 (PROTO #route-finish-setup). Tools the install step connected are listed as connected; personal Cloud Sync
 * accounts get 1-click auto-connection for all detected coding agents plus a clean Claude.ai & ChatGPT card.
 */
export function FinishSetupScreen({
  branch,
  approvalMessage,
  tools,
  selected,
  onSelect,
  hasMcpToken = false,
  teambrainSeat = false,
  detectedCodingAgents = [],
  remoteConnectResults = null,
  remoteConnecting = false,
  remoteConnectError = null,
  onConnectRemoteAgents,
  history,
  importStatus,
  importResult,
  stoppingImport,
  onImport,
  onStopImport,
  back,
  onContinue,
}: {
  branch: MemoryBranch
  approvalMessage?: string
  tools: SetupTool[]
  selected: string[]
  onSelect: (selected: string[]) => void
  /** True when the worker holds a personal read-only MCP token locally (never for TeamBrain seats). */
  hasMcpToken?: boolean
  /** True for TeamBrain seat-only accounts: show OAuth link, never write unauthenticated remote MCP entries. */
  teambrainSeat?: boolean
  detectedCodingAgents?: DetectedCodingAgent[]
  remoteConnectResults?: RemoteAgentConnectReceipt[] | null
  remoteConnecting?: boolean
  remoteConnectError?: SetupFailure | null
  onConnectRemoteAgents?: (agents: string[]) => Promise<RemoteAgentConnectReceipt[] | void> | void
  history: SetupHistory | null
  importStatus: HistoryImportStatus
  importResult: HistoryImportProgress | null
  /** The person pressed Stop import and the worker has not answered yet. */
  stoppingImport: boolean
  onImport: () => void
  /** Stops a run found running (after a reload), the same request as the import screen's Stop. */
  onStopImport: () => void
  /** Absent once the installer has applied the choice and there is no earlier screen left to change. */
  back?: SetupBack | null
  onContinue: () => void
}) {
  const { t } = useI18n()
  const [showError, setShowError] = useState(false)
  const [checkedRemoteAgents, setCheckedRemoteAgents] = useState<string[]>(() => detectedCodingAgents.map((a) => a.id))
  const [remoteSelectionEdited, setRemoteSelectionEdited] = useState(false)
  const detectedKey = detectedCodingAgents.map((a) => a.id).join(',')
  useEffect(() => {
    if (!remoteSelectionEdited) {
      setCheckedRemoteAgents(detectedCodingAgents.map((a) => a.id))
    }
  }, [detectedKey, remoteSelectionEdited])

  const showAutoConnect = branch === 'go' && hasMcpToken && !teambrainSeat && detectedCodingAgents.length > 0
  const showTeamBrainOAuth = branch === 'go' && teambrainSeat
  const allRemoteChecked = checkedRemoteAgents.length > 0
  const autoTriggeredKeyRef = useRef<string | null>(null)

  // True 0-click auto-connect on arrival for personal Cloud Sync when detected local agents are ready.
  useEffect(() => {
    if (
      showAutoConnect &&
      !remoteSelectionEdited &&
      !remoteConnectResults &&
      !remoteConnecting &&
      !remoteConnectError &&
      checkedRemoteAgents.length > 0 &&
      onConnectRemoteAgents &&
      autoTriggeredKeyRef.current !== detectedKey
    ) {
      autoTriggeredKeyRef.current = detectedKey
      void onConnectRemoteAgents(checkedRemoteAgents)
    }
  }, [
    showAutoConnect,
    remoteSelectionEdited,
    remoteConnectResults,
    remoteConnecting,
    remoteConnectError,
    checkedRemoteAgents,
    detectedKey,
    onConnectRemoteAgents,
  ])

  const toggleAllRemote = (checked: boolean) => {
    setRemoteSelectionEdited(true)
    setCheckedRemoteAgents(checked ? detectedCodingAgents.map((a) => a.id) : [])
  }
  const toggleOneRemote = (id: string, checked: boolean) => {
    setRemoteSelectionEdited(true)
    setCheckedRemoteAgents((current) => checked
      ? detectedCodingAgents.map((a) => a.id).filter((agentId) => agentId === id || current.includes(agentId))
      : current.filter((agentId) => agentId !== id))
  }

  const toggle = (id: string, on: boolean) => {
    const next = on ? [...selected, id] : selected.filter((entry) => entry !== id)
    onSelect(tools.map((tool) => tool.id).filter((toolId) => next.includes(toolId)))
    if (next.length) setShowError(false)
  }

  const connected = tools.filter((tool) => tool.installed)
  // On Cloud Sync ("go"), cloud readers (Claude.ai, ChatGPT) are replaced by the dedicated clean card below.
  const addable = tools.filter((tool) => !tool.installed && (branch !== 'go' || tool.kind === 'local'))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (showAutoConnect && checkedRemoteAgents.length > 0 && !remoteConnectResults && onConnectRemoteAgents) {
      const receipts = await onConnectRemoteAgents(checkedRemoteAgents)
      if (Array.isArray(receipts) && receipts.some((r) => r.status === 'failed' || r.status === 'skipped_jsonc')) {
        // Let the user see the fallback command once before leaving Finish Setup.
        return
      }
    }
    const hasChosenAnyTool = selected.length > 0 || connected.length > 0 || (showAutoConnect && checkedRemoteAgents.length > 0) || showTeamBrainOAuth
    if (!hasChosenAnyTool && addable.length > 0) {
      setShowError(true)
      document.querySelector<HTMLInputElement>('input[name="finish-tools"]')?.focus()
      return
    }
    onContinue()
  }

  return (
    <section aria-labelledby="finish-setup-title">
      <PageHeading id="finish-setup-title" title={t('Connect your tools')} lead={approvalMessage} />
      {branch === 'go' && <PrivateWorkViewLink />}
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className={history ? 'finish-grid has-history' : 'finish-grid'}>
          <div className="panel finish-tools">
            {showAutoConnect && (
              <AutoConnectCodingAgentsCard
                agents={detectedCodingAgents}
                checkedIds={checkedRemoteAgents}
                allChecked={allRemoteChecked}
                onToggleAll={toggleAllRemote}
                onToggleOne={toggleOneRemote}
                results={remoteConnectResults}
                connecting={remoteConnecting}
                connectError={remoteConnectError}
                onConnectNow={() => {
                  if (checkedRemoteAgents.length > 0 && onConnectRemoteAgents) {
                    void onConnectRemoteAgents(checkedRemoteAgents)
                  }
                }}
              />
            )}
            {showTeamBrainOAuth && (
              <section className="finish-teambrain-connect" aria-labelledby="teambrain-connect-title">
                <h2 id="teambrain-connect-title">{t('TeamBrain seats connect via OAuth')}</h2>
                <p>{t('Sign in once per app so your team access stays scoped to your seat.')}</p>
                <a className="secondary finish-connect-link" href={CMEM_TEAMBRAIN_CONNECT_URL} target="_blank" rel="noopener noreferrer">
                  {t('Connect via TeamBrain')}<ExternalLinkIcon aria-hidden="true" />
                </a>
              </section>
            )}
            {(connected.length > 0 || addable.length > 0) && (
              <fieldset>
                <legend>{t('Use your memory in these tools')}</legend>
                {connected.length > 0 && <>
                  <h3 className="finish-group">{t('Connected on this computer')}</h3>
                  <ul className="tool-connected">
                    {connected.map((tool) => (
                      <li key={tool.id}><ToolMark id={tool.id} name={tool.name} /><span>{tool.name}<small className="tool-installed"><CheckIcon aria-hidden="true" />{t('Connected')}</small></span></li>
                    ))}
                  </ul>
                </>}
                {addable.length > 0 && <>
                  {connected.length > 0 && <h3 className="finish-group">{t('Add more')}</h3>}
                  <div className="tool-options">
                    {addable.map((tool) => (
                      <label key={tool.id} className="tool-option">
                        <input type="checkbox" name="finish-tools" value={tool.id} checked={selected.includes(tool.id)} onChange={(event) => toggle(tool.id, event.target.checked)} />
                        <span className="tick" aria-hidden="true"><CheckIcon strokeWidth={3} /></span>
                        <ToolMark id={tool.id} name={tool.name} />
                        <span>{tool.name}</span>
                      </label>
                    ))}
                  </div>
                </>}
              </fieldset>
            )}
            {showError && <p className="tool-error" role="alert">{t('Select at least one tool to continue.')}</p>}
            {branch === 'go' && (
              <section className="finish-cloud-connect" aria-labelledby="cloud-apps-title">
                <div className="finish-cloud-marks" aria-hidden="true">
                  <ToolMark id="claude-ai" name="Claude.ai" />
                  <ToolMark id="chatgpt" name="ChatGPT" />
                </div>
                <div className="finish-cloud-copy">
                  <h2 id="cloud-apps-title">{t('Connect Claude.ai & ChatGPT')}</h2>
                  <p>{t('Use your CMEM cloud memory in Claude.ai, ChatGPT, and other cloud AI apps.')}</p>
                </div>
                <a className="secondary finish-connect-link" href={CMEM_CONNECT_FINISH_URL} target="_blank" rel="noopener noreferrer">
                  {t('Open cloud app setup')}<ExternalLinkIcon aria-hidden="true" />
                </a>
              </section>
            )}
          </div>
          {history && <HistoryPanel history={history} status={importStatus} result={importResult} stopping={stoppingImport} onImport={onImport} onStop={onStopImport} />}
        </div>
        <SetupActions back={back}>
          <SetupButton type="submit" busy={remoteConnecting} busyLabel={t('Connecting…')}>{t('Finish setup')} <ArrowRightIcon aria-hidden="true" /></SetupButton>
        </SetupActions>
      </form>
    </section>
  )
}
