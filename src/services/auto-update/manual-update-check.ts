import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getPackageRoot, paths } from '../../shared/paths.js';
import { compareVersionsDescending } from '../../shared/worker-utils.js';
import {
  CLAUDE_MEM_UPDATE_COMMAND,
  claudeMemReleaseUrl,
  type UpdateCheckResult,
} from '../../ui/update-check-contract.js';
import {
  fetchJsonWithTimeout,
  readAutoUpdateSettings,
  readPromotedReleaseFromUrl,
  type FetchJsonResult,
} from './auto-update-check.js';

export type ManualUpdateCheckOutcome =
  | { ok: true; result: UpdateCheckResult }
  | { ok: false; currentVersion: string; error: string };

export interface ManualUpdateCheckOptions {
  currentVersion?: string;
  settingsPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<FetchJsonResult>;
}

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_FORCE_COOLDOWN_MS = 10_000;

let cachedPackageVersion: string | undefined;

export function readInstalledPackageVersion(resolvePackageRoot: () => string = getPackageRoot): string {
  if (resolvePackageRoot === getPackageRoot && cachedPackageVersion) {
    return cachedPackageVersion;
  }
  try {
    const pkgPath = path.join(resolvePackageRoot(), 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      const version = pkg.version.trim();
      if (resolvePackageRoot === getPackageRoot) cachedPackageVersion = version;
      return version;
    }
  } catch {
    // Fallback below if package.json is unavailable.
  }
  return '0.0.0';
}

/**
 * Read-only manual update check against the same promoted-release switch that
 * the background auto-updater uses (`releases/promoted-release.json`, or the
 * `CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL` setting in `settings.json`).
 * Never mutates auto-update state or spawns an installer process.
 */
export async function checkForPromotedUpdate(
  options: ManualUpdateCheckOptions = {},
): Promise<ManualUpdateCheckOutcome> {
  const currentVersion = options.currentVersion ?? readInstalledPackageVersion();
  const now = options.now ?? (() => Date.now());
  const fetchJson = options.fetchJson ?? fetchJsonWithTimeout;

  let configuredUrl: unknown = '';
  try {
    const settings = readAutoUpdateSettings(options.settingsPath ?? paths.settings(), options.env ?? process.env);
    configuredUrl = settings.CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL;
  } catch (error: unknown) {
    return {
      ok: false,
      currentVersion,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const promoted = await readPromotedReleaseFromUrl(configuredUrl, fetchJson);
  if (promoted.kind !== 'promoted') {
    return {
      ok: false,
      currentVersion,
      error: promoted.message,
    };
  }

  const latestVersion = promoted.promotedVersion;
  // compareVersionsDescending(a, b) < 0 means a is newer than b.
  const updateAvailable = compareVersionsDescending(latestVersion, currentVersion) < 0;

  return {
    ok: true,
    result: {
      status: updateAvailable ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion,
      updateAvailable,
      checkedAt: new Date(now()).toISOString(),
      releaseUrl: claudeMemReleaseUrl(latestVersion),
      updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
    },
  };
}

export type CachedUpdateChecker = (force?: boolean) => Promise<ManualUpdateCheckOutcome>;

/**
 * Coalesces concurrent update checks and caches successful answers briefly so
 * repeated clicks in the UI do not hammer the release endpoint. Failed answers
 * are never cached so the user can retry immediately.
 */
export function createCachedUpdateChecker(
  check: () => Promise<ManualUpdateCheckOutcome> = () => checkForPromotedUpdate(),
  options: {
    cacheTtlMs?: number;
    forceCooldownMs?: number;
    now?: () => number;
  } = {},
): CachedUpdateChecker {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const forceCooldownMs = options.forceCooldownMs ?? DEFAULT_FORCE_COOLDOWN_MS;
  const now = options.now ?? (() => Date.now());

  let cached: { outcome: { ok: true; result: UpdateCheckResult }; at: number } | null = null;
  let inFlight: Promise<ManualUpdateCheckOutcome> | null = null;

  return async (force = false): Promise<ManualUpdateCheckOutcome> => {
    const timestamp = now();
    if (cached) {
      const age = timestamp - cached.at;
      const ttl = force ? forceCooldownMs : cacheTtlMs;
      if (age >= 0 && age < ttl) {
        return cached.outcome;
      }
    }
    if (inFlight) {
      return inFlight;
    }
    inFlight = check()
      .then((outcome) => {
        if (outcome.ok) {
          cached = { outcome, at: now() };
        }
        return outcome;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}
