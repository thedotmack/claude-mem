/**
 * SessionStart self-heal for the hosts that have none of their own.
 *
 * Claude Code already runs plugin/scripts/ensure-launcher.cjs. Codex, T3 Code,
 * and other hosts call `claude-mem hook <agent> context` and never refresh a
 * stale on-PATH launcher. This runs that same self-heal from the shared
 * context hook, fail-open, and never blocks the session.
 */
import { spawn, spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { resolvePluginRoot } from '../shared/worker-utils.js';
import { readLauncherMode } from '../shared/hooks-launcher-selection.js';
import { parseLauncherProtocol, placedLauncherPath, readInstalledLauncherProtocol } from '../shared/installed-launcher.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { logger } from '../utils/logger.js';

export const HOOK_LAUNCHER_HEAL_SKIP_ENV = 'CLAUDE_MEM_HOOK_LAUNCHER_HEAL';
// `--version` answers in milliseconds. A launcher that hangs may cost Codex's
// 20-second SessionStart no more than this.
const LAUNCHER_PROBE_TIMEOUT_MS = 3_000;

export function sessionLauncherHealSkipped(
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory: string | undefined = environment.HOME || environment.USERPROFILE,
): boolean {
  if (environment[HOOK_LAUNCHER_HEAL_SKIP_ENV] === '0') return true;
  if (environment.NODE_ENV === 'test') return true;
  if (homeDirectory && homeDirectory.startsWith(tmpdir())) return true;
  return false;
}

function nodeExecutable(environment: NodeJS.ProcessEnv = process.env): string {
  const execName = basename(process.execPath).toLowerCase();
  if (execName === 'node' || execName === 'node.exe') return process.execPath;
  return environment.npm_node_execpath || 'node';
}

function printedProtocol(launcherPath: string): number | null {
  const probe = spawnSync(launcherPath, ['--version'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: LAUNCHER_PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  return parseLauncherProtocol(probe.stdout ?? '');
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
export function healSessionLauncher(platform: string, event: string): void {
  if (event !== 'context') return;
  // Its own SessionStart hook already ran this; a second one would compile twice.
  if (platform === 'claude-code') return;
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
    const expected = readInstalledLauncherProtocol(plugin.root);
    if (expected !== null && launcherIsCurrent(expected)) return;

    startLauncherHeal(nodeExecutable(), script, plugin.root);
  } catch (error: unknown) {
    logger.warn('HOOK', `Could not refresh the hook launcher: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A missing `node` arrives as an 'error' event, not a throw; unhandled, it would end the hook. */
export function startLauncherHeal(executable: string, script: string, pluginRoot: string): void {
  const child = spawn(executable, [script], {
    env: sanitizeEnv({
      ...process.env,
      CLAUDE_PLUGIN_ROOT: pluginRoot,
      [HOOK_LAUNCHER_HEAL_SKIP_ENV]: '0',
    }),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', error => logger.warn('HOOK', `Could not start the hook launcher refresh: ${error.message}`));
  child.unref();
}
