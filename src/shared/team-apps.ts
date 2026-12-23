/**
 * Which connected apps are part of the folders this install shares with a
 * TeamBrain. cmem.ai shares by folder and cannot tell one app's data from
 * another's, so an app that is not included must never be saved in a shared
 * folder. The choice is kept here because capture cannot ask cmem.ai about
 * every tool call.
 *
 * No file means nobody on this install has made the choice yet, and nothing is
 * held back: people who joined before this existed see no change until they do.
 * The worker is the file's one writer; the CLI only removes it on leaving.
 */
import { readFileSync, rmSync } from 'fs';
import { z } from 'zod';
import { logger } from '../utils/logger.js';
import { parseJsonWithBom, writeJsonFileAtomic } from './atomic-json.js';
import type { McpApp } from './mcp-app.js';
import { paths } from './paths.js';
import { teamProjectKey, type TeamBrainMembership } from './teambrain.js';

const teamAppsSchema = z.object({
  version: z.literal(1),
  /** The teams the app choices were made for. Another team starts with none included. */
  teams: z.array(z.string()),
  /** Folders shared with any of them; null is every folder, including new ones. */
  projects: z.array(z.string()).nullable(),
  /** When cmem.ai last confirmed `projects`. */
  checkedAt: z.number(),
  /**
   * Since when every app left out now has been held back in every folder shared
   * now. Anything saved earlier may contain a left-out app, and a memory does
   * not say which app it came from, so this is as far back as older memories
   * can be copied to a team. Missing means not known.
   */
  heldSince: z.number().optional(),
  apps: z.record(z.string(), z.object({ label: z.string(), included: z.boolean() })),
  /** Apps used in a shared folder with no choice yet. `told` once the person was asked. */
  asks: z.record(z.string(), z.object({ label: z.string(), project: z.string(), told: z.boolean() })),
});
export type TeamApps = z.infer<typeof teamAppsSchema>;

/** Why an app's result is not saved: the person left the app out, or has not been asked yet. */
export type TeamAppHold = 'left_out' | 'undecided';

/** The saved choice, or null when none was made. An unreadable one includes no app in any folder. */
export function readTeamApps(file = paths.teamApps()): TeamApps | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return unreadable(error);
  }
  try {
    return teamAppsSchema.parse(parseJsonWithBom(raw));
  } catch (error) {
    return unreadable(error);
  }
}

function unreadable(error: unknown): TeamApps {
  logger.warn('SYSTEM', 'The saved TeamBrain app choices could not be read; no connected app is saved until they are chosen again',
    {}, error instanceof Error ? error : new Error(String(error)));
  return { version: 1, teams: [], projects: null, checkedAt: 0, apps: {}, asks: {} };
}

export function writeTeamApps(apps: TeamApps, file = paths.teamApps()): void {
  writeJsonFileAtomic(file, apps);
}

export function clearTeamApps(file = paths.teamApps()): void {
  rmSync(file, { force: true });
}

export function isTeamProject(projects: TeamApps['projects'], project: string): boolean {
  if (projects === null) return true;
  const key = teamProjectKey(project);
  return projects.some(shared => teamProjectKey(shared) === key);
}

/** Null when this app's result may be saved for this folder. */
export function teamAppHold(apps: TeamApps | null, project: string, app: McpApp): TeamAppHold | null {
  if (!apps || !isTeamProject(apps.projects, project)) return null;
  const choice = Object.hasOwn(apps.apps, app.key) ? apps.apps[app.key] : undefined;
  if (!choice) return 'undecided';
  return choice.included ? null : 'left_out';
}

/** The folders shared with any of these teams; null is all of them. */
export function sharedProjects(memberships: readonly TeamBrainMembership[]): TeamApps['projects'] {
  const sharing = memberships.filter(team => team.broadcasting);
  if (sharing.some(team => team.projects === null)) return null;
  return [...new Set(sharing.flatMap(team => team.projects ?? []))];
}

/** TeamApps.heldSince after a change: `now` when it holds back an app or covers a folder that was not before. */
export function heldSince(before: TeamApps | null, after: TeamApps, now: number): number {
  if (before?.heldSince === undefined) return now;
  const sameFolders = after.projects === null
    ? before.projects === null
    : after.projects.every(project => isTeamProject(before.projects, project));
  const sameApps = Object.entries(before.apps).every(([key, app]) =>
    !app.included || (Object.hasOwn(after.apps, key) && after.apps[key].included));
  return sameFolders && sameApps ? before.heldSince : now;
}

/** The saved choice, brought up to what cmem.ai says is shared now. */
export function withMemberships(apps: TeamApps, memberships: readonly TeamBrainMembership[], now = Date.now()): TeamApps {
  const sharing = memberships.filter(team => team.broadcasting).map(team => team.id);
  const newTeam = sharing.some(id => !apps.teams.includes(id));
  const after: TeamApps = {
    ...apps,
    teams: newTeam ? sharing : apps.teams,
    projects: sharedProjects(memberships),
    checkedAt: now,
    apps: newTeam ? {} : apps.apps,
    asks: newTeam ? {} : apps.asks,
  };
  return { ...after, heldSince: heldSince(apps, after, now) };
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * How many of the days asked for `teambrain backfill` may copy: whole days
 * since left-out apps were held back, so none of their earlier data goes
 * along. With no choice made nothing is left out, and all of them may.
 */
export function backfillDays(apps: TeamApps | null, memberships: readonly TeamBrainMembership[], days: number, now = Date.now()): number {
  if (!apps) return days;
  // cmem.ai may share a folder this install has not noticed yet.
  const since = withMemberships(apps, memberships, now).heldSince ?? now;
  return Math.min(days, Math.max(0, Math.floor((now - since) / DAY_MS)));
}

/**
 * Whether the cutoff backfillDays uses is the saved one, so that waiting makes
 * days available. If not, it is "now" on every call until the choices are saved.
 */
export function isCutoffSaved(apps: TeamApps | null, memberships: readonly TeamBrainMembership[], now = Date.now()): boolean {
  return apps?.heldSince !== undefined && withMemberships(apps, memberships, now).heldSince === apps.heldSince;
}

/** Remember to ask about an app first used in a shared folder. Once per app. */
export function recordTeamAppAsk(app: McpApp, project: string, file = paths.teamApps()): void {
  const apps = readTeamApps(file);
  if (!apps || Object.hasOwn(apps.asks, app.key)) return;
  writeTeamApps({ ...apps, asks: { ...apps.asks, [app.key]: { label: app.label, project, told: false } } }, file);
}

/** The names of the apps to ask about in this folder now; each is returned once. */
export function takeTeamAppAsks(project: string, file = paths.teamApps()): string[] {
  const apps = readTeamApps(file);
  if (!apps) return [];
  const due = Object.entries(apps.asks).filter(([key, ask]) =>
    !ask.told && !Object.hasOwn(apps.apps, key) && teamProjectKey(ask.project) === teamProjectKey(project));
  if (due.length === 0) return [];
  const told = Object.fromEntries(due.map(([key, ask]) => [key, { ...ask, told: true }]));
  writeTeamApps({ ...apps, asks: { ...apps.asks, ...told } }, file);
  return due.map(([, ask]) => ask.label);
}
