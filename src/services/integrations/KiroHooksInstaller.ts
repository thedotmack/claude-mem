/**
 * KiroHooksInstaller.ts — Kiro IDE integration (hooks + MCP).
 *
 * Kiro loads every `~/.kiro/hooks/*.json` file for each trusted workspace, in
 * the shape `{ "version": "v1", "hooks": [{ name, description, trigger,
 * matcher?, action: { type: "command", command }, timeout? }] }`. claude-mem
 * owns one whole file there, so install writes it, uninstall deletes it, and a
 * file of that name that claude-mem did not write is never touched.
 * The MCP server goes into `~/.kiro/settings/mcp.json`, shared with the user's
 * other servers: strict parse, one backup per day, atomic write.
 *
 * Stop supplies only a session id. Its Library handler verifies the IDE’s own
 * session log. SessionEnd did not fire in a live probe,
 * and PreToolUse output can deny or rewrite tool calls (#5085). No `start`
 * hook: Kiro would add its JSON status line to the model context, and the
 * context handler starts the worker itself.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { parseJsonWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { backupOnce } from './config-backup.js';
import { getBunAbsolutePath, getMcpServerAbsolutePath, getWorkerServiceAbsolutePath } from './install-paths.js';
import { buildMcpServerEntry } from './McpIntegrations.js';

export interface KiroHook {
  name: string;
  description?: string;
  trigger: string;
  action: { type: string; command?: string };
  timeout?: number;
  [key: string]: unknown;
}

export interface KiroHooksFile {
  version: string;
  hooks: KiroHook[];
}

interface KiroMcpConfig {
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

const MCP_SERVER_NAME = 'claude-mem';

export function kiroHooksPath(home: string = homedir()): string {
  return path.join(home, '.kiro', 'hooks', 'claude-mem.json');
}

export function kiroMcpConfigPath(home: string = homedir()): string {
  return path.join(home, '.kiro', 'settings', 'mcp.json');
}

/** Timeouts are seconds (Kiro's unit), the same values as the Devin hooks. */
export function buildKiroHooksFile(bunPath: string, workerPath: string): KiroHooksFile {
  const hook = (trigger: string, event: string, timeout: number): KiroHook => ({
    name: `claude-mem ${event}`,
    description: 'Managed by claude-mem',
    trigger,
    action: { type: 'command', command: `"${bunPath}" "${workerPath}" hook kiro ${event}` },
    timeout,
  });
  return {
    version: 'v1',
    hooks: [
      hook('SessionStart', 'context', 60),
      hook('UserPromptSubmit', 'session-init', 15),
      hook('PostToolUse', 'observation', 120),
      hook('Stop', 'library-output', 15),
    ],
  };
}

// Ours only in the exact shape buildKiroHooksFile writes: a quoted Bun runtime,
// the quoted plugin worker, then one of our subcommands.
const OWN_COMMAND = /^"(?:[^"]*[\\/])?bun(?:\.exe)?" "[^"]*[\\/]scripts[\\/]worker-service\.cjs" hook kiro (?:context|session-init|observation|library-output)$/;

export function isClaudeMemKiroHooksFile(json: unknown): boolean {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
  const file = json as Partial<KiroHooksFile>;
  return file.version === 'v1'
    && Array.isArray(file.hooks)
    && file.hooks.length > 0
    && file.hooks.every((hook) => typeof hook?.action?.command === 'string' && OWN_COMMAND.test(hook.action.command));
}

/** True when the file exists and claude-mem wrote it; a corrupt file is not ours. */
function readOwnership(hooksPath: string): 'missing' | 'ours' | 'foreign' {
  if (!existsSync(hooksPath)) return 'missing';
  try {
    return isClaudeMemKiroHooksFile(parseJsonWithBom(readFileSync(hooksPath, 'utf-8'))) ? 'ours' : 'foreign';
  } catch {
    return 'foreign';
  }
}

function readKiroMcpConfig(mcpPath: string): KiroMcpConfig {
  if (!existsSync(mcpPath)) return {};
  const parsed: unknown = parseJsonWithBom(readFileSync(mcpPath, 'utf-8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${mcpPath} is not a JSON object; refusing to overwrite it`);
  }
  const config = parsed as KiroMcpConfig;
  if (config.mcpServers !== undefined && (config.mcpServers === null || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers))) {
    throw new Error(`"mcpServers" in ${mcpPath} is not an object; refusing to overwrite it`);
  }
  return config;
}

function configureKiroMcp(mcpPath: string): number {
  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find mcp-server.cjs (expected under the installed plugin scripts/ directory)');
    return 1;
  }
  try {
    const config = readKiroMcpConfig(mcpPath);
    mkdirSync(path.dirname(mcpPath), { recursive: true });
    backupOnce(mcpPath);
    config.mcpServers = { ...config.mcpServers, [MCP_SERVER_NAME]: buildMcpServerEntry(mcpServerPath) };
    writeJsonFileAtomic(mcpPath, config);
    console.log(`  Configured MCP server in ${mcpPath}`);
    return 0;
  } catch (error) {
    console.error(`Failed to configure Kiro MCP in ${mcpPath}: ${(error as Error).message}`);
    return 1;
  }
}

/** Remove only the `claude-mem` server entry; returns true when one was removed. */
function removeKiroMcpServer(mcpPath: string): boolean {
  if (!existsSync(mcpPath)) return false;
  const config = readKiroMcpConfig(mcpPath);
  if (!config.mcpServers || !Object.hasOwn(config.mcpServers, MCP_SERVER_NAME)) return false;
  delete config.mcpServers[MCP_SERVER_NAME];
  writeJsonFileAtomic(mcpPath, config);
  console.log(`  Removed claude-mem entry from ${mcpPath}`);
  return true;
}

export function installKiroHooks(hooksPath: string = kiroHooksPath(), mcpPath: string = kiroMcpConfigPath()): number {
  const workerPath = getWorkerServiceAbsolutePath();
  if (!workerPath) {
    console.error('Could not find worker-service.cjs (expected under the installed plugin scripts/ directory)');
    return 1;
  }
  if (readOwnership(hooksPath) === 'foreign') {
    console.error(`${hooksPath} was not written by claude-mem; refusing to overwrite it`);
    return 1;
  }
  const bunPath = getBunAbsolutePath();
  try {
    mkdirSync(path.dirname(hooksPath), { recursive: true });
    writeJsonFileAtomic(hooksPath, buildKiroHooksFile(bunPath, workerPath));
  } catch (error) {
    console.error(`Failed to install Kiro hooks: ${(error as Error).message}`);
    return 1;
  }
  console.log(`  Installed Kiro hooks into ${hooksPath}`);
  console.log(`    Bun runtime: ${bunPath}`);
  console.log(`    Worker: ${workerPath}`);
  console.log('  Kiro runs hooks only in trusted workspaces (Workspaces: Manage Workspace Trust).');
  if (configureKiroMcp(mcpPath) !== 0) {
    console.error('  Kiro hooks are installed, but the MCP server is not. Fix the problem above and run: npx claude-mem kiro install');
    return 1;
  }
  return 0;
}

export function uninstallKiroHooks(hooksPath: string = kiroHooksPath(), mcpPath: string = kiroMcpConfigPath()): number {
  // A broken mcp.json must not leave the hooks capturing after the user asked
  // to remove them, so carry on and report the failure in the exit code.
  let exitCode = 0;
  let removedMcp = false;
  try {
    removedMcp = removeKiroMcpServer(mcpPath);
  } catch (error) {
    console.error(`Failed to remove the Kiro MCP server: ${(error as Error).message}`);
    exitCode = 1;
  }
  const ownership = readOwnership(hooksPath);
  if (ownership === 'foreign') {
    console.error(`${hooksPath} was not written by claude-mem; leaving it in place`);
    return 1;
  }
  if (ownership === 'missing') {
    if (!removedMcp && exitCode === 0) console.log('  Kiro hooks: not installed');
    return exitCode;
  }
  try {
    unlinkSync(hooksPath);
    console.log(`  Removed ${hooksPath}`);
  } catch (error) {
    console.error(`Failed to remove Kiro hooks: ${(error as Error).message}`);
    return 1;
  }
  return exitCode;
}

/** What `claude-mem kiro status` reports; readKiroStatus is its one writer. */
export type KiroStatus = 'installed' | 'incomplete' | 'not-installed' | 'foreign';

export const KIRO_STATUS_LABELS: Record<KiroStatus, string> = {
  installed: 'installed',
  incomplete: 'incomplete, run npx claude-mem kiro install',
  'not-installed': 'not installed',
  foreign: 'not installed, claude-mem.json was not written by claude-mem',
};

export function readKiroStatus(
  hooksPath: string = kiroHooksPath(),
  mcpPath: string = kiroMcpConfigPath(),
): { status: KiroStatus; detail?: string } {
  const ownership = readOwnership(hooksPath);
  if (ownership === 'missing') return { status: 'not-installed' };
  if (ownership === 'foreign') return { status: 'foreign', detail: hooksPath };
  try {
    const servers = readKiroMcpConfig(mcpPath).mcpServers;
    if (servers && Object.hasOwn(servers, MCP_SERVER_NAME)) return { status: 'installed', detail: hooksPath };
  } catch {
    // An unreadable mcp.json is the same as a missing server entry.
  }
  return { status: 'incomplete', detail: `no ${MCP_SERVER_NAME} MCP server in ${mcpPath}` };
}

export function checkKiroStatus(hooksPath: string = kiroHooksPath(), mcpPath: string = kiroMcpConfigPath()): number {
  const { status, detail } = readKiroStatus(hooksPath, mcpPath);
  console.log(`  Kiro hooks: ${KIRO_STATUS_LABELS[status]}${detail ? ` (${detail})` : ''}`);
  return status === 'installed' ? 0 : 1;
}

export async function handleKiroCommand(subcommand: string | undefined, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install':
      return installKiroHooks();
    case 'uninstall':
      return uninstallKiroHooks();
    case 'status':
      return checkKiroStatus();
    default:
      console.log('Usage: claude-mem kiro <install|uninstall|status>');
      return subcommand === undefined || subcommand === 'help' ? 0 : 1;
  }
}
