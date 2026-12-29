import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix } from 'node:path';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';

/** Default setting value; resolved through PATH and common install locations. */
export const AGY_DEFAULT_COMMAND = 'agy';

const AVAILABILITY_CACHE_TTL_MS = 60_000;

interface AvailabilityCacheEntry {
  commandKey: string;
  available: boolean;
  resolvedPath: string | null;
  checkedAtMs: number;
}

let availabilityCache: AvailabilityCacheEntry | null = null;

/** True for a regular file this process can execute on POSIX. */
export function isExecutablePosixFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Common POSIX install locations for the Antigravity CLI when the worker starts
 * under a minimal service PATH (macOS launchd, systemd user services).
 */
export function agyPosixFallbackPaths(home: string = homedir()): string[] {
  return [
    posix.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
    '/home/linuxbrew/.linuxbrew/bin/agy',
  ];
}

export interface ResolveAgyOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  isExecutable?: (candidate: string) => boolean;
  findWindowsCommand?: (command: string) => string | null;
}

/**
 * Resolve the configured `agy` command to an absolute executable path when
 * discoverable without spawning the CLI itself.
 */
export function resolveAgyExecutable(agyPath: string, options: ResolveAgyOptions = {}): string {
  const trimmed = agyPath.trim() || AGY_DEFAULT_COMMAND;
  const platform = options.platform ?? process.platform;
  if (trimmed !== AGY_DEFAULT_COMMAND) return trimmed;
  if (platform === 'win32') {
    const findWindows = options.findWindowsCommand ?? lookupWindowsCommand;
    return findWindows(AGY_DEFAULT_COMMAND) ?? 'agy.cmd';
  }
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const isExecutable = options.isExecutable ?? isExecutablePosixFile;
  for (const entry of (env.PATH ?? '').split(':')) {
    if (!entry || !entry.startsWith('/')) continue;
    const candidate = posix.join(entry, AGY_DEFAULT_COMMAND);
    if (isExecutable(candidate)) return candidate;
  }
  for (const candidate of agyPosixFallbackPaths(home)) {
    if (isExecutable(candidate)) return candidate;
  }
  return trimmed;
}

export function buildAgyLaunch(
  resolvedCommand: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  const invocation = buildSpawnSyncInvocation(resolvedCommand, [...args], { encoding: 'utf-8' }, platform);
  return {
    command: invocation.command,
    args: invocation.args,
    windowsVerbatimArguments: invocation.options.windowsVerbatimArguments,
  };
}

/**
 * Cached availability check for status and fallback routing. Caches both
 * positive and negative lookups for a short TTL so repeated polls do not
 * repeatedly scan PATH or invoke `where.exe`.
 */
export function isAgyCliExecutableAvailable(
  agyPath: string = AGY_DEFAULT_COMMAND,
  options: ResolveAgyOptions & { nowMs?: number } = {},
): boolean {
  const trimmed = agyPath.trim() || AGY_DEFAULT_COMMAND;
  const platform = options.platform ?? process.platform;
  const nowMs = options.nowMs ?? Date.now();
  const customProbes = Boolean(options.isExecutable || options.findWindowsCommand || options.env || options.home);
  const cacheKey = `${platform}:${trimmed}`;
  if (
    !customProbes
    && availabilityCache
    && availabilityCache.commandKey === cacheKey
    && nowMs - availabilityCache.checkedAtMs < AVAILABILITY_CACHE_TTL_MS
  ) {
    return availabilityCache.available;
  }

  const resolved = resolveAgyExecutable(trimmed, options);
  let available = false;
  if (platform === 'win32') {
    if (trimmed !== AGY_DEFAULT_COMMAND) {
      try {
        available = statSync(resolved).isFile();
      } catch {
        available = false;
      }
    } else {
      const findWindows = options.findWindowsCommand ?? lookupWindowsCommand;
      available = findWindows(AGY_DEFAULT_COMMAND) !== null;
    }
  } else {
    const isExecutable = options.isExecutable ?? isExecutablePosixFile;
    if (resolved !== AGY_DEFAULT_COMMAND) {
      available = isExecutable(resolved);
    } else {
      available = false;
    }
  }

  if (!customProbes) {
    availabilityCache = {
      commandKey: cacheKey,
      available,
      resolvedPath: available ? resolved : null,
      checkedAtMs: nowMs,
    };
  }
  return available;
}

/** Test seam: clear cached executable availability lookup. */
export function resetAgyExecutableCacheForTesting(): void {
  availabilityCache = null;
}
