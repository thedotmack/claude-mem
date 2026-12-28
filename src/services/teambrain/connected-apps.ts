/**
 * The connected apps (MCP servers) this person has registered, and the folders
 * each was used in, for the page that asks which belong with a TeamBrain.
 *
 * The config files read here also hold commands, URLs, headers and tokens.
 * Only server names and the Claude account's address are ever taken from them.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { tomlConfigPaths } from '../../shared/codex-toml.js';
import { mcpAppFromServer, mcpAppFromTool, type McpApp, type McpNames } from '../../shared/mcp-app.js';
import { singleSegmentProjects, teamProjectFolderKey } from '../../shared/teambrain.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { listMcpToolUses, type McpToolUse } from '../sqlite/tool-uses.js';
import { asMs } from '../telemetry/common.js';
import { logger } from '../../utils/logger.js';

export interface ConnectedApp extends McpApp {
  /** Project keys (teamProjectKey) the app was used in, most recent first. */
  projects: string[];
  /** Addresses of the Claude accounts it is connected through. */
  accounts: string[];
  /** Set up in a config file on this computer, with no Claude account. */
  local: boolean;
}

export interface RegisteredServer {
  name: string;
  /** Address of the Claude account it is connected through, when that account is signed in on this computer. */
  account?: string;
  local: boolean;
}

export interface AppSources {
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}
const THIS_COMPUTER = (): AppSources => ({ home: homedir(), env: process.env, platform: process.platform });

/** The desktop app writes its connector list into every session file, so the newest few are enough. */
const DESKTOP_SESSION_FILES = 10;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : {};

function readText(file: string): string {
  try { return readFileSync(file, 'utf-8'); } catch { return ''; } // Most people have only some of these tools.
}

function readJson(file: string): Json {
  try { return object(parseJsonWithBom(readText(file))); } catch { return {}; }
}

function listDir(dir: string): string[] {
  try { return readdirSync(dir).map(name => join(dir, name)); } catch { return []; }
}

function modifiedAt(file: string): number {
  try { return statSync(file).mtimeMs; } catch { return 0; }
}

interface DesktopConnector { uuid: string; name: string; accountId: string }

/** The desktop app's connectors, newest record first. It keeps its session files under `<account id>/<workspace id>/`. */
function desktopConnectors({ home, env, platform }: AppSources): DesktopConnector[] {
  const appData = platform === 'darwin' ? join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || join(home, '.config');
  const newest = listDir(join(appData, 'Claude', 'claude-code-sessions')).flatMap(account =>
    listDir(account).flatMap(listDir).map(file => ({ file, accountId: basename(account) })))
    .filter(({ file }) => file.endsWith('.json'))
    .map(session => ({ ...session, at: modifiedAt(session.file) }))
    .sort((a, b) => b.at - a.at)
    .slice(0, DESKTOP_SESSION_FILES);
  return newest.flatMap(({ file, accountId }) => {
    const connectors = readJson(file).remoteMcpServersConfig;
    return (Array.isArray(connectors) ? connectors : []).flatMap(entry => {
      const { uuid, name } = object(entry);
      return typeof uuid === 'string' && typeof name === 'string' ? [{ uuid: uuid.toLowerCase(), name, accountId }] : [];
    });
  });
}

/** Connector ids to names. The desktop app names a connector's tools by id, so without this they have no name. */
export function desktopConnectorNames(sources: AppSources = THIS_COMPUTER()): Map<string, string> {
  const names = new Map<string, string>();
  for (const { uuid, name } of desktopConnectors(sources)) if (!names.has(uuid)) names.set(uuid, name);
  return names;
}

/** Every app registered with Claude, Codex, Cursor, Gemini, Kiro, OpenCode or the Claude desktop app, and the account each came through. */
export function registeredServers(sources: AppSources = THIS_COMPUTER()): RegisteredServer[] {
  const { home, env } = sources;
  const servers: RegisteredServer[] = [];
  const addLocal = (value: unknown) => { for (const name of Object.keys(object(value))) servers.push({ name, local: true }); };
  const addresses = new Map<string, string>();
  for (const dir of new Set([home, env.CLAUDE_CONFIG_DIR || home])) {
    const claude = readJson(join(dir, '.claude.json'));
    const { accountUuid, emailAddress } = object(claude.oauthAccount);
    const account = typeof emailAddress === 'string' && emailAddress ? emailAddress : undefined;
    if (account && typeof accountUuid === 'string') addresses.set(accountUuid, account);
    addLocal(claude.mcpServers);
    for (const project of Object.values(object(claude.projects))) addLocal(object(project).mcpServers);
    const connectors = claude.claudeAiMcpEverConnected;
    for (const name of Array.isArray(connectors) ? connectors : []) {
      if (typeof name === 'string') servers.push({ name, account, local: false });
    }
  }
  for (const { uuid, accountId } of desktopConnectors(sources)) servers.push({ name: uuid, account: addresses.get(accountId), local: false });
  for (const file of [['.cursor', 'mcp.json'], ['.gemini', 'settings.json'], ['.kiro', 'settings', 'mcp.json']]) {
    addLocal(readJson(join(home, ...file)).mcpServers);
  }
  const { servers: openCodeV2, ...openCode } = object(readJson(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode', 'opencode.json')).mcp);
  addLocal(openCode);
  addLocal(openCodeV2);
  for (const { path } of tomlConfigPaths(readText(join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')), 2)) {
    if (path[0] === 'mcp_servers' && path[1]) servers.push({ name: path[1], local: true });
  }
  return servers;
}

export function readMcpNames(sources: AppSources = THIS_COMPUTER()): McpNames {
  const connectors = desktopConnectorNames(sources);
  return { connectors, servers: registeredServers(sources).map(({ name }) => connectors.get(name) ?? name) };
}

/** Observation count and most recent timestamp per local project name. */
export interface LocalProjectStat {
  observationCount: number;
  lastObservedAt: number | null;
}

/** What this computer knows about its folders and connected apps. */
export interface LocalTeamWork {
  projects: string[];
  registered: readonly RegisteredServer[];
  used: McpToolUse[];
  connectorNames: ReadonlyMap<string, string>;
  /** Undefined when the counts could not be read, so a failure is never shown as "0 notes". */
  projectStats?: Record<string, LocalProjectStat>;
}

export function readLocalProjectStats(db: SessionStore['db']): Record<string, LocalProjectStat> | undefined {
  const stats: Record<string, LocalProjectStat> = {};
  try {
    const rows = db.prepare(`
      SELECT project, COUNT(*) AS observation_count, MAX(${asMs('created_at_epoch')}) AS last_observed_at
      FROM observations
      WHERE project IS NOT NULL AND project != ''
      GROUP BY project
    `).all() as Array<{ project: string; observation_count: number; last_observed_at: number | null }>;
    for (const row of rows) {
      stats[row.project] = {
        observationCount: Number(row.observation_count ?? 0),
        lastObservedAt: typeof row.last_observed_at === 'number' && Number.isFinite(row.last_observed_at)
          ? row.last_observed_at
          : null,
      };
    }
  } catch (error) {
    logger.warn('DB', 'Could not count notes per folder; the sharing page lists folders without counts', {}, error as Error);
    return undefined;
  }
  return stats;
}

export function readLocalTeamWork(store: SessionStore): LocalTeamWork {
  const connectorNames = desktopConnectorNames();
  return {
    projects: store.getProjectCatalog().projects,
    registered: registeredServers(),
    used: listMcpToolUses(store.db),
    connectorNames,
    projectStats: readLocalProjectStats(store.db),
  };
}

/** One row per app: the ones used most recently first, then registered apps that were never used, by name. */
export function connectedApps(
  registered: readonly RegisteredServer[],
  used: readonly McpToolUse[],
  connectorNames: ReadonlyMap<string, string>,
  knownProjects: readonly string[] = [],
): ConnectedApp[] {
  const apps = new Map<string, ConnectedApp>();
  const row = (app: McpApp | null) => {
    if (!app) return null;
    const found = apps.get(app.key) ?? { ...app, projects: [], accounts: [], local: false };
    apps.set(app.key, found);
    return found;
  };
  // Registered names come first, so an app is worded the way the person registered it.
  for (const { name, account, local } of registered) {
    const app = row(mcpAppFromServer(name, connectorNames));
    if (!app) continue;
    if (account && !app.accounts.includes(account)) app.accounts.push(account);
    if (local) app.local = true;
  }
  const names: McpNames = { connectors: connectorNames, servers: registered.map(({ name }) => connectorNames.get(name) ?? name) };
  const knownSingles = singleSegmentProjects([...knownProjects, ...used.map(use => use.project)]);
  const lastUsed = new Map<string, number>();
  for (const use of [...used].sort((a, b) => b.lastUsedAt - a.lastUsedAt)) {
    const project = teamProjectFolderKey(use.project, knownSingles);
    const app = project ? row(mcpAppFromTool(use.toolName, names, use.platform)) : null;
    if (!app) continue;
    if (!app.projects.includes(project)) app.projects.push(project);
    if (!lastUsed.has(app.key)) lastUsed.set(app.key, use.lastUsedAt);
  }
  return [...apps.values()].sort((a, b) =>
    (lastUsed.get(b.key) ?? 0) - (lastUsed.get(a.key) ?? 0) || a.label.localeCompare(b.label));
}
