import { useEffect, useState } from 'react'
import { ExternalLinkIcon } from 'lucide-react'
import { agentTool } from '../../../../shared/agent-platform.ts'
import type { AgentConnections } from '../../../../shared/connected-agents.ts'
import { useI18n } from '@/lib/i18n'
import type { JoinedSharing } from '@/live/team-sharing'
import { AgentMark } from './brand'
import { Panel } from './panel'
import { Button } from './ui/button'

function Connections({ title, rows }: { title: string; rows: AgentConnections['personal'] }) {
  const { t } = useI18n()
  return (
    <div>
      <h3 className="mb-2 font-medium">{title}</h3>
      {rows.length === 0 ? <p className="text-muted-foreground">{t('No connected agents')}</p> : (
        <ul className="flex flex-wrap gap-2">
          {rows.map(row => (
            <li key={JSON.stringify([row.verified, row.platform])} className="inline-flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-1 text-sm">
              <AgentMark tool={row.verified ? agentTool(row.platform) : 'other'} className="size-5" />
              <bdi className="break-all">{row.name}</bdi>
              {!row.verified && <span className="text-muted-foreground">{t('Unverified')}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Refresh on return from account settings without replacing unsaved folder choices. */
export function ConnectedAgents({ sharing }: { sharing: JoinedSharing }) {
  const { t } = useI18n()
  const [connections, setConnections] = useState(sharing.connectedAgents)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const refresh = () => setAttempt(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  useEffect(() => {
    if (!attempt) { setConnections(sharing.connectedAgents); return }
    const controller = new AbortController()
    setLoading(true)
    setConnections(undefined)
    fetch('/api/teambrain/sharing?team_id=' + encodeURIComponent(sharing.team.id), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), cache: 'no-store',
    }).then(async response => {
      if (!response.ok) return
      const result: JoinedSharing = await response.json()
      if (!controller.signal.aborted && result.configured && result.team.id === sharing.team.id) setConnections(result.connectedAgents)
    }).catch(() => { /* Keep the unavailable state. */ })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [attempt, sharing])
  return (
    <Panel title={t('Connected agents')}>
      <div aria-live="polite" className="grid gap-4 sm:grid-cols-2">
        {loading ? <p>{t('Loading…')}</p> : connections ? (
          <>
            <Connections title={t('Personal Cloud Sync')} rows={connections.personal} />
            <Connections title={'TeamBrain · ' + sharing.team.name} rows={connections.workspace} />
          </>
        ) : <p className="col-span-full text-muted-foreground">{t('Connections are unavailable here. Check your account or workspace.')}</p>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <a className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline"
          href="https://cmem.ai/connect" target="_blank" rel="noopener noreferrer">
          {t('Manage connected agents')} <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
        </a>
        <Button variant="outline" disabled={loading} onClick={() => setAttempt(n => n + 1)}>{t('Refresh connections')}</Button>
      </div>
    </Panel>
  )
}
