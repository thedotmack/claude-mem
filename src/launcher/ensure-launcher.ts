/**
 * SessionStart self-heal for marketplace-only installs (plan-17 #3605, SPIKE
 * Decision 1). Bundled to plugin/scripts/ensure-launcher.cjs and run as a
 * shell-free, synchronous hook:
 * {"command":"node","args":["${CLAUDE_PLUGIN_ROOT}/scripts/ensure-launcher.cjs"]}.
 *
 * Setup never fires on plugin install or update (SPIKE item 8), and the
 * plugin's bin/ is not on the hook PATH (item 4), so this is the earliest
 * reliable point to (re)place the on-PATH launcher after a marketplace update.
 *
 * Contract:
 * - Prints nothing to stdout when the launcher is current, or was just placed
 *   and this process's PATH resolves `claude-mem` to it. Claude Code adds
 *   plain-text stdout of a SessionStart hook to Claude's context
 *   (https://code.claude.com/docs/en/hooks, "Exit code 0": "SessionStart ...
 *   Claude Code adds plain-text stdout as context that Claude can see").
 * - When the memory hooks cannot work (no plugin root, Bun missing, compile
 *   error, a foreign binary at the launcher path, the launcher not on PATH,
 *   shadowed by another `claude-mem`, or plugin dependencies missing), prints exactly ONE JSON object
 *   after first running the plugin's Setup dependency installer when its
 *   declared dependencies are absent (a marketplace update skips Setup), so a
 *   fresh version folder heals itself instead of warning every session.
 *   `{"systemMessage": "..."}` to stdout. Output that starts with `{` and ends
 *   with `}` is parsed as JSON output, and `systemMessage` is a "Warning
 *   message shown to the user" (same page, "JSON output"). It reaches the user
 *   only because this hook is synchronous: an async hook's systemMessage goes
 *   to the model on the next turn instead (see the #3303 test in
 *   tests/infrastructure/plugin-distribution.test.ts).
 * - Also prints that one object when an automatic update may have left the
 *   install not working (plan Decision 7: the one case a session hears about
 *   an update), read from the auto-updater's state file
 *   (auto-update-state-file.ts autoUpdateBrokenInstall): a restore_failed
 *   outcome no ready worker has resolved since, with the fix and when to run
 *   it as the outcome recorded; or an attempt whose supervisor is gone without
 *   an outcome, only while cheap file checks find the install half-written
 *   (auto-update-install-shape.ts), with the target's own installer as the
 *   fix. When the launcher check fails too, this notice is the one printed:
 *   its fix runs the whole installer, which places the launcher again, and the
 *   launcher failure still goes to stderr.
 * - Also prints that one object when re-applying CLAUDE_MEM_SKILLS_DISABLED to
 *   this installed plugin (skill-selection.ts; marketplace updates bring a
 *   fresh skills/ folder) moved a skill, refused a name (unknown, or one in
 *   runtime-skills.ts that claude-mem reads at runtime), or failed. When
 *   another notice is printed too, both share the one systemMessage, one per
 *   line, so stdout stays a single JSON object.
 * - Also prints that one object when re-applying
 *   CLAUDE_MEM_HOOKS_MODULE_DISABLED (hooks-module-selection.ts) changed the
 *   installed hooks.json, or could not, sharing the one systemMessage the same way.
 *   CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED (tool-result-preview-hook-selection.ts)
 *   does the same for the opt-in Bash result preview hook.
 * - Never exits non-zero. Diagnostics go to stderr, which for an exit-0 hook
 *   "goes to the debug log only, never the transcript" (same page).
 * - Fast when current: one `claude-mem --version` spawn plus the POSIX rc-file
 *   read and a PATH walk (no spawn), one small JSON read for the auto-update
 *   state (the install-shape checks run only for an attempt whose supervisor
 *   is gone), one settings.json read for the skill selection (the install
 *   checks and the lock run only when a skill is or was disabled), one
 *   settings.json and one hooks.json read each for the hooks module and the
 *   Bash result preview selections (the install checks run only when
 *   hooks.json must change), no Bun lookup and —
 *   unless this Windows version folder has not yet spent its one user-Path
 *   repair with `claude-mem` nowhere on the session PATH
 *   (WINDOWS_PATH_SELF_HEAL_MARKER, #6499) — no PowerShell spawn.
 * - Runs under plain `node`, so it imports only the light launcher modules,
 *   the installer's Bun discovery (tool-path.ts), the data-dir rule
 *   (data-dir.ts), Claude Code's install locations
 *   (claude-code-plugin-paths.ts), the install-shape checks, the
 *   auto-update state file's reader, and the skill selection
 *   (skill-selection.ts, with runtime-skills.ts, settings-document-shape.ts
 *   and atomic-json.ts) with the hooks module selection
 *   (hooks-module-selection.ts) and the Bash result preview selection
 *   (tool-result-preview-hook-selection.ts), never the worker.
 */
import { applyConfiguredSkillSelection, skillSelectionFailureMessage } from '../shared/skill-selection.js';
import {
  applyConfiguredHooksModuleSelection,
  HOOKS_MODULE_SELECTION_RESTART_NOTICE,
  hooksModuleSelectionFailureMessage,
} from '../shared/hooks-module-selection.js';
import { applyConfiguredToolResultPreviewHookSelection } from '../shared/tool-result-preview-hook-selection.js';
import {
  applyConfiguredHooksLauncherSelection,
  applyHooksLauncherSelection,
  readLauncherMode,
  recordLauncherFallback,
} from '../shared/hooks-launcher-selection.js';
import { spawnSync } from 'child_process';
import { closeSync, existsSync, openSync, readFileSync, realpathSync, writeSync } from 'fs';
import { dirname, join } from 'path';
import {
  ensureLauncherOnPath,
  SKIP_SHELL_RC_ENV_VAR,
  findExecutableOnPath,
  isProcessRunning,
  type LauncherEnsureResult,
  type LauncherInstallLogger,
} from './install-launcher.js';
import { findBunExecutablePath } from '../npx-cli/install/tool-path.js';
import { installedPluginsPath, marketplaceDirectory } from '../shared/claude-code-plugin-paths.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { readClaudeMemInstallShape } from '../services/auto-update/auto-update-install-shape.js';
import {
  AUTO_UPDATE_STATE_FILENAME,
  autoUpdateBrokenInstall,
  autoUpdateFixInstruction,
  describeAutoUpdateBrokenInstall,
  describeAutoUpdateStateFileProblem,
  readAutoUpdateStateFile,
  targetVersionOf,
} from '../services/auto-update/auto-update-state-file.js';

// Captured before the ensure step: PATH setup prepends the bin dir to this
// process's PATH, but the other hooks run with the PATH Claude Code started with.
const claudeCodeHookProcessPath = process.env.PATH ?? '';

const REINSTALL_FIX = 'Fix: run `npx claude-mem install`, then restart Claude Code.';
const RESTART_FIX = 'Fix: restart Claude Code from a new terminal so it picks up the updated PATH.';
const MISSING_DEPENDENCIES_LOG_LIMIT = 5;
// The Setup installer's own `bun install` timeout is 120 s; leave it room to
// finish and report rather than killing it at its own deadline.
const DEPENDENCY_SELF_HEAL_TIMEOUT_MS = 130_000;
// Created before the one self-heal attempt a version folder gets and never
// removed, so a failing or hanging install blocks session start once, not on
// every session, and two sessions starting together never run two installs.
const DEPENDENCY_SELF_HEAL_MARKER = '.dependency-self-heal-attempted';
// Created before the one Windows user-Path repair attempt a version folder
// gets and never removed, so a failing repair delays the fix by one version,
// not one session, and two sessions starting together never run two repairs.
const WINDOWS_PATH_SELF_HEAL_MARKER = '.windows-path-self-heal-attempted';

interface EnsureLauncherFailure {
  reason: string;
  fix: string;
}

function writeStderrLine(message: string): void {
  process.stderr.write(`claude-mem ensure-launcher: ${message}\n`);
}

/** Synchronous write so the line is flushed before process.exit(0). */
function printUserVisibleSystemMessage(systemMessage: string): void {
  writeSync(1, `${JSON.stringify({ systemMessage })}\n`);
}

function launcherFailureMessage(failure: EnsureLauncherFailure): string {
  return `claude-mem: memory hooks are not active: ${failure.reason}. ${failure.fix}`;
}

/**
 * The auto-update notice, or null when there is none. The state file is read
 * from the data dir the worker uses (data-dir.ts), and a file with a problem
 * reads as the defaults, as everywhere; the problem goes to stderr. The
 * install's shape is read from Claude Code's config directory, as the
 * installer writes it; an installed_plugins.json that cannot be read shows no
 * notice, and why goes to stderr.
 */
function readAutoUpdateNotice(): string | null {
  const statePath = join(resolveDataDir(), AUTO_UPDATE_STATE_FILENAME);
  const read = readAutoUpdateStateFile(statePath);
  if (read.problem !== null) writeStderrLine(describeAutoUpdateStateFileProblem(statePath, read.problem));
  const broken = autoUpdateBrokenInstall(read.state, Date.now(), isProcessRunning, () => {
    const shape = readClaudeMemInstallShape({ installedPluginsPath: installedPluginsPath(), marketplaceDirectory: marketplaceDirectory() });
    if (shape.kind === 'registration-unreadable') writeStderrLine(`could not check the install for an interrupted update: ${shape.problem}`);
    return shape;
  });
  if (broken === null) return null;
  return `claude-mem may not work: ${describeAutoUpdateBrokenInstall(broken)}. ${autoUpdateFixInstruction(broken.fix, targetVersionOf(broken))}`;
}

const stderrLogger: LauncherInstallLogger = {
  info: writeStderrLine,
  success: writeStderrLine,
  warn: writeStderrLine,
};

function isSameFileOnDisk(firstPath: string, secondPath: string): boolean {
  const firstRealPath = realpathSync(firstPath);
  const secondRealPath = realpathSync(secondPath);
  return process.platform === 'win32'
    ? firstRealPath.toLowerCase() === secondRealPath.toLowerCase()
    : firstRealPath === secondRealPath;
}

/** Why `claude-mem` on the hook PATH is not the placed launcher, or null when it is. */
function launcherPathLookupFailure(ensureResult: LauncherEnsureResult): EnsureLauncherFailure | null {
  const placedLauncherBinaryPath = ensureResult.binaryPath;
  const resolvedClaudeMemPath = findExecutableOnPath(
    'claude-mem',
    claudeCodeHookProcessPath,
    process.platform,
    process.env.PATHEXT || undefined,
  );
  if (resolvedClaudeMemPath === null) {
    // This run just put the bin dir on the persistent PATH: nothing to
    // reinstall, Claude Code only has to start with the new PATH.
    const pathWasJustUpdated = ensureResult.pathSetupOutcome === 'rc-file-updated'
      || ensureResult.pathSetupOutcome === 'user-path-updated';
    if (pathWasJustUpdated) {
      return {
        reason: `the launcher was just installed at ${placedLauncherBinaryPath} and ${dirname(placedLauncherBinaryPath)} was added to your PATH, which this Claude Code session started without`,
        fix: RESTART_FIX,
      };
    }
    if (ensureResult.pathSetupOutcome === 'already-on-user-path') {
      return {
        reason: `the launcher is at ${placedLauncherBinaryPath} and its directory is already on your user Path, but this Claude Code session started without it`,
        fix: RESTART_FIX,
      };
    }
    if (ensureResult.pathSetupOutcome === 'rc-file-skipped') {
      return {
        reason: `the launcher was installed at ${placedLauncherBinaryPath}, and ${SKIP_SHELL_RC_ENV_VAR} stopped the installer from adding ${dirname(placedLauncherBinaryPath)} to your PATH`,
        fix: `Fix: add ${dirname(placedLauncherBinaryPath)} to your PATH, then restart Claude Code from a new terminal.`,
      };
    }
    return {
      reason: `the launcher was installed at ${placedLauncherBinaryPath} but Claude Code's PATH does not include ${dirname(placedLauncherBinaryPath)}`,
      fix: REINSTALL_FIX,
    };
  }
  if (!isSameFileOnDisk(resolvedClaudeMemPath, placedLauncherBinaryPath)) {
    return {
      reason: `another claude-mem at ${resolvedClaudeMemPath} shadows the hook launcher at ${placedLauncherBinaryPath}`,
      fix: REINSTALL_FIX,
    };
  }
  return null;
}

function ensureResultFailure(ensureResult: LauncherEnsureResult): EnsureLauncherFailure | null {
  switch (ensureResult.status) {
    case 'bun-not-found':
      return { reason: 'Bun was not found, so the claude-mem launcher could not be compiled', fix: REINSTALL_FIX };
    case 'foreign-binary-kept':
      return { reason: `${ensureResult.binaryPath} is not the claude-mem hook launcher and was left in place`, fix: REINSTALL_FIX };
    case 'launcher-execution-blocked':
      return { reason: `the compiled launcher at ${ensureResult.binaryPath} cannot run under this Windows app-control policy`, fix: 'Fix: restart Claude Code so its hooks run through Node.' };
    case 'already-current':
    case 'newer-protocol-kept':
    case 'installed':
      return launcherPathLookupFailure(ensureResult);
  }
}

/**
 * Declared dependencies with no `<pluginRoot>/node_modules/<dep>/package.json`.
 * Same tree-scoped stat check as plugin/scripts/version-check.js
 * (findMissingDependencies), which only runs on `claude --init`; a
 * marketplace-only install that never ran it would otherwise start every
 * session with a worker that cannot load and no visible warning.
 */
function findMissingPluginDependencies(pluginRoot: string): string[] {
  let declaredDependencies: string[];
  try {
    const packageManifest = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf-8'));
    declaredDependencies = Object.keys((packageManifest && packageManifest.dependencies) || {});
  } catch {
    return [];
  }
  return declaredDependencies.filter((dependencyName) =>
    !existsSync(join(pluginRoot, 'node_modules', ...dependencyName.split('/'), 'package.json')));
}

/**
 * Claim this version folder's single self-heal attempt by creating the marker
 * exclusively. False when an earlier or concurrent session already claimed it,
 * or when the marker cannot be written (then no install runs, so an unwritable
 * folder can never retry on every session).
 */
function claimDependencySelfHealAttempt(pluginRoot: string): boolean {
  const markerPath = join(pluginRoot, DEPENDENCY_SELF_HEAL_MARKER);
  try {
    closeSync(openSync(markerPath, 'wx'));
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') {
      writeStderrLine(`skipped the plugin dependency self-heal: could not create ${markerPath} (${error instanceof Error ? error.message : String(error)})`);
    }
    return false;
  }
}

/**
 * Claim this version folder's single Windows user-Path repair by creating the
 * marker exclusively, the way claimDependencySelfHealAttempt bounds the
 * dependency self-heal. False when an earlier or concurrent session already
 * claimed it, or when the marker cannot be written (then the repair waits for
 * the next version folder instead of spawning PowerShell on every session).
 */
function claimWindowsUserPathSelfHealAttempt(pluginRoot: string): boolean {
  const markerPath = join(pluginRoot, WINDOWS_PATH_SELF_HEAL_MARKER);
  try {
    closeSync(openSync(markerPath, 'wx'));
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') {
      writeStderrLine(`skipped the Windows user Path self-heal: could not create ${markerPath} (${error instanceof Error ? error.message : String(error)})`);
    }
    return false;
  }
}

/**
 * Run the plugin's own Setup dependency installer, the same version-check.js
 * hook `claude --init` runs. Claude Code's marketplace update writes a fresh
 * version folder without node_modules and never fires Setup, so the first
 * SessionStart after the update heals it here. Its stdout is discarded: that
 * script may print a Codex-shaped JSON hint, and this hook's stdout must stay
 * one systemMessage or empty. Its stderr carries the install diagnostics to
 * the hook debug log. A missing script, or an attempt already made in this
 * version folder, leaves the banner below as the fix.
 */
function selfHealPluginDependencies(pluginRoot: string): void {
  const versionCheckPath = join(pluginRoot, 'scripts', 'version-check.js');
  if (!existsSync(versionCheckPath)) return;
  if (!claimDependencySelfHealAttempt(pluginRoot)) return;
  // No env block: the installer inherits the hook's environment exactly as the
  // Setup hook gives it to version-check.js, so registry and proxy variables
  // that `bun install` needs are kept.
  const result = spawnSync(process.execPath, [versionCheckPath], {
    cwd: pluginRoot,
    encoding: 'utf-8',
    timeout: DEPENDENCY_SELF_HEAL_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) writeStderrLine(`could not self-heal the plugin dependencies: ${result.error.message}`);
}

function missingDependenciesFailure(pluginRoot: string): EnsureLauncherFailure | null {
  let missingDependencies = findMissingPluginDependencies(pluginRoot);
  if (missingDependencies.length === 0) return null;
  selfHealPluginDependencies(pluginRoot);
  missingDependencies = findMissingPluginDependencies(pluginRoot);
  if (missingDependencies.length === 0) return null;
  const listedDependencies = missingDependencies.slice(0, MISSING_DEPENDENCIES_LOG_LIMIT).join(', ');
  const remainingCount = missingDependencies.length - MISSING_DEPENDENCIES_LOG_LIMIT;
  return {
    reason: `plugin dependencies are missing (${listedDependencies}${remainingCount > 0 ? `, +${remainingCount} more` : ''})`,
    fix: REINSTALL_FIX,
  };
}

/** Runs the ensure step; returns the user-facing failure, or null when the hooks will work. */
function runEnsureLauncher(): EnsureLauncherFailure | null {
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (!pluginRoot) return { reason: 'CLAUDE_PLUGIN_ROOT is not set', fix: REINSTALL_FIX };
  // The Node launcher is selected explicitly or after a blocked probe: do not
  // compile and execute the unsigned launcher again on every session. The
  // plugin-dependency self-heal still runs, because a marketplace update
  // leaves the new version folder without node_modules in either mode.
  if (readLauncherMode() === 'node') return missingDependenciesFailure(pluginRoot);
  const ensureResult = ensureLauncherOnPath({
    pluginRoot,
    resolveBunPath: findBunExecutablePath,
    logger: stderrLogger,
    invocationContext: 'session-start-self-heal',
    claimWindowsUserPathSelfHealAttempt: () => claimWindowsUserPathSelfHealAttempt(pluginRoot),
  });
  if (ensureResult.status === 'launcher-execution-blocked') {
    // Smart App Control / WDAC refuses the locally compiled, unsigned .exe.
    // Signed Node can run the same launcher bundle, so keep the hooks working
    // without asking the person to weaken the policy.
    recordLauncherFallback(`the compiled launcher at ${ensureResult.binaryPath} could not be executed`);
    try {
      applyHooksLauncherSelection(pluginRoot, 'node');
    } catch (error: unknown) {
      writeStderrLine(`could not switch the hooks to the Node launcher: ${error instanceof Error ? error.message : String(error)}`);
    }
    return missingDependenciesFailure(pluginRoot) ?? {
      reason: `the compiled claude-mem launcher at ${ensureResult.binaryPath} cannot run on this Windows app-control policy`,
      fix: 'Fix: restart Claude Code so its hooks run through the signed Node launcher.',
    };
  }
  return ensureResultFailure(ensureResult) ?? missingDependenciesFailure(pluginRoot);
}

// Marketplace installs/updates do not run Setup. Reconcile the installed copy
// here too, and ask for a restart because Claude Code may have already loaded
// its skill listing before SessionStart.
let skillSelectionNotice: string | null = null;
try {
  if (process.env.CLAUDE_PLUGIN_ROOT) {
    const selection = applyConfiguredSkillSelection(process.env.CLAUDE_PLUGIN_ROOT);
    const messages: string[] = [];
    if (selection.disabled.length || selection.enabled.length) {
      messages.push('claude-mem: bundled skill selection updated. Restart Claude Code to reload the skill listing.');
    }
    if (selection.warnings.length) messages.push(`claude-mem: ${selection.warnings.join('; ')}`);
    if (messages.length) skillSelectionNotice = messages.join('\n');
  }
} catch (error) {
  skillSelectionNotice = skillSelectionFailureMessage(error);
}

// Same reconciliation for CLAUDE_MEM_HOOKS_MODULE_DISABLED: a marketplace
// update brings a fresh hooks.json that lists the module again. Claude Code
// read hooks.json before this hook ran, so a change applies after a restart.
let hooksModuleSelectionNotice: string | null = null;
try {
  if (process.env.CLAUDE_PLUGIN_ROOT && applyConfiguredHooksModuleSelection(process.env.CLAUDE_PLUGIN_ROOT) !== 'unchanged') {
    hooksModuleSelectionNotice = HOOKS_MODULE_SELECTION_RESTART_NOTICE;
  }
} catch (error) {
  hooksModuleSelectionNotice = hooksModuleSelectionFailureMessage(error);
}

// Same for the opt-in Bash result preview, which the shipped hooks.json never
// lists. Before the launcher selection, so a new entry gets this machine's launcher.
let toolResultPreviewNotice: string | null = null;
try {
  if (process.env.CLAUDE_PLUGIN_ROOT && applyConfiguredToolResultPreviewHookSelection(process.env.CLAUDE_PLUGIN_ROOT)) {
    toolResultPreviewNotice = 'claude-mem: Bash result preview setting updated. Restart Claude Code to apply it.';
  }
} catch (error) {
  toolResultPreviewNotice = `claude-mem: could not apply the Bash result preview setting: ${error instanceof Error ? error.message : String(error)}`;
}

// A marketplace update also brings back the compiled-launcher hook entries.
// Keep the installed hooks on the mode this machine can run; the fallback
// marker is written when a Windows app-control policy refused the probe.
let launcherSelectionNotice: string | null = null;
try {
  if (process.env.CLAUDE_PLUGIN_ROOT) {
    const selection = applyConfiguredHooksLauncherSelection(process.env.CLAUDE_PLUGIN_ROOT);
    if (selection.changed) {
      launcherSelectionNotice = selection.mode === 'node'
        ? 'claude-mem: hooks are configured to run through the Node launcher. Restart Claude Code to apply it.'
        : 'claude-mem: hooks are configured to use the compiled launcher. Restart Claude Code to apply it.';
    }
  }
} catch (error) {
  launcherSelectionNotice = `claude-mem: could not apply the launcher selection: ${error instanceof Error ? error.message : String(error)}`;
}

let failure: EnsureLauncherFailure | null;
try {
  failure = runEnsureLauncher();
} catch (error: unknown) {
  // Fail-open boundary: a compile error or a missing launcher bundle is
  // reported to the user, and session start is never blocked.
  failure = { reason: error instanceof Error ? error.message : String(error), fix: REINSTALL_FIX };
}
let autoUpdateNotice: string | null;
try {
  autoUpdateNotice = readAutoUpdateNotice();
} catch (error: unknown) {
  // Fail-open boundary: a state file that cannot be read says nothing about
  // whether the install works, so session start goes on without a notice, and
  // why goes to the debug log.
  writeStderrLine(`could not read the auto-update state: ${error instanceof Error ? error.message : String(error)}`);
  autoUpdateNotice = null;
}
if (failure !== null) writeStderrLine(failure.reason);
const systemMessage = autoUpdateNotice ?? (failure === null ? null : launcherFailureMessage(failure));
const notices = [systemMessage, skillSelectionNotice, hooksModuleSelectionNotice, toolResultPreviewNotice, launcherSelectionNotice].filter(Boolean);
if (notices.length) printUserVisibleSystemMessage(notices.join('\n'));
process.exit(0);
