/**
 * SessionStart self-heal for every host, not only Claude Code.
 *
 * Claude Code already runs plugin/scripts/ensure-launcher.cjs. Codex, T3 Code,
 * and other hosts call `claude-mem hook <agent> context` and never refresh a
 * stale on-PATH launcher. This runs that same self-heal from the shared
 * context hook, fail-open, and never blocks the session.
 */
import { spawn, spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, join } from 'path';
import { resolvePluginRoot } from '../shared/worker-utils.js';
import { readLauncherMode } from '../shared/hooks-launcher-selection.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { logger } from '../utils/logger.js';

export const HOOK_LAUNCHER_HEAL_SKIP_ENV = 'CLAUDE_MEM_HOOK_LAUNCHER_HEAL';
const LAUNCHER_PROBE_TIMEOUT_MS = 3_000;

export function sessionLauncherHealSkipped(
  environment: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
  homeDirectory: string | undefined = environment.HOME || environment.USERPROFILE,
): boolean {
  if (environment[HOOK_LAUNCHER_HEAL_SKIP_ENV] === '0') return true;
  if (environment.NODE_ENV === 'test') return true;
  if (argv.some(argument => argument === 'test' || /\.test\.[cm]?[jt]sx?$/.test(argument))) return true;
  if (homeDirectory && homeDirectory.startsWith(tmpdir())) return true;
  return false;
}

function nodeExecutable(environment: NodeJS.ProcessEnv = process.env): string {
  const execName = basename(process.execPath).toLowerCase();
  if (execName === 'node' || execName === 'node.exe') return process.execPath;
  return environment.npm_node_execpath || 'node';
}

function placedLauncherPath(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'claude-mem', 'bin', 'claude-mem.exe');
  }
  return join(homedir(), '.local', 'bin', 'claude-mem');
}

function expectedProtocol(pluginRoot: string): number | null {
  const protocolPath = join(pluginRoot, 'scripts', 'launcher-protocol');
  if (existsSync(protocolPath)) {
    const printed = readFileSync(protocolPath, 'utf-8').trim();
    if (/^\d+$/.test(printed)) return Number(printed);
  }
  const ensureLauncherPath = join(pluginRoot, 'scripts', 'ensure-launcher.cjs');
  if (!existsSync(ensureLauncherPath)) return null;
  const source = readFileSync(ensureLauncherPath, 'utf-8');
  const match = source.match(/protocol!==(\d+)/) ?? source.match(/expected \$\{(\d+)\}/);
  return match ? Number(match[1]) : null;
}

function printedProtocol(launcherPath: string): number | null {
  const probe = spawnSync(launcherPath, ['--version'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: LAUNCHER_PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  const printed = (probe.stdout ?? '').trim();
  return /^\d+$/.test(printed) ? Number(printed) : null;
}

function launcherIsCurrent(expected: number): boolean {
  const launcherPath = placedLauncherPath();
  if (!existsSync(launcherPath)) return false;
  return printedProtocol(launcherPath) === expected;
}

/**
 * Refresh a stale launcher before SessionStart context. Fail-open: any error
 * is logged and the hook continues. Tests skip this so they cannot recompile
 * the machine launcher. Compile work is left running in the background
 * because Codex SessionStart is capped at 20 seconds.
 */
export function healSessionLauncher(event: string): void {
  if (event !== 'context') return;
  if (sessionLauncherHealSkipped()) return;
  try {
    if (readLauncherMode() === 'node') return;
  } catch {
    // An unreadable launcher setting does not stop the heal; the compiled
    // launcher is the default.
  }
  try {
    const plugin = resolvePluginRoot();
    if (!plugin) return;
    const script = join(plugin.root, 'scripts', 'ensure-launcher.cjs');
    if (!existsSync(script)) return;
    const expected = expectedProtocol(plugin.root);
    if (expected !== null && launcherIsCurrent(expected)) return;

    const child = spawn(nodeExecutable(), [script], {
      env: sanitizeEnv({
        ...process.env,
        CLAUDE_PLUGIN_ROOT: plugin.root,
        [HOOK_LAUNCHER_HEAL_SKIP_ENV]: '0',
      }),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch (error: unknown) {
    logger.warn('HOOK', `Could not refresh the hook launcher: ${error instanceof Error ? error.message : String(error)}`);
  }
}
