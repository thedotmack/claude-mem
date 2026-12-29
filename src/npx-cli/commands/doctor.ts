/**
 * `npx claude-mem doctor` — a minimal diagnostic that probes every layer an
 * operator would otherwise check by hand (#2548). Read-only: it never mutates
 * state. Exits 0 when all REQUIRED checks pass, 1 otherwise, so it is CI/script
 * friendly.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'fs';
import { isAbsolute, join, posix as posixPath, win32 as windowsPath } from 'path';
import { homedir } from 'os';
import { tomlConfigPaths } from '../../shared/codex-toml.js';
import { registerCodexUserHooks } from '../../services/integrations/codex-user-hooks.js';
import { readInstalledCodexPluginVersions } from '../../services/integrations/CodexCliInstaller.js';
import { readInstalledAntigravityPluginVersion } from '../../services/integrations/AntigravityCliHooksInstaller.js';
import { isAgyCliExecutableAvailable, resolveAgyExecutable } from '../../services/worker/agy-executable.js';
import { styleText } from 'node:util';
import { IS_WINDOWS, installedPluginsPath, marketplaceDirectory, pluginCacheRootDirectory, readPluginVersion } from '../utils/paths.js';
import { getWorkerBaseUrl, resolvePluginRoot, withWorkerAuth, compareVersionsDescending, type PluginRootResolution } from '../../shared/worker-utils.js';
import {
  AUTO_UPDATE_OFF_DECISIONS,
  AUTO_UPDATE_SUPERVISOR_NEVER_STARTED_STAGE,
  AutoUpdateCheckError,
  claudeCodeBackgroundUpdateSetting,
  describeAutoUpdateDecision,
  readAutoUpdateSwitches,
  type AutoUpdateSwitchesRead,
  type ClaudeCodePluginState,
  type ClaudeCodeSettingsEnvRead,
} from '../../services/auto-update/auto-update-check.js';
import { readClaudeMemInstallShape, type ClaudeMemInstallShape } from '../../services/auto-update/auto-update-install-shape.js';
import {
  autoUpdateBrokenInstall,
  autoUpdateFixCommand,
  autoUpdateFixInstruction,
  autoUpdateStatePath,
  describeAutoUpdateBrokenInstall,
  describeAutoUpdateStateFileProblem,
  readAutoUpdateStateFile,
  readInFlightAttempt,
  targetVersionOf,
  type AutoUpdateAttemptOutcome,
  type AutoUpdateInFlightAttempt,
  type AutoUpdateState,
  type AutoUpdateStateFileRead,
} from '../../services/auto-update/auto-update-state.js';
import { productionAutoUpdateSwitchReaders } from '../../services/auto-update/auto-update-switch-readers.js';
import { clampRetryAt } from '../../services/auto-update/auto-update-retry.js';
import { InvalidWorkerUrlError } from '../../shared/worker-url.js';
import { InvalidWorkerPortError } from '../../shared/install-port.js';
import { DEPENDENCY_STATUS_LABELS, dependencyStatusLabels } from '../../shared/dependency-health.js';
import { inspectLegacyChroma } from './chroma-cleanup.js';
import { readableBytes } from '../utils/format-bytes.js';
import { isVersionDirectoryName, readCacheVersionDirectories } from '../utils/prune-cache.js';
import { DEFAULT_SIZE_BUDGET_MS, measureDirectoryBytes } from '../utils/directory-size.js';
import { DEFAULT_NPX_KEEP_VERSIONS, compareNpxVersionsDescending, readNpxCacheEntries, resolveNpmCacheRoot } from '../utils/npx-cache.js';
import { isMeaningSearchState, meaningSearchNotice, type MeaningSearchStatus } from '../../ui/meaning-search-state.js';
import { getBunVersion, isInstallCurrent } from '../install/setup-runtime.js';
import { findCodexExecutablePath, isCodexOnPath } from '../install/tool-path.js';
import { getCredential } from '../../shared/EnvManager.js';
import { isLocalEndpointUrl } from '../../shared/local-endpoint-url.js';
import { buildKeyPool } from '../../shared/api-key-pool.js';
import { isCmemGatewayUrl, keysForEndpoint } from '../../shared/cmem-gateway.js';
import { resolveOpenRouterChatCompletionsUrl } from '../../shared/openrouter-base-url.js';
import {
  configuredOpenRouterEndpointClass,
  isPersistedCmemTupleLocked,
  openRouterEndpointLabel,
  resolveEffectiveOpenRouterBaseUrl,
  type OpenRouterEndpointClass,
} from '../../shared/openrouter-endpoint.js';
import { resolvePresetDefaultModel } from '../../shared/openai-compat-presets.js';
import { resolveOpenAICompatEffectiveEndpoint, selectProfileKeys } from '../../shared/openai-compat-profiles.js';
import { configuredOpenAICompatKeyPool } from '../../shared/openai-compat-key-pool.js';
import { diagnoseHostModel, HOST_MODEL_STATUS_WORDS } from '../../shared/openai-compat-host-diagnosis.js';
import { findLegacyClaudeMemAlias, type LegacyClaudeMemAliasFile } from './uninstall.js';
import { treeSitterCliBinaryPath } from '../../services/smart-file-read/tree-sitter-cli-provision.js';
import { checkTreeSitterCliLoadable, resolveTreeSitterBinPathFor, TREE_SITTER_CLI_PATH_WORKAROUND } from '../../services/smart-file-read/tree-sitter-bin-path.js';
import {
  CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE, CLAUDE_KEYCHAIN_LOOKUP_FAILED_CODE, CLAUDE_LOGIN_UNREADABLE_CODE,
  isAuthFailure, isObserverUnhealthy, OBSERVER_HEALTH_FILENAME, readObserverHealth,
} from '../../shared/observer-health.js';
import { isObserverCaptureEnabled, type ObserverCaptureSettings } from '../../shared/observer-capture.js';
import { DB_FILENAME, resolveDataDir } from '../../shared/paths.js';
import { paths } from '../../shared/paths.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { checkCloudSyncHubUrl, isCloudSyncConfigured } from '../../shared/cloud-sync-hub-url.js';
import { SNAPSHOT_FILE_PATTERN } from '../../services/backup/snapshot-files.js';
import { checkWindowsGitBash } from '../utils/windows-git-bash-preflight.js';
import {
  claudeCodeVersionTooOldWarning,
  detectClaudeCodeVersion,
  MINIMUM_CLAUDE_CODE_VERSION_FOR_EXEC_FORM_HOOKS,
} from '../install/claude-code-version.js';
import { findClaudeObserverGap, signedOutObserverDetail, type ClaudeObserverGap } from '../install/claude-observer-sign-in.js';
import {
  currentLauncherHostEnvironment,
  findExecutableOnPath,
  launcherFileEmbedsBundle,
  pathEntryDirectory,
  probeLauncherVersion,
  resolveLauncherBinaryPath,
  verifyLauncherSignature,
  type LauncherCodesignRunner,
  type LauncherHostEnvironment,
} from '../../launcher/install-launcher.js';
import {
  bunVersionHonoursMacosSignatureFix,
  bunVersionKeepsWorkerMemorySteadyOnWindows,
  MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN,
  MINIMUM_BUN_VERSION_FOR_STEADY_WORKER_MEMORY_ON_WINDOWS,
} from '../../launcher/bun-be-bun-support.js';
import { LAUNCHER_PROTOCOL } from '../../launcher/launcher-protocol.js';
import { readLauncherMode } from '../../shared/hooks-launcher-selection.js';
import { expectedProtocolOrPackage } from '../../shared/hook-stack.js';

type CheckStatus = 'ok' | 'warn' | 'fail';

/**
 * Row names are padded to this width, the one doctor has always used, so the
 * details start in one column; only a longer name ("Observer data directory")
 * pushes its own detail right. Continuation lines indent to the same column.
 */
const CHECK_NAME_COLUMN_WIDTH = 22;

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  /** When false, a 'fail' does not affect the overall exit code. */
  required: boolean;
}

function probeBunVersion(): string | null {
  try {
    return getBunVersion();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn(`[doctor] Failed to probe \`bun --version\`:`, err);
    return null;
  }
}

export function bunRuntimeCheck(bunVersion: string | null, platform: NodeJS.Platform = process.platform): CheckResult {
  const name = 'Bun runtime';
  if (!bunVersion) {
    return { name, status: 'fail', detail: 'not found on PATH — install: https://bun.sh', required: true };
  }
  const version = bunVersion.replace(/^v/, '');
  if (platform === 'darwin' && !bunVersionHonoursMacosSignatureFix(version)) {
    return {
      name,
      status: 'warn',
      detail: `v${version}. Rebuilding the launcher for macOS 27 requires Bun ${MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN} or newer. Run \`bun upgrade\`.`,
      required: true,
    };
  }
  if (platform === 'win32' && !bunVersionKeepsWorkerMemorySteadyOnWindows(version)) {
    return {
      name,
      status: 'warn',
      detail: `v${version}. On Windows the worker's memory can keep growing on Bun older than ${MINIMUM_BUN_VERSION_FOR_STEADY_WORKER_MEMORY_ON_WINDOWS} (#7121). Run \`bun upgrade\`, then \`npx claude-mem restart\`.`,
      required: true,
    };
  }
  return { name, status: 'ok', detail: `v${version}`, required: true };
}

async function probeWorkerHealth(workerUrl: string): Promise<{
  status: CheckStatus;
  detail: string;
  workerUrl: string;
}> {
  const res = await fetch(`${workerUrl}/api/health`, {
    signal: AbortSignal.timeout(3000),
  });
  if (res.ok) {
    return { status: 'ok', detail: `healthy at ${workerUrl}`, workerUrl };
  }
  return { status: 'warn', detail: `reachable but unhealthy (HTTP ${res.status}) at ${workerUrl}`, workerUrl };
}

/** The `health` block of the worker's loopback-only /api/admin/doctor. */
export interface WorkerDoctorHealth {
  meaningSearch?: Partial<MeaningSearchStatus>;
  dependencies?: WorkerDependencyHealthPayload;
  /** Claude answered the observer's last request to it, so it has a login. */
  claudeLastAnswered?: boolean;
}

export async function fetchWorkerDoctorHealth(workerUrl: string): Promise<WorkerDoctorHealth | null> {
  try {
    const response = await fetch(`${workerUrl}/api/admin/doctor`, withWorkerAuth({
      signal: AbortSignal.timeout(3000),
    }, { readOnly: true }));
    if (!response.ok) {
      return null;
    }
    const payload = await response.json() as { health?: WorkerDoctorHealth };
    return payload?.health ?? null;
  } catch {
    // Diagnostics are optional and must not change worker health status.
    return null;
  }
}

export interface WorkerDependencyStatusPayload {
  dependency: string;
  kind: string;
  message: string;
  remediation?: string;
  recordedAtMs?: number;
}

export interface WorkerDependencyHealthPayload {
  degraded?: boolean;
  statuses?: WorkerDependencyStatusPayload[];
}

/**
 * Warn rows from the `health.dependencies` block (#5359): degraded observation
 * generator dependencies (such as a missing Claude CLI when CLAUDE_MEM_PROVIDER
 * is claude, or a missing Codex CLI), with installed alternatives offered.
 */
export function dependencyChecksFromDoctorHealth(
  health: WorkerDoctorHealth | null,
  codexDetected: boolean = false,
  codexOnPath: boolean = false,
  codexPath?: string | null,
): CheckResult[] {
  try {
    const deps = health?.dependencies;
    if (!deps?.degraded || !Array.isArray(deps.statuses)) {
      return [];
    }
    return workerDependencyChecks(deps.statuses, codexDetected, codexOnPath, codexPath);
  } catch {
    // Diagnostics are optional and must not change worker health status.
    return [];
  }
}

/** Dependency warn rows, reading /api/admin/doctor in one request when called alone. */
export async function probeWorkerDependencies(
  workerUrl: string,
  codexDetected: boolean = false,
  codexOnPath: boolean = false,
  codexPath?: string | null,
): Promise<CheckResult[]> {
  return dependencyChecksFromDoctorHealth(await fetchWorkerDoctorHealth(workerUrl), codexDetected, codexOnPath, codexPath);
}

/**
 * Both /api/admin/doctor blocks from one request, in the order the command
 * shows them. The doctor command calls this so a worker that answers
 * /api/health but stalls on /api/admin/doctor costs a single 3 s timeout
 * instead of one per block.
 */
export async function workerDoctorHealthChecks(
  workerUrl: string,
  codexDetected: boolean = false,
  codexOnPath: boolean = false,
  codexPath?: string | null,
): Promise<{ search: CheckResult[]; dependencies: CheckResult[]; claudeLastAnswered: boolean }> {
  const health = await fetchWorkerDoctorHealth(workerUrl);
  return {
    search: meaningSearchChecks(health?.meaningSearch),
    dependencies: dependencyChecksFromDoctorHealth(health, codexDetected, codexOnPath, codexPath),
    claudeLastAnswered: health?.claudeLastAnswered === true,
  };
}

export function workerDependencyChecks(
  statuses: WorkerDependencyStatusPayload[],
  codexDetected: boolean = false,
  codexOnPath: boolean = false,
  codexPath?: string | null,
): CheckResult[] {
  return statuses.map((status): CheckResult => {
    const labels = dependencyStatusLabels(status.dependency, status.kind);
    let codexHint = '';
    if (labels === DEPENDENCY_STATUS_LABELS.claude_cli && codexDetected) {
      codexHint = codexOnPath || !codexPath
        ? ' (Codex CLI is installed; you can switch by setting CLAUDE_MEM_PROVIDER to codex in ~/.claude-mem/settings.json)'
        : ` (Codex CLI is installed at ${codexPath}; you can switch by setting CLAUDE_MEM_PROVIDER to codex and CLAUDE_MEM_CODEX_PATH to "${codexPath}" in ~/.claude-mem/settings.json)`;
    }
    const message = `${status.message}${codexHint}`;
    return {
      // A pair this CLI does not list comes from a newer worker: it is shown
      // under the worker's own names, never dropped.
      name: labels?.doctorCheckName ?? `${status.dependency} (${status.kind})`,
      status: 'warn',
      detail: status.remediation ? `${message} — ${status.remediation}` : message,
      required: false,
    };
  });
}

const MISSING_DEPENDENCIES_SHOWN = 5;

/**
 * The "Legacy shell alias" row: a pre-12.4.7 `alias claude-mem=` in a shell rc
 * beats PATH, so it shadows the launcher and roots the CLI in the marketplace
 * clone (#6228). Doctor only reports it — `install`/`update` strip it.
 * Exported for tests.
 */
export function legacyAliasCheck(aliasFiles: LegacyClaudeMemAliasFile[]): CheckResult {
  const name = 'Legacy shell alias';
  if (aliasFiles.length === 0) {
    return { name, status: 'ok', detail: 'none', required: false };
  }
  // install strips only single-line definitions: deleting the first line of a
  // multiline one would break the shell rc, so those are removed by hand.
  const strippable = aliasFiles.filter((file) => !file.spansMultipleLines).map((file) => file.filePath);
  const byHand = aliasFiles.filter((file) => file.spansMultipleLines).map((file) => file.filePath);
  const fixes = [
    ...(strippable.length > 0
      ? [`run \`npx claude-mem install\` to remove it from ${strippable.join(', ')}`]
      : []),
    ...(byHand.length > 0
      ? [`remove it by hand from ${byHand.join(', ')} (it spans multiple lines, so install leaves it alone)`]
      : []),
  ];
  return {
    name,
    status: 'warn',
    detail: `alias claude-mem= in ${aliasFiles.map((file) => file.filePath).join(', ')} shadows the launcher — ${fixes.join('; ')}, then open a new shell`,
    required: false,
  };
}

/** The "Plugin installed" row: root, version and dependency completeness. Exported for tests. */
export function pluginRootCheck(resolution: PluginRootResolution | null): CheckResult {
  const name = 'Plugin installed';
  if (!resolution) {
    return { name, status: 'fail', detail: 'run `npx claude-mem install`', required: true };
  }
  const where = resolution.version ? `${resolution.root} (v${resolution.version})` : resolution.root;
  const missing = resolution.missingDependencies;
  if (missing.length === 0) {
    return { name, status: 'ok', detail: where, required: true };
  }
  const shown = missing.slice(0, MISSING_DEPENDENCIES_SHOWN).join(', ');
  const more = missing.length > MISSING_DEPENDENCIES_SHOWN ? `, +${missing.length - MISSING_DEPENDENCIES_SHOWN} more` : '';
  return {
    name,
    status: 'fail',
    detail: `${where} — missing ${shown}${more} — run \`npx claude-mem repair\``,
    required: true,
  };
}

/**
 * The "tree-sitter CLI" row for the plugin root the worker runs from. It
 * resolves the CLI the same way the parser does, so a working tree-sitter on
 * PATH counts when the package-local one is missing or cannot run (#4858).
 * Exported for tests, which also pass searchPath.
 */
export async function treeSitterCliCheck(pluginRoot: string, searchPath: string = process.env.PATH ?? ''): Promise<CheckResult> {
  const name = 'tree-sitter CLI';
  const packageLocalBinPath = treeSitterCliBinaryPath(pluginRoot);
  const resolvedBinPath = resolveTreeSitterBinPathFor(packageLocalBinPath, searchPath);
  const check = checkTreeSitterCliLoadable(resolvedBinPath, searchPath);
  if (check.loadable) {
    return {
      name,
      status: 'ok',
      detail: isAbsolute(resolvedBinPath) ? resolvedBinPath : `${resolvedBinPath} on PATH`,
      required: false,
    };
  }
  const problem = check.present ? check.reason : `missing at ${packageLocalBinPath} and not on PATH`;
  return {
    name,
    status: 'warn',
    detail: `${problem} — smart_search/smart_outline disabled; run \`npx claude-mem repair\`, or ${TREE_SITTER_CLI_PATH_WORKAROUND}`,
    required: false,
  };
}

/** The "Marketplace manifest" row. Exported for tests. */
export function marketplaceManifestCheck(marketplaceDir: string): CheckResult {
  const manifestPath = join(marketplaceDir, '.claude-plugin', 'marketplace.json');
  return existsSync(manifestPath)
    ? { name: 'Marketplace manifest', status: 'ok', detail: manifestPath, required: false }
    : {
        name: 'Marketplace manifest',
        status: 'warn',
        detail: 'missing — Claude Code may not find the plugin; run `npx claude-mem install`',
        required: false,
      };
}

/**
 * PATH minus the directories whose `claude-mem` resolves to the running CLI, when that CLI is npx's temporary copy
 * (`<cache>/_npx/<hash>/node_modules`). No persistent PATH points into npx's cache, so hooks never reach it. A global
 * or local install of the CLI stays: hooks do reach it, and it is not the launcher.
 */
function pathWithoutRunningCli(pathValue: string, platform: NodeJS.Platform, runningCliPath: string | undefined): string {
  const platformPath = platform === 'win32' ? windowsPath : posixPath;
  const runningCli = runningCliPath ? realPathOrNull(runningCliPath) : null;
  if (!runningCli || !runningCli.includes(`${platformPath.sep}_npx${platformPath.sep}`)) return pathValue;
  return pathValue
    .split(platformPath.delimiter)
    .filter(pathEntry => !directoryRunsCli(pathEntryDirectory(pathEntry), platform, runningCli))
    .join(platformPath.delimiter);
}

/**
 * True when `claude-mem` in `directory` is the running CLI. On POSIX, npx's `node_modules/.bin/claude-mem` is a
 * symlink to it. On Windows, npm writes `claude-mem.cmd` / `claude-mem.ps1` wrappers instead, whose script path
 * points at that same file.
 */
function directoryRunsCli(directory: string, platform: NodeJS.Platform, runningCli: string): boolean {
  if (!directory) return false;
  if (platform !== 'win32') return realPathOrNull(join(directory, 'claude-mem')) === runningCli;
  return ['claude-mem.cmd', 'claude-mem.ps1'].some((shimFileName) => {
    const shimPath = windowsPath.join(directory, shimFileName);
    let shimText: string;
    try {
      shimText = readFileSync(shimPath, 'utf-8');
    } catch {
      return false;
    }
    return windowsShimScriptPaths(shimPath, shimText).some((scriptPath) => realPathOrNull(scriptPath) === runningCli);
  });
}

/**
 * Script paths a Windows npm cmd-shim (`.cmd` / `.ps1`) launches, resolved
 * against the shim's directory. npm's wrapper and `process.argv[1]` are
 * different files: the wrapper is `claude-mem.cmd`, and argv is
 * `dist/npx-cli/index.js`. Exported for tests.
 */
export function windowsShimScriptPaths(shimPath: string, shimText: string): string[] {
  const shimDirectory = windowsPath.dirname(shimPath);
  const targets: string[] = [];
  const seen = new Set<string>();
  const add = (scriptPath: string) => {
    const trimmed = scriptPath.trim().replace(/^["']|["']$/g, '');
    if (!trimmed || !/\.js$/i.test(trimmed)) return;
    const resolved = windowsPath.isAbsolute(trimmed)
      ? windowsPath.normalize(trimmed)
      : windowsPath.normalize(windowsPath.join(shimDirectory, trimmed));
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    targets.push(resolved);
  };

  // cmd-shim: `"%_prog%"  "%dp0%\..\claude-mem\dist\npx-cli\index.js" %*`
  for (const match of shimText.matchAll(/%dp0%\\+([^"%\r\n]+)/gi)) add(match[1]);
  // cmd-shim .ps1: `& "node$exe" "$basedir/../claude-mem/dist/npx-cli/index.js" $args`
  for (const match of shimText.matchAll(/\$basedir[\\/]+([^"'\s]+)/gi)) add(match[1]);
  return targets;
}

function realPathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * The "Hook launcher" row: where `claude-mem` resolves on PATH, the protocol it
 * prints, and one timed `--version` round trip. Hooks call `claude-mem` in exec
 * form, so a missing launcher surfaces in Claude Code as
 * `Executable not found in $PATH: "claude-mem"` on every hook. Required: a
 * missing launcher, a launcher macOS killed for its signature, or a
 * `claude-mem` on PATH that is not the launcher fails doctor. A protocol
 * mismatch only warns: Claude Code's SessionStart self-heal and the shared
 * context hook both replace a stale launcher on the next startup. The expected
 * protocol is the installed plugin's, not this CLI's, because `npx claude-mem`
 * can be newer than the plugin the hooks run.
 *
 * On macOS the launcher also gets `codesign --verify --strict` (#5247). A
 * launcher that still answers but fails it only warns: it works on this OS, and
 * macOS 27 is the one that kills it. When `codesign` cannot run, nothing is
 * proven either way, so that warns too. With a Bun older than
 * MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN (`bunVersion`), a rebuild
 * gets the same rejected signature, so the hint names `bun upgrade` first.
 * Exported for tests.
 *
 * `npx claude-mem doctor` runs with npx's own `node_modules/.bin` first on PATH, where `claude-mem` is this CLI.
 * Hooks run outside npx, so when this CLI (`runningCliPath`) is npx's copy, PATH directories that resolve to it
 * are skipped.
 */
export function hookLauncherCheck(
  host: LauncherHostEnvironment = currentLauncherHostEnvironment(),
  runningCliPath: string | undefined = process.argv[1],
  verifySignature: LauncherCodesignRunner = verifyLauncherSignature,
  bunVersion: string | null = null,
  launcherMode: () => 'node' | 'compiled' = readLauncherMode,
  expectedProtocol: number = LAUNCHER_PROTOCOL,
): CheckResult {
  const name = 'Hook launcher';
  const reinstallHint = 'run `npx claude-mem install`';
  let activeLauncherMode: 'node' | 'compiled' = 'compiled';
  try {
    activeLauncherMode = launcherMode();
  } catch {
    // An unreadable launcher setting does not answer this row; keep checking
    // the launcher itself.
  }
  if (activeLauncherMode === 'node') {
    return {
      name,
      status: 'ok',
      detail: 'hooks run through the Node launcher (CLAUDE_MEM_LAUNCHER=node or a Windows App Control fallback); the compiled launcher is not used',
      required: true,
    };
  }
  const searchPath = pathWithoutRunningCli(host.environmentVariables.PATH ?? '', host.platform, runningCliPath);
  const launcherOnPath = findExecutableOnPath('claude-mem', searchPath, host.platform);
  if (!launcherOnPath) {
    const placedBinaryPath = resolveLauncherBinaryPath(host);
    return {
      name,
      status: 'fail',
      detail: existsSync(placedBinaryPath)
        ? `installed at ${placedBinaryPath} but its directory is not on PATH — open a new terminal, or ${reinstallHint}`
        : `claude-mem not on PATH — hooks fail with 'Executable not found in $PATH: "claude-mem"'; ${reinstallHint}`,
      required: true,
    };
  }
  const probeStartedAt = performance.now();
  const { protocol: printedProtocol, failure: probeFailure, signal } = probeLauncherVersion(launcherOnPath);
  const roundTripMilliseconds = Math.round(performance.now() - probeStartedAt);
  // Only a file that is our launcher is verified: one that answered, or one a
  // signal killed that embeds the launcher bundle (install-launcher.ts
  // inspectExistingLauncherBinary uses the same rule to rebuild it).
  const killedLauncher = printedProtocol === null && signal !== null && launcherFileEmbedsBundle(launcherOnPath);
  const signature = host.platform === 'darwin' && (printedProtocol !== null || killedLauncher)
    ? verifySignature(launcherOnPath)
    : null;
  const signatureReason = signature && signature.status !== 0
    ? signature.stderr.trim().split('\n').pop() || (signature.status === null ? 'codesign did not run' : `exit ${signature.status}`)
    : null;
  const signatureRejected = signature !== null && signature.status !== null && signature.status !== 0;
  const plainBunVersion = bunVersion?.replace(/^v/, '') ?? null;
  const bunUpgradeFirst = plainBunVersion !== null && !bunVersionHonoursMacosSignatureFix(plainBunVersion)
    ? `run \`bun upgrade\` first (Bun ${plainBunVersion} builds a launcher macOS 27 rejects; ${MINIMUM_BUN_VERSION_FOR_SIGNED_LAUNCHER_ON_DARWIN} or newer does not), then `
    : '';
  if (killedLauncher && signatureRejected) {
    // `npx claude-mem install` rebuilds a killed launcher in place (#5253), so
    // nothing needs moving.
    return {
      name,
      status: 'fail',
      detail: `${launcherOnPath} was killed by ${signal} before it answered --version and fails codesign --verify --strict (${signatureReason}); macOS 27 kills a launcher whose signature it rejects. ${bunUpgradeFirst}${reinstallHint}, which rebuilds it`,
      required: true,
    };
  }
  if (printedProtocol !== null && signatureRejected) {
    // The installer keeps a launcher that answers the current protocol or a
    // newer one, so that one has to be moved aside before it is rebuilt; an
    // older protocol is rebuilt on its own.
    const rebuildHint = printedProtocol >= expectedProtocol ? `move it aside, then ${reinstallHint}` : reinstallHint;
    return {
      name,
      status: 'warn',
      detail: `${launcherOnPath} runs (protocol ${printedProtocol}) but fails codesign --verify --strict (${signatureReason}); macOS 27 will kill it. ${bunUpgradeFirst}${rebuildHint}`,
      required: true,
    };
  }
  if (printedProtocol === null) {
    return {
      name,
      status: 'fail',
      detail: `${launcherOnPath} did not report a launcher protocol (--version ${probeFailure}); ${reinstallHint}`,
      required: true,
    };
  }
  if (printedProtocol !== expectedProtocol) {
    return {
      name,
      status: 'warn',
      detail: `${launcherOnPath} speaks protocol ${printedProtocol}, expected ${expectedProtocol}; ${reinstallHint}`,
      required: true,
    };
  }
  const detail = `${launcherOnPath} (protocol ${printedProtocol}, --version ${roundTripMilliseconds} ms)`;
  if (signatureReason !== null) {
    return { name, status: 'warn', detail: `${detail}; could not check its code signature (${signatureReason})`, required: true };
  }
  return { name, status: 'ok', detail, required: true };
}

/** A manual MCP server or marketplace plugin works without the global
 * lifecycle hooks. Check either installation, respecting explicit opt-outs. */
function usesCodexMemory(config: string): boolean {
  const installs = new Map<string, boolean>();
  for (const { path, value } of tomlConfigPaths(config, 3)) {
    const [section, name, key] = path;
    if (!name || !(section === 'mcp_servers' && name === 'claude-mem'
      || section === 'plugins' && name.startsWith('claude-mem@'))) continue;
    if (!installs.has(name)) installs.set(name, true);
    if (path.length === 3 && key === 'enabled' && value !== undefined) installs.set(name, value !== 'false');
  }
  return [...installs.values()].some(Boolean);
}

export function codexHooksCheck(options: {
  codexHome: string;
  hookDefinitionsPath?: string;
  launcherPath: string;
  platform?: NodeJS.Platform;
  expectedProtocol?: number;
}): CheckResult | null {
  const name = 'Codex hooks';
  const configPath = join(options.codexHome, 'config.toml');
  try {
    if (!usesCodexMemory(readFileSync(configPath, 'utf-8'))) return null;
  } catch {
    return null;
  }
  const warn = (detail: string): CheckResult => ({
    name, status: 'warn', required: false,
    detail: `${detail} — run \`npx claude-mem install --ide codex-cli\``,
  });
  if (!options.hookDefinitionsPath || !existsSync(options.hookDefinitionsPath)) {
    return warn('Missing global Codex lifecycle hook definitions. MCP alone does not capture chats');
  }
  try {
    const hooks = registerCodexUserHooks({ ...options, hookDefinitionsPath: options.hookDefinitionsPath, dryRun: true });
    if (hooks.changed) {
      return warn(`Global Codex lifecycle hooks are missing or out of date in ${hooks.hooksPath}. Codex chats are not being captured`);
    }
    // The registered hooks match, so they name exactly this launcher. A
    // missing launcher fails every Codex hook until it is reinstalled.
    if (!existsSync(options.launcherPath)) {
      return warn(`The hooks in ${hooks.hooksPath} run ${options.launcherPath}, which is missing. Codex chats are not being captured`);
    }
    if (options.expectedProtocol !== undefined) {
      const printedProtocol = probeLauncherVersion(options.launcherPath).protocol;
      if (printedProtocol !== null && printedProtocol !== options.expectedProtocol) {
        return warn(
          `The hooks in ${hooks.hooksPath} run ${options.launcherPath}, which speaks protocol ${printedProtocol}; the installed plugin expects ${options.expectedProtocol}. The next Codex session refreshes it; until then teammates can capture differently`,
        );
      }
    }
    return {
      name,
      status: 'ok',
      detail: `${hooks.hookCount} registered in ${hooks.hooksPath}; Codex runs them once you approve them (check with /hooks in Codex)`,
      required: false,
    };
  } catch (error: unknown) {
    return warn(error instanceof Error ? error.message : String(error));
  }
}

/** Warn when a Codex or Antigravity plugin copy is older than the installed plugin; says nothing when no install resolves. */
export function agentPluginCopyChecks(options: {
  codexHome: string;
  installedVersion: string | null;
  antigravityManifestPath?: string;
}): CheckResult[] {
  if (!options.installedVersion) return [];
  const checks: CheckResult[] = [];
  const latestCodex = readInstalledCodexPluginVersions(options.codexHome)
    .sort(compareNpxVersionsDescending)[0];
  if (latestCodex && compareNpxVersionsDescending(latestCodex, options.installedVersion) > 0) {
    checks.push({
      name: 'Codex plugin',
      status: 'warn',
      required: false,
      detail: `Plugin copy is ${latestCodex}, older than the installed ${options.installedVersion} — run \`npx claude-mem install --ide codex-cli\``,
    });
  }
  const antigravityVersion = readInstalledAntigravityPluginVersion(options.antigravityManifestPath);
  if (antigravityVersion && compareNpxVersionsDescending(antigravityVersion, options.installedVersion) > 0) {
    checks.push({
      name: 'Antigravity plugin',
      status: 'warn',
      required: false,
      detail: `Plugin copy is ${antigravityVersion}, older than the installed ${options.installedVersion} — run \`npx claude-mem install --ide antigravity\``,
    });
  }
  return checks;
}

/** Where the auto-update row reads from in production and in tests. */
export interface AutoUpdateDoctorSources {
  now: number;
  /**
   * The worker check's gates 1 and 2 (auto-update-check.ts
   * readAutoUpdateSwitches) as doctor's own environment reads them, used only
   * while the worker has recorded no decision. Throws AutoUpdateCheckError
   * when a file they read cannot be read.
   */
  readSwitches: () => AutoUpdateSwitchesRead;
  /** Claude Code's settings files, read with the worker's reader, for the extraKnownMarketplaces declaration in force. Throws on a managed settings file Claude Code refuses to start with. */
  readClaudeCodeSettingsEnv: () => ClaudeCodeSettingsEnvRead;
  /** Claude Code's plugin records, read with the worker's reader, for known_marketplaces.json. */
  readClaudeCodePluginState: () => ClaudeCodePluginState;
  /** The version the install resolves to (worker-utils.ts resolvePluginRoot), null when nothing resolves. */
  installedVersion: string | null;
  statePath: string;
  /** auto-update-state-file.ts readAutoUpdateStateFile: reads without writing or logging; throws on a read error other than a missing file. */
  readStateFile: (statePath: string) => AutoUpdateStateFileRead;
  /** auto-update-install-shape.ts readClaudeMemInstallShape on the install, the checks the SessionStart notice makes. */
  readInstallShape: () => ClaudeMemInstallShape;
  /** process-registry.ts isPidAlive. */
  isProcessAlive: (pid: number) => boolean;
  /** How an instant is shown: toLocaleString, as the Backups row shows its last snapshot. */
  formatTime: (epochMs: number) => string;
}

/**
 * The production sources: the same readers the worker's tick uses
 * (auto-update-switch-readers.ts), with this process's environment, the plugin
 * root doctor already resolved, the state file in the data dir, and the
 * install's shape read where the installer writes it.
 */
export function autoUpdateDoctorSources(pluginRoot: PluginRootResolution | null): AutoUpdateDoctorSources {
  const readers = productionAutoUpdateSwitchReaders({ env: process.env, resolvePluginRoot: () => pluginRoot });
  return {
    now: Date.now(),
    readSwitches: () => readAutoUpdateSwitches(readers),
    readClaudeCodeSettingsEnv: readers.readClaudeCodeSettingsEnv,
    readClaudeCodePluginState: readers.readClaudeCodePluginState,
    installedVersion: pluginRoot?.version ?? null,
    statePath: autoUpdateStatePath(),
    readStateFile: readAutoUpdateStateFile,
    readInstallShape: () => readClaudeMemInstallShape({ installedPluginsPath: installedPluginsPath(), marketplaceDirectory: marketplaceDirectory() }),
    isProcessAlive: isPidAlive,
    formatTime: (epochMs) => new Date(epochMs).toLocaleString(),
  };
}

/**
 * The "Auto-update" row. Its first line is the takeaway; each line after it
 * is one fact:
 *  - on, or off and why, as the worker last decided it (the state file's
 *    lastDecision), and once the attempt its `apply` started has ended, how
 *    it ended: doctor runs in a terminal whose environment can differ from
 *    the worker's, so it works the status out itself, with the worker
 *    check's own gates 1 and 2, only while the worker has recorded none, and
 *    says so;
 *  - the installed version, the promoted version last seen, the last check;
 *  - the last attempt and its stage, an optional manual retry for the current
 *    promotion, and whether a worker has since shown the install works;
 *    an attempt in flight;
 *  - Claude Code's own background update of claude-mem's marketplace as
 *    Claude Code reads it now, and what claude-mem last did with it;
 *  - with no state file, that no check has run here yet.
 * It warns only when the person needs to act: an automatic update may have
 * left the install not working (the case the SessionStart notice reports,
 * with the same fix line: auto-update-state-file.ts autoUpdateBrokenInstall),
 * or the last check failed while the updater is on. A failed attempt is
 * information, with its stage: the installed version still works. Read-only,
 * and never required: the install's own rows say whether it works. Exported
 * for tests.
 */
export function autoUpdateCheck(sources: AutoUpdateDoctorSources): CheckResult {
  const name = 'Auto-update';
  const time = sources.formatTime;
  const unreadable: string[] = [];

  let stateFile: AutoUpdateStateFileRead | null = null;
  try {
    stateFile = sources.readStateFile(sources.statePath);
    if (stateFile.problem !== null) unreadable.push(capitalizeFirst(describeAutoUpdateStateFileProblem(sources.statePath, stateFile.problem)));
  } catch (error: unknown) {
    unreadable.push(`Cannot read ${sources.statePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const state = stateFile?.state ?? null;
  const status = autoUpdateStatus(state, sources);

  const broken = state === null ? null : autoUpdateBrokenInstall(state, sources.now, sources.isProcessAlive, () => {
    const shape = sources.readInstallShape();
    if (shape.kind === 'registration-unreadable') unreadable.push(`Cannot check the install for an interrupted update: ${shape.problem}`);
    return shape;
  });
  // A future retry is a scheduled action, not an unexplained failure: the
  // warning says when it runs, and a due retry (or an updater that is off)
  // shows no stale time.
  const rawRetryAt = state?.networkRetryAt ?? null;
  const retryAt = rawRetryAt === null ? null : clampRetryAt(rawRetryAt, sources.now);
  const retryIsAhead = retryAt !== null && retryAt > sources.now;
  const retrySuffix = retryIsAhead ? ` Retrying at ${time(retryAt)}.` : '';
  const warnings: string[] = [];
  if (broken !== null) warnings.push(`claude-mem may not work: ${describeAutoUpdateBrokenInstall(broken)}`);
  if (status.updaterOn && state?.lastCheckError) warnings.push(`The last update check failed: ${state.lastCheckError.message}${retrySuffix}`);

  const lines = [...warnings, status.line, ...unreadable, `Installed: ${sources.installedVersion ?? 'none found'}`];
  if (stateFile !== null && !stateFile.exists) {
    lines.push('No auto-update check has run on this machine yet. An install from before the first release with auto-update needs one `npx claude-mem update` by hand.');
  } else if (state !== null) {
    lines.push(`Promoted: ${state.lastSeenPromotedVersion ?? 'not seen yet'}`);
    lines.push(`Last check: ${state.lastNetworkCheckAt === null ? 'never' : time(state.lastNetworkCheckAt)}`);
    if (status.updaterOn && retryAt !== null && retryAt > sources.now) {
      lines.push(`Next retry: ${time(retryAt)}`);
    }
    lines.push(state.lastAttemptOutcome === null ? 'Last update: none yet' : `Last update: ${describeLastAttempt(state.lastAttemptOutcome, time)}`);
    if (state.inFlightAttempt !== null) lines.push(describeAttemptInFlight(state.inFlightAttempt, sources));
  }
  lines.push(describeClaudeCodeBackgroundUpdate(state, sources));
  const lastAttempt = state?.lastAttemptOutcome;
  if (broken !== null) {
    lines.push(autoUpdateFixInstruction(broken.fix, targetVersionOf(broken)));
  } else if (
    state?.inFlightAttempt === null &&
    lastAttempt?.result === 'failed' &&
    lastAttempt.failureStage === AUTO_UPDATE_SUPERVISOR_NEVER_STARTED_STAGE &&
    lastAttempt.previousVersion === sources.installedVersion &&
    lastAttempt.targetVersion === state.lastSeenPromotedVersion
  ) {
    const command = lastAttempt.fixCommand ?? autoUpdateFixCommand(lastAttempt.targetVersion);
    lines.push(`To retry the update manually, run \`${command}\`.`);
  }

  return { name, status: warnings.length > 0 ? 'warn' : 'ok', detail: lines.join('\n'), required: false };
}

/**
 * The status line: the worker's last recorded decision, or, while there is
 * none, what gates 1 and 2 read in doctor's own environment, said to be that.
 * After an `apply` with no attempt in flight, it is how that attempt ended:
 * the worker records `apply` before it launches the attempt
 * (auto-update-check.ts gate 9) and records no other decision until its next
 * tick, while the supervisor replaces the attempt in flight with its outcome
 * (auto-update-apply.ts), so "installing" would outlast the install.
 * updaterOn is null when the status cannot be read.
 */
function autoUpdateStatus(state: AutoUpdateState | null, sources: AutoUpdateDoctorSources): { line: string; updaterOn: boolean | null } {
  const recorded = state?.lastDecision ?? null;
  if (state !== null && recorded !== null) {
    const updaterOn = !AUTO_UPDATE_OFF_DECISIONS.has(recorded.decision);
    const endedAttempt = recorded.decision === 'apply' && state.inFlightAttempt === null ? state.lastAttemptOutcome : null;
    if (endedAttempt !== null) return { updaterOn, line: `On: ${describeEndedAttempt(endedAttempt, sources.formatTime)}` };
    return { updaterOn, line: `${updaterOn ? 'On' : 'Off'}: ${recorded.reason} (the worker's decision at ${sources.formatTime(recorded.decidedAt)})` };
  }
  const workedOutHere = '(worked out by doctor, because the worker has not recorded a decision yet; its environment can differ from this terminal\'s)';
  let switches: AutoUpdateSwitchesRead;
  try {
    switches = sources.readSwitches();
  } catch (error: unknown) {
    // The worker's tick stops at the same stage every hour, so nothing updates until the file is fixed.
    const cause = error instanceof AutoUpdateCheckError && error.cause !== undefined ? error.cause : error;
    return { updaterOn: null, line: `Off until this is fixed: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  if (switches.kind === 'off') return { updaterOn: false, line: `Off: ${describeAutoUpdateDecision(switches.decision)} ${workedOutHere}` };
  return { updaterOn: true, line: `On ${workedOutHere}` };
}

/** How the attempt the worker's `apply` started ended: updated to its target, or not completed, with its result and stage. */
function describeEndedAttempt(outcome: AutoUpdateAttemptOutcome, time: (epochMs: number) => string): string {
  if (outcome.result === 'applied') return `updated to ${outcome.targetVersion} at ${time(outcome.finishedAt)}`;
  return `the last update to ${outcome.targetVersion} did not complete (${describeAttemptEnding(outcome, time)})`;
}

/** The last attempt: its versions, result and stage, when it ended, and whether a worker has since shown the install works. */
function describeLastAttempt(outcome: AutoUpdateAttemptOutcome, time: (epochMs: number) => string): string {
  return `${outcome.previousVersion} → ${outcome.targetVersion}, ${describeAttemptEnding(outcome, time)}${describeResolution(outcome, time)}`;
}

/** An attempt's result, its stage when it failed, and when it ended: "failed at installer-exit, <time>". */
function describeAttemptEnding(outcome: AutoUpdateAttemptOutcome, time: (epochMs: number) => string): string {
  const stage = outcome.failureStage ? ` at ${outcome.failureStage}` : '';
  return `${outcome.result}${stage}, ${time(outcome.finishedAt)}`;
}

/** How a failure was resolved, when it was: a worker on a version that finished starting since. */
function describeResolution(resolved: { resolvedAt?: number; resolvedWithWorkerVersion?: string }, time: (epochMs: number) => string): string {
  if (resolved.resolvedAt === undefined) return '';
  return resolved.resolvedWithWorkerVersion === undefined
    ? `; fixed at ${time(resolved.resolvedAt)}`
    : `; fixed: a worker on ${resolved.resolvedWithWorkerVersion} finished starting at ${time(resolved.resolvedAt)}`;
}

function describeAttemptInFlight(attempt: AutoUpdateInFlightAttempt, sources: AutoUpdateDoctorSources): string {
  const versions = `${attempt.previousVersion} → ${attempt.targetVersion}, started ${sources.formatTime(attempt.startedAt)}`;
  const reading = readInFlightAttempt(attempt, sources.now, sources.isProcessAlive);
  if (reading === 'running') return `In progress: ${versions}`;
  if (reading === 'never-started') return `Never started: ${versions}; the worker records it at its next check`;
  if (reading === 'interrupted') return `Interrupted: ${versions}; the worker records how it ended at its next check`;
  return `Interrupted: ${versions}${describeResolution(attempt, sources.formatTime)}`;
}

/**
 * Claude Code's own background update of the thedotmack marketplace, as
 * Claude Code reads it now (auto-update-check.ts
 * claudeCodeBackgroundUpdateSetting, over the worker's readers), and what
 * claude-mem last did with it.
 */
function describeClaudeCodeBackgroundUpdate(state: AutoUpdateState | null, sources: AutoUpdateDoctorSources): string {
  let setting: string;
  try {
    const inForce = claudeCodeBackgroundUpdateSetting(
      sources.readClaudeCodeSettingsEnv().claudeMemMarketplaceDeclarations,
      sources.readClaudeCodePluginState().knownMarketplaces,
    );
    setting = inForce.kind === 'set'
      ? `${inForce.on ? 'on' : 'off'} (set in ${inForce.setIn})`
      : inForce.kind === 'off-by-default' ? `off (${inForce.why})` : `cannot be read (${inForce.problem})`;
  } catch (error: unknown) {
    setting = `cannot be read (${error instanceof Error ? error.message : String(error)})`;
  }
  const lastAction = state === null
    ? ''
    : state.claudeCodeBackgroundUpdateLeftOnReason !== null
      ? `; claude-mem left it on: ${state.claudeCodeBackgroundUpdateLeftOnReason}`
      : state.claudeCodeBackgroundUpdateTurnedOffAt !== null
        ? `; claude-mem turned it off at ${sources.formatTime(state.claudeCodeBackgroundUpdateTurnedOffAt)}`
        : '; claude-mem has not changed it';
  return `Claude Code's background update: ${setting}${lastAction}`;
}

function capitalizeFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The "Claude Code version" row. Warns below the exec-form minimum, because an
 * older Claude Code ignores the hooks' `args` and runs bare `claude-mem`,
 * which captures nothing. Not required: a missing or unparseable version
 * passes silently. Exported for tests.
 */
export function claudeCodeVersionCheck(detectedClaudeCodeVersion: string | undefined): CheckResult {
  const name = 'Claude Code version';
  const tooOldWarning = claudeCodeVersionTooOldWarning(detectedClaudeCodeVersion);
  if (tooOldWarning) return { name, status: 'warn', detail: tooOldWarning, required: false };
  return {
    name,
    status: 'ok',
    detail: detectedClaudeCodeVersion
      ? `${detectedClaudeCodeVersion} (hooks need ${MINIMUM_CLAUDE_CODE_VERSION_FOR_EXEC_FORM_HOOKS}+)`
      : 'not detected (claude not on PATH)',
    required: false,
  };
}

export interface OpenAICompatCheckStatus {
  hasEndpoint: boolean;
  hasModel: boolean;
  hasKey: boolean;
  keyWithheld?: boolean;
  requiresKey: boolean;
  /** The operator chose `none`; the provider stays selected but sends nothing. */
  defaultDisabled?: boolean;
  /** With `none`, this is the host id the worker still sends on, when there is one. */
  hostServedModel?: string;
  endpointUrl?: string;
  model?: string;
  /** Active named profile from CLAUDE_MEM_OPENAI_COMPAT_PROFILES, when one resolved. */
  profileName?: string;
  /** Resolved same-endpoint fallback models for the active named profile (names only, never credentials). */
  fallbackModels?: readonly string[];
  /** Aggregated parser or selector warning when the primary profile did not resolve cleanly. */
  profileWarning?: string;
}

export interface DoctorOpenRouterCheckState {
  endpointClass: OpenRouterEndpointClass;
  hasKey: boolean;
  keyWithheld: boolean;
}

export interface DoctorOpenAICompatKeysResult {
  keys: string[];
  hasKey: boolean;
  keyWithheld: boolean;
}

function trimmedDoctorSetting(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Resolve OpenRouter endpoint class, key availability, and cmem key-lock
 * withholding using the same rules as `resolveOpenRouterConfig` without disk I/O.
 */
export function resolveDoctorOpenRouterCheckState(
  persistedSettings: Partial<Record<keyof SettingsDefaults, unknown>>,
  resolvedSettings: Partial<Record<keyof SettingsDefaults, unknown>>,
  env: NodeJS.ProcessEnv = process.env,
  getCred: typeof getCredential = getCredential,
): DoctorOpenRouterCheckState {
  const persistedBaseUrl = trimmedDoctorSetting(persistedSettings.CLAUDE_MEM_OPENROUTER_BASE_URL);
  const hasBaseOverride = Object.prototype.hasOwnProperty.call(env, 'CLAUDE_MEM_OPENROUTER_BASE_URL');
  const lockPersistedCmemTuple = isPersistedCmemTupleLocked(persistedSettings.CLAUDE_MEM_OPENROUTER_BASE_URL, env);

  const baseUrl = resolveEffectiveOpenRouterBaseUrl(
    persistedSettings.CLAUDE_MEM_OPENROUTER_BASE_URL,
    resolvedSettings.CLAUDE_MEM_OPENROUTER_BASE_URL,
    env,
  );
  const endpointClass = configuredOpenRouterEndpointClass(baseUrl);
  const detachPersistedCmemTuple = isCmemGatewayUrl(persistedBaseUrl)
    && hasBaseOverride
    && !isCmemGatewayUrl(baseUrl);

  const persistedKey = trimmedDoctorSetting(persistedSettings.CLAUDE_MEM_OPENROUTER_API_KEY);
  const configuredKey = trimmedDoctorSetting(resolvedSettings.CLAUDE_MEM_OPENROUTER_API_KEY);
  const explicitKey = Object.prototype.hasOwnProperty.call(env, 'CLAUDE_MEM_OPENROUTER_API_KEY')
    ? trimmedDoctorSetting(env.CLAUDE_MEM_OPENROUTER_API_KEY)
    : '';
  const apiKey = lockPersistedCmemTuple
    ? persistedKey
    : detachPersistedCmemTuple
      ? explicitKey || getCred('OPENROUTER_API_KEY') || ''
      : configuredKey || getCred('OPENROUTER_API_KEY') || '';

  const apiUrl = resolveOpenRouterChatCompletionsUrl(baseUrl);
  if (isCmemGatewayUrl(apiUrl)) {
    const rawKeys = apiKey ? [apiKey] : [];
    const allowedKeys = keysForEndpoint(apiUrl, rawKeys);
    return {
      endpointClass,
      hasKey: allowedKeys.length > 0,
      keyWithheld: rawKeys.length > 0 && allowedKeys.length === 0,
    };
  }

  if (apiKey && keysForEndpoint(apiUrl, [apiKey]).length === 0) {
    return { endpointClass, hasKey: false, keyWithheld: true };
  }

  const extraKeys = Object.prototype.hasOwnProperty.call(env, 'CLAUDE_MEM_OPENROUTER_API_KEYS')
    ? trimmedDoctorSetting(env.CLAUDE_MEM_OPENROUTER_API_KEYS)
    : trimmedDoctorSetting(resolvedSettings.CLAUDE_MEM_OPENROUTER_API_KEYS) || getCred('OPENROUTER_API_KEYS') || '';
  const rawKeys = buildKeyPool(apiKey, extraKeys);
  const allowedKeys = keysForEndpoint(apiUrl, rawKeys);
  return {
    endpointClass,
    hasKey: allowedKeys.length > 0,
    keyWithheld: rawKeys.length > 0 && allowedKeys.length === 0,
  };
}

/**
 * Filter configured openai-compatible keys against the cmem key lock so doctor
 * detects withheld `cm_pro_` keys on third-party endpoints.
 */
export function resolveDoctorOpenAICompatKeys(
  compatApiUrl: string,
  rawKeys: readonly string[],
): DoctorOpenAICompatKeysResult {
  const keys = keysForEndpoint(compatApiUrl, rawKeys);
  return {
    keys,
    hasKey: keys.length > 0,
    keyWithheld: rawKeys.length > 0 && keys.length === 0,
  };
}

export interface ObserverProviderCheckOptions {
  provider?: string;
  claudeDetected: boolean;
  /** Set when the observer has no login to run on (findClaudeObserverGap). */
  claudeSignedOut?: ClaudeObserverGap;
  detectedClaudeVersion?: string;
  configuredClaudePath?: string;
  codexDetected: boolean;
  codexOnPath?: boolean;
  codexPath?: string | null;
  configuredCodexPath?: string;
  agyDetected?: boolean;
  agyPath?: string | null;
  configuredAgyPath?: string;
  hasOpenRouterKey?: boolean;
  openrouterEndpointClass?: OpenRouterEndpointClass;
  openrouterKeyWithheld?: boolean;
  hasGeminiKey?: boolean;
  openaiCompat?: OpenAICompatCheckStatus;
}

/**
 * Validates that the configured observer provider has its required CLI executable
 * or API credentials available (#5359). When the default or configured provider
 * is `claude` but Claude CLI is missing while Codex CLI is installed, informs the
 * user that switching to `codex` is available so memory generation works.
 */
export function observerProviderCheck(options: ObserverProviderCheckOptions): CheckResult {
  const name = 'Observer provider';
  const provider = (options.provider?.trim() || 'claude').toLowerCase();

  if (provider === 'claude') {
    if (options.claudeDetected && options.claudeSignedOut) {
      return { name, status: 'warn', detail: signedOutObserverDetail(options.claudeSignedOut), required: false };
    }

    if (options.claudeDetected) {
      const versionInfo = options.detectedClaudeVersion ? ` (Claude Code v${options.detectedClaudeVersion})` : '';
      return {
        name,
        status: 'ok',
        detail: `claude${versionInfo}`,
        required: false,
      };
    }

    if (options.codexDetected) {
      const switchHint = options.codexOnPath || !options.codexPath
        ? 'set CLAUDE_MEM_PROVIDER to codex in ~/.claude-mem/settings.json'
        : `set CLAUDE_MEM_PROVIDER to codex and CLAUDE_MEM_CODEX_PATH to "${options.codexPath}" in ~/.claude-mem/settings.json`;
      return {
        name,
        status: 'warn',
        detail: `claude configured, but Claude CLI not found on PATH or at CLAUDE_CODE_PATH. Codex CLI is available — ${switchHint} to enable observation generation`,
        required: false,
      };
    }

    return {
      name,
      status: 'warn',
      detail: `claude configured, but Claude CLI not found on PATH or at CLAUDE_CODE_PATH; observation generation will be paused until installed`,
      required: false,
    };
  }

  if (provider === 'codex') {
    const isCustomPath = Boolean(options.configuredCodexPath && options.configuredCodexPath !== 'codex');
    if (isCustomPath) {
      if (options.codexDetected) {
        return {
          name,
          status: 'ok',
          detail: `codex (${options.codexPath || options.configuredCodexPath})`,
          required: false,
        };
      }
      return {
        name,
        status: 'warn',
        detail: options.configuredCodexPath!.startsWith('~')
          ? `codex configured, but CLAUDE_MEM_CODEX_PATH "${options.configuredCodexPath}" starts with ~, which the worker does not expand; use an absolute path`
          : `codex configured, but CLAUDE_MEM_CODEX_PATH "${options.configuredCodexPath}" is missing or not executable; observation generation will be paused until installed`,
        required: false,
      };
    }

    if (options.codexOnPath) {
      return {
        name,
        status: 'ok',
        detail: 'codex (Codex CLI available)',
        required: false,
      };
    }

    if (options.codexDetected && options.codexPath) {
      return {
        name,
        status: 'warn',
        detail: `codex configured, but codex is not on PATH. Found at ${options.codexPath} — set CLAUDE_MEM_CODEX_PATH to "${options.codexPath}" in ~/.claude-mem/settings.json`,
        required: false,
      };
    }

    return {
      name,
      status: 'warn',
      detail: `codex configured, but Codex CLI not found on PATH or at CLAUDE_MEM_CODEX_PATH; observation generation will be paused until installed`,
      required: false,
    };
  }

  if (provider === 'agy-cli') {
    const isCustomPath = Boolean(options.configuredAgyPath && options.configuredAgyPath !== 'agy');
    if (isCustomPath) {
      if (options.agyDetected) {
        return {
          name,
          status: 'ok',
          detail: `agy-cli (${options.agyPath || options.configuredAgyPath})`,
          required: false,
        };
      }
      return {
        name,
        status: 'warn',
        detail: options.configuredAgyPath!.startsWith('~')
          ? `agy-cli configured, but CLAUDE_MEM_AGY_CLI_PATH "${options.configuredAgyPath}" starts with ~, which the worker does not expand; use an absolute path`
          : `agy-cli configured, but CLAUDE_MEM_AGY_CLI_PATH "${options.configuredAgyPath}" is missing or not executable; observation generation will be paused until installed`,
        required: false,
      };
    }

    if (options.agyDetected) {
      return {
        name,
        status: 'ok',
        detail: options.agyPath ? `agy-cli (${options.agyPath})` : 'agy-cli (Antigravity CLI available)',
        required: false,
      };
    }

    return {
      name,
      status: 'warn',
      detail: `agy-cli configured, but Antigravity CLI (agy) not found on PATH or at CLAUDE_MEM_AGY_CLI_PATH; observation generation will be paused until installed`,
      required: false,
    };
  }

  if (provider === 'openrouter') {
    const endpointLabel = openRouterEndpointLabel(options.openrouterEndpointClass ?? 'openrouter');
    if (options.hasOpenRouterKey) {
      return {
        name,
        status: 'ok',
        detail: `openrouter (API key configured, endpoint: ${endpointLabel})`,
        required: false,
      };
    }
    if (options.openrouterKeyWithheld) {
      return {
        name,
        status: 'warn',
        detail: `openrouter configured (endpoint: ${endpointLabel}), but the configured API key was withheld by the cmem.ai key lock (cm_pro_ keys only go to cmem.ai, and cmem.ai only accepts cm_pro_ keys)`,
        required: false,
      };
    }
    return {
      name,
      status: 'warn',
      detail: `openrouter configured (endpoint: ${endpointLabel}), but no API key configured (set CLAUDE_MEM_OPENROUTER_API_KEY in settings.json or OPENROUTER_API_KEY in .env)`,
      required: false,
    };
  }

  if (provider === 'gemini') {
    if (options.hasGeminiKey) {
      return {
        name,
        status: 'ok',
        detail: 'gemini (API key configured)',
        required: false,
      };
    }
    return {
      name,
      status: 'warn',
      detail: 'gemini configured, but no API key configured (set CLAUDE_MEM_GEMINI_API_KEY in settings.json or GEMINI_API_KEY in .env)',
      required: false,
    };
  }

  if (provider === 'openai-compatible') {
    const compat = options.openaiCompat;
    const profileWarning = compat?.profileWarning ? `\n${compat.profileWarning}` : '';
    if (!compat || !compat.hasEndpoint) {
      return {
        name,
        status: 'warn',
        detail: `openai-compatible configured, but no endpoint URL or preset is set (set CLAUDE_MEM_OPENAI_COMPAT_BASE_URL or CLAUDE_MEM_OPENAI_COMPAT_PRESET in settings.json)${profileWarning}`,
        required: false,
      };
    }
    const missingKeyDetail = (compat.keyWithheld
      ? 'openai-compatible configured, but the configured cm_pro_ key was withheld by the cmem.ai key lock (a cm_pro_ key cannot be sent to a third-party openai-compatible endpoint; set CLAUDE_MEM_OPENAI_COMPAT_API_KEY in settings.json or OPENAI_COMPAT_API_KEY in .env)'
      : 'openai-compatible configured, but required API key is missing (set CLAUDE_MEM_OPENAI_COMPAT_API_KEY in settings.json or OPENAI_COMPAT_API_KEY in .env)') + profileWarning;
    if (!compat.hasModel) {
      // `none` removes only implicit defaults. A usable host id is still sent
      // by the worker, but not without the endpoint's credentials.
      if (compat.requiresKey && !compat.hasKey) {
        return { name, status: 'warn', detail: missingKeyDetail, required: false };
      }
      if (compat.defaultDisabled && compat.hostServedModel) {
        return {
          name,
          status: 'ok',
          detail: `openai-compatible (${compat.hostServedModel} via ${compat.endpointUrl || 'configured endpoint'}, from the host model)${profileWarning}`,
          required: false,
        };
      }
      return {
        name,
        status: 'warn',
        detail: (compat.defaultDisabled
          ? 'openai-compatible configured, but CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL=none disables the implicit default; the provider stays selected and stops without sending (set CLAUDE_MEM_OPENAI_COMPAT_MODEL in settings.json to capture with this endpoint)'
          : 'openai-compatible configured, but no model is configured (set CLAUDE_MEM_OPENAI_COMPAT_MODEL in settings.json)') + profileWarning,
        required: false,
      };
    }
    if (compat.requiresKey && !compat.hasKey) {
      return { name, status: 'warn', detail: missingKeyDetail, required: false };
    }
    const fallbackSuffix = compat.fallbackModels && compat.fallbackModels.length > 0
      ? `, fallbacks: ${compat.fallbackModels.join(', ')}`
      : '';
    return {
      name,
      status: 'ok',
      detail: (compat.profileName
        ? `openai-compatible (profile: ${compat.profileName}, ${compat.model}${fallbackSuffix} via ${compat.endpointUrl || 'configured endpoint'})`
        : `openai-compatible (${compat.model}${fallbackSuffix} via ${compat.endpointUrl || 'configured endpoint'})`) + profileWarning,
      required: false,
    };
  }

  if (provider === 'host') {
    return {
      name,
      status: 'ok',
      detail: 'host',
      required: false,
    };
  }

  return {
    name,
    status: 'warn',
    detail: `Unknown provider "${provider}". Supported providers: claude, codex, openrouter, gemini, openai-compatible, host`,
    required: false,
  };
}

// Why 256 MiB: the worker sets journal_size_limit to 4 MiB
// (SQLITE_JOURNAL_SIZE_LIMIT_BYTES in src/services/sqlite/connection.ts, not
// imported here because it pulls in bun:sqlite and doctor runs under Node) and
// keeps SQLite's default autocheckpoint of 1000 pages x 4 KiB. Measured
// 2026-11-23 on a 6.1 GB database under daily use: the WAL sits at 4.0 MiB.
// 64x that steady state leaves room for one large transaction (an import, a
// migration) and still flags checkpoints that have stopped completing.
export const DATABASE_WAL_STEADY_STATE_BYTES = 4 * 1024 * 1024;
const DATABASE_WAL_WARN_BYTES = 64 * DATABASE_WAL_STEADY_STATE_BYTES;

/**
 * The database file and its WAL sidecars. Reads metadata only: the worker may
 * hold the database open and doctor must never mutate or lock it. A WAL past
 * the warn threshold means a checkpoint has not completed; that is also the
 * state in which Windows refuses to rename the file or its directory, so the
 * row names it before an upgrade rather than leaving it to a failed swap.
 */
export function databaseFileCheck(
  databasePath: string = paths.database(),
  walWarnBytes: number = DATABASE_WAL_WARN_BYTES,
): CheckResult {
  if (!existsSync(databasePath)) {
    return {
      name: 'Database',
      status: 'ok',
      detail: 'not created yet (the worker creates it on first start)',
      required: false,
    };
  }

  let databaseBytes: number;
  try {
    const stats = statSync(databasePath);
    if (!stats.isFile()) {
      return { name: 'Database', status: 'warn', detail: `${databasePath} is not a regular file`, required: false };
    }
    databaseBytes = stats.size;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name: 'Database', status: 'warn', detail: `cannot read ${databasePath}: ${message}`, required: false };
  }

  const walPath = `${databasePath}-wal`;
  const shmPath = `${databasePath}-shm`;
  let walBytes: number | null = null;
  try {
    // The worker may checkpoint and remove the WAL between the exists check
    // and the stat; that is a normal moment, not a report failure.
    if (existsSync(walPath)) walBytes = statSync(walPath).size;
  } catch {
    walBytes = null;
  }
  const shmPresent = existsSync(shmPath);

  const parts = [`${readableBytes(databaseBytes)} database`];
  if (walBytes !== null) parts.push(`${readableBytes(walBytes)} WAL`);
  if (shmPresent) parts.push(walBytes === null ? 'SHM without WAL' : 'SHM present');

  const walWarning = walBytes !== null && walBytes >= walWarnBytes;
  return {
    name: 'Database',
    status: walWarning ? 'warn' : 'ok',
    detail: walWarning
      ? `${parts.join(', ')}; the WAL has not checkpointed (warn at ${readableBytes(walWarnBytes)})`
      : parts.join(', '),
    required: false,
  };
}

type CloudSyncSettings = Pick<SettingsDefaults, 'CLAUDE_MEM_CLOUD_SYNC_TOKEN' | 'CLAUDE_MEM_CLOUD_SYNC_USER_ID' | 'CLAUDE_MEM_CLOUD_SYNC_HUB_URL'>;

/**
 * Cloud Sync as the worker resolves it: the shared configured predicate and
 * hub URL check. Only the hub's host is printed: doctor output gets pasted
 * into public issues, and a URL can carry credentials or a token query.
 */
function describeCloudSync(settings: CloudSyncSettings): { text: string; refused: boolean } {
  if (!isCloudSyncConfigured(settings)) {
    if ((settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL ?? '').trim() === '') return { text: 'Cloud Sync: off', refused: false };
    const missing = (settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN ?? '') === '' ? 'no token' : 'no user id';
    return { text: `Cloud Sync: off (${missing})`, refused: false };
  }
  const hub = checkCloudSyncHubUrl(settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);
  if (hub.refusal) return { text: hub.refusal, refused: true };
  if (hub.url === CANONICAL_CLOUD_SYNC_HUB_URL) return { text: 'Cloud Sync: canonical hub', refused: false };
  return { text: `Cloud Sync: custom hub (${new URL(hub.url).host})`, refused: false };
}

/**
 * Report the settings file a user can actually fix: missing, unreadable or
 * unparsable, plus Cloud Sync as the worker resolves it. A UTF-8 BOM is fine:
 * the loader strips it. Not required: a settings problem must be visible
 * without turning `doctor` into a failing gate for every install.
 */
export function settingsFileCheck(settingsPath: string, settings: CloudSyncSettings): CheckResult {
  const name = 'Settings file';
  if (!existsSync(settingsPath)) {
    return { name, status: 'warn', detail: `not found at ${settingsPath} — defaults apply`, required: false };
  }
  let raw: string;
  try {
    raw = readFileSync(settingsPath, 'utf8');
  } catch (error: unknown) {
    return { name, status: 'fail', detail: `unreadable: ${error instanceof Error ? error.message : String(error)}`, required: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    return { name, status: 'fail', detail: 'not valid JSON — readers fall back to defaults (check for a truncated write)', required: false };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { name, status: 'fail', detail: 'not a JSON object — readers fall back to defaults', required: false };
  }
  const sync = describeCloudSync(settings);
  return { name, status: sync.refused ? 'warn' : 'ok', detail: `valid JSON · ${sync.text}`, required: false };
}

export async function legacyChromaCheck(dataDir: string): Promise<CheckResult | null> {
  const name = 'Legacy Chroma index';
  try {
    const index = await inspectLegacyChroma(dataDir);
    if (!index) return null;
    return {
      name, status: 'warn', required: false,
      detail: `${index.size} at ${index.directory}. To remove it, run \`npx claude-mem cleanup --chroma\``,
    };
  } catch (error) {
    return { name, status: 'warn', required: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function meaningSearchChecks(status: Partial<MeaningSearchStatus> | undefined): CheckResult[] {
  if (!isMeaningSearchState(status?.state) || typeof status.indexed !== 'number' || typeof status.total !== 'number') return [];
  const { state, indexed, total, reason } = status;
  const notice = meaningSearchNotice({ state, indexed, total });
  return [{
    name: 'Search by meaning',
    status: state === 'unavailable' ? 'warn' : 'ok',
    // The failure, or how many records could not be indexed.
    detail: typeof reason === 'string' && reason ? `${notice} ${reason}` : notice,
    required: false,
  }];
}

export function packagesCheck(options: { npmCacheRoot?: string; pluginCacheRoot?: string; measure?: (root: string) => number | null } = {}): CheckResult {
  try {
    const npmCacheRoot = options.npmCacheRoot ?? resolveNpmCacheRoot();
    const npxRoot = join(npmCacheRoot, '_npx');
    const entries = readNpxCacheEntries(npxRoot);
    const pluginRoot = options.pluginCacheRoot ?? pluginCacheRootDirectory();
    const pluginVersions = readCacheVersionDirectories(pluginRoot)
      .filter(isVersionDirectoryName)
      .sort(compareVersionsDescending);

    const deadline = Date.now() + DEFAULT_SIZE_BUDGET_MS;
    const measureOne = (root: string): number | null => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      try {
        return options.measure
          ? options.measure(root)
          : measureDirectoryBytes(root, { timeoutMs: Math.max(1, remaining) });
      } catch {
        return null;
      }
    };

    let npxSize: number | null = null;
    if (entries.length > 0) {
      let total = 0;
      npxSize = 0;
      for (const entry of entries) {
        const measured = measureOne(entry.path);
        if (measured === null) {
          npxSize = null;
          break;
        }
        total += measured;
      }
      if (npxSize !== null) npxSize = total;
    }
    const pluginSize = pluginVersions.length === 0 ? null : measureOne(pluginRoot);

    const lines: string[] = [];
    if (entries.length === 0) {
      lines.push(`npx cache: no claude-mem entries (${npxRoot})`);
    } else {
      const counts = new Map<string, number>();
      for (const entry of entries) counts.set(entry.version, (counts.get(entry.version) ?? 0) + 1);
      const versionSummary = [...counts.keys()]
        .sort(compareVersionsDescending)
        .map(version => (counts.get(version)! > 1 ? `${version} ×${counts.get(version)}` : version))
        .join(', ');
      const sizeLabel = npxSize === null ? 'size unavailable' : readableBytes(npxSize);
      lines.push(`npx cache: ${entries.length} claude-mem ${entries.length === 1 ? 'entry' : 'entries'} (${versionSummary}, ${sizeLabel})`);
    }
    if (pluginVersions.length === 0) {
      lines.push('plugin cache: no versions');
    } else {
      const sizeLabel = pluginSize === null ? 'size unavailable' : readableBytes(pluginSize);
      const noun = pluginVersions.length === 1 ? 'version' : 'versions';
      lines.push(`plugin cache: ${pluginVersions.length} ${noun} (${pluginVersions.join(', ')}, ${sizeLabel})`);
    }
    if (new Set(entries.map(entry => entry.version)).size > DEFAULT_NPX_KEEP_VERSIONS) {
      lines.push('multiple claude-mem versions in the npx cache: run `npx claude-mem prune --npx --dry-run` to preview cleanup.');
    }
    return { name: 'Packages', status: 'ok', detail: lines.join('\n'), required: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { name: 'Packages', status: 'ok', detail: `unavailable (${message})`, required: false };
  }
}

// A successful HTTP probe and an installed CLI do not establish that the
// local observer can save memory. Never relay the ledger's provider output.
function localCaptureCheck(dataDir: string, settings: ObserverCaptureSettings): CheckResult | null {
  if (!isObserverCaptureEnabled(settings)) {
    return {
      name: 'Local memory capture',
      status: 'warn',
      required: false,
      detail: 'CLAUDE_MEM_OBSERVER_ENABLED=false disables new observations and session summaries. Leave it off if intentional.',
    };
  }
  const state = readObserverHealth(join(dataDir, OBSERVER_HEALTH_FILENAME));
  if (!isObserverUnhealthy(state) || !isAuthFailure(state)) return null;

  let action = 'Check account access for the configured observer provider.';
  if (state.lastErrorProvider === 'claude') {
    action = 'Check `claude auth status` and the observer account’s access. If signed out, sign in again.';
    if (state.lastErrorCode === CLAUDE_KEYCHAIN_LOOKUP_FAILED_CODE || state.lastErrorCode === CLAUDE_KEYCHAIN_CONNECTION_LOST_CODE) {
      action = 'Check `claude auth status` and confirm the worker can read your Claude login from the macOS Keychain.';
    } else if (state.lastErrorCode === CLAUDE_LOGIN_UNREADABLE_CODE) {
      action = 'Check `claude auth status` and confirm the worker uses the same Claude profile as your terminal.';
    }
  }
  return {
    name: 'Local memory capture',
    status: 'warn',
    required: false,
    detail: 'Last observer failure was an access refusal. ' + action + ' Verify a new observation after repair. Missed inputs will not replay.',
  };
}

export async function runDoctorCommand(): Promise<void> {
  const checks: CheckResult[] = [];
  const dataDir = resolveDataDir();

  // 1. Bun (required — hooks run on Bun).
  const bunVersion = probeBunVersion();
  checks.push(bunRuntimeCheck(bunVersion));

  // 3. The local database and its WAL sidecars. Informational: the worker owns
  // the file, and a large WAL is a checkpoint that has not run, not corruption.
  checks.push(databaseFileCheck(join(dataDir, DB_FILENAME)));
  const legacyIndex = await legacyChromaCheck(dataDir);
  if (legacyIndex) checks.push(legacyIndex);

  // 3. Plugin installed: the root the worker spawns from (the shared
  // resolveWorkerScript() oracle — cache, marketplace, or dev checkout), with
  // its version and dependency completeness.
  const pluginRoot = resolvePluginRoot();
  const installed = pluginRoot !== null;
  checks.push(pluginRootCheck(pluginRoot));

  // 3a. A leftover pre-12.4.7 shell alias shadows the launcher (#6228).
  checks.push(legacyAliasCheck(findLegacyClaudeMemAlias()));

  // 3b. tree-sitter CLI at that root: smart_search and smart_outline shell out
  // to it, and installs suppress the script that downloads it (#2910).
  if (pluginRoot) checks.push(await treeSitterCliCheck(pluginRoot.root));

  // 3c. The on-PATH `claude-mem` hook launcher (plan-17 #3605).
  const expectedLauncherProtocol = expectedProtocolOrPackage(pluginRoot?.root ?? null);
  checks.push(hookLauncherCheck(
    currentLauncherHostEnvironment(),
    process.argv[1],
    verifyLauncherSignature,
    bunVersion,
    readLauncherMode,
    expectedLauncherProtocol,
  ));

  // 3c-2. Codex runs the same launcher from the user's own hooks.json.
  const doctorCodexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const codexHooks = codexHooksCheck({
    codexHome: doctorCodexHome,
    hookDefinitionsPath: pluginRoot ? join(pluginRoot.root, 'hooks', 'codex-hooks.json') : undefined,
    launcherPath: resolveLauncherBinaryPath(currentLauncherHostEnvironment()),
    expectedProtocol: pluginRoot ? expectedLauncherProtocol : undefined,
  });
  if (codexHooks) checks.push(codexHooks);

  // 3c-3. An agent's plugin copy can be older than the install. Compare with the install, not with the npx package
  // running doctor, which can be newer.
  checks.push(...agentPluginCopyChecks({ codexHome: doctorCodexHome, installedVersion: pluginRoot?.version ?? null }));

  // Settings are read once for the remaining rows; readOnly keeps doctor from
  // seeding or migrating the file.
  const persistedDoctorSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true });
  const doctorSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  checks.push(settingsFileCheck(USER_SETTINGS_PATH, doctorSettings));
  const compatEffective = resolveOpenAICompatEffectiveEndpoint(doctorSettings);
  const compatPreset = compatEffective.preset;
  const compatConfiguredModel = compatEffective.model;
  // One resolution, shared by the Host model row and the observer provider row:
  // an explicit model wins, `none` removes the implicit default, and anything
  // else replaces it. Never fall back to the raw preset default here.
  const compatModel = compatConfiguredModel || resolvePresetDefaultModel(
    doctorSettings.CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL,
    compatPreset.defaultModel,
  );
  // The disable sentinel has one definition in resolvePresetDefaultModel():
  // probe it with a non-empty stand-in default to tell `none` from a preset
  // that simply has no default. An explicit model still wins over it.
  const defaultDisabled = !compatConfiguredModel
    && resolvePresetDefaultModel(doctorSettings.CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL, 'sentinel-default') === '';

  // 3d. claude-mem's own updater: on or off, what it last did, and the fix
  // when an automatic update may have left the install not working.
  checks.push(autoUpdateCheck(autoUpdateDoctorSources(pluginRoot)));
  checks.push(packagesCheck());

  // 3e. The host's OpenCode model, as the observer would resolve it. Read-only
  // and warn-only: the shared helper supplies both the line and the word's
  // status, so doctor cannot disagree with the worker about either.
  const hostModelDiagnostic = diagnoseHostModel({
    settings: doctorSettings,
    fallbackModel: compatModel,
    // `none` is the operator's choice, not a refusal by the endpoint.
    fallbackReason: (doctorSettings.CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL ?? '').trim().toLowerCase() === 'none'
      ? 'none'
      : undefined,
    hostOptions: { cwd: process.cwd() },
    apiUrl: compatEffective.baseUrl,
  });
  // The worker still sends on a usable host id when the implicit default is
  // disabled; the provider row must report that id, not a stopped capture.
  const hostServedModel = defaultDisabled ? hostModelDiagnostic.endpointId : undefined;
  checks.push({
    name: 'Host model',
    status: HOST_MODEL_STATUS_WORDS[hostModelDiagnostic.status].check,
    detail: hostModelDiagnostic.line,
    required: false,
  });

  // 4. Marketplace runtime root materialized. The .install-version marker is
  // written only by the npx installer; installs via Claude Code's own plugin
  // marketplace flow and dev `build-and-sync` never write one, so a missing
  // marker with node_modules present is informational, not a failure (#3661).
  // Required only when the marketplace copy is the root the worker spawns
  // from; a cache install is healthy without it.
  const marketplaceDir = marketplaceDirectory();
  const marketplaceIsActiveRoot = pluginRoot?.root === join(marketplaceDir, 'plugin');
  const marketplaceNodeModules = join(marketplaceDir, 'node_modules');
  const marketplaceMarker = join(marketplaceDir, '.install-version');
  const depsPresent = existsSync(marketplaceNodeModules);
  const markerPresent = existsSync(marketplaceMarker);
  const marketplaceCurrent = installed && isInstallCurrent(marketplaceDir, readPluginVersion());
  const marketplaceDetail = marketplaceCurrent
    ? 'node_modules and install marker present'
    : !depsPresent
      ? 'node_modules missing — run `npx claude-mem repair`'
      : !markerPresent
        ? 'node_modules present; no npx install marker (normal for marketplace/dev installs)'
        : 'install marker stale — run `npx claude-mem repair`';
  const marketplaceStatus: CheckStatus = !installed
    ? 'warn'
    : marketplaceCurrent
      ? 'ok'
      : (depsPresent && !markerPresent) || !marketplaceIsActiveRoot
        ? 'warn'
        : 'fail';
  checks.push({
    name: 'Marketplace runtime',
    status: marketplaceStatus,
    detail: marketplaceDetail,
    required: marketplaceIsActiveRoot,
  });

  // 4b. Marketplace manifest. Claude Code loads the plugin through the
  // marketplace root's .claude-plugin/marketplace.json; installs made before it
  // shipped (#3424) cache-miss until reinstalled.
  checks.push(marketplaceManifestCheck(marketplaceDir));

  // 5. Worker health.
  // Where this client reaches the worker: settings.json, with env vars overriding it.
  const configuredClaudePath = doctorSettings.CLAUDE_CODE_PATH?.trim() || process.env.CLAUDE_CODE_PATH?.trim() || undefined;
  const detectedClaudeCode = detectClaudeCodeVersion(configuredClaudePath);

  const configuredCodexPath = doctorSettings.CLAUDE_MEM_CODEX_PATH?.trim() || process.env.CLAUDE_MEM_CODEX_PATH?.trim() || undefined;
  const codexPath = findCodexExecutablePath(configuredCodexPath);
  const codexAvailable = codexPath !== null;
  const codexOnPath = isCodexOnPath();

  let workerStatus: CheckStatus = 'fail';
  let workerDetail = '';
  let searchChecks: CheckResult[] = [];
  let dependencyChecks: CheckResult[] = [];
  let claudeLastAnswered = false;
  try {
    const workerUrl = getWorkerBaseUrl({ readOnly: true });
    workerDetail = `no response at ${workerUrl} — start with \`npx claude-mem start\``;
    const worker = await probeWorkerHealth(workerUrl);
    workerStatus = worker.status;
    workerDetail = worker.detail;
    // One read of /api/admin/doctor feeds both blocks, so a worker that answers
    // /api/health but stalls on /api/admin/doctor costs one 3 s timeout, not two.
    const doctorChecks = await workerDoctorHealthChecks(worker.workerUrl, codexAvailable, codexOnPath, codexPath);
    claudeLastAnswered = doctorChecks.claudeLastAnswered;
    searchChecks = doctorChecks.search;
    dependencyChecks = doctorChecks.dependencies;
  } catch (error: unknown) {
    if (error instanceof InvalidWorkerUrlError || error instanceof InvalidWorkerPortError) workerDetail = error.message;
    // otherwise leave as fail
  }
  checks.push({
    name: 'Worker daemon',
    status: workerStatus,
    detail: workerDetail,
    required: false, // worker can be intentionally stopped; don't hard-fail
  });
  checks.push(...searchChecks);
  checks.push(...dependencyChecks);
  const captureCheck = localCaptureCheck(dataDir, doctorSettings);
  if (captureCheck) checks.push(captureCheck);

  // 5b. Observer provider and CLI reachability (#5359).
  const openRouterState = resolveDoctorOpenRouterCheckState(persistedDoctorSettings, doctorSettings);
  const geminiKeys = buildKeyPool(
    doctorSettings.CLAUDE_MEM_GEMINI_API_KEY || getCredential('GEMINI_API_KEY') || '',
    doctorSettings.CLAUDE_MEM_GEMINI_API_KEYS || getCredential('GEMINI_API_KEYS') || '',
  );

  const compatBaseUrl = compatEffective.baseUrl;
  const compatRequiresApiKey = compatEffective.hasExplicitBaseUrl
    ? !isLocalEndpointUrl(compatBaseUrl)
    : compatPreset.requiresApiKey;
  const compatPool = configuredOpenAICompatKeyPool(doctorSettings);
  // Mirror the provider: a named profile only receives the pool positions it
  // names, and refuses to rotate unrelated keys when it names none.
  const rawCompatKeys = compatEffective.fromProfile
    ? selectProfileKeys(compatPool, compatEffective.keyIndexes).keys
    : compatPool;
  const compatKeyState = resolveDoctorOpenAICompatKeys(compatBaseUrl, rawCompatKeys);

  // A worker that Claude last answered is signed in, whatever this terminal can see.
  const observerRunsOnClaude = (doctorSettings.CLAUDE_MEM_PROVIDER?.trim() || 'claude').toLowerCase() === 'claude';
  const claudeObserverGap = observerRunsOnClaude && detectedClaudeCode && !claudeLastAnswered
    ? await findClaudeObserverGap()
    : null;
  const configuredAgyPath = doctorSettings.CLAUDE_MEM_AGY_CLI_PATH?.trim() || 'agy';
  const agyDetected = isAgyCliExecutableAvailable(configuredAgyPath);
  const agyPath = agyDetected ? resolveAgyExecutable(configuredAgyPath) : null;
  checks.push(observerProviderCheck({
    provider: doctorSettings.CLAUDE_MEM_PROVIDER,
    claudeDetected: Boolean(detectedClaudeCode),
    claudeSignedOut: claudeObserverGap?.kind === 'signed-out' ? claudeObserverGap : undefined,
    detectedClaudeVersion: detectedClaudeCode,
    configuredClaudePath,
    codexDetected: codexAvailable,
    codexOnPath,
    codexPath,
    configuredCodexPath,
    agyDetected,
    agyPath,
    configuredAgyPath,
    hasOpenRouterKey: openRouterState.hasKey,
    openrouterEndpointClass: openRouterState.endpointClass,
    openrouterKeyWithheld: openRouterState.keyWithheld,
    hasGeminiKey: geminiKeys.length > 0,
    openaiCompat: {
      hasEndpoint: Boolean(compatBaseUrl),
      hasModel: Boolean(compatModel),
      hasKey: compatKeyState.hasKey,
      keyWithheld: compatKeyState.keyWithheld,
      requiresKey: compatRequiresApiKey,
      defaultDisabled,
      hostServedModel,
      endpointUrl: compatBaseUrl,
      model: compatModel,
      ...(compatEffective.fromProfile && compatEffective.profileName
        ? { profileName: compatEffective.profileName }
        : {}),
      ...(compatEffective.fromProfile && compatEffective.fallbackModels && compatEffective.fallbackModels.length > 0
        ? { fallbackModels: compatEffective.fallbackModels }
        : {}),
      ...(compatEffective.warning ? { profileWarning: compatEffective.warning } : {}),
    },
  }));

  // 5c. Claude Code version: the exec-form hooks need `args` support.
  checks.push(claudeCodeVersionCheck(detectedClaudeCode));

  // 6. Windows Git Bash reachability. Runtime hooks run the launcher with no
  // shell; only the Setup hook (`claude --init` / `--maintenance`) still uses
  // `"shell": "bash"`, which Claude Code resolves through Git for Windows. So a
  // missing Git Bash only warns. No-op on macOS/Linux.
  if (IS_WINDOWS) {
    const gitBash = checkWindowsGitBash();
    checks.push({
      name: 'Git Bash (Windows)',
      status: gitBash.ok ? 'ok' : 'warn',
      detail: gitBash.detail,
      required: false,
    });
  }

  // 7. Last recorded install error (surface remediation if present).
  const lastErrorPath = join(dataDir, 'last-install-error.json');
  if (existsSync(lastErrorPath)) {
    let detail = `present at ${lastErrorPath}`;
    try {
      const record = JSON.parse(readFileSync(lastErrorPath, 'utf-8'));
      if (record && typeof record === 'object') {
        detail = `${record.categoryId ?? 'error'}: ${record.remediation ?? detail}`;
      }
    } catch {
      // keep generic detail
    }
    checks.push({
      name: 'Last install error',
      status: 'warn',
      detail,
      required: false,
    });
  }

  // Backups (informational). Backup settings live in settings.json, which the
  // env-only SettingsDefaultsManager.get cannot see; readOnly keeps doctor from
  // seeding or migrating the file.
  const backupSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (backupSettings.CLAUDE_MEM_BACKUP_ENABLED !== 'true') {
    checks.push({
      name: 'Backups',
      status: 'ok',
      detail: 'disabled',
      required: false,
    });
  } else {
    const backupsDir = paths.backups();
    let newestMtime: number | null = null;
    if (existsSync(backupsDir)) {
      for (const name of readdirSync(backupsDir)) {
        if (!SNAPSHOT_FILE_PATTERN.test(name)) continue;
        // Retention can delete a snapshot between the listing and the stat;
        // skip it rather than abort the whole report.
        let mtime: number;
        try {
          mtime = statSync(join(backupsDir, name)).mtimeMs;
        } catch {
          continue;
        }
        if (newestMtime === null || mtime > newestMtime) newestMtime = mtime;
      }
    }
    const intervalHours = Number.parseFloat(backupSettings.CLAUDE_MEM_BACKUP_INTERVAL_HOURS);
    // Two missed intervals before warning: one late cycle (a worker that was
    // idle-exited when the timer would have fired) is normal, two is not.
    const staleThresholdMs = 2 * (Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24) * 3_600_000;
    const fresh = newestMtime !== null && Date.now() - newestMtime <= staleThresholdMs;
    checks.push({
      name: 'Backups',
      status: fresh ? 'ok' : 'warn',
      detail: newestMtime === null
        ? 'enabled but no snapshots yet (the first one is taken a few minutes after the worker starts)'
        : fresh
          ? `last snapshot ${new Date(newestMtime).toLocaleString()}`
          : `last snapshot stale (${new Date(newestMtime).toLocaleString()}); is the worker running?`,
      required: false,
    });
  }

  const icon = (s: CheckStatus): string =>
    s === 'ok' ? styleText('green', '✓') : s === 'warn' ? styleText('yellow', '!') : styleText('red', '✗');

  console.log(styleText('bold', '\nclaude-mem doctor\n'));
  // A detail of several lines (the Auto-update row) continues under its first line.
  const detailContinuationIndent = ' '.repeat(`  ! ${''.padEnd(CHECK_NAME_COLUMN_WIDTH)} `.length);
  for (const c of checks) {
    const [firstDetailLine, ...moreDetailLines] = c.detail.split('\n');
    console.log(`  ${icon(c.status)} ${c.name.padEnd(CHECK_NAME_COLUMN_WIDTH)} ${styleText('dim', firstDetailLine)}`);
    for (const detailLine of moreDetailLines) console.log(`${detailContinuationIndent}${styleText('dim', detailLine)}`);
  }

  const hardFailures = checks.filter((c) => c.required && c.status === 'fail');
  console.log('');
  if (hardFailures.length === 0) {
    console.log(styleText('green', 'All required checks passed.'));
    // Windows: process.exit() while the probe fetches' sockets/abort-timers are
    // still closing trips libuv's uv_async_send assertion (nodejs/node#56645).
    // Set the exit code and return so Node drains pending handles first.
    process.exitCode = 0;
  } else {
    console.log(styleText('red', `${hardFailures.length} required check(s) failed — see remediation above.`));
    process.exitCode = 1;
  }
}
