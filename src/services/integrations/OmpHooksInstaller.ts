import path from 'path';
import { homedir } from 'os';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { getMcpServerAbsolutePath } from './install-paths.js';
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
export function ompAgentDir(): string {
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

export function ompMcpConfigPath(): string {
  return path.join(ompAgentDir(), OMP_MCP_FILENAME);
}

/** Trusted locations for the shipped hook. The marketplace root is the
 *  canonical, claude-mem-installed source. A repo/checkout source is honored
 *  only behind an explicit dev opt-in — never by default: process.cwd() could
 *  be an untrusted repository whose omp/hooks/ would then be installed as a
 *  persistent user-global OMP hook (~/.omp/agent/hooks/pre/). (Greptile P1.) */
export function findOmpHookSourcePath(): string | null {
  const roots = process.env.CLAUDE_MEM_DEV_HOOK_SOURCE === '1'
    ? [process.cwd(), MARKETPLACE_ROOT]
    : [MARKETPLACE_ROOT];
  for (const root of roots) {
    const candidate = path.join(root, 'omp', 'hooks', OMP_HOOK_FILENAME);
    if (existsSync(candidate)) return candidate;
  }
  return null;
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
    const agentDir = ompAgentDir();
    const hooksPreDir = path.join(agentDir, 'hooks', 'pre');
    const destination = path.join(hooksPreDir, OMP_HOOK_FILENAME);
    const mcpPath = path.join(agentDir, OMP_MCP_FILENAME);
    const mcpServerPath = getMcpServerAbsolutePath();
    // Validate existing mcp.json before writing the hook so a malformed config
    // fails cleanly without leaving a partial installation.
    const existingMcp = mcpServerPath ? readOmpMcpConfig(mcpPath) : null;

    mkdirSync(hooksPreDir, { recursive: true });
    writeTextFileAtomic(destination, readFileSync(source, 'utf-8'));
    console.log(`  OMP hook installed to: ${destination}`);
    logger.info('OMP', 'Hook installed', { destination });

    if (mcpServerPath && existingMcp) {
      backupOnce(mcpPath);
      const nextMcp: OmpMcpConfig = {
        ...existingMcp,
        mcpServers: {
          ...existingMcp.mcpServers,
          [OMP_MCP_SERVER_NAME]: {
            type: 'stdio',
            ...buildMcpServerEntry(mcpServerPath),
          },
        },
      };
      writeJsonFileAtomic(mcpPath, nextMcp);
      console.log(`  OMP MCP server installed into: ${mcpPath}`);
      logger.info('OMP', 'MCP server installed', { mcpPath, mcpServerPath });
    } else {
      console.warn('  Could not find mcp-server.cjs; skipped OMP MCP registration.');
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OMP hooks + MCP: ${message}`);
    return 1;
  }
}

export function uninstallOmpHooks(): number {
  try {
    const agentDir = ompAgentDir();
    const destination = path.join(agentDir, 'hooks', 'pre', OMP_HOOK_FILENAME);
    const mcpPath = path.join(agentDir, OMP_MCP_FILENAME);
    const hasHook = existsSync(destination);
    const mcpConfig = existsSync(mcpPath) ? readOmpMcpConfig(mcpPath) : null;
    const servers = mcpConfig?.mcpServers;
    const hasMcp = Boolean(servers && Object.hasOwn(servers, OMP_MCP_SERVER_NAME));

    if (!hasHook && !hasMcp) {
      console.log('  OMP hooks and MCP server not installed; nothing to remove.');
      return 0;
    }

    if (hasHook) {
      rmSync(destination, { force: true });
      console.log(`  Removed OMP hook: ${destination}`);
    }

    if (hasMcp && mcpConfig && servers) {
      backupOnce(mcpPath);
      const nextServers = { ...servers };
      delete nextServers[OMP_MCP_SERVER_NAME];
      const nextConfig: OmpMcpConfig = { ...mcpConfig };
      if (Object.keys(nextServers).length > 0) nextConfig.mcpServers = nextServers;
      else delete nextConfig.mcpServers;
      writeJsonFileAtomic(mcpPath, nextConfig);
      console.log(`  Removed OMP MCP server from: ${mcpPath}`);
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to remove OMP hooks + MCP: ${message}`);
    return 1;
  }
}
