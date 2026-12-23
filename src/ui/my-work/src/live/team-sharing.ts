// TeamBrain sharing (`?view=teambrain`): what the page reads, what the person has chosen so far, and what Save sends.
// Plain, with .ts imports, so the tests load it.
import type { TeamSharing, TeamSharingApp, TeamSharingChange } from '../../../../shared/team-sharing.ts'

export type JoinedSharing = Extract<TeamSharing, { configured: true }>

/** The choices on the page, saved or not. `apps` holds only the apps that were decided. */
export interface SharingDraft {
  allFolders: boolean
  folders: ReadonlySet<string>
  apps: ReadonlyMap<string, boolean>
}

export function draftOf(sharing: JoinedSharing): SharingDraft {
  return {
    allFolders: sharing.projects === null,
    folders: new Set(sharing.projects ?? []),
    apps: new Map(sharing.apps.flatMap((app) => app.choice === null ? [] : [[app.key, app.choice === 'included'] as const])),
  }
}

/** The chosen folders an app was used in, most recent first. */
export const chosenFoldersOf = (app: TeamSharingApp, draft: SharingDraft) =>
  draft.allFolders ? app.projects : app.projects.filter((key) => draft.folders.has(key))

export function appsByUse(sharing: JoinedSharing, draft: SharingDraft): { used: TeamSharingApp[]; others: TeamSharingApp[] } {
  const used = sharing.apps.filter((app) => chosenFoldersOf(app, draft).length > 0)
  return { used, others: sharing.apps.filter((app) => !used.includes(app)) }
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
    projects: draft.allFolders ? null : sharing.folders.filter(({ key }) => draft.folders.has(key)).map(({ label }) => label),
    apps,
  }
}

async function answer(response: Response): Promise<TeamSharing> {
  const body = await response.json().catch(() => null) as (TeamSharing & { error?: unknown }) | null
  if (!response.ok || !body) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`)
  return body
}

export const readTeamSharing = async (signal: AbortSignal) =>
  answer(await fetch('/api/teambrain/sharing', { signal, cache: 'no-store' }))

export const saveTeamSharing = async (change: TeamSharingChange) =>
  answer(await fetch('/api/teambrain/sharing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }))
