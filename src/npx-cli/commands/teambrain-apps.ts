/**
 * The connected-apps half of `claude-mem teambrain join|share|status`. The
 * worker owns the choice (GET and POST /api/teambrain/sharing), so the terminal
 * and the sharing page always agree.
 */
import * as p from '@clack/prompts';
import { relayedLine } from '../../shared/relayed-text.js';
import type { TeamSharing, TeamSharingApp, TeamSharingChange } from '../../shared/team-sharing.js';
import { singleSegmentProjects, teamProjectFolderKey } from '../../shared/teambrain.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { logger } from '../../utils/logger.js';
import { readWorkerJson } from '../install/worker-sync-restart.js';

export type JoinedSharing = Extract<TeamSharing, { configured: true }>;

/** What a team gets from this install, or null when the running worker cannot say (stopped, or older than app choices). */
export async function readWorkerSharing(teamId: string, timeoutMs: number): Promise<JoinedSharing | null> {
  try {
    const response = await workerHttpRequest(`/api/teambrain/sharing?team_id=${encodeURIComponent(teamId)}`, { timeoutMs });
    if (!response.ok) return null;
    const body = await readWorkerJson(response, 'sharing choice');
    const sharing = body.ok ? body.value as TeamSharing : null;
    return sharing?.configured === true && Array.isArray(sharing.apps) ? sharing : null;
  } catch (error: unknown) {
    logger.debug('SYSTEM', 'Sharing choice request failed', {}, error instanceof Error ? error : new Error(String(error)));
    return null;
  }
}

export async function saveWorkerSharing(change: TeamSharingChange, timeoutMs: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const response = await workerHttpRequest('/api/teambrain/sharing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change), timeoutMs,
    });
    if (response.ok) return { ok: true };
    const body = await readWorkerJson(response, 'sharing answer');
    return { ok: false, reason: body.ok && typeof body.value.error === 'string' ? relayedLine(body.value.error) : `the worker answered HTTP ${response.status}` };
  } catch (error: unknown) {
    return { ok: false, reason: relayedLine(error instanceof Error ? error.message : String(error)) };
  }
}

/** The apps used in the projects about to be shared; null projects is all of them. */
export function appsUsedIn(sharing: JoinedSharing, projects: string[] | null): TeamSharingApp[] {
  if (!projects) return sharing.apps;
  const knownSingles = singleSegmentProjects([
    ...sharing.folders.map(folder => folder.key),
    ...sharing.apps.flatMap(app => app.projects),
    ...projects,
  ]);
  const keys = new Set(projects.map(project => teamProjectFolderKey(project, knownSingles)));
  return sharing.apps.filter(app =>
    app.projects.some(project => keys.has(teamProjectFolderKey(project, knownSingles))),
  );
}

/** `--apps <a,b>` includes those and leaves out every other app used in the projects; `--apps none` includes none. */
export function parseAppsFlag(
  value: string,
  sharing: JoinedSharing,
  projects: string[] | null,
): { ok: true; apps: Record<string, boolean> } | { ok: false; error: string } {
  const apps = Object.fromEntries(appsUsedIn(sharing, projects).map(app => [app.key, false]));
  const names = value.split(',').map(name => name.trim()).filter(Boolean);
  if (names.length === 0) return { ok: false, error: '--apps needs at least one app name, e.g. --apps linear,slack (or --apps none)' };
  if (names.length === 1 && names[0].toLowerCase() === 'none') return { ok: true, apps };
  for (const name of names) {
    const app = sharing.apps.find(candidate => [candidate.key, candidate.label.toLowerCase()].includes(name.toLowerCase()));
    if (!app) return { ok: false, error: `No connected app is named ${relayedLine(name)}. Connected apps: ${sharing.apps.map(known => relayedLine(known.label)).join(', ') || 'none'}` };
    apps[app.key] = true;
  }
  return { ok: true, apps };
}

/** TTY only. Null when cancelled. Nothing is included until it is picked. */
export async function promptApps(sharing: JoinedSharing, projects: string[] | null): Promise<Record<string, boolean> | null> {
  const used = appsUsedIn(sharing, projects);
  if (used.length === 0) return {};
  const picked = await p.multiselect<string>({
    message: 'These connected apps were used in those projects. Include which? Nothing from the others is saved there, not even for you.',
    options: used.map(app => ({ value: app.key, label: relayedLine(app.label) })),
    initialValues: used.filter(app => app.choice === 'included').map(app => app.key),
    required: false,
    maxItems: 12,
  });
  if (p.isCancel(picked)) return null;
  return Object.fromEntries(used.map(app => [app.key, picked.includes(app.key)]));
}

/** One line for `teambrain status`. */
export function describeApps(sharing: JoinedSharing): string {
  const named = (choice: TeamSharingApp['choice']) => sharing.apps.filter(app => app.choice === choice).map(app => relayedLine(app.label)).join(', ') || 'none';
  return sharing.chosen
    ? `  Connected apps included: ${named('included')}. Left out: ${named('left_out')}.`
    : '  Connected apps: not chosen yet, so every app used in a shared project is part of it.';
}
