import { homedir } from 'os';
import { join } from 'path';
import { readJsonSafe } from '../utils/json-utils.js';

/**
 * Where Claude Code keeps claude-mem's install, and claude-mem's entries in
 * Claude Code's installed_plugins.json: the one rule. The CLI's
 * src/npx-cli/utils/paths.ts re-exports the paths, and
 * src/npx-cli/utils/prune-cache.ts reads the registrations through here.
 *
 * Its own module, with only node and the BOM-aware JSON reader beneath it, so
 * the SessionStart launcher (src/launcher/ensure-launcher.ts, plain node, a
 * small bundle) reads the same locations as the installer without importing
 * paths.ts, which loads the worker resolver (worker-utils.ts). The same reason
 * src/shared/data-dir.ts is its own module.
 */

export function claudeConfigDirectory(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

export function pluginsDirectory(): string {
  return join(claudeConfigDirectory(), 'plugins');
}

/** The thedotmack marketplace copy (install.ts copyPluginToMarketplace writes it). */
export function marketplaceDirectory(): string {
  return join(pluginsDirectory(), 'marketplaces', 'thedotmack');
}

export function installedPluginsPath(): string {
  return join(pluginsDirectory(), 'installed_plugins.json');
}

/** claude-mem's marketplace key in Claude Code (the name in .claude-plugin/marketplace.json). */
export const CLAUDE_MEM_MARKETPLACE_NAME = 'thedotmack';

/**
 * claude-mem's plugin name in .claude-plugin/plugin.json and its marketplace
 * entry. Claude Code reserves plugin names starting with "claude-" for its own
 * plugins (#7267), so the plugin renamed from "claude-mem" to "cmem".
 */
export const CLAUDE_MEM_PLUGIN_NAME = 'cmem';

/** The plugin name before #7267. Installs that predate the rename keep it: Claude Code caches them under plugins/cache/thedotmack/claude-mem and records them under the old plugin id. */
export const CLAUDE_MEM_LEGACY_PLUGIN_NAME = 'claude-mem';

/** claude-mem's MCP-search tools' prefix in Claude Code: Claude Code names a plugin MCP server's tools `mcp__plugin_<plugin name>_<server name>__`, so the #7267 rename moved them from mcp__plugin_claude-mem_mcp-search__* to mcp__plugin_cmem_mcp-search__*. Everything that names these tools (allowlists, deny hints) derives from here rather than repeating a literal, so the next rename cannot leave a reader behind. */
export const CLAUDE_MEM_MCP_TOOL_PREFIX = `mcp__plugin_${CLAUDE_MEM_PLUGIN_NAME}_mcp-search__`;

/** claude-mem's key in installed_plugins.json and enabledPlugins (install.ts registerPlugin, enablePluginInClaudeSettings), as of the #7267 rename. */
export const CLAUDE_MEM_PLUGIN_KEY = `${CLAUDE_MEM_PLUGIN_NAME}@${CLAUDE_MEM_MARKETPLACE_NAME}`;

/** The same key before #7267; still read everywhere a toggle or registration can predate the rename. */
export const CLAUDE_MEM_LEGACY_PLUGIN_KEY = `${CLAUDE_MEM_LEGACY_PLUGIN_NAME}@${CLAUDE_MEM_MARKETPLACE_NAME}`;

/** claude-mem's key in installed_plugins.json (install.ts registerPlugin). */
const CLAUDE_MEM_REGISTRATION_KEY = CLAUDE_MEM_PLUGIN_KEY;

/** claude-mem's key in installed_plugins.json before #7267 (registerPlugin wrote it until the rename). */
const CLAUDE_MEM_LEGACY_REGISTRATION_KEY = CLAUDE_MEM_LEGACY_PLUGIN_KEY;

/** The cache roots Claude Code may hold claude-mem under, newest name first: the renamed one and the pre-rename one existing installs keep. */
export function claudeMemPluginCacheRootDirectories(): string[] {
  const base = join(pluginsDirectory(), 'cache', CLAUDE_MEM_MARKETPLACE_NAME);
  return [join(base, CLAUDE_MEM_PLUGIN_NAME), join(base, CLAUDE_MEM_LEGACY_PLUGIN_NAME)];
}

/**
 * Every entry of claude-mem in installed_plugins.json, of any scope, under
 * either plugin id (the current one and the pre-rename one); none for a
 * missing file. Read with readJsonSafe, as install.ts
 * registerPlugin reads it, so a file that does not parse throws.
 */
export function readClaudeMemRegistrationEntries(registryPath: string = installedPluginsPath()): unknown[] {
  const registry = readJsonSafe<{ plugins?: Record<string, unknown> } | null>(registryPath, {});
  const plugins = registry?.plugins ?? {};
  const current = plugins[CLAUDE_MEM_REGISTRATION_KEY];
  const legacy = plugins[CLAUDE_MEM_LEGACY_REGISTRATION_KEY];
  return [
    ...(Array.isArray(current) ? current : []),
    ...(Array.isArray(legacy) ? legacy : []),
  ];
}

/** The non-empty installPath of each entry: the folder Claude Code loads claude-mem from. */
export function registeredInstallPathsOf(entries: unknown[]): string[] {
  return entries
    .map(entry => (entry as { installPath?: unknown } | null)?.installPath)
    .filter((installPath): installPath is string => typeof installPath === 'string' && installPath.length > 0);
}

/**
 * Whether an entry of claude-mem@thedotmack is its user-scope one: the entry
 * install.ts registerPlugin writes on every install of every host, and the
 * only one it replaces. Claude Code writes the project- and local-scope ones
 * (`scope` 'project' or 'local', with a projectPath).
 */
export function isUserScopeRegistration(entry: unknown): boolean {
  return (entry as { scope?: unknown } | null)?.scope === 'user';
}

/**
 * The install paths of claude-mem's user-scope entries, the ones install.ts
 * registerPlugin writes on every install of every host. Entries of other
 * scopes (a project's own install) are left out.
 */
export function readUserScopeClaudeMemInstallPaths(registryPath: string = installedPluginsPath()): string[] {
  return registeredInstallPathsOf(readClaudeMemRegistrationEntries(registryPath).filter(isUserScopeRegistration));
}
