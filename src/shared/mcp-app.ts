/**
 * Which connected app an MCP server or tool belongs to. The same service can be
 * connected several ways (a claude.ai connector, a Codex connector, a server in
 * a config file), so an app is keyed by its name, not by how it was registered.
 */
import { isClaudeMemServer } from './memory-retrieval-tools.js';

export interface McpApp {
  /** Same key for the same service, whichever tool connected it. */
  key: string;
  /** The name to show, as the person registered it. */
  label: string;
}

const CONNECTOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Codex reaches its connectors through one server: mcp__codex_apps__<app>__<tool>. */
const CODEX_CONNECTOR_GATEWAY = 'codex_apps';
/** Tools the coding app ships itself (browser, terminal, session control). Nobody connected these as an app. */
const HOST_SERVERS = new Set([
  'ide', 'terminal', 'visualize', 'mcp-registry', 'scheduled-tasks', 'claude-artifacts', 'claude-browser', 'claude-in-chrome',
  'claude-code-ios-simulator', 'claude-code-remote', 'computer-use', 'codex-app', 'cua-repl', 'node-repl',
]);

function appKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}

/** The app a server name stands for, or null for the host's own servers and claude-mem. */
export function mcpAppFromServer(server: string, connectorNames?: ReadonlyMap<string, string>): McpApp | null {
  let name = server.trim();
  if (CONNECTOR_ID.test(name)) {
    const id = name.toLowerCase();
    const known = connectorNames?.get(id);
    if (!known) return { key: `connector-${id.slice(0, 8)}`, label: `Unnamed connector (${id.slice(0, 8)})` };
    name = known;
  }
  name = name.replace(/^claude[._]ai[ _]/i, '').replace(/^plugin[_:]/i, '').replace(/_/g, ' ').trim();
  const key = appKey(name);
  if (!key || HOST_SERVERS.has(key) || key.startsWith('ccd-') || isClaudeMemServer(server) || isClaudeMemServer(key)) return null;
  return { key, label: name };
}

/** What this computer knows about app names, to read a tool's name with. */
export interface McpNames {
  /** Desktop connector ids to names. */
  connectors: ReadonlyMap<string, string>;
  /** Every registered server name. */
  servers: readonly string[];
}

/** OpenCode's own tools and claude-mem's records that have an underscore, which otherwise marks `<server>_<tool>` there. */
const OPENCODE_OWN_TOOLS = new Set(['apply_patch', 'assistant_message', 'plan_enter', 'plan_exit']);

/** `<server>_<tool>`, from a coding tool that does not mark where the server's name ends. */
function unmarkedMcpName(toolName: string, platform?: string): string | null {
  if (toolName.startsWith('mcp_') && !toolName.startsWith('mcp__')) return toolName.slice('mcp_'.length);
  return platform === 'opencode' && toolName.includes('_') && !OPENCODE_OWN_TOOLS.has(toolName) ? toolName : null;
}

/**
 * The app behind a tool call, or null when no connected app is involved. Most
 * coding tools name it `mcp__<server>__<tool>`. For the others the registered
 * names say where the server ends; with no match the whole name is the app, so
 * it is never taken for another one the person included.
 */
export function mcpAppFromTool(toolName: string, names?: McpNames, platform?: string): McpApp | null {
  const [prefix, server, ...tool] = toolName.split('__');
  if (prefix === 'mcp' && server && tool.length > 0) {
    return mcpAppFromServer(server === CODEX_CONNECTOR_GATEWAY && tool.length > 1 ? tool[0] : server, names?.connectors);
  }
  // `<server>__<tool>`, without the prefix.
  if (prefix && prefix !== 'mcp' && server) return mcpAppFromServer(prefix, names?.connectors);
  const unmarked = unmarkedMcpName(toolName, platform);
  if (!unmarked) return null;
  const spelled = `${appKey(unmarked)}-`;
  const registered = (names?.servers ?? [])
    .filter(name => appKey(name) && spelled.startsWith(`${appKey(name)}-`))
    .sort((a, b) => b.length - a.length)[0];
  return mcpAppFromServer(registered ?? unmarked, names?.connectors);
}
