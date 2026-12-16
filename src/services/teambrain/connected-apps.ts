/**
 * The connected apps (MCP servers) this person has registered, and the folders
 * each was used in, for the page that asks which belong with a TeamBrain.
 *
 * The config files read here also hold commands, URLs, headers and tokens.
 * Only server names are ever taken from them.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { tomlConfigPaths } from '../../shared/codex-toml.js';
import { mcpAppFromServer, mcpAppFromTool, type McpApp } from '../../shared/mcp-app.js';
import { teamProjectKey } from '../../shared/teambrain.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { listMcpToolUses, type McpToolUse } from '../sqlite/tool-uses.js';

export interface ConnectedApp extends McpApp {
  /** Project keys (teamProjectKey) the app was used in, most recent first. */
  projects: string[];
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

/** Connector ids to names. The desktop app names a connector's tools by id, so without this they have no name. */
export function desktopConnectorNames({ home, env, platform }: AppSources = THIS_COMPUTER()): Map<string, string> {
  const appData = platform === 'darwin' ? join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming')
      : env.XDG_CONFIG_HOME || join(home, '.config');
  const newest = listDir(join(appData, 'Claude', 'claude-code-sessions')).flatMap(listDir).flatMap(listDir)
    .filter(file => file.endsWith('.json'))
    .map(file => ({ file, at: modifiedAt(file) }))
    .sort((a, b) => b.at - a.at)
    .slice(0, DESKTOP_SESSION_FILES);
  const names = new Map<string, string>();
  for (const { file } of newest) {
    const connectors = readJson(file).remoteMcpServersConfig;
    for (const entry of Array.isArray(connectors) ? connectors : []) {
      const { uuid, name } = object(entry);
      if (typeof uuid !== 'string' || typeof name !== 'string') continue;
      if (!names.has(uuid.toLowerCase())) names.set(uuid.toLowerCase(), name);
    }
  }
  return names;
}

/** Every server name registered with Claude, Codex, Cursor or the Claude desktop app. */
export function registeredServers(sources: AppSources = THIS_COMPUTER(), connectorNames = desktopConnectorNames(sources)): Set<string> {
  const { home, env } = sources;
  const servers = new Set(connectorNames.values());
  const add = (value: unknown) => { for (const name of Object.keys(object(value))) servers.add(name); };
  for (const dir of new Set([home, env.CLAUDE_CONFIG_DIR || home])) {
    const claude = readJson(join(dir, '.claude.json'));
    add(claude.mcpServers);
    for (const project of Object.values(object(claude.projects))) add(object(project).mcpServers);
    const connectors = claude.claudeAiMcpEverConnected;
    for (const name of Array.isArray(connectors) ? connectors : []) if (typeof name === 'string') servers.add(name);
  }
  add(readJson(join(home, '.cursor', 'mcp.json')).mcpServers);
  for (const { path } of tomlConfigPaths(readText(join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')), 2)) {
    if (path[0] === 'mcp_servers' && path[1]) servers.add(path[1]);
  }
  return servers;
}

/** What this computer knows about its folders and connected apps. */
export interface LocalTeamWork {
  projects: string[];
  registered: Iterable<string>;
  used: McpToolUse[];
  connectorNames: ReadonlyMap<string, string>;
}

export function readLocalTeamWork(store: SessionStore): LocalTeamWork {
  const connectorNames = desktopConnectorNames();
  return {
    projects: store.getProjectCatalog().projects,
    registered: registeredServers(THIS_COMPUTER(), connectorNames),
    used: listMcpToolUses(store.db),
    connectorNames,
  };
}

/** One row per app: the ones used most recently first, then registered apps that were never used, by name. */
export function connectedApps(
  registered: Iterable<string>,
  used: readonly McpToolUse[],
  connectorNames: ReadonlyMap<string, string>,
): ConnectedApp[] {
  const apps = new Map<string, ConnectedApp>();
  const row = (app: McpApp | null) => {
    if (!app) return null;
    const found = apps.get(app.key) ?? { ...app, projects: [] };
    apps.set(app.key, found);
    return found;
  };
  // Registered names come first, so an app is worded the way the person registered it.
  for (const name of registered) row(mcpAppFromServer(name, connectorNames));
  const lastUsed = new Map<string, number>();
  for (const use of [...used].sort((a, b) => b.lastUsedAt - a.lastUsedAt)) {
    const project = teamProjectKey(use.project);
    const app = project ? row(mcpAppFromTool(use.toolName, connectorNames)) : null;
    if (!app) continue;
    if (!app.projects.includes(project)) app.projects.push(project);
    if (!lastUsed.has(app.key)) lastUsed.set(app.key, use.lastUsedAt);
  }
  return [...apps.values()].sort((a, b) =>
    (lastUsed.get(b.key) ?? 0) - (lastUsed.get(a.key) ?? 0) || a.label.localeCompare(b.label));
}
