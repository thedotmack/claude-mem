/**
 * Puts the `claude-mem` hook launcher on PATH (plan-17 #3605, Phase 3).
 *
 * ONE ensure flow — protocol check → compile → place → PATH setup — shared by
 * the npx installer (`install` / `update`) and the plugin's SessionStart
 * self-heal (plugin/scripts/ensure-launcher.cjs). It must bundle into a script
 * that runs under plain `node`, so it imports only node builtins,
 * src/shared/spawn.ts, the dependency-free env sanitizer and the protocol constant.
 *
 * Bin dir: POSIX `~/.local/bin`; Windows `%LOCALAPPDATA%\claude-mem\bin`,
 * appended to the USER Path inside one PowerShell process
 * (WINDOWS_USER_PATH_APPEND_SCRIPT; `setx` truncates at 1024 characters and is
 * never used). No `/opt/homebrew/bin` or
 * `/usr/local/bin` symlink (SPIKE Decision 2).
 */
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, statSync } from 'fs';
import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { homedir } from 'os';
import { posix as posixPath, win32 as windowsPath } from 'path';
import { buildSpawnSyncInvocation } from '../shared/spawn.js';
import { writeTextFileAtomic } from '../shared/atomic-json.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { LAUNCHER_PROTOCOL } from './launcher-protocol.js';
import { MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN, MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN, bunVersionHonoursBunBeBun, bunVersionHonoursMacosSignatureFix } from './bun-be-bun-support.js';

const LAUNCHER_VERSION_PROBE_TIMEOUT_MS = 10_000;
// Antivirus scans a new .exe on its first launch, which can take longer than
// the POSIX probe allows.
const WINDOWS_LAUNCHER_VERSION_PROBE_TIMEOUT_MS = 30_000;
const WINDOWS_COMPILED_PROBE_RETRY_DELAY_MS = 1_000;
const PROBE_OUTPUT_QUOTE_LIMIT = 80;
const LAUNCHER_COMPILE_TIMEOUT_MS = 120_000;
const POWERSHELL_TIMEOUT_MS = 30_000;
const LAUNCHER_CODESIGN_TIMEOUT_MS = 30_000;
const LAUNCHER_DIRECTORY_ENVIRONMENT_VARIABLE = 'CLAUDE_MEM_LAUNCHER_DIRECTORY';

export interface LauncherHostEnvironment {
  homeDirectory: string;
  platform: NodeJS.Platform;
  /** Mutated in place when PATH setup succeeds, like the original rc appender did. */
  environmentVariables: NodeJS.ProcessEnv;
}

export function currentLauncherHostEnvironment(): LauncherHostEnvironment {
  return { homeDirectory: homedir(), platform: process.platform, environmentVariables: process.env };
}

export interface LauncherInstallLogger {
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
}

function pathModuleFor(platform: NodeJS.Platform): typeof posixPath {
  return platform === 'win32' ? windowsPath : posixPath;
}

export function resolveLauncherBinDirectory(host: LauncherHostEnvironment): string {
  const platformPath = pathModuleFor(host.platform);
  if (host.platform === 'win32') {
    const localAppData = host.environmentVariables.LOCALAPPDATA
      || platformPath.join(host.homeDirectory, 'AppData', 'Local');
    return platformPath.join(localAppData, 'claude-mem', 'bin');
  }
  return platformPath.join(host.homeDirectory, '.local', 'bin');
}

export function launcherBinaryFileName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'claude-mem.exe' : 'claude-mem';
}

export function resolveLauncherBinaryPath(host: LauncherHostEnvironment): string {
  return pathModuleFor(host.platform).join(resolveLauncherBinDirectory(host), launcherBinaryFileName(host.platform));
}

/**
 * Hooks run in the user's project directory, and a compiled Bun binary
 * autoloads `.env` (SPIKE item 6) and `bunfig.toml` from the cwd by default;
 * a project bunfig `preload` would run project code inside the launcher.
 * Both autoloads are turned off.
 */
export function buildLauncherCompileArguments(launcherBundlePath: string, outfilePath: string): string[] {
  return [
    'build',
    '--compile',
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    launcherBundlePath,
    '--outfile',
    outfilePath,
  ];
}

export interface LauncherVersionProbe {
  /** The protocol the binary printed for `--version`, or null when it printed none. */
  protocol: number | null;
  /** Why no protocol came back (exit status, signal, spawn error, last stderr line); null on success. */
  failure: string | null;
  /** The process never started (spawn error). */
  failedToStart: boolean;
  /** The signal that killed the process, or null when no signal did. */
  signal: NodeJS.Signals | null;
  /** The raw exit status when the process exited non-zero, else null. Windows reports a policy-blocked image as an NTSTATUS code here. */
  exitStatus: number | null;
}

function lastNonEmptyLine(text: string | null | undefined): string {
  return (text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() ?? '';
}

/** Windows reports a blocked or crashed .exe as an NTSTATUS code, which is only recognizable in hex. */
function formatExitStatus(status: number): string {
  return status > 255 || status < 0 ? `${status} (0x${(status >>> 0).toString(16).toUpperCase()})` : String(status);
}

function interpretVersionProbe(versionProbe: SpawnSyncReturns<string>, timeoutMs: number): LauncherVersionProbe {
  const failed = (
    failure: string,
    details: { failedToStart?: boolean; signal?: NodeJS.Signals | null; exitStatus?: number | null } = {},
  ): LauncherVersionProbe => ({
    protocol: null,
    failure,
    failedToStart: details.failedToStart ?? false,
    signal: details.signal ?? null,
    exitStatus: details.exitStatus ?? null,
  });
  const stderrLine = lastNonEmptyLine(versionProbe.stderr);
  const withStderr = (failure: string) => (stderrLine ? `${failure}: ${stderrLine}` : failure);
  if (versionProbe.error) {
    if ((versionProbe.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
      return failed(withStderr(`timed out after ${timeoutMs} ms`));
    }
    return failed(`could not start: ${versionProbe.error.message}`, { failedToStart: true });
  }
  if (versionProbe.signal) return failed(withStderr(`killed by ${versionProbe.signal}`), { signal: versionProbe.signal });
  if (versionProbe.status !== 0) return failed(withStderr(`exited ${formatExitStatus(versionProbe.status ?? -1)}`), { exitStatus: versionProbe.status ?? null });
  const printedVersion = (versionProbe.stdout ?? '').trim();
  if (/^\d+$/.test(printedVersion)) return { protocol: Number(printedVersion), failure: null, failedToStart: false, signal: null, exitStatus: null };
  if (!printedVersion) return failed(withStderr('printed nothing'));
  return failed(`printed "${printedVersion.split(/\r?\n/)[0].slice(0, PROBE_OUTPUT_QUOTE_LIMIT)}" instead of a protocol number`);
}

/** Runs `<binaryPath> --version` once and says why no protocol came back, if none did. */
export function probeLauncherVersion(
  binaryPath: string,
  timeoutMs: number = LAUNCHER_VERSION_PROBE_TIMEOUT_MS,
): LauncherVersionProbe {
  if (!existsSync(binaryPath)) return { protocol: null, failure: 'file not found', failedToStart: false, signal: null, exitStatus: null };
  const versionProbe = spawnSync(binaryPath, ['--version'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    windowsHide: true,
  });
  return interpretVersionProbe(versionProbe, timeoutMs);
}

/**
 * The extra fix line for a rebuild the OS killed. macOS 27 SIGKILLs a launcher
 * whose code signature it rejects, and Bun below 1.4.1 cannot produce a binary
 * that check accepts, so rebuilding the same way is killed again while every
 * session start pays for another failed compile (#5247, suggestion 2). Naming
 * another `npx claude-mem install` would send the user in a loop.
 *
 * Exported so the wording is unit-tested on any platform.
 */
export function launcherSignatureFixHint(
  platform: NodeJS.Platform,
  probe: LauncherVersionProbe,
  bunVersion: string | null,
): string {
  if (probe.signal !== 'SIGKILL') return '';
  return bunSignatureUpgradeHint(platform, bunVersion);
}

/**
 * The `bun upgrade` line for a launcher macOS rejects, when the Bun that built
 * it is too old to produce one it accepts. Shared by the killed-probe error and
 * the signing-failure messages, which fire before any probe runs (#5247).
 */
export function bunSignatureUpgradeHint(platform: NodeJS.Platform, bunVersion: string | null): string {
  if (platform !== 'darwin') return '';
  if (bunVersion === null || bunVersionHonoursMacosSignatureFix(bunVersion)) return '';
  return `; Bun ${bunVersion} cannot produce a launcher macOS 27 accepts, so reinstalling cannot fix this: run \`bun upgrade\` (${MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN} or newer), then \`npx claude-mem install\``;
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** Runs one `--version` probe, so tests can stand in for the OS. */
export type LauncherVersionProbeRunner = (binaryPath: string, timeoutMs?: number) => LauncherVersionProbe;

/**
 * Probes a just-compiled launcher. On Windows, antivirus can hold a new .exe
 * open while it scans it, so the first launch fails to start; that case gets
 * one retry after a pause.
 */
function probeCompiledLauncher(
  binaryPath: string,
  platform: NodeJS.Platform,
  probeLauncher: LauncherVersionProbeRunner = probeLauncherVersion,
): LauncherVersionProbe {
  const timeoutMs = platform === 'win32' ? WINDOWS_LAUNCHER_VERSION_PROBE_TIMEOUT_MS : LAUNCHER_VERSION_PROBE_TIMEOUT_MS;
  const firstProbe = probeLauncher(binaryPath, timeoutMs);
  if (platform !== 'win32' || !firstProbe.failedToStart) return firstProbe;
  sleepSync(WINDOWS_COMPILED_PROBE_RETRY_DELAY_MS);
  return probeLauncher(binaryPath, timeoutMs);
}

// Windows code-integrity policies (Smart App Control, WDAC) refuse an image
// outright: the process dies with one of these NTSTATUS codes before any of
// its code runs. #5451 recorded Smart App Control blocking the unsigned
// launcher 152 times in an hour, each exit STATUS_INVALID_IMAGE_HASH with
// Microsoft-Windows-CodeIntegrity events 3033/3077. Ordinary crashes use
// other codes (0xC0000005 and friends), so the set stays image-rejection
// only; POSIX exit statuses are 0-255, so these can never false-positive
// there.
export const WINDOWS_IMAGE_POLICY_BLOCK_EXIT_CODES: ReadonlySet<number> = new Set([
  0xc0000428, // STATUS_INVALID_IMAGE_HASH
  0xc0000605, // STATUS_IMAGE_CERT_EXPIRED
  0xc0000606, // STATUS_IMAGE_CERT_REVOKED
]);

/** True when the probe died the way Windows code-integrity policy kills a blocked image. */
export function launcherProbeBlockedByImagePolicy(versionProbe: {
  exitStatus: number | null;
}): boolean {
  if (versionProbe.exitStatus === null) return false;
  return WINDOWS_IMAGE_POLICY_BLOCK_EXIT_CODES.has(versionProbe.exitStatus >>> 0);
}

/** The shared cause sentence for a policy-blocked launcher, for the installer, the self-heal and doctor. */
export function describeLauncherImagePolicyBlock(versionProbe: {
  failure?: string | null;
  exitStatus?: number | null;
}): string {
  const exitStatus = versionProbe.exitStatus ?? null;
  const exitDetail = exitStatus !== null
    ? formatExitStatus(exitStatus)
    : versionProbe.failure ?? 'the start was refused';
  return `Windows code-integrity policy (Smart App Control or similar) blocked the launcher from running (--version ${exitDetail})`;
}

/** The shared explanation of why the launcher cannot pass such a policy, for every consumer. */
export const LAUNCHER_IMAGE_POLICY_EXPLANATION =
  'Smart App Control and other Windows code-integrity policies only run executables they trust, and the hook launcher Bun compiles is unsigned, so such a policy blocks it every time and no allowlist can let it through; reinstalling cannot change this. Your memories and the local worker keep working without the launcher.';

// Written in the bin dir when Windows refused to run a launcher, so the
// session-start self-heal stops recompiling and re-probing into the same
// block every session (one blocked exec per probe, each a Windows Security
// notification, #5451/#7060). `npx claude-mem install` ignores the marker and
// always retries; a successful placement clears it; doctor reads it to
// explain a missing launcher.
const LAUNCHER_OS_BLOCKED_MARKER_FILE_NAME = 'launcher-os-blocked.json';

/**
 * How long a session-start self-heal treats a policy block as standing, so a
 * change in the policy or in the policy's cloud reputation is still picked up
 * without a probe every session in between.
 */
export const LAUNCHER_OS_BLOCKED_SELF_HEAL_SKIP_MS = 14 * 24 * 60 * 60 * 1000;

export function launcherOsBlockedMarkerPath(host: LauncherHostEnvironment): string {
  return pathModuleFor(host.platform).join(resolveLauncherBinDirectory(host), LAUNCHER_OS_BLOCKED_MARKER_FILE_NAME);
}

export interface LauncherOsBlockedMarker {
  reason: string;
  blockedAt: string;
  ageMs: number;
}

function writeLauncherOsBlockedMarker(
  host: LauncherHostEnvironment,
  versionProbe: { failure?: string | null },
): void {
  try {
    writeTextFileAtomic(launcherOsBlockedMarkerPath(host), JSON.stringify({
      reason: versionProbe.failure ?? 'the start was refused',
      blockedAt: new Date().toISOString(),
    }, null, 2));
  } catch {
    // [ANTI-PATTERN IGNORED]: an unwritable bin dir only loses the skip-fast
    // behavior; the ensure result still reports the block.
  }
}

/** Null when the marker is absent or unreadable/invalid — it is ours, so either means "no known block". */
export function readLauncherOsBlockedMarker(host: LauncherHostEnvironment): LauncherOsBlockedMarker | null {
  try {
    const marker = JSON.parse(readFileSync(launcherOsBlockedMarkerPath(host), 'utf-8')) as {
      reason?: unknown;
      blockedAt?: unknown;
    };
    if (typeof marker.reason !== 'string' || typeof marker.blockedAt !== 'string') return null;
    const blockedAtMs = Date.parse(marker.blockedAt);
    if (!Number.isFinite(blockedAtMs)) return null;
    return { reason: marker.reason, blockedAt: marker.blockedAt, ageMs: Math.max(0, Date.now() - blockedAtMs) };
  } catch {
    return null;
  }
}

function clearLauncherOsBlockedMarker(host: LauncherHostEnvironment): void {
  try {
    rmSync(launcherOsBlockedMarkerPath(host), { force: true });
  } catch {
    // A marker that survives costs one redundant doctor clause; the next
    // successful placement clears it.
  }
}

const DEFAULT_WINDOWS_PATH_EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

/** Returns the directory represented by one PATH entry. */
export function pathEntryDirectory(pathEntry: string): string {
  return pathEntry.trim().replace(/^"(.*)"$/, '$1');
}

/**
 * First `<dir>/<name>` on a PATH value, no spawn. On Windows each directory is
 * tried with every PATHEXT extension in order, the way a shell-style lookup
 * resolves a bare command, so an npm `claude-mem.cmd` shim earlier on PATH is
 * reported instead of the launcher `.exe` behind it.
 */
export function findExecutableOnPath(
  executableName: string,
  pathValue: string,
  platform: NodeJS.Platform,
  windowsPathExtensions: string = DEFAULT_WINDOWS_PATH_EXTENSIONS,
): string | null {
  const platformPath = pathModuleFor(platform);
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const candidateFileNames = platform === 'win32'
    ? windowsPathExtensions.split(';').map((extension) => extension.trim()).filter(Boolean)
      .map((extension) => `${executableName}${extension.toLowerCase()}`)
    : [executableName];
  for (const pathEntry of pathValue.split(pathDelimiter)) {
    const directory = pathEntryDirectory(pathEntry);
    if (!directory) continue;
    for (const candidateFileName of candidateFileNames) {
      const candidatePath = platformPath.join(directory, candidateFileName);
      if (existsSync(candidatePath)) return candidatePath;
    }
  }
  return null;
}

/**
 * Whether a Windows session-start self-heal whose launcher is already placed
 * still edits the user Path. While this session can resolve `claude-mem` on
 * PATH at all, there is nothing to repair — and a shadowing copy is not a
 * Path problem — so no hidden PowerShell runs (#5835). When `claude-mem` is
 * nowhere on the session's PATH, no restart of Claude Code can fix the
 * session, and the persistent user Path may be the thing that is broken: an
 * install-time write that failed, or a directory later removed from the user
 * Path, would otherwise warn on every session and never heal. That repair
 * runs here, at most once per version folder, gated by `claimSelfHealAttempt`
 * (#6499).
 */
export function windowsSelfHealEditsUserPath(options: {
  claudeMemFoundOnPath: string | null;
  claimSelfHealAttempt: () => boolean;
}): boolean {
  if (options.claudeMemFoundOnPath !== null) return false;
  return options.claimSelfHealAttempt();
}

// ---------------------------------------------------------------------------
// POSIX: shell rc appender (moved from install.ts applyClaudeCodePathSetupIfNeeded,
// generalized so it runs whenever ~/.local/bin is not on PATH).
// ---------------------------------------------------------------------------

export function detectShellConfigFile(
  homeDirectory: string,
  shellEnvironmentValue: string,
  platform: NodeJS.Platform,
): { path: string; shell: 'zsh' | 'bash' | 'fish' } {
  if (shellEnvironmentValue.includes('fish')) {
    return { path: posixPath.join(homeDirectory, '.config', 'fish', 'config.fish'), shell: 'fish' };
  }
  if (shellEnvironmentValue.includes('zsh')) {
    return { path: posixPath.join(homeDirectory, '.zshrc'), shell: 'zsh' };
  }
  if (platform === 'darwin') {
    const bashProfile = posixPath.join(homeDirectory, '.bash_profile');
    if (existsSync(bashProfile)) return { path: bashProfile, shell: 'bash' };
  }
  return { path: posixPath.join(homeDirectory, '.bashrc'), shell: 'bash' };
}

/** The PATH line the installer writes for this shell (and that uninstall names). */
function shellPathExportLine(shell: 'zsh' | 'bash' | 'fish', localBinDirectory: string): string {
  return shell === 'fish'
    ? `set -gx PATH ${localBinDirectory} $PATH`
    : 'export PATH="$HOME/.local/bin:$PATH"';
}

export function shellPathSetupMarkerComment(purposeLabel: string): string {
  return `# Added by claude-mem installer for ${purposeLabel}`;
}

export type ShellPathSetupOutcome =
  | 'already-on-path'
  | 'rc-file-already-configured'
  | 'rc-file-updated'
  | 'rc-file-update-failed'
  | 'rc-file-skipped';

/** Set to 1 or true to keep the installer from editing shell rc files. */
export const SKIP_SHELL_RC_ENV_VAR = 'CLAUDE_MEM_SKIP_SHELL_RC';

/** Whether the person asked the installer to leave shell rc files alone. */
export function isShellRcSkipRequested(environmentVariables: NodeJS.ProcessEnv): boolean {
  const value = environmentVariables[SKIP_SHELL_RC_ENV_VAR];
  return value !== undefined && ['1', 'true'].includes(value.trim().toLowerCase());
}

/**
 * Appends `export PATH="$HOME/.local/bin:$PATH"` to the user's shell rc when
 * `~/.local/bin` is not on PATH and the rc does not already mention it, then
 * prepends it to this process's PATH. Never rewrites existing rc content.
 * `CLAUDE_MEM_SKIP_SHELL_RC=1` skips the rc edit and returns 'rc-file-skipped'.
 */
export function ensureLocalBinOnShellPath(options: {
  purposeLabel: string;
  logger: LauncherInstallLogger;
  host?: LauncherHostEnvironment;
}): ShellPathSetupOutcome {
  const { purposeLabel, logger } = options;
  const host = options.host ?? currentLauncherHostEnvironment();
  const localBinDirectory = posixPath.join(host.homeDirectory, '.local', 'bin');

  const currentPath = host.environmentVariables.PATH ?? '';
  if (currentPath.split(':').some((entry) => entry.replace(/\/+$/, '') === localBinDirectory)) return 'already-on-path';

  if (isShellRcSkipRequested(host.environmentVariables)) {
    logger.info(
      `${SKIP_SHELL_RC_ENV_VAR} is set, so ${purposeLabel} left your shell rc files alone. `
      + `Keep ${localBinDirectory} on your PATH yourself.`,
    );
    return 'rc-file-skipped';
  }

  const { path: configFile, shell } = detectShellConfigFile(
    host.homeDirectory,
    host.environmentVariables.SHELL ?? '',
    host.platform,
  );
  // The spellings an rc uses for this directory: the absolute path, $HOME,
  // ${HOME} and the unquoted tilde form.
  const binPathLiterals = [localBinDirectory, '$HOME/.local/bin', '${HOME}/.local/bin', '~/.local/bin'];
  const exportLine = shellPathExportLine(shell, localBinDirectory);

  let existingContent = '';
  if (existsSync(configFile)) {
    try {
      existingContent = readFileSync(configFile, 'utf-8');
    } catch (error: unknown) {
      // [ANTI-PATTERN IGNORED]: surfaced through the caller's logger; the append below still runs.
      logger.warn(`Could not read ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    try {
      mkdirSync(posixPath.dirname(configFile), { recursive: true });
    } catch (error: unknown) {
      // [ANTI-PATTERN IGNORED]: surfaced through the caller's logger; the write below reports the real failure.
      logger.warn(`Could not create ${posixPath.dirname(configFile)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let outcome: ShellPathSetupOutcome;
  if (binPathLiterals.some((literal) => existingContent.includes(literal))) {
    logger.info(`${purposeLabel} PATH already configured in ${configFile}`);
    outcome = 'rc-file-already-configured';
  } else {
    try {
      const trailingNewline = existingContent.length === 0 || existingContent.endsWith('\n') ? '' : '\n';
      const appendedBlock = `${trailingNewline}\n${shellPathSetupMarkerComment(purposeLabel)}\n${exportLine}\n`;
      // The user's own shell rc: a crash mid-write must leave the previous
      // contents, never a truncated file, so write through the shared helper.
      writeTextFileAtomic(configFile, existingContent + appendedBlock);
      logger.success(`Added ${purposeLabel} to PATH in ${configFile}`);
      outcome = 'rc-file-updated';
    } catch (error: unknown) {
      // [ANTI-PATTERN IGNORED]: surfaced through the caller's logger together with the manual remediation command.
      logger.warn(`Could not update ${configFile}: ${error instanceof Error ? error.message : String(error)}`);
      logger.info(`Run manually: echo '${exportLine}' >> ${configFile}`);
      return 'rc-file-update-failed';
    }
  }

  host.environmentVariables.PATH = `${localBinDirectory}:${currentPath}`;
  return outcome;
}

// ---------------------------------------------------------------------------
// Windows: user Path append.
// ---------------------------------------------------------------------------

function normalizeWindowsPathEntry(pathEntry: string): string {
  return pathEntryDirectory(pathEntry).replace(/[\\/]+$/, '').toLowerCase();
}

/**
 * Pure: a PATH value with `directory` appended, unless an entry already names
 * it (case-insensitive, trailing separators and quotes ignored). Used for this
 * process's PATH; the persistent user Path is edited inside PowerShell. The
 * result always starts with the existing value, so it can never truncate.
 */
export function appendDirectoryToWindowsPathValue(
  existingPathValue: string,
  directory: string,
): { alreadyPresent: boolean; updatedPathValue: string } {
  const normalizedDirectory = normalizeWindowsPathEntry(directory);
  const alreadyPresent = existingPathValue
    .split(';')
    .some((pathEntry) => normalizeWindowsPathEntry(pathEntry) === normalizedDirectory);
  if (alreadyPresent) return { alreadyPresent: true, updatedPathValue: existingPathValue };
  if (existingPathValue.trim() === '') return { alreadyPresent: false, updatedPathValue: directory };
  const separator = existingPathValue.endsWith(';') ? '' : ';';
  return { alreadyPresent: false, updatedPathValue: `${existingPathValue}${separator}${directory}` };
}

export interface PowerShellRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Spawn failure or timeout (spawnSync's `error`), so "exit null" never hides the cause. */
  spawnErrorMessage: string | null;
}

export type PowerShellRunner = (script: string, extraEnvironment: Record<string, string>) => PowerShellRunResult;

/** Full path first: a project directory on PATH could otherwise shadow powershell.exe. */
function resolveWindowsPowerShellExecutablePath(): string {
  const systemRoot = process.env.SystemRoot;
  return systemRoot
    ? windowsPath.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
}

const runPowerShellHidden: PowerShellRunner = (script, extraEnvironment) => {
  const powerShellResult = spawnSync(
    resolveWindowsPowerShellExecutablePath(),
    // -EncodedCommand (base64 UTF-16LE) sidesteps powershell.exe's own
    // command-line quote parsing for the script's embedded quotes.
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: POWERSHELL_TIMEOUT_MS,
      windowsHide: true,
      env: { ...sanitizeEnv(process.env), ...extraEnvironment },
    },
  );
  return {
    status: powerShellResult.status,
    stdout: powerShellResult.stdout ?? '',
    stderr: powerShellResult.stderr ?? '',
    spawnErrorMessage: powerShellResult.error ? powerShellResult.error.message : null,
  };
};

// The bun path goes in by env var, never interpolated; only the ASCII 8.3 form comes out.
const WINDOWS_SHORT_PATH_SCRIPT = '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:CLAUDE_MEM_BUN_PATH).ShortPath';

function isAsciiPath(filePath: string): boolean {
  return /^[\x20-\x7e]+$/.test(filePath);
}

/**
 * The bun executable to compile with. On Windows `bun build --compile` copies
 * the running bun.exe into the output, and Bun cannot open its own executable
 * when that path has non-ASCII characters, e.g. under a Cyrillic user profile:
 * "failed to copy bun executable into temporary file: ENOENT" (#5038). The 8.3
 * short form of the same path is ASCII, so the compile runs bun through it.
 * Throws when Windows has no short name for it (8.3 names disabled).
 */
export function resolveCompileBunPath(
  bunPath: string,
  platform: NodeJS.Platform,
  runPowerShell: PowerShellRunner,
): string {
  if (platform !== 'win32' || isAsciiPath(bunPath)) return bunPath;
  const shortPathResult = runPowerShell(WINDOWS_SHORT_PATH_SCRIPT, { CLAUDE_MEM_BUN_PATH: bunPath });
  if (shortPathResult.spawnErrorMessage !== null || shortPathResult.status !== 0) {
    const lookupFailureDetail = shortPathResult.spawnErrorMessage
      ?? (shortPathResult.stderr.trim() || `exit ${shortPathResult.status}`);
    throw new Error(`Could not look up the 8.3 short path for Bun at ${bunPath} (needed because bun build --compile cannot read a non-ASCII path on Windows, #5038): ${lookupFailureDetail}`);
  }
  const shortPath = shortPathResult.stdout.trim();
  if (isAsciiPath(shortPath)) return shortPath;
  throw new Error(`Bun at ${bunPath} is on a path with non-ASCII characters, which bun build --compile cannot read on Windows, and Windows has no 8.3 short name for it; install Bun in a folder whose path is ASCII only (for example C:\\bun), then run \`npx claude-mem install\``);
}

/**
 * Read-check-append-write of the USER Path in one PowerShell process; the Path
 * value never round-trips through Node. Only the directory goes in (by env
 * var, never interpolated) and only an ASCII status word comes out.
 * - `GetValue(..., 'DoNotExpandEnvironmentNames')` (RegistryValueOptions)
 *   returns the raw value, and `SetValue(..., $kind)` writes back the original
 *   kind (REG_EXPAND_SZ), so `%USERPROFILE%`-style entries survive.
 *   `[Environment]::GetEnvironmentVariable('Path','User')` would expand them
 *   and a write-back would freeze them as REG_SZ literals.
 * - Raw registry writes do not notify Explorer; setting and clearing a dummy
 *   variable through `SetEnvironmentVariable(..., 'User')` broadcasts
 *   WM_SETTINGCHANGE so new terminals pick up the change.
 * - Guards (#5044): the script refuses to write `Path` when the launcher
 *   directory env var is missing or empty, or when the new value would be
 *   shorter than the existing one (an append can only grow the value), and it
 *   backs the old value up to `%LOCALAPPDATA%\claude-mem\user-path.bak` first
 *   — one bad run must never be able to blank the user Path. The backup is
 *   written only when the existing value is non-empty, so a run after a
 *   blanking never overwrites the last good copy; a failed backup is reported
 *   on stderr (not `Write-Error`, which `Stop` would make terminating) and the
 *   append continues.
 * - The broadcast variable is removed with `DeleteValue`, not
 *   `SetEnvironmentVariable(..., $null)`: PowerShell 5.1 passes `$null` to
 *   .NET string parameters as `""`, which leaves the value behind as an empty
 *   REG_SZ instead of deleting it.
 * - `setx` is never used: it truncates at 1024 characters.
 */
export const WINDOWS_USER_PATH_APPEND_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$environmentKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
  "$existingUserPath = [string]$environmentKey.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "$pathValueKind = if ($environmentKey.GetValueNames() -contains 'Path') { $environmentKey.GetValueKind('Path') } else { 'ExpandString' }",
  `$launcherDirectory = $env:${LAUNCHER_DIRECTORY_ENVIRONMENT_VARIABLE}`,
  "if (-not $launcherDirectory) { 'missing-launcher-directory'; exit 1 }",
  "$normalizePathEntry = { param($pathEntry) [Environment]::ExpandEnvironmentVariables($pathEntry).Trim().Trim('\"').TrimEnd('\\') }",
  "if ($existingUserPath -split ';' | Where-Object { $_ -and ((& $normalizePathEntry $_) -ieq (& $normalizePathEntry $launcherDirectory)) }) { 'present'; exit 0 }",
  "$updatedUserPath = if ($existingUserPath -eq '') { $launcherDirectory } elseif ($existingUserPath.EndsWith(';')) { $existingUserPath + $launcherDirectory } else { \"$existingUserPath;$launcherDirectory\" }",
  "if ($updatedUserPath.Length -lt $existingUserPath.Length) { 'shortened-user-path'; exit 1 }",
  "$backupFile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'claude-mem\\user-path.bak'",
  "if ($existingUserPath) {",
  "  try { New-Item -ItemType Directory -Force -Path (Split-Path -Parent $backupFile) | Out-Null; [System.IO.File]::WriteAllText($backupFile, $existingUserPath) }",
  "  catch { [Console]::Error.WriteLine(\"user-path-backup-failed: $($_.Exception.Message)\") }",
  "}",
  "$environmentKey.SetValue('Path', $updatedUserPath, $pathValueKind)",
  "[Environment]::SetEnvironmentVariable('CLAUDE_MEM_PATH_BROADCAST', '1', 'User')",
  "$environmentKey.DeleteValue('CLAUDE_MEM_PATH_BROADCAST', $false)",
  "'added'",
].join('\n');

export type WindowsPathSetupOutcome = 'already-on-user-path' | 'user-path-updated' | 'user-path-update-failed';

/**
 * Appends `directory` to the persistent USER Path when absent (one hidden
 * PowerShell spawn, WINDOWS_USER_PATH_APPEND_SCRIPT), then to this process's PATH.
 */
export function ensureDirectoryOnWindowsUserPath(options: {
  directory: string;
  logger: LauncherInstallLogger;
  host?: LauncherHostEnvironment;
  runPowerShell?: PowerShellRunner;
}): WindowsPathSetupOutcome {
  const { directory, logger } = options;
  const host = options.host ?? currentLauncherHostEnvironment();
  const runPowerShell = options.runPowerShell ?? runPowerShellHidden;

  // Already on this process's PATH (inherited from the user or machine Path):
  // nothing to edit, so no hidden PowerShell spawn, which antivirus
  // heuristics flag (#5830).
  const currentProcessPath = host.environmentVariables.PATH ?? '';
  if (appendDirectoryToWindowsPathValue(currentProcessPath, directory).alreadyPresent) return 'already-on-user-path';

  const powerShellResult = runPowerShell(WINDOWS_USER_PATH_APPEND_SCRIPT, {
    [LAUNCHER_DIRECTORY_ENVIRONMENT_VARIABLE]: directory,
  });
  const printedStatusWord = powerShellResult.stdout.trim();
  let outcome: WindowsPathSetupOutcome;
  if (powerShellResult.status === 0 && printedStatusWord === 'present') {
    outcome = 'already-on-user-path';
  } else if (powerShellResult.status === 0 && printedStatusWord === 'added') {
    logger.success(`Added ${directory} to your user Path (open a new terminal to pick it up)`);
    outcome = 'user-path-updated';
  } else {
    const failureDetail = powerShellResult.spawnErrorMessage
      ?? (powerShellResult.stderr.trim()
        || `exit ${powerShellResult.status}${printedStatusWord ? `, printed "${printedStatusWord}"` : ''}`);
    logger.warn(`Could not update the user Path: ${failureDetail}`);
    logger.info(`Add ${directory} to your user Path (Settings → System → About → Advanced system settings → Environment Variables).`);
    return 'user-path-update-failed';
  }
  host.environmentVariables.PATH = appendDirectoryToWindowsPathValue(currentProcessPath, directory).updatedPathValue;
  return outcome;
}

// ---------------------------------------------------------------------------
// The ensure flow.
// ---------------------------------------------------------------------------

export type LauncherCompileRunner = (bunPath: string, compileArguments: string[], workingDirectory: string) => {
  status: number | null;
  stderr: string;
};

const runBunCompile: LauncherCompileRunner = (bunPath, compileArguments, workingDirectory) => {
  const invocation = buildSpawnSyncInvocation(bunPath, compileArguments, {
    encoding: 'utf-8',
    // stdout is piped, never inherited: in a SessionStart hook it would be
    // injected into Claude's context.
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: LAUNCHER_COMPILE_TIMEOUT_MS,
    cwd: workingDirectory,
  });
  const compileResult = spawnSync(invocation.command, invocation.args, invocation.options);
  return {
    status: compileResult.status,
    stderr: compileResult.stderr || (compileResult.error ? compileResult.error.message : ''),
  };
};

/** `<bun> --version`, or null when it does not run (the compile then reports the failure). */
export type LauncherBunVersionReader = (bunPath: string) => string | null;

const readBunVersionFromExecutable: LauncherBunVersionReader = (bunPath) => {
  const invocation = buildSpawnSyncInvocation(bunPath, ['--version'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: LAUNCHER_COMPILE_TIMEOUT_MS,
  });
  const versionResult = spawnSync(invocation.command, invocation.args, invocation.options);
  return versionResult.status === 0 && versionResult.stdout ? String(versionResult.stdout).trim() : null;
};

export type LauncherCodesignRunner = (binaryPath: string) => {
  status: number | null;
  stderr: string;
};

/** Runs one `codesign` invocation with its stderr captured for the caller's report. */
const runCodesignCommand = (codesignArguments: readonly string[]): ReturnType<LauncherCodesignRunner> => {
  const invocation = buildSpawnSyncInvocation('codesign', codesignArguments, {
    encoding: 'utf-8',
    // stdout is piped, never inherited: in a SessionStart hook it would be
    // injected into Claude's context.
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: LAUNCHER_CODESIGN_TIMEOUT_MS,
  });
  const codesignResult = spawnSync(invocation.command, invocation.args, invocation.options);
  return {
    status: codesignResult.status,
    stderr: codesignResult.stderr || (codesignResult.error ? codesignResult.error.message : ''),
  };
};

export function verifyLauncherSignature(
  binaryPath: string,
  runCommand: (args: readonly string[]) => ReturnType<LauncherCodesignRunner> = runCodesignCommand,
): ReturnType<LauncherCodesignRunner> {
  return runCommand(['--verify', '--strict', binaryPath]);
}

/** The `codesign` argv lists that ad-hoc sign `binaryPath`, in the order they must run. */
const adhocCodesignArguments = (binaryPath: string): [clearSignature: string[], sign: string[]] => [
  ['--remove-signature', binaryPath],
  ['--force', '--sign', '-', binaryPath],
];

/**
 * Ad-hoc re-signs the freshly compiled launcher.
 *
 * Bun's `--compile` output carries an invalid code signature, and macOS 27
 * enforces signatures: the kernel SIGKILLs the binary on exec, before it can
 * print the protocol for the check that follows (#4778). Ad-hoc signing makes
 * the signature valid without any developer identity.
 *
 * The existing signature is removed first. `--force` replaces a signature
 * codesign can parse, but refuses a malformed one — Bun 1.3.12's output fails
 * with "invalid or unsupported format for signature", and the binary is then
 * left unsigned (#4947). Removing first makes the re-sign succeed on that
 * output and is harmless on a cleanly signed binary.
 *
 * Clearing is best effort: its result is ignored, so a missing signature, a
 * missing `codesign`, or any other clear failure cannot stop the signing step.
 * Bailing on a failed clear would skip signing entirely and leave the launcher
 * unexecutable on macOS 27.
 *
 * `runCommand` is a seam for tests; production passes the real `codesign`
 * spawn. The factory keeps signing and strict verification under test without
 * spawning a process, so the order cannot drift from what the installer runs.
 */
export function createAdhocCodesigner(
  runCommand: (codesignArguments: readonly string[]) => ReturnType<LauncherCodesignRunner>,
): LauncherCodesignRunner {
  return (binaryPath) => {
    const [clearSignature, sign] = adhocCodesignArguments(binaryPath);
    runCommand(clearSignature);
    const signed = runCommand(sign);
    if (signed.status !== 0) return signed;
    return verifyLauncherSignature(binaryPath, runCommand);
  };
}

const runAdhocCodesign = createAdhocCodesigner(runCodesignCommand);

/**
 * Who runs the ensure flow. The SessionStart self-heal never downgrades (an
 * installed protocol >= ours is current) and keeps session start cheap by
 * skipping the Windows registry check (a PowerShell spawn) unless nothing
 * was placed and `claude-mem` is nowhere on the session PATH — the one
 * repair a version folder then makes so a lost user Path entry heals itself
 * (#6499, windowsSelfHealEditsUserPath). The npx installer wants an exact
 * protocol match, warns on a newer one, and always re-checks the user Path.
 */
export type LauncherEnsureInvocationContext = 'npx-installer' | 'session-start-self-heal';

export type LauncherEnsureStatus =
  | 'already-current'
  | 'newer-protocol-kept'
  | 'installed'
  | 'bun-not-found'
  | 'foreign-binary-kept'
  | 'os-blocked';

export interface LauncherEnsureResult {
  status: LauncherEnsureStatus;
  binaryPath: string;
  pathSetupOutcome: ShellPathSetupOutcome | WindowsPathSetupOutcome | null;
}

type ExistingLauncherBinary =
  | { kind: 'absent' }
  | { kind: 'dangling-symlink' }
  | { kind: 'foreign'; reason: string }
  | { kind: 'launcher'; protocol: number }
  | { kind: 'killed-launcher'; signal: NodeJS.Signals }
  | { kind: 'os-blocked-launcher'; failure: string; exitStatus: number | null };

/**
 * The strings that `bun build --compile` embeds from claude-mem-launcher.ts:
 * its usage line and its fail-open exit message. They identify a launcher that
 * can no longer answer `--version` as ours, so a killed copy is rebuilt instead
 * of being mistaken for another program (#5247). Keep in sync with USAGE_TEXT
 * and exitContinuingWithoutMemory there; the tests scan the committed bundle.
 */
const LAUNCHER_BUNDLE_MARKERS = [
  'usage: claude-mem hook <platform> <event>',
  'continuing without memory',
] as const;

const LAUNCHER_BUNDLE_SCAN_CHUNK_BYTES = 64 * 1024;

/**
 * True when `filePath` embeds every launcher-bundle marker. The scan runs in
 * fixed-size chunks with one marker-length of overlap, so a compiled launcher
 * (tens of megabytes, with its bundle at the end) is never read whole. A file
 * that is unreadable, or that carries no launcher bundle, answers false.
 */
export function launcherFileEmbedsBundle(filePath: string): boolean {
  let launcherFileDescriptor: number | null = null;
  try {
    launcherFileDescriptor = openSync(filePath, 'r');
    const overlapBytes = Math.max(...LAUNCHER_BUNDLE_MARKERS.map((marker) => marker.length)) - 1;
    const scanBuffer = Buffer.allocUnsafe(LAUNCHER_BUNDLE_SCAN_CHUNK_BYTES + overlapBytes);
    const matchedMarkers = new Set<string>();
    let carriedBytes = 0;
    for (;;) {
      const bytesRead = readSync(launcherFileDescriptor, scanBuffer, carriedBytes, LAUNCHER_BUNDLE_SCAN_CHUNK_BYTES, null);
      if (bytesRead <= 0) break;
      const scannedBytes = scanBuffer.subarray(0, carriedBytes + bytesRead);
      for (const marker of LAUNCHER_BUNDLE_MARKERS) {
        if (!matchedMarkers.has(marker) && scannedBytes.includes(marker)) matchedMarkers.add(marker);
      }
      if (matchedMarkers.size === LAUNCHER_BUNDLE_MARKERS.length) return true;
      // A marker can straddle a chunk boundary: keep the tail for the next read.
      carriedBytes = Math.min(overlapBytes, scannedBytes.length);
      scannedBytes.copy(scanBuffer, 0, scannedBytes.length - carriedBytes);
    }
    return false;
  } catch {
    // [ANTI-PATTERN IGNORED]: an unreadable file cannot be shown to be the
    // launcher, so it stays someone else's and is reported as foreign below.
    return false;
  } finally {
    if (launcherFileDescriptor !== null) closeSync(launcherFileDescriptor);
  }
}

/**
 * What sits at the launcher path. A symlink, or anything whose `--version` is
 * not a bare integer, is someone else's `claude-mem` (e.g. the npm CLI) and is
 * never overwritten. A dangling symlink (an old plugin-cache link whose target
 * is gone) is dead weight and may be replaced. Two exceptions are still ours:
 * a file that embeds the launcher bundle whose probe was killed by a signal
 * (macOS 27 SIGKILLs a launcher whose code signature it rejects, #5247) is
 * rebuilt, and one whose probe died with a Windows image-rejection NTSTATUS
 * (Smart App Control blocks the unsigned launcher, #5451/#7060) is ours to
 * remove.
 */
function inspectExistingLauncherBinary(
  binaryPath: string,
  probeLauncher: LauncherVersionProbeRunner = probeLauncherVersion,
): ExistingLauncherBinary {
  const linkStats = lstatSync(binaryPath, { throwIfNoEntry: false });
  if (!linkStats) return { kind: 'absent' };
  if (linkStats.isSymbolicLink()) {
    return existsSync(binaryPath) ? { kind: 'foreign', reason: 'it is a symlink' } : { kind: 'dangling-symlink' };
  }
  const versionProbe = probeLauncher(binaryPath);
  if (versionProbe.protocol !== null) return { kind: 'launcher', protocol: versionProbe.protocol };
  if (versionProbe.signal !== null && launcherFileEmbedsBundle(binaryPath)) {
    return { kind: 'killed-launcher', signal: versionProbe.signal };
  }
  if (launcherProbeBlockedByImagePolicy(versionProbe) && launcherFileEmbedsBundle(binaryPath)) {
    return { kind: 'os-blocked-launcher', failure: versionProbe.failure ?? 'the start was refused', exitStatus: versionProbe.exitStatus };
  }
  return { kind: 'foreign', reason: `--version ${versionProbe.failure}` };
}

const TEMPORARY_OUTFILE_PATTERN = /^\.claude-mem-.*\.tmp/;
const RENAMED_ASIDE_WINDOWS_BINARY_PATTERN = /^claude-mem\.old-(\d+)\.exe$/;

/**
 * True while `processId` is running (EPERM: it exists but belongs to someone
 * else). Exported for the SessionStart self-heal (ensure-launcher.ts), whose
 * auto-update notice needs a liveness probe without process-registry.ts.
 */
export function isProcessRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Best-effort removal of leftovers from earlier placements: Windows binaries
 * renamed aside by a placement that has since exited, and temp outfiles from a
 * crashed compile. A temp file younger than the compile timeout may belong to
 * a concurrent session still compiling, so it is left alone.
 */
function removeStalePlacementLeftovers(binDirectory: string, platformPath: typeof posixPath): void {
  const now = Date.now();
  for (const entryName of readdirSync(binDirectory)) {
    const renamedAsideMatch = RENAMED_ASIDE_WINDOWS_BINARY_PATTERN.exec(entryName);
    const isTemporaryOutfile = TEMPORARY_OUTFILE_PATTERN.test(entryName);
    if (!renamedAsideMatch && !isTemporaryOutfile) continue;
    // A renamed-aside binary is another placement's rollback copy until the
    // process that moved it finishes; deleting it then would leave no launcher
    // if that placement's move-in fails.
    if (renamedAsideMatch && isProcessRunning(Number(renamedAsideMatch[1]))) continue;
    const entryPath = platformPath.join(binDirectory, entryName);
    try {
      if (isTemporaryOutfile && now - statSync(entryPath).mtimeMs < LAUNCHER_COMPILE_TIMEOUT_MS) continue;
      rmSync(entryPath, { force: true });
    } catch (error: unknown) {
      const errorCode = (error as NodeJS.ErrnoException).code;
      // [ANTI-PATTERN IGNORED]: a renamed-aside claude-mem.old-*.exe that a
      // running hook still holds open cannot be deleted on Windows (EBUSY /
      // EPERM); it is retried on the next placement. Anything else is real.
      if (errorCode === 'EBUSY' || errorCode === 'EPERM' || errorCode === 'ENOENT') continue;
      throw error;
    }
  }
}

// Antivirus keeps a handle on the .exe the probe just ran. #5248 traced this
// with Restart Manager: Norton held it for more than 15 s, and the rename had
// failed 1 ms after the probe. 40 retries of 500 ms (20 s, the tracer's
// suggestion) outlasts that one measurement; it is not a known upper bound, so
// running out fails loudly with the likely cause.
const WINDOWS_LAUNCHER_RENAME_RETRY_COUNT = 40;
const WINDOWS_LAUNCHER_RENAME_RETRY_DELAY_MS = 500;
const WINDOWS_FILE_LOCK_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** The file operations placement performs, injectable so tests can fake a locked file on any host. */
export interface LauncherPlacementFileOperations {
  rename(fromPath: string, toPath: string): void;
  remove(filePath: string): void;
  sleep(milliseconds: number): void;
}

const realPlacementFileOperations: LauncherPlacementFileOperations = {
  rename: renameSync,
  remove: (filePath) => rmSync(filePath, { force: true }),
  sleep: sleepSync,
};

/** Rename that waits out a Windows file lock. Other platforms and other errors throw at once. */
export function renameLauncherWithRetry(
  fromPath: string,
  toPath: string,
  platform: NodeJS.Platform,
  fileOperations: LauncherPlacementFileOperations = realPlacementFileOperations,
): void {
  for (let retriesDone = 0; ; retriesDone++) {
    try {
      fileOperations.rename(fromPath, toPath);
      return;
    } catch (renameError: unknown) {
      const errorCode = (renameError as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || !WINDOWS_FILE_LOCK_ERROR_CODES.has(errorCode)) throw renameError;
      if (retriesDone >= WINDOWS_LAUNCHER_RENAME_RETRY_COUNT) {
        const waitedSeconds = (WINDOWS_LAUNCHER_RENAME_RETRY_COUNT * WINDOWS_LAUNCHER_RENAME_RETRY_DELAY_MS) / 1000;
        throw Object.assign(
          new Error(`could not rename ${fromPath} to ${toPath}: still ${errorCode} after waiting ${waitedSeconds} s. The file is locked, probably by antivirus scanning it; wait a minute and try again, or exclude ${windowsPath.dirname(toPath)} from scanning`, { cause: renameError }),
          { code: errorCode },
        );
      }
      fileOperations.sleep(WINDOWS_LAUNCHER_RENAME_RETRY_DELAY_MS);
    }
  }
}

/**
 * Moves the compiled temp file onto the launcher path. POSIX rename replaces
 * the target atomically and a hook already running the old binary keeps its
 * inode. Windows cannot replace an .exe that is running, but can rename it,
 * so the old one is moved aside first (and restored if the move-in fails).
 */
function moveCompiledLauncherIntoPlace(
  temporaryOutfilePath: string,
  binaryPath: string,
  binDirectory: string,
  platform: NodeJS.Platform,
  fileOperations: LauncherPlacementFileOperations,
): void {
  if (platform !== 'win32' || !existsSync(binaryPath)) {
    renameLauncherWithRetry(temporaryOutfilePath, binaryPath, platform, fileOperations);
    return;
  }
  const renamedAsidePath = windowsPath.join(binDirectory, `claude-mem.old-${process.pid}.exe`);
  renameLauncherWithRetry(binaryPath, renamedAsidePath, platform, fileOperations);
  try {
    renameLauncherWithRetry(temporaryOutfilePath, binaryPath, platform, fileOperations);
  } catch (moveInError: unknown) {
    renameLauncherWithRetry(renamedAsidePath, binaryPath, platform, fileOperations);
    throw moveInError;
  }
}

/**
 * Compiles `<pluginRoot>/scripts/claude-mem-launcher.cjs` into the bin dir and
 * puts that dir on PATH. When the placed binary is already current (see
 * LauncherEnsureInvocationContext) nothing is compiled, but the cheap PATH
 * step still runs. `resolveBunPath` runs only when a compile is needed.
 * A foreign `claude-mem` at the launcher path is never replaced; a launcher of
 * ours that a signal killed on exec is rebuilt (#5247).
 * Throws on a missing bundle, a Bun older than 1.2.16 (#4933), a Windows Bun
 * path with no ASCII form (#5038), a failed compile or an unusable result,
 * and on macOS when signing fails while an older launcher of ours still runs
 * (that launcher is kept, #5247). One result does not throw: a Windows
 * code-integrity policy (Smart App Control) refusing the launcher outright
 * (#7060) returns status `os-blocked` with nothing placed — reinstalling
 * cannot produce a launcher such a policy accepts.
 */
export function ensureLauncherOnPath(options: {
  pluginRoot: string;
  resolveBunPath: () => string | null;
  logger: LauncherInstallLogger;
  invocationContext: LauncherEnsureInvocationContext;
  host?: LauncherHostEnvironment;
  runCompile?: LauncherCompileRunner;
  readBunVersion?: LauncherBunVersionReader;
  runCodesign?: LauncherCodesignRunner;
  runPowerShell?: PowerShellRunner;
  /** Stands in for `--version` probes of the existing and the compiled binary; tests inject the OS's verdict. */
  probeLauncher?: LauncherVersionProbeRunner;
  /**
   * Gates the one Windows user-Path repair a session-start self-heal makes
   * when `claude-mem` is nowhere on the session PATH
   * (windowsSelfHealEditsUserPath). The bundled ensure-launcher claims a
   * marker in the version folder, so at most one repair runs per version; a
   * caller without a gate always attempts the (idempotent) repair.
   */
  claimWindowsUserPathSelfHealAttempt?: () => boolean;
  placementFileOperations?: LauncherPlacementFileOperations;
}): LauncherEnsureResult {
  const { logger, invocationContext } = options;
  const probeLauncher = options.probeLauncher ?? probeLauncherVersion;
  const host = options.host ?? currentLauncherHostEnvironment();
  const platformPath = pathModuleFor(host.platform);
  const binDirectory = resolveLauncherBinDirectory(host);
  const binaryPath = resolveLauncherBinaryPath(host);

  // A Windows policy block is standing, unlike an antivirus file lock: until
  // the policy or its cloud reputation changes, recompiling and re-probing
  // into the same block once per session is a wasted compile and one more
  // Windows Security notification. The self-heal therefore skips while the
  // marker is fresh; the npx installer ignores it and always retries.
  if (host.platform === 'win32' && invocationContext === 'session-start-self-heal') {
    const osBlockedMarker = readLauncherOsBlockedMarker(host);
    if (osBlockedMarker !== null && osBlockedMarker.ageMs < LAUNCHER_OS_BLOCKED_SELF_HEAL_SKIP_MS) {
      return { status: 'os-blocked', binaryPath, pathSetupOutcome: null };
    }
  }

  const runPathSetup = (binaryWasJustPlaced: boolean) => {
    if (host.platform !== 'win32') return ensureLocalBinOnShellPath({ purposeLabel: 'claude-mem', logger, host });
    if (!binaryWasJustPlaced && invocationContext === 'session-start-self-heal') {
      const claudeMemFoundOnPath = findExecutableOnPath(
        'claude-mem',
        host.environmentVariables.PATH ?? '',
        host.platform,
        host.environmentVariables.PATHEXT,
      );
      if (!windowsSelfHealEditsUserPath({
        claudeMemFoundOnPath,
        claimSelfHealAttempt: options.claimWindowsUserPathSelfHealAttempt ?? (() => true),
      })) return null;
    }
    return ensureDirectoryOnWindowsUserPath({ directory: binDirectory, logger, host, runPowerShell: options.runPowerShell });
  };

  const existingBinary = inspectExistingLauncherBinary(binaryPath, probeLauncher);
  if (existingBinary.kind === 'foreign') {
    logger.warn(`${binaryPath} exists and is not the claude-mem hook launcher (${existingBinary.reason}); not replacing`);
    return { status: 'foreign-binary-kept', binaryPath, pathSetupOutcome: null };
  }
  if (existingBinary.kind === 'os-blocked-launcher') {
    // The blocked copy is ours (bundle markers) and Windows will refuse it
    // every time: leaving it in place keeps every hook exec running into the
    // block — a Windows Security notification per hook, 152 in an hour in
    // #5451 — so it is removed. Recompiling now would only produce another
    // blocked binary, so the marker lets the self-heal skip that until the
    // npx installer retries it.
    logger.warn(`${binaryPath} is the claude-mem launcher and ${describeLauncherImagePolicyBlock(existingBinary)} (${existingBinary.failure}); removing it so hooks stop running into the block — ${LAUNCHER_IMAGE_POLICY_EXPLANATION}`);
    try {
      rmSync(binaryPath, { force: true });
    } catch (removalError: unknown) {
      // [ANTI-PATTERN IGNORED]: a copy that cannot be deleted keeps blocking
      // hook spawns; the result below still says the launcher is unusable.
      logger.warn(`Could not remove ${binaryPath}: ${removalError instanceof Error ? removalError.message : String(removalError)}`);
    }
    writeLauncherOsBlockedMarker(host, existingBinary);
    return { status: 'os-blocked', binaryPath, pathSetupOutcome: null };
  }
  if (existingBinary.kind === 'killed-launcher') {
    // The file is our launcher, but the OS killed it before it could answer
    // (#5247). Left alone it would never be replaced, so it is rebuilt below.
    logger.warn(`${binaryPath} is the claude-mem launcher, but --version was killed by ${existingBinary.signal} (macOS 27 kills a launcher whose code signature it rejects, #5247); rebuilding it`);
  }
  if (existingBinary.kind === 'launcher') {
    // The binary answers, so no policy block stands anymore: a stale marker
    // (SAC turned off, or its cloud reputation changed) is cleared.
    clearLauncherOsBlockedMarker(host);
    if (existingBinary.protocol === LAUNCHER_PROTOCOL
      || (existingBinary.protocol > LAUNCHER_PROTOCOL && invocationContext === 'session-start-self-heal')) {
      return { status: 'already-current', binaryPath, pathSetupOutcome: runPathSetup(false) };
    }
    if (existingBinary.protocol > LAUNCHER_PROTOCOL) {
      logger.warn(`${binaryPath} speaks launcher protocol ${existingBinary.protocol}, newer than this installer's ${LAUNCHER_PROTOCOL}; leaving it in place`);
      return { status: 'newer-protocol-kept', binaryPath, pathSetupOutcome: runPathSetup(false) };
    }
  }

  const launcherBundlePath = platformPath.join(options.pluginRoot, 'scripts', 'claude-mem-launcher.cjs');
  if (!existsSync(launcherBundlePath)) {
    throw new Error(`launcher bundle missing at ${launcherBundlePath}`);
  }

  const bunPath = options.resolveBunPath();
  if (!bunPath) {
    return { status: 'bun-not-found', binaryPath, pathSetupOutcome: null };
  }
  // A launcher compiled with Bun < 1.2.16 ignores BUN_BE_BUN, so its
  // no-bun-on-PATH fallback would re-exec itself forever (#4933).
  const bunVersion = (options.readBunVersion ?? readBunVersionFromExecutable)(bunPath);
  if (bunVersion !== null && !bunVersionHonoursBunBeBun(bunVersion)) {
    throw new Error(`Bun ${bunVersion} at ${bunPath} is older than ${MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN}, which the claude-mem launcher needs; run \`bun upgrade\` (or update Bun with your version manager), then \`npx claude-mem install\``);
  }

  const compileBunPath = resolveCompileBunPath(bunPath, host.platform, options.runPowerShell ?? runPowerShellHidden);

  mkdirSync(binDirectory, { recursive: true });
  removeStalePlacementLeftovers(binDirectory, platformPath);
  // Compile beside the target, then rename over it, so two concurrent
  // sessions each move a complete file into place.
  const executableSuffix = host.platform === 'win32' ? '.exe' : '';
  const temporaryOutfilePath = platformPath.join(binDirectory, `.claude-mem-${process.pid}.tmp${executableSuffix}`);
  const runCompile = options.runCompile ?? runBunCompile;
  const runCodesign = options.runCodesign ?? runAdhocCodesign;
  const placementFileOperations = options.placementFileOperations ?? realPlacementFileOperations;
  try {
    const compileResult = runCompile(
      compileBunPath,
      buildLauncherCompileArguments(launcherBundlePath, temporaryOutfilePath),
      binDirectory,
    );
    if (compileResult.status !== 0 || !existsSync(temporaryOutfilePath)) {
      throw new Error(`bun build --compile failed (exit ${compileResult.status}): ${compileResult.stderr.trim().split('\n').pop() ?? ''}`);
    }
    if (host.platform !== 'win32') chmodSync(temporaryOutfilePath, 0o755);
    // A protocol probe can pass on an OS that tolerates an invalid signature
    // (macOS 26 and older), but macOS 27 kills that launcher on exec (#5247).
    let codesignFailure: string | null = null;
    if (host.platform === 'darwin') {
      const codesignResult = runCodesign(temporaryOutfilePath);
      if (codesignResult.status !== 0) {
        codesignFailure = `launcher signing or strict verification failed (exit ${codesignResult.status}): ${codesignResult.stderr.trim().split('\n').pop() ?? ''}`;
        const bunSignFix = bunSignatureUpgradeHint(host.platform, bunVersion);
        // A launcher of ours that still runs stays: swapping it for one macOS
        // 27 will kill trades a working install for a later break.
        if (existingBinary.kind === 'launcher') {
          throw new Error(`${codesignFailure}; kept the existing launcher at ${binaryPath} (protocol ${existingBinary.protocol})${bunSignFix}`);
        }
        // Nothing that runs is at the launcher path, so the probe decides, as
        // before: a fresh install on macOS 26 keeps working instead of getting
        // no launcher at all.
        logger.warn(`${codesignFailure}; the launcher may not start on macOS versions that enforce valid code signatures${bunSignFix}`);
      }
    }
    // Verified before the move: after it, a concurrent session may already
    // have renamed its own build over the target.
    const compiledProbe = probeCompiledLauncher(temporaryOutfilePath, host.platform, probeLauncher);
    if (host.platform === 'win32' && launcherProbeBlockedByImagePolicy(compiledProbe)) {
      // Windows refused the freshly compiled launcher (Smart App Control
      // blocks the unsigned exe at the probe, #7060): moving it onto the
      // launcher path would only put the block on the PATH name. Nothing is
      // placed; the marker lets the self-heal skip the next attempts.
      writeLauncherOsBlockedMarker(host, compiledProbe);
      logger.warn(`${describeLauncherImagePolicyBlock(compiledProbe)}; nothing was placed — ${LAUNCHER_IMAGE_POLICY_EXPLANATION}`);
      return { status: 'os-blocked', binaryPath, pathSetupOutcome: null };
    }
    if (compiledProbe.protocol !== LAUNCHER_PROTOCOL) {
      const probeFailure = compiledProbe.failure ? ` (--version ${compiledProbe.failure})` : '';
      // An unusable signature is the usual reason the probe cannot run the
      // binary (macOS SIGKILLs it on exec), and its stderr is the actionable
      // half: the protocol message alone reads like a broken build.
      const signFailure = codesignFailure ? `; ${codesignFailure}` : '';
      const bunSignFix = codesignFailure
        ? bunSignatureUpgradeHint(host.platform, bunVersion)
        : launcherSignatureFixHint(host.platform, compiledProbe, bunVersion);
      throw new Error(`compiled launcher printed protocol ${compiledProbe.protocol}, expected ${LAUNCHER_PROTOCOL}${probeFailure}${signFailure}${bunSignFix}`);
    }
    moveCompiledLauncherIntoPlace(temporaryOutfilePath, binaryPath, binDirectory, host.platform, placementFileOperations);
  } finally {
    // A throw here would replace the real error: in #5248 the user saw this
    // EPERM instead of the rename's EBUSY. removeStalePlacementLeftovers sweeps
    // a file left behind on a later run.
    try {
      placementFileOperations.remove(temporaryOutfilePath);
    } catch (cleanupError: unknown) {
      logger.warn(`Could not remove ${temporaryOutfilePath}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}; a later run removes it`);
    }
  }
  clearLauncherOsBlockedMarker(host);
  logger.success(`claude-mem launcher installed at ${binaryPath} (protocol ${LAUNCHER_PROTOCOL})`);

  return { status: 'installed', binaryPath, pathSetupOutcome: runPathSetup(true) };
}

// ---------------------------------------------------------------------------
// Uninstall.
// ---------------------------------------------------------------------------

export interface LauncherRemovalResult {
  removedBinaryPath: string | null;
  /** The PATH line uninstall leaves in place, for the user to remove by hand. */
  pathCleanupHint: string | null;
}

/**
 * Removes the launcher binary this module placed (identified by printing a
 * protocol number; any other `claude-mem` there is left alone), and the
 * os-blocked marker. Shell rc files and the Windows user Path are never
 * edited; the hint says what to remove.
 */
export function removeInstalledLauncher(host: LauncherHostEnvironment = currentLauncherHostEnvironment()): LauncherRemovalResult {
  const binaryPath = resolveLauncherBinaryPath(host);
  clearLauncherOsBlockedMarker(host);
  let removedBinaryPath: string | null = null;
  if (probeLauncherVersion(binaryPath).protocol !== null) {
    rmSync(binaryPath, { force: true });
    removedBinaryPath = binaryPath;
  }

  let pathCleanupHint: string | null = null;
  if (host.platform === 'win32') {
    const binDirectory = resolveLauncherBinDirectory(host);
    if (removedBinaryPath) {
      pathCleanupHint = `${binDirectory} is still on your user Path; remove it in Environment Variables if you no longer need it.`;
    }
  } else {
    const { path: configFile, shell } = detectShellConfigFile(
      host.homeDirectory,
      host.environmentVariables.SHELL ?? '',
      host.platform,
    );
    const markerComment = shellPathSetupMarkerComment('claude-mem');
    if (existsSync(configFile) && readFileSync(configFile, 'utf-8').includes(markerComment)) {
      const exportLine = shellPathExportLine(shell, posixPath.join(host.homeDirectory, '.local', 'bin'));
      pathCleanupHint = `${configFile} still has the "${markerComment}" PATH line (${exportLine}); remove it if nothing else in ~/.local/bin needs it.`;
    }
  }
  return { removedBinaryPath, pathCleanupHint };
}
