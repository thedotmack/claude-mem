/** Keeps apps the person did not include out of the folders they share with a TeamBrain. Called once per captured tool use. */
import { mcpAppFromTool, type McpNames } from '../../shared/mcp-app.js';
import { readTeamApps, recordTeamAppAsk, teamAppHold, withMemberships, writeTeamApps, type TeamAppHold } from '../../shared/team-apps.js';
import { fetchTeamBrainStatus, teamBrainConnection, type TeamBrainConnection, type TeamBrainSettings } from '../../shared/teambrain.js';
import { logger } from '../../utils/logger.js';
import { readMcpNames } from './connected-apps.js';

/** Folders can also be shared on cmem.ai, so what this install knows is checked again when an app is used after this long. */
const RECHECK_AFTER_MS = 10 * 60_000;
/** How long one captured tool use may wait for that check. */
const RECHECK_TIMEOUT_MS = 3_000;
/** A check that failed is not repeated for every tool use. */
const RETRY_AFTER_MS = 60_000;
const NAMES_FRESH_MS = 60_000;

let lastCheck = { account: '', at: 0, done: Promise.resolve() };
let names: { at: number; value: McpNames } = { at: 0, value: { connectors: new Map(), servers: [] } };

/** The app names registered on this computer, read again at most once a minute. */
export function mcpNames(now = Date.now()): McpNames {
  if (now - names.at > NAMES_FRESH_MS) names = { at: now, value: readMcpNames() };
  return names.value;
}

async function recheck(connection: TeamBrainConnection, checkedAt: number): Promise<void> {
  const status = await fetchTeamBrainStatus(connection, RECHECK_TIMEOUT_MS);
  if (!status.ok) {
    logger.warn('SYSTEM', 'Could not check which folders are shared with TeamBrain; using the last known ones', { kind: status.kind });
    return;
  }
  // A choice saved while this waited is newer than the answer it waited for.
  const apps = readTeamApps();
  if (apps?.checkedAt === checkedAt) writeTeamApps(withMemberships(apps, status.value));
}

/** Null when the tool's result may be saved for this folder. */
export async function teamAppGate(
  toolName: string, platform: string, project: string, settings: Partial<TeamBrainSettings>,
): Promise<TeamAppHold | null> {
  const connection = teamBrainConnection(settings);
  const apps = connection && readTeamApps();
  const app = apps && mcpAppFromTool(toolName, mcpNames(), platform);
  if (!connection || !apps || !app) return null;

  const now = Date.now();
  if (now - apps.checkedAt > RECHECK_AFTER_MS) {
    const account = `${connection.teambrainUrl} ${connection.syncUserId}`;
    if (lastCheck.account !== account || now - lastCheck.at > RETRY_AFTER_MS) lastCheck = { account, at: now, done: recheck(connection, apps.checkedAt) };
    await lastCheck.done;
  }
  const hold = teamAppHold(readTeamApps(), project, app);
  if (hold === 'undecided') recordTeamAppAsk(app, project);
  return hold;
}
