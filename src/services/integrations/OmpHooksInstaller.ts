import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { buildMcpServerEntry } from './install-paths.js';
import { LIBRARY_GROUPS, mcpMemberItem } from '../wire-gateway/library/agent-library-targets.js';
import { applyLibraryForInstaller, removeLibraryForInstaller } from '../wire-gateway/library/library-runtime.js';
import { SCRIPT_PATH_NOT_FOUND_FOR_REMOVAL } from '../wire-gateway/library/types.js';
import type { ConfigMemberItem, LibraryApplyResult, OwnedFileItem } from '../wire-gateway/library/types.js';

/**
 * OMP (Oh My Pi) hooks + MCP installer.
 *
 * OMP auto-discovers hook modules at `<cwd>/.omp/hooks/pre/*.ts` and
 * `<agentDir>/hooks/pre/*.ts` (default `~/.omp/agent` via getAgentDir(); see
 * oh-my-pi builtin.ts loadHooks / getConfigDirs), and user MCP servers from
 * `<agentDir>/mcp.json` under `mcpServers`.
 *
 * Hooks are plain TypeScript modules loaded in-process by OMP's Bun runtime —
 * no build step, no manifest, no shell-command wrapper. This installer copies
 * the shipped hook bundle to `<agentDir>/hooks/pre/claude-mem.ts` and
 * registers the `claude-mem` stdio MCP server in `<agentDir>/mcp.json`, both
 * through the Library (which records them and keeps the backups). Uninstall
 * removes both without touching other MCP servers; `hooks/pre` is OMP's own
 * folder and stays.
 */

const LIBRARY_AGENT_ID = 'omp';
const OMP_HOOK_FILENAME = 'claude-mem.ts';
const OMP_MCP_FILENAME = 'mcp.json';
const OMP_MCP_SERVER_NAME = 'claude-mem';

interface OmpMcpConfig {
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Strict check of the user's mcp.json before any write. The Library reads
 *  JSONC, but OMP reads plain JSON, so a file it cannot parse is refused here. */
function readOmpMcpConfig(mcpPath: string): OmpMcpConfig {
  if (!existsSync(mcpPath)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(mcpPath, 'utf-8'));
  } catch (error) {
    throw new Error(`Could not parse ${mcpPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`The root in ${mcpPath} must be a JSON object; refusing to overwrite`);
  }
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    throw new Error(`"mcpServers" in ${mcpPath} must be a JSON object; refusing to overwrite`);
  }
  return parsed as OmpMcpConfig;
}

function ompProfile(value: string | undefined): string | undefined {
  const profile = value?.trim();
  if (!profile || profile === 'default') return undefined;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) || profile.endsWith('.') ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i.test(profile)) {
    throw new Error(`Invalid OMP profile: ${value}`);
  }
  return profile;
}

/** Match OMP's getAgentDir() selection (oh-my-pi v18.18.8, utils/src/dirs.ts).
 * Named profiles own their agent directory even with an explicit agent override.
 * XDG moves OMP data, not its hook/config directory. Resolve per invocation. */
function ompAgentDir(): string {
  const configRoot = path.join(homedir(), process.env.PI_CONFIG_DIR || '.omp');
  const profile = ompProfile(process.env.OMP_PROFILE ?? process.env.PI_PROFILE);
  if (profile) {
    return path.join(configRoot, 'profiles', profile, 'agent');
  }
  let override = process.env.PI_CODING_AGENT_DIR;
  // OMP propagates a profile-derived agent path to child processes. When
  // OMP_PROFILE explicitly resets the legacy PI_PROFILE to default, that
  // inherited path is not a custom default-profile override.
  let legacyProfile: string | undefined;
  try { legacyProfile = ompProfile(process.env.PI_PROFILE); } catch { /* inactive legacy value */ }
  if (legacyProfile && override === path.join(configRoot, 'profiles', legacyProfile, 'agent')) {
    override = undefined;
  }
  return override ? path.resolve(override) : path.join(configRoot, 'agent');
}

/**
 * The Library groups for one OMP agent directory. Removal takes every recorded
 * item in its groups, so each agent directory (a named profile, or a custom
 * agent dir) gets groups of its own; uninstalling one never touches another.
 * The default directory keeps the plain groups an earlier install recorded.
 */
function ompLibraryGroups(): { hooks: string; mcp: string } {
  const agentDir = ompAgentDir();
  const defaultDir = path.join(homedir(), '.omp', 'agent');
  if (agentDir === defaultDir) return { hooks: LIBRARY_GROUPS.hooks, mcp: LIBRARY_GROUPS.mcp };
  return { hooks: `${LIBRARY_GROUPS.hooks}@${agentDir}`, mcp: `${LIBRARY_GROUPS.mcp}@${agentDir}` };
}

function ompHookDestination(): string {
  return path.join(ompAgentDir(), 'hooks', 'pre', OMP_HOOK_FILENAME);
}

function ompMcpConfigPath(): string {
  return path.join(ompAgentDir(), OMP_MCP_FILENAME);
}

/** Find a shipped file in a trusted location. The marketplace root is the
 *  installer-managed copy; the current working directory is honored only with
 *  the explicit CLAUDE_MEM_DEV_HOOK_SOURCE=1 dev opt-in, because cwd can be an
 *  untrusted repository whose files would then be installed as a persistent
 *  user-global OMP hook or MCP server command. (Greptile P1.) */
function findTrustedFile(...segments: string[]): string | null {
  const roots = process.env.CLAUDE_MEM_DEV_HOOK_SOURCE === '1'
    ? [process.cwd(), MARKETPLACE_ROOT]
    : [MARKETPLACE_ROOT];
  for (const root of roots) {
    const candidate = path.join(root, ...segments);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function findOmpHookSourcePath(): string | null {
  return findTrustedFile('omp', 'hooks', OMP_HOOK_FILENAME);
}

// Not getMcpServerAbsolutePath(): that one also falls back to cwd without the opt-in.
function findOmpMcpServerPath(): string | null {
  return findTrustedFile('plugin', 'scripts', 'mcp-server.cjs');
}

function ompHookItem(contents: Uint8Array): OwnedFileItem {
  return { kind: 'hook', id: 'hook:claude-mem.ts', group: ompLibraryGroups().hooks, place: 'file', path: ompHookDestination(), contents };
}

/** `mcpServers.claude-mem` in `<agentDir>/mcp.json`. An install from before the
 *  Library wrote the same key, so an unrecorded entry is adopted; removing it
 *  drops an emptied `mcpServers`, as that install's uninstall did. */
function ompMcpItem(mcpServerPath: string): ConfigMemberItem {
  return {
    ...mcpMemberItem(ompMcpConfigPath(), ['mcpServers', OMP_MCP_SERVER_NAME], { type: 'stdio', ...buildMcpServerEntry(mcpServerPath) }, ompLibraryGroups().mcp),
    dropEmptiedParentOnRemove: true,
  };
}

function removedAny(result: LibraryApplyResult): boolean {
  return result.items.some((item) => item.outcome === 'removed' || item.outcome === 'restored');
}

export async function installOmpHooks(): Promise<number> {
  const source = findOmpHookSourcePath();
  if (!source) {
    console.error('Could not find the OMP hook bundle shipped with claude-mem.');
    console.error('  Expected at: <marketplace>/omp/hooks/claude-mem.ts');
    console.error('  Re-run `npx claude-mem install` to populate the marketplace,');
    console.error('  or set CLAUDE_MEM_DEV_HOOK_SOURCE=1 to resolve from the cwd (dev only).');
    return 1;
  }

  try {
    const destination = ompHookDestination();
    const mcpPath = ompMcpConfigPath();
    const mcpServerPath = findOmpMcpServerPath();
    // Validate existing mcp.json before any write so a malformed config
    // fails cleanly without leaving a partial installation.
    readOmpMcpConfig(mcpPath);

    // No owned groups: each OMP profile is its own agent directory, and an
    // install into one must not take claude-mem out of another.
    applyLibraryForInstaller({
      agentId: LIBRARY_AGENT_ID,
      items: [ompHookItem(readFileSync(source)), ...(mcpServerPath ? [ompMcpItem(mcpServerPath)] : [])],
      ownedGroups: [],
    });
    console.log(`  OMP hook installed to: ${destination}`);
    logger.info('OMP', 'Hook installed', { destination });

    if (!mcpServerPath) {
      console.error('The OMP hook is installed, but the recall tools are not: could not find mcp-server.cjs.');
      console.error(`   Expected at: ${path.join(MARKETPLACE_ROOT, 'plugin', 'scripts', 'mcp-server.cjs')}`);
      console.error('   Run `npx claude-mem install --ide omp` again to restore it.');
      return 1;
    }

    console.log(`  OMP MCP server installed into: ${mcpPath}`);
    logger.info('OMP', 'MCP server installed', { mcpPath, mcpServerPath });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OMP hooks + MCP: ${message}`);
    return 1;
  }
}

/**
 * Groups an uninstall removes from, limited to the selected dir's files by
 * path. Includes the plain group, where installs from before per-dir groups
 * recorded every profile, so those installs still come out.
 */
function ompRemovalGroups(kind: 'hooks' | 'mcp'): string[] {
  const own = ompLibraryGroups()[kind];
  const plain = LIBRARY_GROUPS[kind];
  return own === plain ? [plain] : [own, plain];
}

export function uninstallOmpHooks(): number {
  try {
    const destination = ompHookDestination();
    const mcpPath = ompMcpConfigPath();

    // The hook goes first, so an mcp.json we cannot read never leaves capture installed.
    const hadHook = removedAny(removeLibraryForInstaller({
      agentId: LIBRARY_AGENT_ID,
      items: [ompHookItem(new Uint8Array(0))],
      groups: ompRemovalGroups('hooks'),
      paths: [destination],
    }));
    if (hadHook) console.log(`  Removed OMP hook: ${destination}`);

    readOmpMcpConfig(mcpPath);
    const hadMcp = removedAny(removeLibraryForInstaller({
      agentId: LIBRARY_AGENT_ID,
      items: [ompMcpItem(findOmpMcpServerPath() ?? SCRIPT_PATH_NOT_FOUND_FOR_REMOVAL)],
      groups: ompRemovalGroups('mcp'),
      paths: [mcpPath],
    }));
    if (hadMcp) console.log(`  Removed OMP MCP server from: ${mcpPath}`);
    if (!hadHook && !hadMcp) console.log('  OMP hooks and MCP server not installed; nothing to remove.');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to fully remove OMP hooks + MCP: ${message}`);
    console.error(`   If OMP's mcp.json still lists "${OMP_MCP_SERVER_NAME}" under "mcpServers", remove that entry by hand.`);
    return 1;
  }
}
