import { createHash } from 'node:crypto';
import { isTeamProject, readTeamApps } from './team-apps.js';
import { fetchTeamBrainStatus, teamBrainConnection, type TeamBrainSettings, type TeamBrainTeamRef } from './teambrain.js';

const categories = ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations'];

// The hub folds slashes, so each category needs a distinct first segment.
function prefix(origin: string, teamId: string): string {
  return 'tb-' + createHash('sha256').update(JSON.stringify([origin, teamId])).digest('hex').slice(0, 16) + '-';
}

export function teamCategories(origin: string, team: TeamBrainTeamRef): string[] {
  const slug = team.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'team';
  return categories.map(category => `${prefix(origin, team.id)}${slug}-${category}`);
}

function localKeys(settings: Partial<TeamBrainSettings>): string[] {
  const connection = teamBrainConnection(settings);
  if (!connection?.syncUserId) return [];
  const projects = readTeamApps()?.teamProjects ?? {};
  return Object.entries(projects).flatMap(([id, keys]) => {
    const start = prefix(connection.teambrainUrl, id);
    return keys?.filter(key => key.startsWith(start) && isTeamCategory(key)) ?? [];
  });
}

export function isTeamCategory(project: string): boolean {
  return /^tb-[a-f0-9]{16}-[a-z0-9-]+$/.test(project);
}

export function categoryInstructions(settings: Partial<TeamBrainSettings>): string {
  const keys = localKeys(settings);
  if (!keys.length) return '';
  return ' For confirmed new work explicitly for the organization named in these TeamBrain folders, automatically save one short team-safe outcome using the matching project: '
    + keys.join(', ') + '. Skip ambiguous, private, cross-organization or sensitive work, connected app content, raw messages and transcripts. Respect user exclusions.';
}

/** An MCP client can cache its tool list past a change of account or consent. */
export async function categoryEnabled(project: string, read: () => Partial<TeamBrainSettings>): Promise<boolean> {
  const connection = teamBrainConnection(read());
  if (!connection) return false;
  const result = await fetchTeamBrainStatus(connection, 3000, true);
  const settings = read();
  const current = teamBrainConnection(settings);
  if (!result.ok || current?.syncUserId !== connection.syncUserId || current.syncToken !== connection.syncToken
      || current.teambrainUrl !== connection.teambrainUrl || !localKeys(settings).includes(project)) return false;
  const recipients = result.value.filter(team => team.broadcasting && isTeamProject(team.projects, project));
  const [team] = recipients;
  return recipients.length === 1 && !!team.projects?.includes(project)
    && teamCategories(connection.teambrainUrl, team).includes(project);
}
