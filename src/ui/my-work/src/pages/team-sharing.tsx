// TeamBrain sharing (`?view=teambrain`), reached from Workspace, from `claude-mem teambrain join` and from the line that
// asks about a new app: which of this computer's folders a team gets, and which connected apps are part of them. It
// shows every connected app with the chosen folders it was used in, so the person sees what is in the folder before they
// share it. Every app starts not included. For each shared folder it also asks whether claude-mem adds context there by
// itself: the team brief at session start, and CLAUDE.md files of recent work. Nothing changes until Save.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ExternalLinkIcon } from 'lucide-react'
import { TeamFolderEditor } from './team-folder-editor'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { RowWords } from '@/components/page-controls'
import { Panel } from '@/components/panel'
import { interpolate, useI18n } from '@/lib/i18n'
import { isServedFromCloud } from '@/live/served-from'
import {
  appsByUse, changeOf, chosenFoldersOf, editSharingForm, failSharingSave, finishSharingSave, initialSharingFormState,
  newlyChosenEmptyFolders, partitionAppsByCategory, partitionFolders, readTeamSharing, saveTeamSharing,
  sharedFoldersOf, startSharingSave, WorkspaceUnavailable, type JoinedSharing, type SharingDraft,
} from '@/live/team-sharing'
import { useStore } from '@/store'
import {
  classifyTeamApp, type FolderContextAnswer, type SharingTeam, type TeamSharing, type TeamSharingApp, type TeamSharingFolder,
} from '../../../../shared/team-sharing.ts'

const JOIN_COMMAND = 'npx claude-mem teambrain join <invite-link>'
/** Folders drawn before "Show more": the shared ones come first, then the most recent active folders. */
const FOLDERS_SHOWN = 8
const FOLDER_NAMES_SHOWN = 3

function WorkspacePicker({ teams, current = '', disabled, dirty }: {
  teams?: SharingTeam[]; current?: string; disabled?: boolean; dirty?: boolean
}) {
  const { t } = useI18n()
  if (!teams?.length) return null
  const choose = (id: string) => {
    if (dirty && !window.confirm(t('Discard unsaved changes and switch workspaces?'))) return
    // Navigate to a fresh form. A draft (including answers about folder context) belongs only to its team.
    const url = new URL(window.location.href)
    url.searchParams.delete('team')
    url.searchParams.set('team_id', id)
    window.location.assign(url)
  }
  return (
    <label className="flex flex-wrap items-center gap-3 text-sm">
      {t('Workspace')}
      <select className="min-h-10 max-w-full rounded-md border border-control-edge bg-card px-2"
        value={current} disabled={disabled} onChange={event => choose(event.target.value)}>
        {!current && <option disabled value="">{t('Choose a workspace')}</option>}
        {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
    </label>
  )
}

type Read = { state: 'reading' } | { state: 'failed'; reason: string; teams?: SharingTeam[] } | { state: 'read'; sharing: TeamSharing }

export function TeamSharingPage() {
  const { t } = useI18n()
  const local = useStore((state) => state.work.sourceKind === 'local') && !isServedFromCloud(window.location.hostname)
  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<Read>({ state: 'reading' })
  useEffect(() => {
    if (!local) return
    const controller = new AbortController()
    readTeamSharing(controller.signal, new URLSearchParams(window.location.search))
      .then((sharing) => { if (!controller.signal.aborted) setRead({ state: 'read', sharing }) })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setRead({
          state: 'failed', reason: error.message, teams: error instanceof WorkspaceUnavailable ? error.teams : undefined,
        })
      })
    return () => controller.abort()
  }, [attempt, local])

  if (!local) return <p>{t('Sharing is chosen on each computer. Open My Work on the computer you want to share from.')}</p>
  if (read.state === 'reading') return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t('Loading…')}</p>
  if (read.state === 'failed') {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive" role="alert">
          <AlertDescription>{t('Couldn’t read what you share.')} {read.reason}</AlertDescription>
          <AlertAction><Button variant="outline" size="sm" onClick={() => { setRead({ state: 'reading' }); setAttempt(attempt + 1) }}>{t('Try again')}</Button></AlertAction>
        </Alert>
        <WorkspacePicker teams={read.teams} />
      </div>
    )
  }
  if (!read.sharing.configured) {
    return (
      <Panel>
        <p className="mb-3">{t('This computer is not in a team yet. Join one with your invite link, then choose what to share here.')}</p>
        <code className="text-sm break-words">{JOIN_COMMAND}</code>
      </Panel>
    )
  }
  return <SharingForm key={read.sharing.team.id} sharing={read.sharing} onSaved={(sharing) => setRead({ state: 'read', sharing })} />
}

function SharingForm({ sharing, onSaved }: { sharing: JoinedSharing; onSaved: (sharing: TeamSharing) => void }) {
  const { t } = useI18n()
  const [form, setForm] = useState(() => initialSharingFormState(sharing))
  const savingRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => () => { mountedRef.current = false }, [])
  const team = { team: sharing.team.name }
  const change = (update: Partial<SharingDraft> | ((current: SharingDraft) => Partial<SharingDraft>)) => {
    setForm((current) => editSharingForm(current, typeof update === 'function' ? update(current.draft) : update))
  }
  const submit = async () => {
    if (savingRef.current) return
    savingRef.current = true
    const sentRevision = form.revision
    const payload = changeOf(sharing, form.draft)
    setForm(startSharingSave)
    try {
      const saved = await saveTeamSharing(payload)
      if (!mountedRef.current) return
      onSaved(saved)
      setForm((current) => finishSharingSave(current, sentRevision, saved))
    } catch (error) {
      if (!mountedRef.current) return
      setForm((current) => failSharingSave(current, error instanceof Error ? error.message : String(error)))
    } finally {
      savingRef.current = false
    }
  }
  const { draft, dirty, saving, save } = form
  const sharedBeforeChoosing = !sharing.chosen && (sharing.projects === null || sharing.projects.length > 0)
  const [editing, setEditing] = useState(false)
  const catalog = sharing.canEditFolders && sharing.catalog
  if (editing && catalog) {
    return (
      <div className="flex flex-col gap-4">
        <Button className="self-start" variant="outline" onClick={() => setEditing(false)}>{t('Cancel')}</Button>
        <TeamFolderEditor team={sharing.team} catalog={catalog} onSaved={() => window.location.reload()} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      <WorkspacePicker teams={sharing.teams} current={sharing.team.id} disabled={saving} dirty={dirty} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p>{interpolate(t('Choose what {team} sees from this computer. You can change this anytime.'), team)}</p>
          <p className="text-sm text-muted-foreground">{interpolate(t('When you share with {team}, owners and admins can see your Cloud Sync status and last sync time.'), team)}</p>
        </div>
        {sharing.workspaceUrl && (
          <a
            href={sharing.workspaceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            {interpolate(t('Open {team} in TeamBrain'), team)}
            <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
          </a>
        )}
      </div>
      {sharedBeforeChoosing && (
        <Alert variant="attention">
          <AlertDescription>{interpolate(t('You already share folders with {team}, including memories from every app used in them. Save to keep out the apps you don’t include.'), team)}</AlertDescription>
        </Alert>
      )}
      {catalog && (
        <Button className="self-start" variant="outline" disabled={saving} onClick={() => {
          if (!dirty || window.confirm(t('Discard unsaved sharing changes and manage team folders?'))) setEditing(true)
        }}>{t('Manage team folders')}</Button>
      )}
      <Panel title={t('Give Guardrails')}>
        <p className="text-sm">{t('Ask your agent to use team_guardrails to preview or change automatic filing on this computer. Direct folder sharing is separate.')}</p>
        {sharing.guardrails && (sharing.guardrails.projects.length || sharing.guardrails.repositories.length) ? (
          <div className="mt-3 space-y-2 text-sm">
            {sharing.guardrails.projects.length > 0 && <p className="break-words">{interpolate(t('Allowed projects: {sources}'), { sources: sharing.guardrails.projects.join(', ') })}</p>}
            {sharing.guardrails.repositories.length > 0 && <p className="break-all">{interpolate(t('Allowed repositories: {sources}'), { sources: sharing.guardrails.repositories.join(', ') })}</p>}
            {sharing.guardrails.projects.length > 0 && sharing.guardrails.repositories.length > 0 && <p>{t('Both filters must match.')}</p>}
          </div>
        ) : <p className="mt-2 text-sm text-muted-foreground">{t('Automatic filing is paused.')}</p>}
      </Panel>
      <Folders sharing={sharing} draft={draft} onChange={change} />
      <FolderContext sharing={sharing} draft={draft} onChange={(key, answer) => change((current) => ({ context: new Map(current.context).set(key, answer) }))} />
      <Apps sharing={sharing} draft={draft} onChange={(key, included) => change((current) => ({ apps: new Map(current.apps).set(key, included) }))} />
      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={submit} disabled={saving}>
          {saving && <Spinner data-icon="inline-start" />}{saving ? t('Saving…') : t('Save')}
        </Button>
        <p role="status" className="text-sm">{save.state === 'saved' && interpolate(t('Saved. This is what {team} gets from now on.'), team)}</p>
      </div>
      {save.state === 'failed' && (
        <Alert variant="destructive" role="alert"><AlertDescription>{t('Couldn’t save.')} {save.reason}</AlertDescription></Alert>
      )}
    </div>
  )
}

/** One choice: the whole row is the switch's label. */
function SwitchRow({ title, meta, state, checked, onChange }: {
  title: string; meta?: string; state?: ReactNode; checked: boolean; onChange: (checked: boolean) => void
}) {
  const titleId = useId()
  const stateId = useId()
  return (
    <Label className="flex min-h-14 items-center gap-4 border-b border-border py-3 font-normal last:border-b-0">
      <span className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <RowWords title={title} meta={meta} titleId={titleId} />
        {state && <span id={stateId} className="flex flex-wrap gap-2">{state}</span>}
      </span>
      <Switch aria-labelledby={titleId} aria-describedby={state ? stateId : undefined} checked={checked} onCheckedChange={onChange} />
    </Label>
  )
}

/** Whether the team gets this row, in words and not by the switch alone. */
function SharedState({ shared, words: [yes, no] }: { shared: boolean; words: [yes: string, no: string] }) {
  return <Badge variant={shared ? 'default' : 'outline'}>{shared ? yes : no}</Badge>
}

function Folders({ sharing, draft, onChange }: { sharing: JoinedSharing; draft: SharingDraft; onChange: (next: Partial<SharingDraft>) => void }) {
  const { t } = useI18n()
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [initialSelected] = useState(() => new Set(sharing.projects?.length ? sharing.projects : (sharing.suggestedProjects ?? [])))
  const { shown, all, hiddenCount } = useMemo(
    () => partitionFolders(sharing.folders, initialSelected, search, FOLDERS_SHOWN, draft.folders),
    [sharing.folders, initialSelected, search, draft.folders],
  )
  const visible: TeamSharingFolder[] = showAll && !search.trim() ? all : shown
  const emptySelected = newlyChosenEmptyFolders(sharing, draft)
  const choose = (key: string, chosen: boolean) => {
    const folders = new Set(draft.folders)
    if (chosen) folders.add(key)
    else folders.delete(key)
    onChange({ folders })
  }
  return (
    <Panel title={t('Folders')}>
      <SwitchRow title={t('All folders, including new ones')} checked={draft.allFolders} onChange={(allFolders) => onChange({ allFolders })} />
      {!draft.allFolders && (
        <>
          <div className="my-3">
            <Input
              type="search"
              aria-label={t('Search folders')}
              placeholder={t('Search folders…')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {visible.map(({ key, label, observationCount, isTempOrFixture, teamFolder }) => (
            <SwitchRow
              key={key}
              title={label}
              meta={observationCount !== undefined
                ? interpolate(observationCount === 1 ? t('{count} note') : t('{count} notes'), { count: observationCount })
                : undefined}
              checked={draft.folders.has(key)}
              onChange={(chosen) => choose(key, chosen)}
              state={
                <>
                  <SharedState shared={draft.folders.has(key)} words={[t('Shared folder'), t('Not a shared folder')]} />
                  {teamFolder && <Badge variant="secondary">{t('Team folder')}</Badge>}
                  {isTempOrFixture && <Badge variant="secondary">{t('Temp / worktree')}</Badge>}
                </>
              }
            />
          ))}
          {search.trim() && visible.length === 0 && (
            <p className="py-3 text-sm text-muted-foreground">{t('No folders match your search.')}</p>
          )}
          {emptySelected.length > 0 && (
            <Alert variant="attention" className="mt-3">
              <AlertDescription>
                {t('One or more folders you chose have no notes on this computer. Check that they are the ones you want to share.')}
              </AlertDescription>
            </Alert>
          )}
          {!search.trim() && hiddenCount > 0 && (
            <Button variant="link" size="sm" className="mt-2 px-0" onClick={() => setShowAll((prev) => !prev)}>
              {showAll
                ? t('Show fewer folders')
                : interpolate(t('Show more ({count} folders)'), { count: hiddenCount })}
            </Button>
          )}
        </>
      )}
    </Panel>
  )
}

/** Whether claude-mem adds context by itself in each folder the team gets. */
function FolderContext({ sharing, draft, onChange }: {
  sharing: JoinedSharing; draft: SharingDraft; onChange: (key: string, answer: FolderContextAnswer) => void
}) {
  const { t } = useI18n()
  const [showAll, setShowAll] = useState(false)
  const folders = sharedFoldersOf(sharing, draft)
  if (!sharing.context || folders.length === 0) return null
  const everywhere = sharing.context.folderFilesEverywhere
  const shown = showAll ? folders : folders.slice(0, FOLDERS_SHOWN)
  return (
    <Panel title={t('Context added automatically')}>
      <p className="mb-2 text-sm text-muted-foreground">
        {t('For each folder you share, choose whether its agent sessions start with the team brief, and whether claude-mem keeps a CLAUDE.md of recent work in its subfolders. These choices apply to this computer only.')}
      </p>
      {everywhere && <p className="mb-2 text-sm text-muted-foreground">{t('CLAUDE.md files are on for every folder in your settings.')}</p>}
      {shown.map(({ key, label, teamFolder }) => {
        const answer = draft.context.get(key) ?? { files: false, brief: true }
        return (
          <div key={key} className="flex min-h-14 flex-wrap items-center gap-x-6 gap-y-2 border-b border-border py-3 last:border-b-0">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2 break-words">
              <span>{label}</span>
              {teamFolder && <Badge variant="secondary">{t('Team folder')}</Badge>}
            </span>
            <Label className="flex items-center gap-2 font-normal">
              {t('Team brief')}
              <Switch aria-label={interpolate(t('Start sessions in {folder} with the team brief'), { folder: label })}
                checked={answer.brief} onCheckedChange={(brief) => onChange(key, { ...answer, brief })} />
            </Label>
            <Label className="flex items-center gap-2 font-normal">
              {t('CLAUDE.md files')}
              <Switch aria-label={interpolate(t('Keep CLAUDE.md files of recent work in {folder}'), { folder: label })}
                checked={everywhere || answer.files} disabled={everywhere} onCheckedChange={(files) => onChange(key, { ...answer, files })} />
            </Label>
          </div>
        )
      })}
      {shown.length < folders.length && (
        <Button variant="link" size="sm" className="mt-2 px-0" onClick={() => setShowAll(true)}>
          {interpolate(t('Show all {count} folders'), { count: folders.length })}
        </Button>
      )}
    </Panel>
  )
}

function Apps({ sharing, draft, onChange }: { sharing: JoinedSharing; draft: SharingDraft; onChange: (key: string, included: boolean) => void }) {
  const { t, locale } = useI18n()
  const noteId = useId()
  const { used, others } = appsByUse(sharing, draft)
  const groupedUsed = useMemo(() => partitionAppsByCategory(used), [used])
  const groupedOthers = useMemo(() => partitionAppsByCategory(others), [others])
  const names = new Map(sharing.folders.map(({ key, label }) => [key, label]))
  const usedIn = (app: TeamSharingApp) => {
    const folders = chosenFoldersOf(app, draft).map((key) => names.get(key) ?? key)
    if (folders.length === 0) return t('Not used in these folders')
    const more = folders.length - FOLDER_NAMES_SHOWN
    const listed = more > 0 ? [...folders.slice(0, FOLDER_NAMES_SHOWN), `+${more}`] : folders
    return interpolate(t('Used in {folders}'), { folders: new Intl.ListFormat(locale, { type: 'unit' }).format(listed) })
  }
  const connectedThrough = (app: TeamSharingApp) =>
    app.accounts.length > 0 ? interpolate(t('Connected through {account}'), { account: new Intl.ListFormat(locale, { type: 'unit' }).format(app.accounts) })
      : app.local ? t('Set up on this computer') : t('Account address not known')
  const row = (app: TeamSharingApp) => {
    const included = draft.apps.get(app.key) ?? false
    const category = app.category ?? classifyTeamApp(app.key)
    return (
      <SwitchRow
        key={app.key}
        title={app.label}
        meta={`${connectedThrough(app)} · ${usedIn(app)}`}
        checked={included}
        onChange={(checked) => onChange(app.key, checked)}
        state={
          <>
            <SharedState shared={included} words={[t('Part of shared folders'), t('Not part of shared folders')]} />
            {category === 'dev' && <Badge variant="secondary">{t('Suggested dev tool')}</Badge>}
            {category === 'personal' && <Badge variant="outline">{t('Personal app · off by default')}</Badge>}
            {sharing.chosen && app.choice === null && chosenFoldersOf(app, draft).length > 0 && !draft.apps.has(app.key) && <Badge variant="secondary">{t('New')}</Badge>}
          </>
        }
      />
    )
  }
  const folderChosen = draft.allFolders || draft.folders.size > 0
  return (
    <Panel title={t('Apps connected to your account')}>
      <div role="group" aria-describedby={noteId}>
        <div id={noteId} className="mb-2 flex flex-col gap-2 text-sm text-muted-foreground">
          <p>{t('Until you include an app, nothing it returns is saved in the folders you share, not even for you. Your other folders are not affected.')}</p>
          <p>{t('This starts when you save. Memories saved earlier do not change, and an agent’s reply that repeats what an app returned can still be saved.')}</p>
        </div>
        {sharing.apps.length === 0 && <p className="py-3">{t('No connected apps were found on this computer.')}</p>}
        {sharing.apps.length > 0 && !folderChosen && <p className="py-3">{t('Choose a folder to see which connected apps were used in it.')}</p>}
        {groupedUsed.dev.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('Developer tools')}</p>
            {groupedUsed.dev.map(row)}
          </div>
        )}
        {groupedUsed.other.map(row)}
        {groupedUsed.personal.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{t('Personal apps (excluded by default)')}</p>
            {groupedUsed.personal.map(row)}
          </div>
        )}
        {others.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="link" size="sm" className="mt-2 px-0">{interpolate(t('Apps not used in these folders ({count})'), { count: others.length })}</Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              {groupedOthers.dev.map(row)}
              {groupedOthers.other.map(row)}
              {groupedOthers.personal.map(row)}
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </Panel>
  )
}
