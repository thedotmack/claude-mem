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

const teamAppChoicesSchema = z.record(z.string(), z.object({ label: z.string(), included: z.boolean() }));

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
   * can be copied to a team. Missing means not known or no app left out.
   */
  heldSince: z.number().optional(),
  apps: teamAppChoicesSchema,
  /** Per-team app choices so adding or updating one team preserves existing teams' choices. */
  byTeam: z.record(z.string(), teamAppChoicesSchema).optional(),
  /** Per-team shared projects so multi-team holds check every sharing team covering a folder. */
  teamProjects: z.record(z.string(), z.array(z.string()).nullable()).optional(),
  /** Only approved category setup can enroll a source. Ordinary project names never opt in. */
  categoryEnrollment: z.record(z.string(), z.object({
    user: z.string(), origin: z.string(), name: z.string(), since: z.number(),
  })).optional(),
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

function projectsMatch(a: string, b: string): boolean {
  const keyA = teamProjectKey(a);
  const keyB = teamProjectKey(b);
  if (!keyA || !keyB) return false;
  if (keyA === keyB) return true;
  const lowA = a.trim().toLowerCase();
  const lowB = b.trim().toLowerCase();
  if (!lowA.includes('/') && lowB.startsWith(`${lowA}/`)) return true;
  if (!lowB.includes('/') && lowA.startsWith(`${lowB}/`)) return true;
  return false;
}

export function isTeamProject(projects: TeamApps['projects'], project: string): boolean {
  if (projects === null) return true;
  return projects.some(shared => projectsMatch(shared, project));
}

/** Null when this app's result may be saved for this folder. */
export function teamAppHold(apps: TeamApps | null, project: string, app: McpApp): TeamAppHold | null {
  if (!apps || !isTeamProject(apps.projects, project)) return null;
  if (apps.byTeam && apps.teamProjects) {
    const coveringTeams = Object.entries(apps.teamProjects).filter(([, shared]) => isTeamProject(shared, project));
    if (coveringTeams.length > 0) {
      let undecided = false;
      for (const [teamId] of coveringTeams) {
        const teamChoices = apps.byTeam[teamId];
        const choice = teamChoices && Object.hasOwn(teamChoices, app.key) ? teamChoices[app.key] : undefined;
        if (!choice) {
          undecided = true;
        } else if (!choice.included) {
          return 'left_out';
        }
      }
      return undecided ? 'undecided' : null;
    }
  }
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

function isUnreadableSentinel(apps: TeamApps | null): boolean {
  return apps !== null
    && apps.checkedAt === 0
    && apps.teams.length === 0
    && apps.projects === null
    && Object.keys(apps.apps).length === 0;
}

function leavesOutAnApp(apps: TeamApps): boolean {
  return [apps.apps, ...Object.values(apps.byTeam ?? {})].some(choices => Object.values(choices).some(app => !app.included));
}

/** TeamApps.heldSince after a change: `now` when it holds back an app or covers a folder that was not before. */
export function heldSince(before: TeamApps | null, after: TeamApps, now: number): number | undefined {
  const sameFolders = before !== null && (after.projects === null
    ? before.projects === null
    : after.projects.every(project => isTeamProject(before.projects, project)));
  const sameApps = Object.entries(before?.apps ?? {}).every(([key, app]) =>
    !app.included || (Object.hasOwn(after.apps, key) && after.apps[key].included));
  if (before === null) return leavesOutAnApp(after) ? now : undefined;
  if (before.heldSince === undefined) {
    // No cutoff is needed only while nothing was ever left out and nothing new is shared:
    // nobody has been asked about the apps used in a folder or team that was just added.
    const sameTeams = after.teams.every(team => before.teams.includes(team));
    const neverHeld = !isUnreadableSentinel(before) && !leavesOutAnApp(before) && !leavesOutAnApp(after);
    return neverHeld && sameFolders && sameTeams && sameApps ? undefined : now;
  }
  return sameFolders && sameApps ? before.heldSince : now;
}

/** Combine per-team app choices across active sharing teams: included only if every sharing team included it. */
export function mergeTeamAppChoices(
  sharingTeamIds: readonly string[],
  byTeam: Record<string, TeamApps['apps']>,
): TeamApps['apps'] {
  if (sharingTeamIds.length === 0) return {};
  const keys = new Set<string>();
  for (const id of sharingTeamIds) {
    for (const key of Object.keys(byTeam[id] ?? {})) keys.add(key);
  }
  const merged: TeamApps['apps'] = {};
  for (const key of keys) {
    let label = '';
    let anyLeftOut = false;
    let allIncluded = true;
    for (const id of sharingTeamIds) {
      const choice = byTeam[id]?.[key];
      if (choice) {
        if (!label) label = choice.label;
        if (!choice.included) anyLeftOut = true;
      } else {
        allIncluded = false;
      }
    }
    if (anyLeftOut) merged[key] = { label, included: false };
    else if (allIncluded) merged[key] = { label, included: true };
  }
  return merged;
}

/** The saved choice, brought up to what cmem.ai says is shared now. */
export function withMemberships(apps: TeamApps, memberships: readonly TeamBrainMembership[], now = Date.now()): TeamApps {
  const sharingTeams = memberships.filter(team => team.broadcasting);
  const sharing = sharingTeams.map(team => team.id);
  const newTeam = sharing.some(id => !apps.teams.includes(id));

  const nextByTeam: Record<string, TeamApps['apps']> = { ...(apps.byTeam ?? {}) };
  for (const id of apps.teams) {
    if (!Object.hasOwn(nextByTeam, id) && sharing.includes(id)) {
      nextByTeam[id] = { ...apps.apps };
    }
  }
  const hasByTeam = Object.keys(nextByTeam).length > 0;
  const nextTeamProjects: Record<string, string[] | null> = {};
  for (const team of sharingTeams) {
    nextTeamProjects[team.id] = team.projects;
  }

  const nextApps = newTeam
    ? {}
    : hasByTeam && sharing.length > 0
      ? mergeTeamAppChoices(sharing, nextByTeam)
      : apps.apps;

  const after: TeamApps = {
    ...apps,
    teams: newTeam ? sharing : apps.teams,
    projects: sharedProjects(memberships),
    checkedAt: now,
    apps: nextApps,
    ...(hasByTeam ? { byTeam: nextByTeam, teamProjects: nextTeamProjects } : {}),
    asks: newTeam ? {} : apps.asks,
  };
  const nextHeldSince = heldSince(apps, after, now);
  if (nextHeldSince === undefined) {
    const { heldSince: _omitted, ...rest } = after;
    return rest;
  }
  return { ...after, heldSince: nextHeldSince };
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * How many of the days asked for `teambrain backfill` may copy: whole days
 * since left-out apps were held back, so none of their earlier data goes
 * along. With no choice made or no app left out, all of them may.
 */
export function backfillDays(apps: TeamApps | null, memberships: readonly TeamBrainMembership[], days: number, now = Date.now()): number {
  if (!apps) return days;
  const since = withMemberships(apps, memberships, now).heldSince;
  if (since === undefined) return days;
  return Math.min(days, Math.max(0, Math.floor((now - since) / DAY_MS)));
}

/**
 * Whether the cutoff backfillDays uses is the saved one, so that waiting makes
 * days available. If not, it is "now" on every call until the choices are saved.
 */
export function isCutoffSaved(apps: TeamApps | null, memberships: readonly TeamBrainMembership[], now = Date.now()): boolean {
  if (!apps) return true;
  const after = withMemberships(apps, memberships, now);
  if (after.heldSince === undefined) return true;
  return apps.heldSince !== undefined && after.heldSince === apps.heldSince;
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
    !ask.told && !Object.hasOwn(apps.apps, key) && projectsMatch(ask.project, project));
  if (due.length === 0) return [];
  const told = Object.fromEntries(due.map(([key, ask]) => [key, { ...ask, told: true }]));
  writeTeamApps({ ...apps, asks: { ...apps.asks, ...told } }, file);
  return due.map(([, ask]) => ask.label);
}
