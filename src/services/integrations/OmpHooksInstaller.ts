import path from 'path';
import { homedir } from 'os';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { buildMcpServerEntry } from './McpIntegrations.js';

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
 * registers the `claude-mem` stdio MCP server in `<agentDir>/mcp.json`.
 * Uninstall removes both without touching other MCP servers.
 */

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

function backupOnce(filePath: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const backupPath = `${filePath}.bak-${stamp}`;
  if (existsSync(filePath) && !existsSync(backupPath)) {
    writeFileSync(backupPath, readFileSync(filePath, 'utf-8'), { mode: 0o600 });
  }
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
export function ompAgentDir(home = homedir()): string {
  const configRoot = path.join(home, process.env.PI_CONFIG_DIR || '.omp');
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
    // Validate existing mcp.json before writing the hook so a malformed config
    // fails cleanly without leaving a partial installation.
    const existingMcp = readOmpMcpConfig(mcpPath);

    mkdirSync(path.dirname(destination), { recursive: true });
    writeTextFileAtomic(destination, readFileSync(source, 'utf-8'));
    console.log(`  OMP hook installed to: ${destination}`);
    logger.info('OMP', 'Hook installed', { destination });

    if (!mcpServerPath) {
      console.error('The OMP hook is installed, but the recall tools are not: could not find mcp-server.cjs.');
      console.error(`   Expected at: ${path.join(MARKETPLACE_ROOT, 'plugin', 'scripts', 'mcp-server.cjs')}`);
      console.error('   Run `npx claude-mem install --ide omp` again to restore it.');
      return 1;
    }

    backupOnce(mcpPath);
    writeJsonFileAtomic(mcpPath, {
      ...existingMcp,
      mcpServers: {
        ...existingMcp.mcpServers,
        [OMP_MCP_SERVER_NAME]: { type: 'stdio', ...buildMcpServerEntry(mcpServerPath) },
      },
    });
    console.log(`  OMP MCP server installed into: ${mcpPath}`);
    logger.info('OMP', 'MCP server installed', { mcpPath, mcpServerPath });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OMP hooks + MCP: ${message}`);
    return 1;
  }
}

/** Remove only our server from mcp.json; returns whether it was there. */
function removeOmpMcpServer(mcpPath: string): boolean {
  const config = readOmpMcpConfig(mcpPath);
  if (!config.mcpServers || !Object.hasOwn(config.mcpServers, OMP_MCP_SERVER_NAME)) return false;
  backupOnce(mcpPath);
  const { [OMP_MCP_SERVER_NAME]: _removed, ...siblings } = config.mcpServers;
  const { mcpServers: _previous, ...rest } = config;
  writeJsonFileAtomic(mcpPath, Object.keys(siblings).length > 0 ? { ...rest, mcpServers: siblings } : rest);
  return true;
}

export function uninstallOmpHooks(): number {
  try {
    const destination = ompHookDestination();
    const mcpPath = ompMcpConfigPath();

    // The hook goes first, so an mcp.json we cannot read never leaves capture installed.
    const hadHook = existsSync(destination);
    if (hadHook) {
      rmSync(destination, { force: true });
      console.log(`  Removed OMP hook: ${destination}`);
    }

    const hadMcp = removeOmpMcpServer(mcpPath);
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
