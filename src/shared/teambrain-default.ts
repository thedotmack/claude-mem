import { USER_SETTINGS_PATH } from './paths.js';
import { loadDocument, settingsTarget, updateSettingsDocument } from './settings-document.js';
import {
  fetchTeamBrainStatus, fetchTeamBrief, teamBrainConnection,
  type TeamBrainConnection, type TeamBrainMembership, type TeamBrainBrief, type TeamBrainResult,
} from './teambrain.js';

function matches(start: TeamBrainConnection, current: TeamBrainConnection | null): boolean {
  return !!current && start.teambrainUrl === current.teambrainUrl && start.teamId === current.teamId &&
    start.syncUserId === current.syncUserId && start.syncToken === current.syncToken;
}

/** Only for implicit reads after a successful, complete membership lookup.
 * Never infer the target of a share, backfill, leave or explicitly scoped read. */
function replacement(connection: TeamBrainConnection, teams: TeamBrainMembership[]) {
  if (!connection.teamId || teams.length !== 1 || process.env.CLAUDE_MEM_TEAMBRAIN_TEAM_ID) return;
  if (teams[0].id !== connection.teamId) return teams[0].id;
}

export function recoverTeamDefault(
  connection: TeamBrainConnection,
  teams: TeamBrainMembership[],
  path = USER_SETTINGS_PATH,
): string {
  const id = replacement(connection, teams);
  if (!id) return connection.teamId;
  // Avoid creating settings, copying credentials from env, or overwriting a
  // newer selection if a join or account switch completed during the lookup.
  const { document } = loadDocument(path);
  if (document && matches(connection, teamBrainConnection(settingsTarget(document)))) {
    updateSettingsDocument(path, {}, {}, target => {
      if (matches(connection, teamBrainConnection(target))) target.CLAUDE_MEM_TEAMBRAIN_TEAM_ID = id;
    });
  }
  return id;
}

/** SessionStart and MCP can run before anyone opens the team picker. Only
 * retry a rejected default, and keep all requests inside the original budget. */
export async function fetchDefaultTeamBrief(
  connection: TeamBrainConnection, project: string, timeoutMs: number,
  onRecovery = (teams: TeamBrainMembership[]) => { recoverTeamDefault(connection, teams); },
): Promise<TeamBrainResult<TeamBrainBrief>> {
  const deadline = performance.now() + timeoutMs;
  const remaining = () => Math.floor(deadline - performance.now());
  const first = await fetchTeamBrief(connection, project, timeoutMs, connection.teamId || undefined);
  if (first.ok || first.kind !== 'not_a_member' || !connection.teamId || remaining() <= 0) return first;
  const status = await fetchTeamBrainStatus(connection, remaining());
  if (!status.ok) return first;
  const id = replacement(connection, status.value);
  if (!id || remaining() <= 0) return first;
  const retry = await fetchTeamBrief(connection, project, remaining(), id);
  if (retry.ok) onRecovery(status.value);
  return retry;
}
