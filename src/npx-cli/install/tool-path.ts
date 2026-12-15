/**
 * Bun / tool discovery shared by the npx installer (setup-runtime.ts) and the
 * plugin's SessionStart self-heal (plugin/scripts/ensure-launcher.cjs). Kept
 * free of heavy imports (no settings, no worker helpers, no bun:sqlite) so it
 * bundles into a script that runs under plain `node`.
 */
import { accessSync, constants, statSync } from 'fs';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'child_process';
import { delimiter, join } from 'path';
import { homedir } from 'os';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';

const IS_WINDOWS = process.platform === 'win32';
// Measured warm `--version` latency on macOS (2026-11-09): node 141 ms, bun
// 221 ms, uv 260 ms, codex 344 ms, npm 624 ms. 5 s leaves room for a cold
// start behind antivirus scanning on Windows while still freeing an installer
// or SessionStart self-heal that a stuck shim would otherwise block forever.
const VERSION_PROBE_TIMEOUT_MS = 5_000;

/**
 * Absolute paths bun's installer can write to, recomputed per call so an
 * installer that set `$BUN_INSTALL` earlier in this process is still found.
 * Honours `$BUN_INSTALL`, both `homedir()` and `%USERPROFILE%` (which differ on
 * redirected Windows profiles), `%LOCALAPPDATA%\bun`, and the platform defaults.
 * The previous `homedir()`-only list missed env-directed installs and aborted
 * with "executable not found" even when the binary was present.
 */
export function bunCommonPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const binName = IS_WINDOWS ? 'bun.exe' : 'bun';
  const homeRoots = [homedir(), env.USERPROFILE].filter((v): v is string => Boolean(v));
  const localAppData = IS_WINDOWS && env.LOCALAPPDATA
    ? [join(env.LOCALAPPDATA, 'bun', binName), join(env.LOCALAPPDATA, 'bun', 'bin', binName)]
    : [];
  const systemPaths = IS_WINDOWS
    ? []
    : ['/usr/local/bin/bun', '/opt/homebrew/bin/bun', '/home/linuxbrew/.linuxbrew/bin/bun', '/usr/bin/bun', '/snap/bin/bun'];
  const candidates = [
    ...(env.BUN_INSTALL ? [join(env.BUN_INSTALL, 'bin', binName)] : []),
    ...homeRoots.map(root => join(root, '.bun', 'bin', binName)),
    ...localAppData,
    ...systemPaths,
  ];
  return [...new Set(candidates)];
}

export function spawnVersionProbe(command: string, args: string[]) {
  const options: SpawnSyncOptionsWithStringEncoding = {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: VERSION_PROBE_TIMEOUT_MS,
    // spawnSync keeps waiting if a stuck shim ignores the default SIGTERM.
    killSignal: 'SIGKILL',
  };
  const invocation = buildSpawnSyncInvocation(command, args, options);
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  // Callers read a null status as "not installed" (which can trigger a bun
  // reinstall), so say out loud that the probe was cut off rather than absent.
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    console.warn(`claude-mem: ${command} ${args.join(' ')} did not answer within ${VERSION_PROBE_TIMEOUT_MS / 1000}s; treating it as unavailable`);
  }
  return result;
}

export function getToolPath(command: string, commonPaths: string[]): string | null {
  const pathCommand = IS_WINDOWS ? lookupWindowsCommand(command) : command;
  try {
    if (pathCommand) {
      const result = spawnVersionProbe(pathCommand, ['--version']);
      if (result.status === 0) return pathCommand;
    }
  } catch {
    // Not in PATH
  }

  return commonPaths.find(isExecutableFile) || null;
}

/** PATH first (proven by `bun --version`), then the installer's well-known locations. */
export function findBunExecutablePath(): string | null {
  return getToolPath('bun', bunCommonPaths());
}

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!IS_WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Returns true when the Codex CLI is directly runnable from PATH. */
export function isCodexOnPath(): boolean {
  const pathCommand = IS_WINDOWS ? lookupWindowsCommand('codex') : 'codex';
  try {
    if (pathCommand) {
      const result = spawnVersionProbe(pathCommand, ['--version']);
      if (result.status === 0) return true;
    }
  } catch {
    // Not in PATH
  }
  return false;
}

/** Common locations for the Codex CLI executable across macOS and Windows. */
export function codexCommonPaths(): string[] {
  if (IS_WINDOWS) {
    return [];
  }
  return [
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    '/usr/local/bin/codex',
    '/opt/homebrew/bin/codex',
    join(homedir(), '.local', 'bin', 'codex'),
  ];
}

/**
 * Stat-only lookup over well-known install locations — the `commonPaths`
 * fallback of `getToolPath` without the `--version` spawn that proves PATH.
 * This scan never consults PATH: a hit here is an absolute path that would
 * shadow whatever PATH resolves. Callers spawning a bare command name must
 * check PATH first (see `findExecutableOnPath`) and only fall back to this
 * scan when PATH has no executable, mirroring `getToolPath`'s ordering.
 */
export function findExecutableInCommonPaths(commonPaths: readonly string[]): string | null {
  return commonPaths.find(path => isExecutableFile(path)) || null;
}

/**
 * Stat-only scan of `$PATH` in declaration order, POSIX only (Windows bare
 * names resolve through `lookupWindowsCommand` instead). Returns the bare
 * command name itself when some PATH directory holds an executable file of
 * that name — callers keep spawning the bare name so exec resolves that same
 * PATH entry — and null when PATH has none, so the caller can fall back to
 * well-known install locations. Nothing is executed (no `--version` probe).
 */
export function findExecutableOnPath(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (IS_WINDOWS) return null;
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const found = dirs.some(dir => isExecutableFile(join(dir, command)));
  return found ? command : null;
}

/**
 * The explicit configured path when it is set, otherwise PATH (proven by
 * `codex --version`), then well-known install locations. A configured path is
 * judged the way CodexProvider will spawn it: `~` is not expanded there, so a
 * `~` path is never reported as available, and a file must be executable.
 */
export function findCodexExecutablePath(configuredPath?: string): string | null {
  const explicit = (configuredPath?.trim() || process.env.CLAUDE_MEM_CODEX_PATH?.trim());
  if (explicit && explicit !== 'codex') {
    if (explicit.startsWith('~')) return null;
    const resolved = IS_WINDOWS ? (lookupWindowsCommand(explicit) ?? explicit) : explicit;
    if (isExecutableFile(resolved)) return resolved;
    try {
      const result = spawnVersionProbe(resolved, ['--version']);
      if (result.status === 0) return resolved;
    } catch {
      // Configured path failed
    }
    return null;
  }
  return getToolPath('codex', codexCommonPaths());
}
