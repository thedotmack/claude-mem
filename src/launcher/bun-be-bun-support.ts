/**
 * `BUN_BE_BUN=1` turns a `bun build --compile` binary into the bun CLI only
 * from Bun 1.2.16 on. An older embedded runtime ignores it and runs the
 * embedded entrypoint again, so a launcher that re-execs itself with it
 * starts itself forever (#4933). Shared by the launcher (which may only take
 * that fallback on a new enough runtime) and the installer (which refuses to
 * compile the launcher with an older Bun).
 */
export const MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN = '1.2.16';

function parseMajorMinorPatch(version: string): [number, number, number] | null {
  const versionMatch = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!versionMatch) return null;
  return [Number(versionMatch[1]), Number(versionMatch[2]), Number(versionMatch[3])];
}

/** False for an unparseable version, so no caller ever guesses that Bun is new enough. */
function bunVersionIsAtLeast(bunVersion: string | undefined, minimum: string): boolean {
  const parsedVersion = parseMajorMinorPatch(bunVersion ?? '');
  const minimumVersion = parseMajorMinorPatch(minimum)!;
  if (!parsedVersion) return false;
  for (let index = 0; index < 3; index++) {
    if (parsedVersion[index] !== minimumVersion[index]) return parsedVersion[index] > minimumVersion[index];
  }
  return true;
}

/** False for an unparseable version: the self-exec fallback must never be guessed at. */
export function bunVersionHonoursBunBeBun(bunVersion: string | undefined): boolean {
  return bunVersionIsAtLeast(bunVersion, MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN);
}

/**
 * macOS 27 SIGKILLs a launcher whose code signature it rejects. Bun below
 * 1.4.1 produces a binary that signature check rejects, so rebuilding the same
 * way is killed again and the session keeps paying for a failed compile
 * (#5247, suggestion 2). The installer names `bun upgrade` instead of another
 * reinstall, which cannot help.
 */
export const MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN = '1.4.1';

/** False for an unparseable version: never guess that a rebuild would be accepted. */
export function bunVersionHonoursMacosSignatureFix(bunVersion: string | undefined): boolean {
  return bunVersionIsAtLeast(bunVersion, MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN);
}

/**
 * On Windows, a worker on Bun 1.3.x grows its private memory with uptime
 * (#7121): Bun 1.3.12 and older grow while idle, and Bun 1.3.14 keeps the
 * native memory of every stopped worker thread and grows under heavy request
 * traffic. 1.4.5 is the oldest version measured not to grow; versions between
 * it and 1.3.14 were not measured. Doctor names `bun upgrade` for older ones.
 */
export const MINIMUM_BUN_VERSION_FOR_STEADY_WORKER_MEMORY_ON_WINDOWS = '1.4.5';

/** False for an unparseable version: never claim memory stays steady on a guess. */
export function bunVersionKeepsWorkerMemorySteadyOnWindows(bunVersion: string | undefined): boolean {
  return bunVersionIsAtLeast(bunVersion, MINIMUM_BUN_VERSION_FOR_STEADY_WORKER_MEMORY_ON_WINDOWS);
}

/**
 * The search runtime ships a `bun.lock` with `lockfileVersion` 2, which Bun
 * reads from 1.4.0 on. Bun 1.3.14 and older answer `--frozen-lockfile` with
 * "Unknown lockfile version" and exit 1, so search by meaning never starts
 * (#7342). The worker names the upgrade instead of running that install.
 */
export const MINIMUM_BUN_VERSION_FOR_SEARCH_RUNTIME_LOCKFILE = '1.4.0';

/** False for an unparseable version: never start an install its Bun may not be able to read. */
export function bunVersionReadsSearchRuntimeLockfile(bunVersion: string | undefined): boolean {
  return bunVersionIsAtLeast(bunVersion, MINIMUM_BUN_VERSION_FOR_SEARCH_RUNTIME_LOCKFILE);
}
