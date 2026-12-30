import { useEffect, useState } from 'react'
import { ChevronDownIcon, ExternalLinkIcon } from 'lucide-react'
import { agentTool } from '../../../../shared/agent-platform.ts'
import type { AgentConnections } from '../../../../shared/connected-agents.ts'
import { interpolate, useI18n } from '@/lib/i18n'
import type { JoinedSharing } from '@/live/team-sharing'
import { AgentMark } from './brand'
import { Panel } from './panel'
import { Button } from './ui/button'

function Connections({ title, rows }: { title: string; rows: AgentConnections['personal'] }) {
  const { t, locale } = useI18n()
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className="min-w-0">
      <h3 className="mb-2 break-words font-medium">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('No connected agents')}</p> : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {rows.map(row => {
            const connections = row.connections ?? [] // A previous worker may supply only the platform.
            return (
              <li key={JSON.stringify([row.verified, row.platform])}>
                <details className="group">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
                    <AgentMark tool={row.verified ? agentTool(row.platform) : 'other'} className="size-5" />
                    <span className="min-w-0 flex-1">
                      <bdi className="block break-words font-medium">{row.name}</bdi>
                      {!row.verified && <span className="text-xs text-muted-foreground">{t('Unverified identity')}</span>}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {connections.length > 1 ? interpolate(t('{count} connections'), { count: String(connections.length) }) : t('Connected')}
                    </span>
                    <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
                  </summary>
                  <div className="divide-y divide-border px-3 pb-1 text-sm">
                    {connections.length === 0 && <p className="py-2 text-muted-foreground">{t('Device details unavailable')}</p>}
                    {connections.map((connection, index) => (
                      <div key={index} className="space-y-1 py-2 text-muted-foreground">
                        <bdi className="block break-words font-medium text-foreground">
                          {connection.deviceLabel ?? interpolate(t('Connection {number}'), { number: String(index + 1) })}
                        </bdi>
                        {!connection.deviceLabel && <p>{t('Device details unavailable')}</p>}
                        {connection.connectedAt && <p>{t('Connected since')} · <time dateTime={connection.connectedAt}>{date.format(new Date(connection.connectedAt))}</time></p>}
                        {connection.lastUsedAt && <p>{t('Last used')} · <time dateTime={connection.lastUsedAt}>{date.format(new Date(connection.lastUsedAt))}</time></p>}
                        {connection.captureVerified !== undefined && (
                          <p>{connection.captureVerified ? t('Automatic capture verified') : t('Automatic capture unverified')}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** The last successful check is a snapshot of authorization, not device presence. */
export function ConnectedAgents({ sharing }: { sharing: JoinedSharing }) {
  const { t, locale } = useI18n()
  const [connections, setConnections] = useState(sharing.connectedAgents)
  const [checkedAt, setCheckedAt] = useState(() => new Date())
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setAttempt(n => n + 1) }
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  useEffect(() => {
    if (!attempt) {
      setConnections(sharing.connectedAgents)
      setCheckedAt(new Date())
      return
    }
    const controller = new AbortController()
    setLoading(true)
    fetch('/api/teambrain/connections?team_id=' + encodeURIComponent(sharing.team.id), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), cache: 'no-store',
    }).then(async response => {
      if (!response.ok) return undefined
      const result: { teamId: string; connectedAgents?: AgentConnections } = await response.json()
      return result.teamId === sharing.team.id ? result.connectedAgents : undefined
    }).catch(() => undefined).then(result => {
      if (controller.signal.aborted) return
      setConnections(result)
      setCheckedAt(new Date())
      setLoading(false)
    })
    return () => controller.abort()
  }, [attempt, sharing])
  return (
    <Panel title={t('Connected agents')}>
      <p className="mb-4 text-sm text-muted-foreground">{t('Connected apps have access. Devices may be offline and automatic capture may be off.')}</p>
      {connections ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Connections title={t('Personal Cloud Sync')} rows={connections.personal} />
          <Connections title={'TeamBrain · ' + sharing.team.name} rows={connections.workspace} />
        </div>
      ) : !loading && <p role="alert">{t('Connections are unavailable here. Check your account or workspace.')}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button variant="outline" disabled={loading} onClick={() => setAttempt(n => n + 1)}>{t('Refresh connections')}</Button>
        <span role="status" className="text-xs text-muted-foreground">
          {loading ? t('Loading…') : connections && <>{t('Last checked')} · {checkedAt.toLocaleTimeString(locale)}</>}
        </span>
        <a className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary underline sm:ml-auto"
          href="https://cmem.ai/connect" target="_blank" rel="noopener noreferrer">
          {t('Manage connected agents')} <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
        </a>
      </div>
    </Panel>
  )
}
