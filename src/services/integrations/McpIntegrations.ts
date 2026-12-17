
import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'fs';
import { toBmpSafe } from '../../utils/bmp-safe.js';
import { buildMcpServerEntry, getMcpServerAbsolutePath, getNodeAbsolutePath } from './install-paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { parseJsonWithBom, parseJsonc, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import {
  LIBRARY_GROUPS,
  PLACEHOLDER_CONTEXT,
  contextBlockItem,
  mcpMemberItem,
  nodeMcpServerEntry,
} from '../wire-gateway/library/agent-library-targets.js';
import { encodeMcpServerEntry } from '../wire-gateway/library/mcp-servers.js';
import {
  applyLibraryForInstaller,
  currentLibraryInstallEnvironment,
  removeLibraryForInstaller,
  withoutInstructionsWhenWireInjects,
} from '../wire-gateway/library/library-runtime.js';
import type { ConfigMemberItem, LibraryItem, LibraryValue } from '../wire-gateway/library/types.js';

// One definition (install-paths.ts); the hooks installers that came with the
// MCP-only ones import it from here.
export { buildMcpServerEntry };

/**
 * Raw writer kept for installers not on the Library yet (MCodeHooksInstaller).
 * The MCP-only installers below write through the Library instead.
 */
export function writeMcpJsonConfig(
  configFilePath: string,
  mcpServerPath: string,
  serversKeyName: string = 'mcpServers',
  entryExtras: Record<string, unknown> = {},
): void {
  const parentDirectory = path.dirname(configFilePath);
  mkdirSync(parentDirectory, { recursive: true });

  const existingConfig = readJsonSafe<Record<string, any>>(configFilePath, {});

  if (!existingConfig[serversKeyName]) {
    existingConfig[serversKeyName] = {};
  }

  existingConfig[serversKeyName]['claude-mem'] = { ...buildMcpServerEntry(mcpServerPath), ...entryExtras };

  // Other MCP servers live in this file too, so replace it rather than truncate
  // it: an interrupted write must not leave a config every MCP host then fails
  // to parse. writeJsonFileAtomic writes the same bytes via a temp file + rename.
  writeJsonFileAtomic(configFilePath, existingConfig);
}

interface McpInstallerConfig {
  ideId: string;
  ideLabel: string;
  configPath: string;
  configKey: 'servers' | 'mcpServers';
  contextPath?: string;
  /** Extra fields for the claude-mem entry that the host needs beyond command and args. */
  entryExtras?: Record<string, LibraryValue>;
  /** The Library record this install writes under, when it shares another host's entry (Copilot in VS Code uses Copilot CLI's file). Defaults to ideId. */
  libraryAgentId?: string;
}

/** The claude-mem entry an MCP-only host gets: `node <mcp-server.cjs>`, plus what the host needs beyond it. */
function mcpServerItem(config: McpInstallerConfig, mcpServerPath: string): ConfigMemberItem {
  const environment = { ...currentLibraryInstallEnvironment(), mcpServerPath };
  return mcpMemberItem(config.configPath, [config.configKey, 'claude-mem'], { ...nodeMcpServerEntry(environment), ...(config.entryExtras ?? {}) });
}

/** Remove claude-mem from an MCP-only host's servers through the Library. Returns 0 when an entry was removed. */
function uninstallMcpServerEntry(config: McpInstallerConfig, label: string): number {
  if (!existsSync(config.configPath)) return 1;
  const result = removeLibraryForInstaller({
    agentId: config.libraryAgentId ?? config.ideId,
    items: [mcpServerItem(config, getMcpServerAbsolutePath() ?? '')],
  });
  if (!result.items.some((item) => item.outcome === 'removed' || item.outcome === 'restored')) return 1;
  console.log(`  Removed claude-mem from the ${label} MCP servers in: ${config.configPath}`);
  return 0;
}

function installMcpIntegration(config: McpInstallerConfig): () => Promise<number> {
  return async (): Promise<number> => {
    console.log(`\nInstalling Claude-Mem MCP integration for ${config.ideLabel}...\n`);

    const mcpServerPath = getMcpServerAbsolutePath();
    if (!mcpServerPath) {
      console.error('Could not find MCP server script');
      console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
      return 1;
    }

    const configPath = config.configPath;

    const skipWarpConfigWrite = config.ideId === 'warp' && !existsSync(path.dirname(configPath));

    const contextPath = config.contextPath;

    try {
      writeMcpConfigAndContext(config, configPath, mcpServerPath, skipWarpConfigWrite, contextPath);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nInstallation failed: ${message}`);
      return 1;
    }
  };
}

function writeMcpConfigAndContext(
  config: McpInstallerConfig,
  configPath: string,
  mcpServerPath: string,
  skipWarpConfigWrite: boolean,
  contextPath: string | undefined,
): void {
  const items: LibraryItem[] = [];
  if (!skipWarpConfigWrite) items.push(mcpServerItem({ ...config, configPath }, mcpServerPath));
  // #2787: astral (surrogate-pair) code points are stripped so a context truncation can't split one.
  if (contextPath) items.push(contextBlockItem(contextPath, toBmpSafe(PLACEHOLDER_CONTEXT), 'after-trimmed-text'));
  const agentId = config.libraryAgentId ?? config.ideId;
  applyLibraryForInstaller({
    agentId,
    items: withoutInstructionsWhenWireInjects(agentId, items),
    // A host with no context file owns only its MCP entry: an install that
    // shares another host's record (Copilot in VS Code) must not take that
    // host's context block away.
    ownedGroups: contextPath ? [LIBRARY_GROUPS.mcp, LIBRARY_GROUPS.instructions] : [LIBRARY_GROUPS.mcp],
  });

  if (skipWarpConfigWrite) {
    console.log(`  Note: ~/.warp/ not found. MCP may need to be configured via Warp Drive UI.`);
  } else {
    console.log(`  MCP config written to: ${configPath}`);
  }
  if (contextPath) {
    console.log(`  Context placeholder written to: ${contextPath}`);
  }

  const summaryLines = [`\nInstallation complete!\n`];
  summaryLines.push(`MCP config:  ${configPath}`);
  if (contextPath) {
    summaryLines.push(`Context:     ${contextPath}`);
  }
  summaryLines.push('');
  summaryLines.push(`Note: This is an MCP-only integration providing search tools and context.`);
  summaryLines.push(`Transcript capture is not available for ${config.ideLabel}.`);
  if (config.ideId === 'warp') {
    summaryLines.push('If MCP config via file is not supported, configure MCP through Warp Drive UI.');
  }
  summaryLines.push('');
  summaryLines.push('Next steps:');
  summaryLines.push('  1. Start claude-mem worker: npx claude-mem start');
  summaryLines.push(`  2. Restart ${config.ideLabel} to pick up the MCP server`);
  summaryLines.push('');
  console.log(summaryLines.join('\n'));
}

const COPILOT_CLI_CONFIG: McpInstallerConfig = {
  ideId: 'copilot-cli',
  ideLabel: 'Copilot CLI',
  // Copilot CLI loads user-level MCP servers from mcp-config.json in its config
  // directory: ~/.copilot, or the directory COPILOT_HOME names.
  configPath: path.join(process.env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'mcp-config.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), '.github', 'copilot-instructions.md'),
  // Copilot (CLI and VS Code) exposes only the tools an entry lists. Without
  // `tools` the server connects but the model never sees its tools.
  entryExtras: { type: 'local', tools: ['*'] },
};

/** Remove claude-mem from Copilot CLI's MCP servers so Copilot stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallCopilotCliMcpIntegration(): number {
  return uninstallMcpServerEntry(COPILOT_CLI_CONFIG, 'Copilot (CLI and VS Code)');
}

const ROO_CODE_CONFIG: McpInstallerConfig = {
  ideId: 'roo-code',
  ideLabel: 'Roo Code',
  configPath: path.join(process.cwd(), '.roo', 'mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), '.roo', 'rules', 'claude-mem-context.md'),
};

const JUNIE_CONFIG: McpInstallerConfig = {
  ideId: 'junie',
  ideLabel: 'JetBrains Junie',
  configPath: path.join(homedir(), '.junie', 'mcp', 'mcp.json'),
  configKey: 'mcpServers',
};

export function uninstallJunieMcpIntegration(): number {
  return uninstallMcpServerEntry(JUNIE_CONFIG, 'Junie');
}

const WARP_CONFIG: McpInstallerConfig = {
  ideId: 'warp',
  ideLabel: 'Warp',
  configPath: path.join(homedir(), '.warp', '.mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), 'WARP.md'),
};

/** Remove claude-mem from Warp's global MCP servers so Warp stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallWarpMcpIntegration(): number {
  return uninstallMcpServerEntry(WARP_CONFIG, 'Warp');
}

/** Goose reads config.yaml from %APPDATA%\Block\goose\config on Windows and ~/.config/goose on macOS and Linux (crates/goose/src/config/paths.rs). */
export function getGooseConfigPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
    return path.win32.join(appData, 'Block', 'goose', 'config', 'config.yaml');
  }
  return path.join(homedir(), '.config', 'goose', 'config.yaml');
}

/** claude-mem in Goose's top-level `extensions` mapping, the only place Goose starts MCP servers from (it never reads `mcpServers` in config.yaml). */
function gooseExtensionItem(mcpServerPath: string, configPath: string = getGooseConfigPath()): ConfigMemberItem {
  const entry = encodeMcpServerEntry({ transport: 'stdio', command: getNodeAbsolutePath(), args: [mcpServerPath] }, 'goose');
  return mcpMemberItem(configPath, ['extensions', 'claude-mem'], entry, LIBRARY_GROUPS.mcp, 'yaml');
}

export async function installGooseMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Goose...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getGooseConfigPath();

  try {
    mergeGooseYamlConfig(configPath, mcpServerPath);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

/** Remove claude-mem from Goose's extensions so Goose stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallGooseMcpIntegration(configPath: string = getGooseConfigPath()): number {
  if (!existsSync(configPath)) return 1;
  const result = removeLibraryForInstaller({ agentId: 'goose', items: [gooseExtensionItem(getMcpServerAbsolutePath() ?? '', configPath)] });
  if (!result.items.some((item) => item.outcome === 'removed' || item.outcome === 'restored')) return 1;
  console.log(`  Removed claude-mem from the Goose extensions of: ${configPath}`);
  return 0;
}

/** Register claude-mem in Goose's config.yaml with the Phase 7 YAML editor: every other line stays as written. */
export function mergeGooseYamlConfig(configPath: string, mcpServerPath: string): void {
  applyLibraryForInstaller({ agentId: 'goose', items: [gooseExtensionItem(mcpServerPath, configPath)], ownedGroups: [LIBRARY_GROUPS.mcp] });
  console.log(`  Registered claude-mem in the Goose extensions of: ${configPath}`);

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and context.
Transcript capture is not available for Goose.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Goose to pick up the MCP server
`);
}

/**
 * Zed reads MCP servers from the `context_servers` key of settings.json —
 * `~/.config/zed/settings.json` on Linux and macOS, `%APPDATA%\Zed\settings.json`
 * on Windows (zed.dev/docs/ai/mcp). The `mcpServers` key is silently ignored
 * by Zed, so a Zed entry must never be written under that name. A project-level
 * `.zed/settings.json` exists too, but it is typically committed to git, so
 * the installer only ever writes the user-level file: an absolute local MCP
 * path must not leak into a shared repo.
 */
export function getZedSettingsPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
    return path.win32.join(appData, 'Zed', 'settings.json');
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(configHome, 'zed', 'settings.json');
}

/**
 * Owner-only dated backup of an existing settings file, taken before any
 * write. One backup per day, never overwritten, mode 0o600 because
 * settings.json can hold provider keys. settings.json is the user's whole
 * editor config, not a claude-mem-owned file, so install must never be the
 * first thing to touch it without a copy (the Library keeps its own backup
 * as well; this one sits next to the file where the user looks for it).
 */
function backupSettingsOnce(configPath: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const backupPath = `${configPath}.bak-${stamp}`;
  if (existsSync(configPath) && !existsSync(backupPath)) {
    writeFileSync(backupPath, readFileSync(configPath, 'utf-8'), { mode: 0o600 });
  }
}

function corruptSettingsError(configPath: string, cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new Error(`Corrupt JSON file, refusing to overwrite: ${configPath}: ${detail}`);
}

function parseSettings(configPath: string, raw: string): Record<string, unknown> | null {
  try {
    return parseJsonWithBom<Record<string, unknown>>(raw);
  } catch (strictError) {
    try {
      return parseJsonc<Record<string, unknown>>(raw);
    } catch {
      throw corruptSettingsError(configPath, strictError);
    }
  }
}

/**
 * Check a host's whole settings file before the Library edits it: strict JSON
 * or JSONC (comments, trailing commas) is fine, and the Library edits a JSONC
 * file in place so its comments survive. A file that parses as neither, or
 * whose servers key holds something other than an object, is refused with
 * the same messages the pre-Library installer gave, and never written.
 */
function checkSettingsBeforeEdit(configPath: string, serversKey: string, label: string): void {
  if (!existsSync(configPath)) return;
  const config = parseSettings(configPath, readFileSync(configPath, 'utf-8'));
  const servers = config?.[serversKey];
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) {
    throw new Error(`${label} ${serversKey} must be an object, refusing to overwrite: ${configPath}`);
  }
}

/** An entry this installer wrote: its args end with mcp-server.cjs. */
function isClaudeMemMcpServerEntry(value: unknown): boolean {
  const args = (value as { args?: unknown } | null)?.args;
  return Array.isArray(args) && args.some((arg) => typeof arg === 'string' && arg.endsWith('mcp-server.cjs'));
}

/**
 * claude-mem in a host's whole settings file. `claude-mem` is generic enough
 * that a user could have their own server by that name: an unrecorded entry
 * that is not claude-mem's (args not ending with mcp-server.cjs) is stashed
 * and put back by a remove, never deleted; one an earlier install wrote is
 * claude-mem's and a remove takes it out.
 */
function settingsServerItem(configPath: string, serversKey: string, mcpServerPath: string): ConfigMemberItem {
  const environment = { ...currentLibraryInstallEnvironment(), mcpServerPath };
  return {
    ...mcpMemberItem(configPath, [serversKey, 'claude-mem'], nodeMcpServerEntry(environment)),
    whenUnrecorded: 'replace-and-stash',
    isPreLibraryValue: isClaudeMemMcpServerEntry,
  };
}

function writeClaudeMemSettingsConfig(agentId: string, configPath: string, serversKey: string, mcpServerPath: string, label: string): void {
  checkSettingsBeforeEdit(configPath, serversKey, label);
  backupSettingsOnce(configPath);
  applyLibraryForInstaller({ agentId, items: [settingsServerItem(configPath, serversKey, mcpServerPath)], ownedGroups: [LIBRARY_GROUPS.mcp] });
}

function uninstallClaudeMemSettingsConfig(agentId: string, configPath: string, serversKey: string, label: string): number {
  if (!existsSync(configPath)) return 1;
  // A settings file that does not parse is left alone: this throws instead.
  checkSettingsBeforeEdit(configPath, serversKey, label);
  const result = removeLibraryForInstaller({ agentId, items: [settingsServerItem(configPath, serversKey, getMcpServerAbsolutePath() ?? '')] });
  return result.items.some((item) => item.outcome === 'removed' || item.outcome === 'restored') ? 0 : 1;
}

export async function installZedMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Zed...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getZedSettingsPath();

  try {
    writeClaudeMemSettingsConfig('zed', configPath, 'context_servers', mcpServerPath, 'Zed settings');
    console.log(`  MCP config written to: ${configPath}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and context.
Transcript capture is not available for Zed: Zed exposes no agent hooks or
transcript access, so native Zed Agent sessions are not recorded. Use the
MCP tools to search memory and save explicit notes.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Zed to pick up the MCP server, then check Settings -> AI -> MCP Servers
     for a green "Server is active" dot next to claude-mem
`);
  return 0;
}

/**
 * Remove claude-mem from Zed's context_servers, but only the entry claude-mem
 * wrote (see settingsServerItem): a user's own `claude-mem` server is never
 * removed. Returns 0 when an entry was removed. A settings file that does not
 * parse is left alone, and a JSONC file keeps its comments.
 */
export function uninstallZedMcpIntegration(configPath: string = getZedSettingsPath()): number {
  const status = uninstallClaudeMemSettingsConfig('zed', configPath, 'context_servers', 'Zed settings');
  if (status === 0) console.log(`  Removed claude-mem from the Zed context servers in: ${configPath}`);
  return status;
}

/**
 * Amp reads user settings from `~/.config/amp/settings.json` or
 * `~/.config/amp/settings.jsonc` on macOS and Linux, and
 * `%USERPROFILE%\.config\amp\settings.json` (or `.jsonc`) on Windows
 * (ampcode.com/docs/cli/settings). Its local MCP servers live under the
 * dotted top-level key `amp.mcpServers`, not `mcpServers`. A workspace
 * `.amp/settings.json` exists too, but it is typically committed to git, so
 * the installer only writes the user-level file: an absolute local MCP path
 * must not leak into a shared repo.
 */
export const AMP_MCP_SERVERS_KEY = 'amp.mcpServers';

export function getAmpSettingsPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  // On macOS and Linux, homedir() already returns $HOME; calling it (as
  // getZedSettingsPath does) keeps a scoped homedir() in tests authoritative.
  const home = platform === 'win32'
    ? (env.USERPROFILE || homedir())
    : homedir();
  const joinPath = platform === 'win32' ? path.win32.join : path.join;
  // Amp resolves settings under XDG_CONFIG_HOME when it is set, else
  // ~/.config; on Windows the documented default is %USERPROFILE%\.config.
  const configHome = env.XDG_CONFIG_HOME || joinPath(home, '.config');
  const configDirectory = joinPath(configHome, 'amp');
  const jsonPath = joinPath(configDirectory, 'settings.json');
  const jsoncPath = joinPath(configDirectory, 'settings.jsonc');
  // Amp accepts either file; edit the one the user already has. When both
  // exist, settings.json wins, the order Amp's own documentation lists them.
  if (existsSync(jsonPath)) return jsonPath;
  if (existsSync(jsoncPath)) return jsoncPath;
  return jsonPath;
}


export async function installAmpMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Amp...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getAmpSettingsPath();

  try {
    writeClaudeMemSettingsConfig('amp', configPath, AMP_MCP_SERVERS_KEY, mcpServerPath, 'Amp settings');
    console.log(`  MCP config written to: ${configPath}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and explicit save.
Amp sessions are not captured automatically: this integration adds no hook or
transcript adapter. Use the MCP tools to search memory and save notes on purpose.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Amp, then run: amp mcp doctor
     and amp tools show to confirm the claude-mem tools are available
`);
  return 0;
}

/**
 * Remove claude-mem from Amp's amp.mcpServers, but only the entry claude-mem
 * wrote (see settingsServerItem): a user's own `claude-mem` server is never
 * removed. Returns 0 when an entry was removed. A settings file that does not
 * parse is left alone, and a JSONC file keeps its comments.
 */
export function uninstallAmpMcpIntegration(configPath: string = getAmpSettingsPath()): number {
  const status = uninstallClaudeMemSettingsConfig('amp', configPath, AMP_MCP_SERVERS_KEY, 'Amp settings');
  if (status === 0) console.log(`  Removed claude-mem from the Amp MCP servers in: ${configPath}`);
  return status;
}

// NOTE: 'antigravity' is intentionally absent here. It graduated from an
// MCP-only integration to a full hooks+MCP installer — see
// AntigravityCliHooksInstaller.ts, which owns Antigravity's install/uninstall
// end-to-end. Leaving an entry here too would create two competing install
// paths for the same IDE.
export const MCP_IDE_INSTALLERS: Record<string, () => Promise<number>> = {
  'amp': installAmpMcpIntegration,
  'copilot-cli': installMcpIntegration(COPILOT_CLI_CONFIG),
  // VS Code's Copilot reads the same file; a separate id keeps the setup name and messages accurate.
  'copilot-vscode': installMcpIntegration({ ...COPILOT_CLI_CONFIG, ideId: 'copilot-vscode', ideLabel: 'Copilot in VS Code', contextPath: undefined, libraryAgentId: COPILOT_CLI_CONFIG.ideId }),
  'goose': installGooseMcpIntegration,
  'junie': installMcpIntegration(JUNIE_CONFIG),
  'roo-code': installMcpIntegration(ROO_CODE_CONFIG),
  'warp': installMcpIntegration(WARP_CONFIG),
  'zed': installZedMcpIntegration,
};
