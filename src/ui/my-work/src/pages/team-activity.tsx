import { useEffect, useState } from 'react'
import { ChevronDownIcon, RefreshCwIcon, UsersIcon } from 'lucide-react'
import { Panel } from '@/components/panel'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useI18n } from '@/lib/i18n'
import type { TeamActivity } from '../../../../shared/team-activity.ts'

type Team = { id: string; name: string }

async function read(path: string, signal: AbortSignal, expectedTeamId?: string) {
  const response = await fetch('/api/teambrain/activity' + path, { signal, cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error()
  if (expectedTeamId && response.headers.get('X-CMEM-Team-Id') !== expectedTeamId) throw new Error()
  return response.json()
}

export function MemberActivity() {
  const { t } = useI18n()
  const [teams, setTeams] = useState<Team[]>([])
  const [selected, select] = useState('')
  const [open, expand] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    read('', controller.signal).then(({ teams }) => {
      if (Array.isArray(teams)) setTeams(teams)
    }).catch(() => { /* No active team or an older worker. Personal sharing still works. */ })
    return () => controller.abort()
  }, [])

  if (!teams.length) return null
  const team = teams.find(team => team.id === selected) ?? teams[0]
  return (
    <Panel className="mb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" aria-expanded={open} onClick={() => expand(!open)}>
          <UsersIcon />{t('Member activity')}<ChevronDownIcon className={open ? 'rotate-180' : ''} />
        </Button>
        {teams.length === 1 ? <strong className="text-sm wrap-anywhere">{team.name}</strong> : (
          <select className="max-w-full rounded-md border bg-background p-2" aria-label={t('Member activity')}
            value={team.id} onChange={event => select(event.target.value)}>
            {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
          </select>
        )}
      </div>
      {open && <Report key={team.id} team={team} />}
    </Panel>
  )
}

function Report({ team }: { team: Team }) {
  const { t, locale } = useI18n()
  const [report, setReport] = useState<TeamActivity>()
  const [failed, setFailed] = useState(false)
  const [query, filter] = useState('')
  const [limit, show] = useState(50)
  const [attempt, refresh] = useState(0)
  useEffect(() => {
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setInterval> | undefined = setInterval(() => reload(false), 60_000)
    function stopTimer() {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    }
    function reload(clearFirst: boolean) {
      controller?.abort()
      if (clearFirst || document.hidden) setReport(undefined)
      setFailed(false)
      if (document.hidden) return
      controller = new AbortController()
      const { signal } = controller
      read('?team_id=' + encodeURIComponent(team.id), signal, team.id).then((data: TeamActivity) => {
        if (data.teamId !== team.id || !Array.isArray(data.members)) throw new Error()
        if (signal.aborted) return
        if (data.partial) stopTimer()
        setReport(data)
      }).catch(() => {
        if (!signal.aborted) {
          setReport(undefined)
          setFailed(true)
        }
      })
    }
    const onVisibility = () => reload(true)
    reload(true)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      controller?.abort()
      stopTimer()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [team.id, attempt])

  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const stamp = (value: string | null) => {
    if (!value) return t('Unknown')
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime())) return t('Unknown')
    return <time dateTime={value} title={value}>{date.format(parsed)}</time>
  }
  const flag = (value: boolean | null) => value === null ? t('Unknown')
    : <Badge variant={value ? 'default' : 'outline'}>{value ? t('On') : t('Off')}</Badge>
  const labels = [t('Name'), t('Cloud Sync'), t('Last sync'), t('Sharing'), t('Delivered to')]
  const field = (index: number) => <span aria-hidden className="block text-xs text-muted-foreground md:hidden">{labels[index]}</span>
  const search = query.trim().toLocaleLowerCase(locale)
  const rows = report?.members.filter(m => [m.name, ...m.folders.map(f => f.name)]
    .some(text => text.toLocaleLowerCase(locale).includes(search)))

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input type="search" value={query} placeholder={t('Find a member or folder')} aria-label={t('Find a member or folder')}
          onChange={event => { filter(event.target.value); show(50) }} />
        <Button variant="outline" onClick={() => refresh(n => n + 1)}><RefreshCwIcon />{t('Refresh')}</Button>
      </div>
      {failed ? <p role="alert">{t('Unavailable')}</p> : !report || !rows
        ? <p role="status">{t('Loading…')}</p> : (
          <>
            {report.partial && <p role="status" className="text-sm">{t('This server only shows recent shared notes. Member status is unavailable.')}</p>}
            {!rows.length ? <p role="status">{t('No results')}</p> : (
              <Table aria-label={t('Member activity')} className="max-md:block">
                <TableHeader className="max-md:sr-only"><TableRow>
                  {labels.map(label => <TableHead key={label}>{label}</TableHead>)}
                </TableRow></TableHeader>
                <TableBody className="max-md:block">
                  {rows.slice(0, limit).map(m => <TableRow key={m.memberId}
                    className="max-md:grid max-md:grid-cols-2 max-md:py-3 max-md:[&_td]:h-auto max-md:[&_td]:px-0 max-md:[&_td]:whitespace-normal">
                    <TableCell className="col-span-2 font-medium wrap-anywhere"><bdi>{m.name}</bdi></TableCell>
                    <TableCell>{field(1)}{m.sharing === false ? '—' : flag(m.syncEnabled)}</TableCell>
                    <TableCell>{field(2)}{m.sharing === false ? '—' : stamp(m.lastSyncAt)}</TableCell>
                    <TableCell>{field(3)}{flag(m.sharing)}</TableCell>
                    <TableCell className="wrap-anywhere">{field(4)}
                      {!m.folders.length ? '—' : m.folders.map((folder, i) => (
                        <div key={i} className="py-1">
                          <bdi>{folder.name}</bdi> · {folder.count.toLocaleString(locale)}
                          {folder.lastDeliveryAt && <div className="text-xs text-muted-foreground">{stamp(folder.lastDeliveryAt)}</div>}
                        </div>
                      ))}
                    </TableCell>
                  </TableRow>)}
                </TableBody>
              </Table>
            )}
            {rows.length > limit && <Button variant="outline" onClick={() => show(limit + 50)}>{t('Show more')}</Button>}
          </>
        )}
    </div>
  )
}
