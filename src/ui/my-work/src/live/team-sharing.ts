// TeamBrain sharing (`?view=teambrain`): what the page reads, what the person has chosen so far, and what Save sends.
// Plain, with .ts imports, so the tests load it.
import {
  classifyTeamApp,
  type FolderContextAnswer, type SharingTeam, type TeamSharing, type TeamSharingApp, type TeamSharingChange, type TeamSharingFolder,
} from '../../../../shared/team-sharing.ts'

export type JoinedSharing = Extract<TeamSharing, { configured: true }>

/** The choices on the page, saved or not. `apps` holds only the apps that were decided. */
export interface SharingDraft {
  allFolders: boolean
  folders: ReadonlySet<string>
  apps: ReadonlyMap<string, boolean>
  /** Folder key to whether claude-mem adds context there by itself. `files` is the folder's own answer, even when the
   * settings keep CLAUDE.md files in every folder. */
  context: ReadonlyMap<string, FolderContextAnswer>
}

export function draftOf(sharing: JoinedSharing): SharingDraft {
  const context = sharing.context
  const initialProjects = sharing.projects === null
    ? null
    : (sharing.projects.length > 0 ? sharing.projects : (sharing.suggestedProjects ?? []))
  return {
    allFolders: initialProjects === null,
    folders: new Set(initialProjects ?? []),
    apps: new Map(sharing.apps.flatMap((app) => app.choice === null ? [] : [[app.key, app.choice === 'included'] as const])),
    context: new Map(sharing.folders.map(({ key }) => [key, {
      files: context?.folderFiles.includes(key) ?? false,
      brief: !(context?.briefLeftOut.includes(key) ?? false),
    }])),
  }
}

/** The folders the team gets with these choices, as the page lists them. */
export const sharedFoldersOf = (sharing: JoinedSharing, draft: SharingDraft): TeamSharingFolder[] =>
  draft.allFolders ? sharing.folders : sharing.folders.filter(({ key }) => draft.folders.has(key))

/** The chosen folders an app was used in, most recent first. */
export const chosenFoldersOf = (app: TeamSharingApp, draft: SharingDraft) =>
  draft.allFolders ? app.projects : app.projects.filter((key) => draft.folders.has(key))

export function appsByUse(sharing: JoinedSharing, draft: SharingDraft): { used: TeamSharingApp[]; others: TeamSharingApp[] } {
  const used = sharing.apps.filter((app) => chosenFoldersOf(app, draft).length > 0)
  return { used, others: sharing.apps.filter((app) => !used.includes(app)) }
}

/**
 * Partition folders for display: shared folders come first, then active non-temp
 * folders by recency; temp/worktree/0-note folders and excess folders stay tucked
 * behind "Show more" unless the user searches for them. `selectedKeys` is what was shared when the page opened, so rows
 * don't jump while choosing; a tucked folder in `chosenKeys` is listed after them, so nothing to be shared is hidden.
 */
export function partitionFolders(
  folders: readonly TeamSharingFolder[],
  selectedKeys: ReadonlySet<string>,
  search: string,
  limit = 8,
  chosenKeys: ReadonlySet<string> = selectedKeys,
): { shown: TeamSharingFolder[]; all: TeamSharingFolder[]; hiddenCount: number } {
  const trimmed = search.trim().toLowerCase()
  if (trimmed) {
    const matched = folders.filter(
      (folder) => folder.label.toLowerCase().includes(trimmed) || folder.key.toLowerCase().includes(trimmed),
    )
    return { shown: matched, all: matched, hiddenCount: 0 }
  }
  const selected = folders.filter((folder) => selectedKeys.has(folder.key))
  const active = folders.filter(
    (folder) => !selectedKeys.has(folder.key) && !folder.isTempOrFixture && (folder.observationCount === undefined || folder.observationCount > 0),
  )
  const tucked = folders.filter(
    (folder) => !selectedKeys.has(folder.key) && (folder.isTempOrFixture || folder.observationCount === 0),
  )
  const primary = [...selected, ...active]
  const all = [...primary, ...tucked]
  const cut = Math.max(limit, selected.length)
  const shown = [...primary.slice(0, cut), ...[...primary.slice(cut), ...tucked].filter(({ key }) => chosenKeys.has(key))]
  return { shown, all, hiddenCount: Math.max(0, all.length - shown.length) }
}

/** Newly chosen folders with no notes on this computer, visible or not. One the team already gets may live on another computer. */
export const newlyChosenEmptyFolders = (sharing: JoinedSharing, draft: SharingDraft): TeamSharingFolder[] =>
  draft.allFolders ? [] : sharedFoldersOf(sharing, draft).filter(({ key, project, observationCount }) =>
    project === undefined && observationCount === 0 && !(sharing.projects?.includes(key) ?? true))

/** Separate suggested developer tools from general tools and personal apps (excluded by default). */
export function partitionAppsByCategory(apps: readonly TeamSharingApp[]): {
  dev: TeamSharingApp[]
  other: TeamSharingApp[]
  personal: TeamSharingApp[]
} {
  const dev: TeamSharingApp[] = []
  const other: TeamSharingApp[] = []
  const personal: TeamSharingApp[] = []
  for (const app of apps) {
    const category = app.category ?? classifyTeamApp(app.key)
    if (category === 'dev') dev.push(app)
    else if (category === 'personal') personal.push(app)
    else other.push(app)
  }
  return { dev, other, personal }
}

/**
 * What Save sends. Every app shown as used in the chosen folders is answered by saving the page. An app that was not
 * used there and not touched stays undecided, so the person is asked when it is first used in one of them.
 */
export function changeOf(sharing: JoinedSharing, draft: SharingDraft): TeamSharingChange & { apps: Record<string, boolean> } {
  const apps = Object.fromEntries(draft.apps)
  for (const app of appsByUse(sharing, draft).used) apps[app.key] = draft.apps.get(app.key) ?? false
  return {
    teamId: sharing.team.id,
    // Always submit the canonical project identifier (never the display-only label,
    // which an admin can rename in a shared folder catalog).
    projects: draft.allFolders ? null : sharedFoldersOf(sharing, draft).map((folder) => folder.project ?? folder.key),
    apps,
    // Each shared folder's context is answered by saving the page; a worker that does not ask leaves it out.
    ...(sharing.context ? {
      context: Object.fromEntries(sharedFoldersOf(sharing, draft).map(({ key }) => [key, draft.context.get(key) ?? { files: false, brief: true }])),
    } : {}),
  }
}

export type SharingSaveStatus = { state: 'idle' | 'saved' } | { state: 'failed'; reason: string }

/** Form state for SharingForm. Keeping `saving` and `revision` separate from `save` prevents edits during an in-flight
 * save from unlocking workspace switching, permitting double-submit, or letting an older response wipe newer edits. */
export interface SharingFormState {
  draft: SharingDraft
  dirty: boolean
  saving: boolean
  revision: number
  save: SharingSaveStatus
}

export function initialSharingFormState(sharing: JoinedSharing): SharingFormState {
  return { draft: draftOf(sharing), dirty: false, saving: false, revision: 0, save: { state: 'idle' } }
}

export function editSharingForm(state: SharingFormState, next: Partial<SharingDraft>): SharingFormState {
  return { ...state, draft: { ...state.draft, ...next }, dirty: true, revision: state.revision + 1, save: { state: 'idle' } }
}

export function startSharingSave(state: SharingFormState): SharingFormState {
  return state.saving ? state : { ...state, saving: true, save: { state: 'idle' } }
}

export function finishSharingSave(state: SharingFormState, sentRevision: number, saved: TeamSharing): SharingFormState {
  if (state.revision !== sentRevision) return { ...state, saving: false }
  return {
    ...state,
    draft: saved.configured ? draftOf(saved) : state.draft,
    dirty: false,
    saving: false,
    save: { state: 'saved' },
  }
}

export function failSharingSave(state: SharingFormState, reason: string): SharingFormState {
  return { ...state, saving: false, save: { state: 'failed', reason } }
}

export class WorkspaceUnavailable extends Error {
  teams: SharingTeam[]
  constructor(message: string, teams: SharingTeam[]) {
    super(message)
    this.teams = teams
  }
}

async function answer(response: Response, signal?: AbortSignal): Promise<TeamSharing> {
  const body = await response.json().catch((error: unknown) => {
    signal?.throwIfAborted()
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error
    return null
  }) as (TeamSharing & { error?: unknown; teams?: SharingTeam[] }) | null
  signal?.throwIfAborted()
  if (!response.ok || !body) {
    const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`
    if (response.status === 404 && body?.teams?.length) throw new WorkspaceUnavailable(message, body.teams)
    throw new Error(message)
  }
  return body
}

export async function readTeamSharing(signal: AbortSignal, params: URLSearchParams): Promise<TeamSharing> {
  const team = params.get('team_id')?.trim() || params.get('team')?.trim() || ''
  const url = '/api/teambrain/sharing' + (team ? `?team_id=${encodeURIComponent(team)}` : '')
  // The worker bounds each membership lookup at 10s. Allow one fresh read after a gateway
  // timeout, with a single deadline covering both attempts and reading the response.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
  const read = () => fetch(url, { signal: deadline, cache: 'no-store' })
  let response = await read()
  if (response.status === 504) {
    await response.body?.cancel().catch(() => {})
    deadline.throwIfAborted()
    response = await read()
  }
  const result = await answer(response, deadline)
  if (team && result.configured && result.team.id !== team) {
    throw new Error('The worker returned a different workspace. Reload before making changes.')
  }
  return result
}

export const saveTeamSharing = async (change: TeamSharingChange) =>
  answer(await fetch('/api/teambrain/sharing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }))
