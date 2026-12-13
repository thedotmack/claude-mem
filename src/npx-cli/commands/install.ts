import { randomUUID } from 'node:crypto';
import * as p from '@clack/prompts';
import { styleText } from 'node:util';
import { spawnSync } from 'child_process';
import { explainTelemetryConsent, loadTelemetryConfig, recordTelemetryDecision, resolveTelemetryConsent } from '../../services/telemetry/consent.js';
import { captureCliEvent } from '../../services/telemetry/cli-telemetry.js';
import { spawnHidden } from '../../shared/spawn.js';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'fs';
import { applyConfiguredSkillSelection, readDisabledSkills, skillSelectionFailureMessage } from '../../shared/skill-selection.js';
import { RUNTIME_REQUIRED_SKILLS } from '../../shared/runtime-skills.js';
import type { SetupInstallCatalog, SetupInstallSelection, SetupMode } from '../../shared/setup-install.js';
import { readProjectAttribution, replaceOwnedFiles } from '../../shared/owned-file-install.js';
import { homedir, hostname } from 'os';
import { dirname, join } from 'path';
import { CANONICAL_CLOUD_SYNC_HUB_URL, SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { resolveDbPath, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { loadClaudeMemEnv, saveClaudeMemEnv } from '../../shared/EnvManager.js';
import { ensureWorkerStarted, getLastWorkerBootFailure, type WorkerStartResult } from '../../services/worker-spawner.js';
import { getInstalledPluginPath } from '../../services/integrations/OpenCodeInstaller.js';
import { clearPortCache, formatHostForUrl, workerAuthHeaders } from '../../shared/worker-utils.js';
import {
  ensureBun,
  ensureUv,
  installPluginDependencies,
  provisionTreeSitterCli,
  writeInstallMarker,
  isInstallCurrent,
  getBunPath,
} from '../install/setup-runtime.js';
import { formatUsageSummaryLines, readUsageSummary, type UsageSummary } from '../install/usage-summary.js';
import { parseWebRef } from '../install/web-ref.js';
import { ACCOUNT_DECISIONS, ACCOUNT_DECISION_LABELS, NON_INTERACTIVE_ACCOUNT_HELP, SWITCH_ACCOUNT_HELP, addInstallTokenOffer, confirmInstallToken, describeInstallerAccount, installTokenConfirmStep, installTokenLinkedHelp, INSTALL_TOKEN_NOT_USED, SIGN_IN_FINISH_MESSAGES, signInPathOf, type InstallTokenConfirmedBy, exchangeInstallToken, parseInstallerAccount, type AccountDecision, type InstallerAccount } from '../install/install-token.js';
import { playBanner } from '../banner.js';
import { normalizeRuntimeFlag } from './server-runtime-setup.js';
import { ErrorSeverity } from '../install/error-taxonomy.js';
import {
  clearLastInstallError,
  createInstallSummary,
  flushSummary,
  installerError,
  InstallAbortError,
  type InstallSummary,
} from '../install/error-reporter.js';
import { extractEresolveBlock, isEresolve, npmErrorCode, runNpmStrict } from '../install/npm-install-helper.js';
import {
  buildProviderLabels,
  CMEM_INSTALLER_OAUTH_POLL_URL,
  CMEM_INSTALLER_OAUTH_START_URL,
  CMEM_PRO_BASE_URL,
  CMEM_PRO_MODEL,
  PROVIDER_PROMPT_MESSAGE,
} from '../cmem-pro-costs.js';
import { clearProFallback, isCmemGatewayUrl } from '../../shared/cmem-gateway.js';
import { isPersistedCmemTupleLocked } from '../../shared/openrouter-endpoint.js';
import { PRO_TRIAL_LABEL, proTrialUrl } from '../../shared/pro-promo.js';
import {
  buildAnthropicMaxLocalSettings,
  CLOUD_SYNC_OFF_SETTINGS,
  buildCmemActivationSettings,
  buildHostObserverSettings,
  buildNonInteractiveOpenRouterSettings,
  buildPersonalOpenRouterSettings,
  resolveCmemMemoryCredentials,
  type DeliveredCmemMemoryCredentials,
} from '../cmem-memory-credentials.js';
import { parseTeamBrainTeamRef, type TeamBrainTeamRef } from '../../shared/teambrain.js';
import { relayedLine } from '../../shared/relayed-text.js';
import { cloudSyncSource, cloudSyncTurnOffSource, type CloudSyncSource, endSetupSession, hasHostedObserver, hasProConfiguration, INITIAL_SETUP_STATE, readSetupState, readSetupTelemetryContext, startSetupSession, writeSetupState } from '../../shared/setup-state.js';
import { CLOUD_SYNC_KEEP_DECISIONS, CLOUD_SYNC_KEEP_LABELS, CLOUD_SYNC_KEEP_QUESTION, CLOUD_SYNC_SETUP_CONTRACT, CLOUD_SYNC_ENV_NOTES, cloudSyncEnvNote, cloudSyncKeptNote, type CloudSyncKeepDecision, PRIVATE_WORK_VIEW_URL, SETUP_DEVICE_CODE_PATTERN, independentCloudSyncTrialUrl, isSetupId, setupCloudSyncOffer, type SetupCloudSyncOffer } from '../../shared/setup-funnel.js';
import { intentCredentialHeaders, readIntentCredentials } from '../../shared/intent-credentials.js';
import { restartWorkerToPickUpCloudSync, workerSyncStatus } from '../install/worker-sync-restart.js';
import { AGENT_BROWSER_SETUP_HINT, createPairingCheckout, runBrowserSetup, settingsChangesNeedingRestart, shouldPrintAgentBrowserSetupHint, shouldUseBrowserSetup, waitForBackgroundWorkToFinish, type BrowserSetupOutcome } from '../install/browser-setup.js';

function getSetting<K extends keyof SettingsDefaults>(key: K): SettingsDefaults[K] {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)[key];
}

const isInteractive = process.stdin.isTTY === true;

/** How long `install` waits for the tree-sitter CLI download before warning and moving on to sign-in. */
const TREE_SITTER_INSTALL_BUDGET_MS = 2 * 60 * 1000;

/**
 * Which package manager launched this CLI (npx / bunx / pnpm / yarn), parsed
 * from npm_config_user_agent ("npm/10.8.2 node/v22.14.0 darwin arm64 ...").
 * Bounded enum for telemetry — never raw user-agent content.
 */
function detectInstallMethod(): string {
  const agent = process.env.npm_config_user_agent ?? '';
  const name = agent.split('/')[0]?.trim().toLowerCase();
  if (name === 'npm' || name === 'bun' || name === 'pnpm' || name === 'yarn') return name;
  if (process.versions.bun) return 'bun';
  return 'unknown';
}

interface TaskDescriptor {
  title: string;
  task: (message: (msg: string) => void) => Promise<string>;
}

async function runTasks(tasks: TaskDescriptor[]): Promise<void> {
  if (isInteractive) {
    await p.tasks(tasks);
  } else {
    for (const t of tasks) {
      const result = await t.task((msg: string) => console.log(`  ${msg}`));
      console.log(`  ${result}`);
    }
  }
}

/**
 * Tick a task's spinner message with elapsed seconds. The multi-minute
 * dependency installs used to sit on one static message (and previously a
 * blocked event loop), which read as a stalled install. Returns a stop
 * function for a finally block. Non-interactive runs get the label once —
 * a per-second console.log line would spam CI logs.
 */
function startHeartbeat(message: (msg: string) => void, label: string): () => void {
  message(label);
  if (!isInteractive) return () => {};
  const started = Date.now();
  const timer = setInterval(() => {
    const elapsed = Math.round((Date.now() - started) / 1000);
    message(`${label} ${styleText('dim', `(${elapsed}s — still working)`)}`);
  }, 1000);
  return () => clearInterval(timer);
}

async function bufferConsole<T>(fn: () => Promise<T>): Promise<{ result: T; output: string }> {
  if (!isInteractive) {
    const result = await fn();
    return { result, output: '' };
  }
  let buffer = '';
  const append = (...args: unknown[]) => {
    buffer += args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ') + '\n';
  };
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = append;
  console.error = append;
  console.warn = append;
  try {
    const result = await fn();
    return { result, output: buffer };
  } finally {
    console.log = orig.log;
    console.error = orig.error;
    console.warn = orig.warn;
  }
}

export const log = {
  info: (msg: string) => isInteractive ? p.log.info(msg) : console.log(`  ${msg}`),
  success: (msg: string) => isInteractive ? p.log.success(msg) : console.log(`  ${msg}`),
  warn: (msg: string) => isInteractive ? p.log.warn(msg) : console.warn(`  ${msg}`),
  error: (msg: string) => isInteractive ? p.log.error(msg) : console.error(`  ${msg}`),
};
import {
  claudeSettingsPath,
  ensureDirectoryExists,
  installedPluginsPath,
  IS_WINDOWS,
  knownMarketplacesPath,
  marketplaceDirectory,
  npmPackagePluginDirectory,
  npmPackageRootDirectory,
  pluginCacheDirectory,
  pluginsDirectory,
  readPluginVersion,
  writeJsonFileAtomic,
} from '../utils/paths.js';
import { describeProcessNameOverride, describePrunedVersion, prunePluginCacheSafely } from '../utils/prune-cache.js';
import { isUserScopeRegistration } from '../../shared/claude-code-plugin-paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import {
  clearClaudeAutoMemoryOverride,
  forgetClaudeAutoMemoryOwnership,
  ownsClaudeAutoMemoryOverride,
  recordClaudeAutoMemoryOwnership,
} from '../utils/claude-auto-memory.js';
import { readFlatSettings } from '../utils/settings.js';
import { shutdownWorkerAndWait, WORKER_EXIT_WAIT_MS, type ShutdownBlocker } from '../../services/install/shutdown-helper.js';
import { holdSpawnLock, SPAWN_LOCK_STALE_MS } from '../../shared/worker-spawn-gate.js';
import { readOwnedWorkerPidInfo, type PidInfo } from '../../supervisor/process-registry.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { isInstallRunByAutoUpdate } from '../../shared/auto-update-install-run.js';
import { stripLegacyClaudeMemAliasUnlessSkipped } from './uninstall.js';
import { detectInstalledIDEs } from './ide-detection.js';
import { initialIDESelection } from './ide-detection.js';
import { browserOpenCommand } from '../utils/browser-url.js';
import { canonicalIntegrationId } from '../../shared/integration-id.js';
import { checkWindowsGitBash } from '../utils/windows-git-bash-preflight.js';
import { claudeCodeVersionTooOldWarning, detectClaudeCodeVersion } from '../install/claude-code-version.js';
import { ensureLauncherOnPath, ensureLocalBinOnShellPath } from '../../launcher/install-launcher.js';

/**
 * Records the thedotmack marketplace in Claude Code's known_marketplaces.json
 * on every install and update. Exported, as registerPlugin is, so tests pin
 * what it writes (tests/services/auto-update/auto-update-check.test.ts). The
 * auto-updater leaves an entry this would not write as it is
 * (auto-update-check.ts claudeMemMarketplaceEntryDifference).
 */
export function registerMarketplace(): void {
  const knownMarketplaces = readJsonSafe<Record<string, any>>(knownMarketplacesPath(), {});

  knownMarketplaces['thedotmack'] = {
    source: {
      source: 'github',
      repo: 'thedotmack/claude-mem',
    },
    installLocation: marketplaceDirectory(),
    lastUpdated: new Date().toISOString(),
    autoUpdate: claudeCodeBackgroundUpdateToRegister(knownMarketplaces['thedotmack']),
  };

  ensureDirectoryExists(pluginsDirectory());
  writeJsonFileAtomic(knownMarketplacesPath(), knownMarketplaces);
}

/**
 * The autoUpdate registerMarketplace records for Claude Code's background
 * update of the thedotmack marketplace: an existing entry's autoUpdate as it
 * is, unset included, and true for a new entry, what every install recorded
 * before claude-mem had its own updater. The installer never turns it off.
 * Only the worker does (auto-update-check.ts settleClaudeCodeBackgroundUpdate),
 * once its own updater has shown it works on this machine: a check read the
 * promoted file and npm's metadata from here, and npx is on the worker's PATH.
 * Nothing the installer can read shows either, and turning Claude Code's update
 * off where claude-mem's cannot work would leave the install with no updater.
 * Keeping an existing value also keeps a false the worker wrote, so an update,
 * the auto-updater's own installer run included, never turns Claude Code's
 * update back on.
 */
function claudeCodeBackgroundUpdateToRegister(existingEntry: unknown): unknown {
  const isEntry = typeof existingEntry === 'object' && existingEntry !== null && !Array.isArray(existingEntry);
  return isEntry ? (existingEntry as Record<string, unknown>).autoUpdate : true;
}

/**
 * Every install writes this entry, for every host (the task list in
 * runInstallCommandInner registers the plugin whatever --ide selects). The
 * auto-updater reads its presence as "still installed" (auto-update-check.ts
 * readClaudeCodePluginState), which tests pin against this function.
 *
 * Only the user-scope entry is this installer's (claude-code-plugin-paths.ts
 * isUserScopeRegistration): it replaces that one, where it was, or adds it
 * when there is none. Every other entry of claude-mem@thedotmack, a project's
 * or a local install Claude Code registered at a version of its own, is kept
 * exactly as read and in its place, so an update, including an unattended
 * one the auto-updater runs, never unregisters it. Any further user-scope
 * entry is dropped, as before: an install has one.
 */
export function registerPlugin(version: string): void {
  const installedPlugins = readJsonSafe<Record<string, any>>(installedPluginsPath(), {});

  if (!installedPlugins.version) installedPlugins.version = 2;
  if (!installedPlugins.plugins) installedPlugins.plugins = {};

  const cachePath = pluginCacheDirectory(version);
  const now = new Date().toISOString();
  const userScopeEntry = {
    scope: 'user',
    installPath: cachePath,
    version,
    installedAt: now,
    lastUpdated: now,
  };

  const registered: unknown = installedPlugins.plugins['claude-mem@thedotmack'];
  const entriesAsRead: unknown[] = Array.isArray(registered) ? registered : [];
  const userScopeIndex = entriesAsRead.findIndex(isUserScopeRegistration);
  installedPlugins.plugins['claude-mem@thedotmack'] = userScopeIndex === -1
    ? [...entriesAsRead, userScopeEntry]
    : entriesAsRead.flatMap((entry, index) => {
        if (index === userScopeIndex) return [userScopeEntry];
        return isUserScopeRegistration(entry) ? [] : [entry];
      });

  writeJsonFileAtomic(installedPluginsPath(), installedPlugins);
}

function enablePluginInClaudeSettings(): void {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});

  if (!settings.enabledPlugins) settings.enabledPlugins = {};
  settings.enabledPlugins['claude-mem@thedotmack'] = true;

  writeJsonFileAtomic(claudeSettingsPath(), settings);
}

/**
 * Disable Claude Code's built-in auto-memory by setting CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
 * in ~/.claude/settings.json `env` block. claude-mem provides its own persistent memory
 * via plugin hooks; the built-in MEMORY.md system creates shadow state outside the user's
 * control and competes with claude-mem for context window tokens.
 *
 * Per anthropics/claude-code#23544, the env var is the only supported toggle.
 *
 * Idempotent: only writes when not already set, preserves existing env vars and other
 * settings keys, and merges atomically. Returns true when a write happened (for the
 * caller to surface in the install summary). A write is recorded in
 * ~/.claude-mem/settings.json so uninstall removes only a value claude-mem set.
 */
export function disableClaudeAutoMemory(): boolean {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});
  const env = (settings.env && typeof settings.env === 'object') ? settings.env : {};

  if (env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '1') {
    return false;
  }

  recordClaudeAutoMemoryOwnership();
  settings.env = { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  try {
    writeJsonFileAtomic(claudeSettingsPath(), settings);
  } catch (error: unknown) {
    // A record without the key would let a later uninstall remove a "1" the
    // user sets by hand afterwards.
    forgetClaudeAutoMemoryOwnership();
    throw error;
  }
  return true;
}

/** The browser checkbox is a reversible setting, including on reinstallation. */
export function enableClaudeAutoMemory(): void {
  const settings = readJsonSafe<Record<string, any>>(claudeSettingsPath(), {});
  if (clearClaudeAutoMemoryOverride(settings)) writeJsonFileAtomic(claudeSettingsPath(), settings);
  if (ownsClaudeAutoMemoryOverride()) forgetClaudeAutoMemoryOwnership();
}

type ClaudeAutoMemoryChoice = 'disable' | 'leave-enabled' | 'not-applicable';

export async function resolveClaudeAutoMemoryChoice(
  selectedIDEs: string[],
  options: InstallOptions,
): Promise<ClaudeAutoMemoryChoice> {
  if (!selectedIDEs.includes('claude-code')) {
    return 'not-applicable';
  }

  if (options.disableAutoMemory) {
    return 'disable';
  }

  // Updating never changes or re-asks this optional preference.
  if (options.update) return 'not-applicable';

  if (!isInteractive) {
    return 'leave-enabled';
  }

  const choice = await p.select<'leave-enabled' | 'disable'>({
    message: 'Disable Claude Code auto-memory?',
    options: [
      {
        value: 'leave-enabled',
        label: 'Leave enabled',
        hint: 'Recommended; keeps Claude Code native memory visible on startup.',
      },
      {
        value: 'disable',
        label: 'Disable auto-memory',
        hint: 'Only if you explicitly want claude-mem to replace native startup memory.',
      },
    ],
    initialValue: 'leave-enabled',
  });

  // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
  if (p.isCancel(choice) || typeof choice === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  return choice;
}

export function makeIDETask(ideId: string, summary: InstallSummary, dshProfile?: string): TaskDescriptor | null {
  const recordFailure = (label: string, output: string) => {
    // Route every per-IDE failure through the central decision point. A single
    // IDE failure is FAIL_LOUD_PER_IDE (partial install); the summary headline
    // and exit code reflect it. The stderr is preserved verbatim in `details`.
    installerError(ErrorSeverity.FAIL_LOUD_PER_IDE, {
      component: label,
      ide: ideId,
      phase: 'ide-install',
      cause: new Error(label),
      details: output && output.trim().length > 0 ? output.trim().slice(0, 4000) : undefined,
    }, summary);
  };

  switch (ideId) {
    case 'claude-code': {
      return {
        title: 'Claude Code: registering plugin',
        task: async () => `Claude Code: plugin registered ${styleText('green', 'OK')}`,
      };
    }

    case 'cursor': {
      return {
        title: 'Cursor: installing hooks + MCP',
        task: async (message) => {
          message('Loading Cursor installer…');
          const { installCursorHooks, configureCursorMcp } = await import('../../services/integrations/CursorHooksInstaller.js');
          message('Installing Cursor hooks…');
          const { result: cursorResult, output: hooksOutput } = await bufferConsole(() => installCursorHooks('user'));
          if (cursorResult !== 0) {
            recordFailure('Cursor: hook installation failed', hooksOutput);
            return `Cursor: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Cursor MCP…');
          const { result: mcpResult } = await bufferConsole(async () => configureCursorMcp('user'));
          if (mcpResult === 0) {
            return `Cursor: hooks + MCP installed ${styleText('green', 'OK')}`;
          }
          return `Cursor: hooks installed; MCP setup failed — run \`npx claude-mem mcp\` ${styleText('yellow', '!')}`;
        },
      };
    }

    case 'grok-bot': {
      return {
        title: 'Grok Bot: installing transcript watch',
        task: async (message) => {
          message('Configuring Grok Bot transcript watch…');
          const { installGrokBotIntegration } = await import('../../services/integrations/GrokBotInstaller.js');
          const { result, output } = await bufferConsole(async () => installGrokBotIntegration());
          if (result !== 0) {
            recordFailure('Grok Bot: transcript watch installation failed', output);
            return `Grok Bot: transcript watch installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Grok Bot: transcript watch installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'kimi': {
      return {
        title: 'Kimi Code: installing hooks + MCP',
        task: async (message) => {
          message('Loading Kimi installer…');
          const { installKimiHooks, configureKimiMcp } = await import('../../services/integrations/KimiHooksInstaller.js');
          message('Installing Kimi hooks…');
          const { result: hooksResult, output: hooksOutput } = await bufferConsole(async () => installKimiHooks());
          if (hooksResult !== 0) {
            recordFailure('Kimi Code: hook installation failed', hooksOutput);
            return `Kimi Code: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Kimi MCP…');
          const { result: mcpResult } = await bufferConsole(async () => configureKimiMcp());
          if (mcpResult === 0) {
            return `Kimi Code: hooks + MCP installed ${styleText('green', 'OK')}`;
          }
          return `Kimi Code: hooks installed; MCP setup failed — run \`npx claude-mem kimi install\` ${styleText('yellow', '!')}`;
        },
      };
    }

    case 'devin': {
      return {
        title: 'Devin: installing hooks + MCP',
        task: async (message) => {
          message('Loading Devin installer…');
          const { installDevinHooks, configureDevinMcp } = await import('../../services/integrations/DevinHooksInstaller.js');
          message('Installing Devin hooks…');
          const { result, output } = await bufferConsole(async () => installDevinHooks());
          if (result !== 0) {
            recordFailure('Devin: hook installation failed', output);
            return `Devin: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          message('Configuring Devin MCP…');
          const { result: mcpResult, output: mcpOutput } = await bufferConsole(async () => configureDevinMcp());
          if (mcpResult === 0) {
            return `Devin: hooks + MCP installed ${styleText('green', 'OK')}`;
          }
          installerError(ErrorSeverity.WARN_CONTINUE, {
            component: 'devin',
            ide: 'devin',
            phase: 'ide-install',
            cause: new Error('Devin hooks installed, but MCP setup failed.'),
            remediation: 'Fix the problem named above, then run `npx claude-mem devin install`.',
            details: mcpOutput,
          }, summary);
          return `Devin: hooks installed; MCP setup failed — run \`npx claude-mem devin install\` ${styleText('yellow', '!')}`;
        },
      };
    }

    case 'zcode': {
      return {
        title: 'ZCode: installing hooks + MCP',
        task: async (message) => {
          message('Loading ZCode installer…');
          const { installZCode, readZCodeStatus } = await import('../../services/integrations/ZCodeHooksInstaller.js');
          message('Installing ZCode hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installZCode());
          if (result !== 0) {
            recordFailure('ZCode: hooks + MCP installation failed', output);
            return `ZCode: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          // Ask the status function, not the printed text: a run without a
          // terminal buffers no output, so a phrase match never fires there.
          if (readZCodeStatus().status === 'disabled') {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'zcode',
              ide: 'zcode',
              phase: 'ide-install',
              cause: new Error('ZCode hooks installed, but hooks.enabled is false in config.json.'),
              remediation: 'Set hooks.enabled to true in ~/.zcode/cli/config.json, then start a new ZCode session.',
              details: output,
            }, summary);
            return `ZCode: hooks + MCP installed, but hooks.enabled is false ${styleText('yellow', '!')}`;
          }
          return `ZCode: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'kiro': {
      return {
        title: 'Kiro: installing hooks + MCP',
        task: async (message) => {
          message('Loading Kiro installer…');
          const { installKiroHooks } = await import('../../services/integrations/KiroHooksInstaller.js');
          message('Installing Kiro hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installKiroHooks());
          if (result !== 0) {
            recordFailure('Kiro: hooks + MCP installation failed', output);
            return `Kiro: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Kiro: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'mcode': {
      return {
        title: 'MiniMax Code: installing hooks + MCP',
        task: async (message) => {
          message('Loading MiniMax Code installer…');
          const { installMCode, readMCodeStatus } = await import('../../services/integrations/MCodeHooksInstaller.js');
          message('Installing MiniMax Code hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installMCode());
          if (result !== 0) {
            recordFailure('MiniMax Code: hooks + MCP installation failed', output);
            return `MiniMax Code: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          // The installer keeps a user's "enabled": false, and its warning is
          // buffered away, so ask the status function like the ZCode task does.
          if (readMCodeStatus().status === 'disabled') {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'mcode',
              ide: 'mcode',
              phase: 'ide-install',
              cause: new Error('MiniMax Code hooks installed, but "enabled" is false in hooks.json.'),
              remediation: 'Set "enabled": true in ~/.minimax/hooks.json (or $MINIMAX_DATA_DIR/hooks.json), then start a new MiniMax Code session.',
              details: output,
            }, summary);
            return `MiniMax Code: hooks + MCP installed, but hooks are disabled ${styleText('yellow', '!')}`;
          }
          return `MiniMax Code: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'muse-code': {
      return {
        title: 'Muse Code: installing hooks + MCP',
        task: async (message) => {
          message('Loading Muse Code installer…');
          const { installMuseCode } = await import('../../services/integrations/MuseCodeHooksInstaller.js');
          message('Installing Muse Code hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installMuseCode());
          if (result !== 0) {
            recordFailure('Muse Code: hooks + MCP installation failed', output);
            return `Muse Code: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Muse Code: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'atomcode': {
      return {
        title: 'AtomCode: installing hooks + MCP',
        task: async (message) => {
          message('Loading AtomCode installer…');
          const { installAtomCode } = await import('../../services/integrations/AtomCodeHooksInstaller.js');
          message('Installing AtomCode hooks + MCP…');
          const { result, output } = await bufferConsole(async () => installAtomCode());
          if (result !== 0) {
            recordFailure('AtomCode: hooks + MCP installation failed', output);
            return `AtomCode: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `AtomCode: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'opencode': {
      return {
        title: 'OpenCode: installing plugin',
        task: async (message) => {
          message('Loading OpenCode installer…');
          const {
            installOpenCodeIntegration,
            getOpenCodeAgentsMdPath,
            OPENCODE_MCP_REGISTRATION_INCOMPLETE,
            OPENCODE_OLD_CONTEXT_BLOCK_LEFT,
          } = await import('../../services/integrations/OpenCodeInstaller.js');
          message('Installing OpenCode plugin…');
          const { result, output } = await bufferConsole(() => installOpenCodeIntegration());
          if (result === OPENCODE_MCP_REGISTRATION_INCOMPLETE) {
            // The plugin is installed; only the MCP entry is missing. That is a
            // partial install, not a failed IDE: record a WARN_CONTINUE warning
            // (exit 0) and keep the integration's captured output so its
            // remediation reaches the user after the spinners.
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'opencode',
              phase: 'ide-install',
              cause: new Error('OpenCode plugin installed, but MCP registration is incomplete (mcp-server.cjs not found).'),
              remediation: 'Restore the plugin build, then re-run `npx claude-mem install --ide=opencode` to register the MCP server.',
              details: output,
            }, summary);
            return `OpenCode: plugin installed; MCP registration incomplete ${styleText('yellow', '!')}`;
          }
          if (result === OPENCODE_OLD_CONTEXT_BLOCK_LEFT) {
            // Installed, but the stale memory block an older install wrote into
            // the global AGENTS.md is still there: a warning with the remedy.
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'opencode',
              phase: 'ide-install',
              cause: new Error(`OpenCode plugin installed, but the old claude-mem memory block in ${getOpenCodeAgentsMdPath()} could not be removed; OpenCode shows it in every project.`),
              remediation: 'Delete the <claude-mem-context> block from that file (or fix its permissions and re-run `npx claude-mem install --ide=opencode`).',
              details: output,
            }, summary);
            return `OpenCode: plugin installed; old AGENTS.md memory block left in place ${styleText('yellow', '!')}`;
          }
          if (result !== 0) {
            recordFailure('OpenCode: plugin installation failed', output);
            return `OpenCode: plugin installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OpenCode: plugin installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'hermes': {
      return {
        title: 'Hermes Agent: installing memory provider',
        task: async (message) => {
          message('Loading Hermes installer…');
          const { installHermesIntegration } = await import('../../services/integrations/HermesInstaller.js');
          message('Installing the memory provider plugin…');
          const { result, output } = await bufferConsole(async () => installHermesIntegration());
          if (result !== 0) {
            recordFailure('Hermes Agent: memory provider installation failed', output);
            return `Hermes Agent: memory provider installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Hermes Agent: memory provider installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'pi': {
      return {
        title: 'Pi: installing memory extension',
        task: async () => {
          const { installPiExtension } = await import('../../services/integrations/PiInstaller.js');
          const { result, output } = await bufferConsole(async () => installPiExtension());
          if (result !== 0) {
            recordFailure('Pi: memory extension installation failed', output);
            return 'Pi: extension installation failed';
          }
          return 'Pi: extension files installed; automatic capture is unverified. Pi 0.79.6 provides manual recall only. ' +
            'Check your Pi version and update Pi if needed: https://github.com/thedotmack/claude-mem/blob/main/docs/pi-native-capture.md';
        },
      };
    }
    case 'dsh': {
      return {
        title: 'DeepSeek Harness: installing native memory',
        task: async () => {
          const { installDeepSeekHarness } = await import('../../services/integrations/DeepSeekHarnessInstaller.js');
          const { result, output } = await bufferConsole(() => installDeepSeekHarness(dshProfile));
          if (result === 2) {
            installerError(ErrorSeverity.WARN_CONTINUE, {
              component: 'dsh', phase: 'ide-install',
              cause: new Error('DeepSeek Harness plugin installed, but transcript capture is incomplete.'),
              remediation: 'Check the transcript config and CLAUDE_MEM_TRANSCRIPTS_ENABLED, then re-run npx claude-mem install --ide dsh --dsh-profile ' + (dshProfile ?? 'web') + '.',
              details: output,
            }, summary);
            return 'DeepSeek Harness: plugin installed; transcript setup incomplete';
          }
          if (result !== 0) {
            recordFailure('DeepSeek Harness: native memory installation failed', output);
            return 'DeepSeek Harness: installation failed';
          }
          return 'DeepSeek Harness: native memory installed';
        },
      };
    }
    case 'omp': {
      return {
        title: 'OMP: installing hooks',
        task: async (message) => {
          message('Loading OMP installer…');
          const { installOmpHooks } = await import('../../services/integrations/OmpHooksInstaller.js');
          message('Installing OMP hooks…');
          const { result, output } = await bufferConsole(() => installOmpHooks());
          if (result !== 0) {
            recordFailure('OMP: hook installation failed', output);
            return `OMP: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OMP: hooks installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'windsurf': {
      return {
        title: 'Windsurf: installing hooks',
        task: async (message) => {
          message('Loading Windsurf installer…');
          const { installWindsurfHooks } = await import('../../services/integrations/WindsurfHooksInstaller.js');
          message('Installing Windsurf hooks…');
          const { result, output } = await bufferConsole(() => installWindsurfHooks());
          if (result !== 0) {
            recordFailure('Windsurf: hook installation failed', output);
            return `Windsurf: hook installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Windsurf: hooks installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'openclaw': {
      return {
        title: 'OpenClaw: installing plugin',
        task: async (message) => {
          message('Loading OpenClaw installer…');
          const { installOpenClawIntegration } = await import('../../services/integrations/OpenClawInstaller.js');
          message('Copying plugin files…');
          const { result, output } = await bufferConsole(() => installOpenClawIntegration());
          if (result !== 0) {
            recordFailure('OpenClaw: plugin installation failed', output);
            return `OpenClaw: plugin installation failed ${styleText('red', 'FAIL')}`;
          }
          return `OpenClaw: plugin installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 't3code': {
      return {
        title: 'T3 Code: registering native provider plugins',
        task: async (message) => {
          message('Installing hooks and MCP for T3 Code providers…');
          const { installT3Code } = await import('../../services/integrations/T3CodeInstaller.js');
          const { result, output } = await bufferConsole(() => installT3Code(marketplaceDirectory()));
          if (result !== 0) {
            recordFailure('T3 Code: integration setup failed', output);
            return `T3 Code: integration setup failed ${styleText('red', 'FAIL')}`;
          }
          return `T3 Code: native provider plugins registered ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'codex-cli': {
      return {
        title: 'Codex CLI: registering hooks marketplace',
        task: async (message) => {
          message('Loading Codex CLI installer…');
          const { installCodexCli } = await import('../../services/integrations/CodexCliInstaller.js');
          message('Registering native Codex hooks…');
          const { result, output } = await bufferConsole(() => installCodexCli(marketplaceDirectory()));
          if (result !== 0) {
            recordFailure('Codex CLI: integration setup failed', output);
            return `Codex CLI: integration setup failed ${styleText('red', 'FAIL')}`;
          }
          // The installer's own text with this step is buffered away on success, and Codex
          // skips an untrusted hook without saying so (#6419).
          return `Codex CLI: hooks registered ${styleText('green', 'OK')} — trust them once in interactive ${styleText('bold', 'codex')} when it asks, or with ${styleText('bold', '/hooks')} (${styleText('bold', 'codex exec')} skips untrusted hooks)`;
        },
      };
    }

    case 'antigravity': {
      return {
        title: 'Antigravity: installing hooks + MCP',
        task: async (message) => {
          message('Loading Antigravity CLI installer…');
          const { installAntigravityCliHooks } = await import('../../services/integrations/AntigravityCliHooksInstaller.js');
          message('Installing Antigravity hooks + MCP…');
          const { result, output } = await bufferConsole(() => installAntigravityCliHooks());
          if (result !== 0) {
            recordFailure('Antigravity: hooks + MCP installation failed', output);
            return `Antigravity: hooks + MCP installation failed ${styleText('red', 'FAIL')}`;
          }
          return `Antigravity: hooks + MCP installed ${styleText('green', 'OK')}`;
        },
      };
    }

    case 'copilot-cli':
    case 'copilot-vscode':
    case 'goose':
    case 'roo-code':
    case 'warp':
    case 'amp':
    case 'zed': {
      const allIDEs = detectInstalledIDEs();
      const ideInfo = allIDEs.find((i) => i.id === ideId);
      const ideLabel = ideInfo?.label ?? ideId;
      return {
        title: `${ideLabel}: installing MCP integration`,
        task: async (message) => {
          message('Loading MCP installer…');
          const { MCP_IDE_INSTALLERS } = await import('../../services/integrations/McpIntegrations.js');
          const mcpInstaller = MCP_IDE_INSTALLERS[ideId];
          if (!mcpInstaller) {
            return `${ideLabel}: MCP installer not found ${styleText('yellow', '!')}`;
          }
          message(`Configuring ${ideLabel} MCP…`);
          const { result, output } = await bufferConsole(() => mcpInstaller());
          if (result !== 0) {
            recordFailure(`${ideLabel}: MCP integration failed`, output);
            return `${ideLabel}: MCP integration failed ${styleText('red', 'FAIL')}`;
          }
          return `${ideLabel}: MCP integration installed ${styleText('green', 'OK')}`;
        },
      };
    }

    default: {
      return null;
    }
  }
}

async function setupIDEs(selectedIDEs: string[], summary: InstallSummary, dshProfile?: string): Promise<string[]> {
  const tasks: TaskDescriptor[] = [];
  for (const ideId of selectedIDEs) {
    const taskDescriptor = makeIDETask(ideId, summary, dshProfile);
    if (taskDescriptor) tasks.push(taskDescriptor);
  }

  if (tasks.length > 0) {
    await runTasks(tasks);
  }

  // FAIL_LOUD_PER_IDE failures were recorded on the summary; if EVERY selected
  // IDE failed, escalate to an ABORT (all-ides-failed) — a fully failed install
  // must not print "Installation Complete".
  if (selectedIDEs.length > 0 && summary.failedIDEs.length === selectedIDEs.length) {
    installerError(ErrorSeverity.ABORT, {
      component: 'all-ides',
      phase: 'ide-install',
      cause: new Error(`All ${selectedIDEs.length} selected agent integrations failed.`),
    }, summary);
  }

  return summary.failedIDEs;
}

/** Enable the selected host after sync setup provisioned the common local runtime. */
export async function installSyncCaptureHost(host: string): Promise<void> {
  if (host === 'gemini-cli') {
    const { handleGeminiCommand } = await import('../../services/integrations/GeminiHooksInstaller.js');
    if (await handleGeminiCommand('install') !== 0) throw new Error('Could not configure Gemini CLI hooks.');
    return;
  }
  if (host === 'claude-code') {
    registerMarketplace();
    registerPlugin(readPluginVersion());
    enablePluginInClaudeSettings();
  }
  await setupIDEs([host === 'antigravity-cli' ? 'antigravity' : host], createInstallSummary());
}

function applyClaudeCodePathSetupIfNeeded(): void {
  // Claude Code's native installer drops `claude` in ~/.local/bin; only then
  // does this caller need ~/.local/bin on PATH. The appender itself is shared
  // with the claude-mem launcher setup (src/launcher/install-launcher.ts).
  if (!existsSync(join(homedir(), '.local', 'bin', 'claude'))) return;
  ensureLocalBinOnShellPath({ purposeLabel: 'Claude Code', logger: log });
}

export function claudeCodeInstallCommand(windows = IS_WINDOWS): string {
  return windows
    ? 'powershell -ExecutionPolicy ByPass -c "irm https://claude.ai/install.ps1 | iex"'
    : 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash';
}

async function installClaudeCode(): Promise<boolean> {
  const command = claudeCodeInstallCommand();
  const installShell = IS_WINDOWS ? (process.env.ComSpec ?? 'cmd.exe') : '/bin/bash';

  const spinner = isInteractive ? p.spinner() : null;
  spinner?.start('Installing Claude Code (this can take a few minutes — downloading the native build)…');

  return new Promise<boolean>((resolve) => {
    let captured = '';
    const child = spawnHidden(command, [], {
      shell: installShell,
      stdio: spinner ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    });

    child.stdout?.on('data', (chunk: Buffer) => { captured += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { captured += chunk.toString(); });

    child.on('error', (error: Error) => {
      spinner?.error('Claude Code install failed');
      if (captured) process.stderr.write(captured);
      log.error(`Claude Code install failed: ${error.message}`);
      log.info('You can install it manually later: https://claude.ai/install.sh');
      resolve(false);
    });

    child.on('exit', (code) => {
      if (code !== 0) {
        spinner?.error('Claude Code install failed');
        if (captured) process.stderr.write(captured);
        log.error(`Claude Code install failed (exit ${code ?? 'unknown'})`);
        log.info('You can install it manually later: https://claude.ai/install.sh');
        resolve(false);
        return;
      }
      spinner?.stop('Claude Code installed');
      if (!IS_WINDOWS) {
        try {
          applyClaudeCodePathSetupIfNeeded();
        } catch (error: unknown) {
          // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise); PATH setup is best-effort after a successful install.
          log.warn(`Could not auto-apply PATH setup: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      resolve(true);
    });
  });
}

async function promptForIDESelection(): Promise<string[]> {
  const detectedIDEs = detectInstalledIDEs();
  const detected = detectedIDEs.filter((ide) => ide.detected);

  if (detected.length === 0) {
    log.warn('No supported agents detected — pick the one(s) you plan to use.');
  }

  const options = detectedIDEs.map((ide) => {
    const detectedTag = ide.detected ? ' [detected]' : '';
    return {
      value: ide.id,
      label: ide.label,
      hint: `${ide.hint}${detectedTag}`,
    };
  });

  // Prefer the agents already installed; Claude Code is the fallback when none are detected.
  const preselected = initialIDESelection(detectedIDEs);

  const result = await p.multiselect({
    message: 'Which agents do you use?',
    options,
    initialValues: preselected,
    required: true,
  });

  if (p.isCancel(result)) {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  const selected = result as string[];
  if (selected.includes('claude-code') && !detectedIDEs.find(ide => ide.id === 'claude-code')?.detected) {
    const installHost = await p.confirm({ message: 'Install Claude Code now?', initialValue: true });
    if (p.isCancel(installHost)) { p.cancel('Installation cancelled.'); process.exit(0); }
    if (installHost && !await installClaudeCode()) {
      log.warn('Claude Code installation failed. Choose an agent again, or decline the host installation to set it up later.');
      return promptForIDESelection();
    }
  }
  return selected;
}

/** The same agent inventory and installed skill preferences are offered in the browser. */
export function browserInstallCatalog(options: InstallOptions, reinstall: boolean): SetupInstallCatalog {
  const agents = detectInstalledIDEs().map(agent => ({ ...agent, hint: agent.hint ?? '' }));
  const skillsRoot = join(npmPackagePluginDirectory(), 'skills');
  const disabled = readDisabledSkills();
  const skills = readdirSync(skillsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(skillsRoot, entry.name, 'SKILL.md')))
    .map(entry => {
      const source = readFileSync(join(skillsRoot, entry.name, 'SKILL.md'), 'utf8');
      const description = source.match(/^description:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '') ?? '';
      return { id: entry.name, label: entry.name, description, required: RUNTIME_REQUIRED_SKILLS.has(entry.name) };
    }).sort((a, b) => a.id.localeCompare(b.id));
  const consent = explainTelemetryConsent(process.env, loadTelemetryConfig());
  // A saved model outside the accepted set (a gateway model after switching auth, or an old pinned id) would make
  // the browser's At Home step throw in promptClaudeModel; offer the default instead and leave the saved value alone.
  const savedModel = options.model ?? String(getSetting('CLAUDE_MEM_MODEL') || 'haiku');
  const claudeModel = CLAUDE_MODEL_CHOICES.has(savedModel) || resolveClaudeAuthMethod() === 'gateway' ? savedModel : 'haiku';
  return {
    agents, skills, reinstall,
    defaults: {
      agents: options.ide ? [canonicalIntegrationId(options.ide)] : initialIDESelection(agents),
      skills: skills.filter(skill => skill.required || !disabled.has(skill.id)).map(skill => skill.id),
      installClaudeCode: false,
      disableAutoMemory: options.disableAutoMemory === true
        || readJsonSafe<Record<string, any>>(claudeSettingsPath(), {}).env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY === '1',
      telemetryEnabled: consent.enabled,
      claudeModel,
      ...(options.dshProfile ? { dshProfile: options.dshProfile } : {}),
    },
    telemetryLocked: !!process.env.CI || consent.source === 'DO_NOT_TRACK' || consent.source === 'env',
    skillsLocked: process.env.CLAUDE_MEM_SKILLS_DISABLED !== undefined,
    // Older setup pages also honor this flag. The terminal owns the signup.
    emailEnabled: false,
  };
}

/** The browser's model counts only when the person changed it; an untouched default keeps the saved setting. */
function browserModelChoice(selection: SetupInstallSelection, catalog: SetupInstallCatalog, current: string | undefined): string | undefined {
  return selection.claudeModel && selection.claudeModel !== catalog.defaults.claudeModel ? selection.claudeModel : current;
}

/** Finish an opt-in already entered into a pending setup from an older installer. */
async function applyLegacyBrowserEmail(selection: SetupInstallSelection, version: string): Promise<void> {
  const email = selection.email?.trim();
  if (!email) return;
  const note = selection.note?.trim() ?? '';
  const prior = readStoredSignup();
  if (prior?.email === email && prior.note === note && prior.sent) return;
  const sent = await submitEmailSignup({ email, note, version });
  if (!mergeSettings({ CLAUDE_MEM_ONLINE_SIGNUP_EMAIL: email, CLAUDE_MEM_ONLINE_SIGNUP_NOTE: note,
    CLAUDE_MEM_ONLINE_SIGNUP_AT: new Date().toISOString(), CLAUDE_MEM_ONLINE_SIGNUP_SENT: String(sent) })) {
    throw new Error('Could not save your email preference.');
  }
}

export function copyPluginToMarketplace(): void {
  const marketplaceDir = marketplaceDirectory();
  const packageRoot = npmPackageRootDirectory();

  const attribution = readProjectAttribution(packageRoot);
  ensureDirectoryExists(marketplaceDir);

  const allowedTopLevelEntries = [
    '.agents',
    '.claude-plugin',
    '.codex-plugin',
    '.cursor-plugin',
    'claude-mem-cursor',
    'claude-mem-grok-bot',
    'plugin',
    'package-lock.json',
    'openclaw',
    'omp',
    'hermes',
    'pi',
    'dsh',
    'dist',
    'README.md',
  ];

  for (const entry of allowedTopLevelEntries) {
    const sourcePath = join(packageRoot, entry);
    const destPath = join(marketplaceDir, entry);
    if (!existsSync(sourcePath)) continue;

    if (existsSync(destPath)) {
      rmSync(destPath, { recursive: true, force: true });
    }
    cpSync(sourcePath, destPath, {
      recursive: true,
      force: true,
    });
  }

  replaceOwnedFiles(marketplaceDir, attribution);

  writeTrimmedMarketplacePackageJson(packageRoot, marketplaceDir);
  writeTrimmedMarketplaceManifest(marketplaceDir);
  applyInstalledSkillSelection(join(marketplaceDir, 'plugin'));
}

/**
 * Keep only the marketplace entries whose local `source` shipped.
 *
 * The repo's root .claude-plugin/marketplace.json also lists cmem-pro
 * (`./cowork`), which the npm package does not ship. Copied verbatim, the
 * manifest would advertise a plugin whose source is missing from the
 * marketplace directory, so drop every entry whose relative source path does
 * not exist there. Non-path sources (a GitHub repo object) are kept as-is.
 */
export function writeTrimmedMarketplaceManifest(marketplaceDir: string): void {
  const manifestPath = join(marketplaceDir, '.claude-plugin', 'marketplace.json');
  if (!existsSync(manifestPath)) return;

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as { plugins?: unknown };
  if (!Array.isArray(manifest.plugins)) return;

  const shipped = manifest.plugins.filter((entry) => {
    const source = (entry as { source?: unknown } | null)?.source;
    return typeof source !== 'string' || !source.startsWith('.') || existsSync(join(marketplaceDir, source));
  });
  if (shipped.length === manifest.plugins.length) return;

  writeJsonFileAtomic(manifestPath, { ...manifest, plugins: shipped });
}

/**
 * Write a runtime-only package.json into the marketplace directory.
 *
 * The root package.json declares ~40 dev-only tree-sitter grammars whose peer
 * ranges conflict (@derekstride/tree-sitter-sql wants tree-sitter@^0.21.0 while
 * @tree-sitter-grammars/tree-sitter-lua wants tree-sitter@^0.22.4). Copying it
 * verbatim makes `npm install --omit=dev` still resolve those dev edges and
 * abort with ERESOLVE (#3636). A consumer install needs only the two live
 * runtime deps, so we strip devDependencies and trustedDependencies before npm
 * ever sees the graph.
 */
export function writeTrimmedMarketplacePackageJson(packageRoot: string, marketplaceDir: string): void {
  const sourcePath = join(packageRoot, 'package.json');
  if (!existsSync(sourcePath)) return;

  const pkg = JSON.parse(readFileSync(sourcePath, 'utf-8')) as Record<string, unknown>;
  delete pkg.devDependencies;
  delete pkg.trustedDependencies;

  writeJsonFileAtomic(join(marketplaceDir, 'package.json'), pkg);
}

/**
 * The plugin files are already replaced when this runs, so a bad selection
 * (invalid name, held lock, foreign parked folder) must not stop install or
 * repair before dependencies install: warn loudly and keep the skills as they are.
 */
function applyInstalledSkillSelection(pluginRoot: string): void {
  let result;
  try {
    result = applyConfiguredSkillSelection(pluginRoot);
  } catch (error) {
    // [ANTI-PATTERN IGNORED]: surfaced to the user via log.warn; the skill selection is optional and install must finish.
    log.warn(skillSelectionFailureMessage(error));
    return;
  }
  for (const warning of result.warnings) log.warn(warning);
}

export async function copyPluginToCache(version: string): Promise<void> {
  const sourcePluginDirectory = npmPackagePluginDirectory();
  const cachePath = pluginCacheDirectory(version);

  rmSync(cachePath, { recursive: true, force: true });
  ensureDirectoryExists(cachePath);
  cpSync(sourcePluginDirectory, cachePath, { recursive: true, force: true });
  applyInstalledSkillSelection(cachePath);

  // Prune superseded versions now that the new one has landed. Without this the
  // cache grew one directory per release forever, and every retained directory
  // stayed a runnable old-version worker source (#4105). The safe prune keeps
  // the just-written version plus N-1 and protects any live worker's version —
  // the repair path reaches here without stopping the worker, so a running
  // older worker must never lose its source directory. It also keeps the
  // newest version whose dependencies are complete: the one just copied has
  // none until "Setting up runtime" installs them, and that step can fail.
  // Pruning is housekeeping: it runs inside runTasks, before the sign-in/trial
  // step, so any failure (a corrupt installed_plugins.json, say) only warns.
  try {
    const pruned = await prunePluginCacheSafely({ additionalProtectedVersions: [version] });
    if (pruned.retainedForLiveWorker) {
      log.info('Skipped cache prune: a worker is running but its version could not be read; retaining all versions.');
    } else if (pruned.removed.length > 0) {
      log.info(`Pruned ${pruned.removed.length} stale plugin cache version(s): ${pruned.removed.map(removed => describePrunedVersion(removed, pruned)).join(', ')}`);
    }
    for (const record of pruned.keptByProcessNameOverride) {
      log.info(describeProcessNameOverride(record));
    }
    for (const failure of pruned.failed) {
      log.warn(`Could not prune cache version ${failure.version}: ${failure.reason}`);
    }
  } catch (error: unknown) {
    log.warn(`Skipped cache prune: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function writeMarketplaceInstallMarkers(
  marketplaceDir: string,
  version: string,
  bunVersion: string,
  uvVersion: string,
): void {
  writeInstallMarker(marketplaceDir, version, bunVersion, uvVersion);
  // Hooks execute from marketplace/plugin, and Codex caches only that nested
  // directory. Keep the runtime marker beside the package.json the hook reads
  // so SessionStart does not report a completed install as missing.
  writeInstallMarker(join(marketplaceDir, 'plugin'), version, bunVersion, uvVersion);
}

/**
 * Install marketplace dependencies, strict-first.
 *
 * The old code ALWAYS passed
 * `--legacy-peer-deps`, papering over any real peer conflict unconditionally.
 * Now we run strict first and only fall back to `--legacy-peer-deps` on a
 * confirmed ERESOLVE token, announced loudly. `--ignore-scripts` is the default
 * (v12.6.2 lesson: a transitive postinstall can hang the install).
 */
async function runNpmInstallInMarketplace(summary: InstallSummary): Promise<void> {
  const marketplaceDir = marketplaceDirectory();
  const packageJsonPath = join(marketplaceDir, 'package.json');

  if (!existsSync(packageJsonPath)) return;

  const baseFlags = ['install', '--omit=dev', '--ignore-scripts'];
  const strictResult = await runNpmStrict(marketplaceDir, baseFlags);
  if (strictResult.code === 0) return;

  if (strictResult.timedOut) {
    installerError(ErrorSeverity.ABORT, {
      component: 'marketplace-npm-install',
      phase: 'marketplace-deps',
      cause: new Error('npm install timed out'),
      details: strictResult.stderr.slice(0, 4000),
    }, summary);
  }

  if (!isEresolve(strictResult.stderr)) {
    // A strict failure with no ERESOLVE is a real bug — never retry, ABORT.
    // npm's own error code goes in the cause so the taxonomy can name the fix.
    const npmCode = npmErrorCode(strictResult.stderr);
    installerError(ErrorSeverity.ABORT, {
      component: 'marketplace-npm-install',
      phase: 'marketplace-deps',
      cause: new Error(`npm install failed (exit ${strictResult.code})${npmCode ? `: ${npmCode}` : ''}`),
      details: strictResult.stderr.slice(0, 4000),
    }, summary);
  }

  // Confirmed ERESOLVE — log loudly, attempt one fallback with --legacy-peer-deps.
  log.warn('npm reported an ERESOLVE peer-dependency conflict in marketplace deps; retrying once with --legacy-peer-deps.');
  log.warn(extractEresolveBlock(strictResult.stderr));

  const legacyResult = await runNpmStrict(marketplaceDir, [...baseFlags, '--legacy-peer-deps']);
  if (legacyResult.code === 0) {
    summary.warnings.push({
      component: 'marketplace-npm-install',
      message: 'tree-sitter peer-dep ERESOLVE was resolved with the --legacy-peer-deps fallback. Benign for the marketplace install; re-evaluate when tree-sitter peer ranges change.',
      remediation: 'No action required.',
    });
    return;
  }

  installerError(ErrorSeverity.ABORT, {
    component: 'marketplace-npm-install',
    phase: 'marketplace-deps',
    cause: new Error(`npm install --legacy-peer-deps still failed (exit ${legacyResult.code}): ERESOLVE`),
    details: legacyResult.stderr.slice(0, 4000),
  }, summary);
}

/**
 * Merge installer settings into settings.json through the shared settings
 * document boundary. The whole document is kept (a Claude-Code-style `env`
 * wrapper and its root peers survive). An unreadable file is no longer reset
 * to `{}`: it is moved aside to `settings.json.corrupt-<epoch-ms>` (the user's
 * bytes are kept) and a fresh document is written, so a corrupt file can never
 * stop setup or drop the sign-in's memory key. Returns false only when the
 * write itself fails; the worker and hooks refuse-and-report instead. The
 * boundary writes settings.json owner-only from the first byte (it can carry
 * the CMEM Pro setup token and provider API keys).
 */
export function mergeSettings(
  updates: Record<string, string>,
  settingsPath: string = USER_SETTINGS_PATH,
  mutate?: (target: Record<string, unknown>) => void,
): boolean {
  const result = updateSettingsDocument(settingsPath, updates, {}, mutate, { quarantineCorrupt: true });
  if (result.status === 'refused') {
    const reason = result.error instanceof Error ? result.error.message : String(result.error);
    // A quarantined file is moved back when the fresh write fails; quarantinedTo
    // survives only if even that move failed, so say where the bytes are.
    log.error(result.quarantinedTo
      ? `Failed to write settings to ${settingsPath}: ${reason}. Its unreadable previous contents are in ${result.quarantinedTo}.`
      : `Failed to write settings to ${settingsPath}: ${reason}`);
    return false;
  }
  if (result.quarantinedTo) {
    log.warn(`${settingsPath} could not be read, so it was moved to ${result.quarantinedTo} and a fresh settings file was started. Copy back any settings you still need from it.`);
  }
  return true;
}

type ProviderId = 'claude' | 'codex' | 'gemini' | 'openrouter' | 'openai-compatible' | 'host';
/**
 * What the installer prompt may offer. `cmem` is a prompt-only sentinel: picking
 * it configures the generic OpenAI-compatible path (base URL + model + key) and
 * persists CLAUDE_MEM_PROVIDER='openrouter'. The worker only understands 'claude' |
 * 'codex' | 'gemini' | 'openrouter' | 'openai-compatible', so 'cmem' must never
 * reach settings.json.
 */
type ProviderChoice = ProviderId | 'cmem';
// Phase 1d: Persisted DB literals (`server_beta_schema_migrations`, job_type
// enums, `server-beta-worker` lockedBy marker) are intentionally preserved in
// the source code; runtime-selector dual-accepts both `'server'` and
// `'server-beta'` settings values, but the installer writes the new canonical
// form `'server'` going forward (settings keys: CLAUDE_MEM_SERVER_{URL,
// API_KEY,PROJECT_ID}).
type RuntimeId = 'worker' | 'server';

/** Read only persisted values: environment secrets must never be copied to disk. */
function readPersistedInstallerSettings(): Record<string, unknown> {
  try {
    return readFlatSettings(USER_SETTINGS_PATH) ?? {};
  } catch {
    // settings.json is optional and may be hand-edited; provider prompts retain
    // their normal recovery paths when it cannot be read.
    return {};
  }
}

function readRawStoredAuthMethod(): 'subscription' | 'api-key' | 'gateway' | undefined {
  try {
    const value = readFlatSettings(USER_SETTINGS_PATH)?.CLAUDE_MEM_CLAUDE_AUTH_METHOD;
    if (value === 'subscription' || value === 'api-key' || value === 'gateway') return value;
    return undefined;
  } catch {
    // [ANTI-PATTERN IGNORED]: settings.json is optional and may be absent or hand-edited into invalid JSON; falling back to env-based auth detection in resolveClaudeAuthMethod is the designed recovery.
    return undefined;
  }
}

function resolveClaudeAuthMethod(): 'subscription' | 'api-key' | 'gateway' {
  const stored = readRawStoredAuthMethod();
  if (stored) return stored;
  const env = loadClaudeMemEnv();
  if (env.ANTHROPIC_BASE_URL?.trim()) return 'gateway';
  if (env.ANTHROPIC_API_KEY?.trim()) return 'api-key';
  return 'subscription';
}

const DEFAULT_SERVER_RUNTIME_BASE_URL = 'http://127.0.0.1:37877';

function requireSupportedRuntime(selectedIDEs: string[], runtime: RuntimeId): void {
  if (runtime === 'server' && selectedIDEs.some(id => id === 'pi' || id === 'dsh')) {
    log.error('Pi and DeepSeek Harness currently require --runtime worker.');
    process.exit(1);
  }
}

async function promptRuntime(options: InstallOptions, selectedIDEs: string[]): Promise<RuntimeId> {
  if (options.update && options.runtime === undefined) {
    // Older installs used the worker before this setting existed. In particular,
    // do not run server bootstrap again: that can replace a saved URL or key.
    const stored = readPersistedInstallerSettings().CLAUDE_MEM_RUNTIME;
    const runtime = normalizeRuntimeFlag(typeof stored === 'string' ? stored : 'worker');
    if (runtime !== null) {
      requireSupportedRuntime(selectedIDEs, runtime);
      return runtime;
    }
    // An unrecognised runtime still needs the ordinary selection/validation.
  }
  // #2543 — non-interactive runtime selection via `--runtime`. When the flag is
  // present we never prompt and never fall back to the worker path: we resolve
  // the requested runtime deterministically and, for the server runtime, plan +
  // execute the server-specific setup (Docker stack, key gen, IDE MCP config).
  if (options.runtime !== undefined) {
    const requested = normalizeRuntimeFlag(options.runtime);
    if (requested === null) {
      log.error(`Unknown --runtime: ${options.runtime}. Allowed: worker, server`);
      process.exit(1);
    }
    requireSupportedRuntime(selectedIDEs, requested);
    if (requested === 'server') {
      await setupServerRuntimeNonInteractive(options);
      return 'server';
    }
    mergeSettings({ CLAUDE_MEM_RUNTIME: 'worker' });
    return 'worker';
  }

  if (!isInteractive) {
    mergeSettings({ CLAUDE_MEM_RUNTIME: 'worker' });
    return 'worker';
  }

  const selected = await p.select<RuntimeId>({
    message: 'Which runtime should claude-mem start after install?',
    options: [
      { value: 'worker', label: 'Worker', hint: 'stable compatibility path' },
      { value: 'server', label: 'Server (beta)', hint: 'REST V1, API keys, team-ready storage' },
    ],
    initialValue: 'worker',
  });

  // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
  if (p.isCancel(selected) || typeof selected === 'symbol') {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }

  requireSupportedRuntime(selectedIDEs, selected);
  mergeSettings({
    CLAUDE_MEM_RUNTIME: selected,
  });

  if (selected === 'server') {
    await maybeBootstrapServerApiKey();
  }
  return selected;
}

// #2543 — set up the server runtime non-interactively. Docker stack bring-up
// is config-only here (we log the command an operator must run / a CI
// provisioner executes); key generation reuses the same bootstrap path as the
// interactive flow (createServerApiKey via server-bootstrap), and the IDE MCP
// config target is recorded in settings so hooks resolve the server runtime.
async function setupServerRuntimeNonInteractive(options: InstallOptions): Promise<void> {
  const serverBaseUrl = (options.serverUrl ?? '').trim() || DEFAULT_SERVER_RUNTIME_BASE_URL;

  mergeSettings({ CLAUDE_MEM_RUNTIME: 'server', CLAUDE_MEM_SERVER_URL: serverBaseUrl });

  log.info(
    'Server runtime selected. Bring up the bundled stack with '
      + '`docker compose up -d postgres valkey claude-mem-server claude-mem-worker` '
      + `(pg + redis/valkey). The server listens at ${serverBaseUrl}.`,
  );

  // The server mounts its MCP endpoint at `<baseUrl>/v1/mcp` over HTTP (vs. the
  // worker's stdio transport); trailing slashes are trimmed so we never emit
  // `http://host//v1/mcp`.
  log.info(
    `IDE MCP config target for the server runtime: http ${serverBaseUrl.replace(/\/+$/, '')}/v1/mcp`,
  );

  await maybeBootstrapServerApiKey();
}

async function maybeBootstrapServerApiKey(): Promise<void> {
  // Only attempt if Postgres is configured. Without DATABASE_URL we cannot
  // reach the api_keys table — the operator must configure the server first
  // and rerun `claude-mem server keys rotate`.
  if (!process.env.CLAUDE_MEM_SERVER_DATABASE_URL) {
    log.warn(
      'Skipping local hook API key bootstrap: CLAUDE_MEM_SERVER_DATABASE_URL is not set. '
        + 'Run `npx claude-mem server keys rotate` after configuring Postgres to provision a key.',
    );
    return;
  }
  try {
    await bootstrapAndPersistServerApiKey();
  } catch (error: unknown) {
    // [ANTI-PATTERN IGNORED]: the failure is already surfaced to the user via the interactive-aware log.warn wrapper below (p.log.warn in a TTY, console.warn otherwise), including the manual remediation command.
    log.warn(
      `Failed to bootstrap server API key: ${error instanceof Error ? error.message : String(error)}. `
        + 'Hooks will fall back to the worker until you run `npx claude-mem server keys rotate`.',
    );
  }
}

async function bootstrapAndPersistServerApiKey(): Promise<void> {
  const { bootstrapServerApiKey, revokeServerApiKey, persistServerSettings } = await import(
    '../../services/hooks/server-bootstrap.js'
  );
  const result = await bootstrapServerApiKey();
  const persisted = persistServerSettings(USER_SETTINGS_PATH, {
    apiKey: result.rawKey,
    projectId: result.projectId,
  });
  if (persisted) {
    log.info(
      `Provisioned local hook API key (project=${result.projectId.slice(0, 8)}…). `
        + 'Settings saved with mode 0600.',
    );
    return;
  }
  // The key exists server-side but no hook can use it: revoke it rather than
  // leave an orphaned live credential, and say how to recover.
  await revokeServerApiKey(result.apiKeyId).catch((error: unknown) => {
    log.warn(`Could not revoke the unpersisted server API key: ${error instanceof Error ? error.message : String(error)}`);
  });
  log.warn('Server API key was provisioned but settings.json could not be updated. Repair or restore ~/.claude-mem/settings.json and rerun the installer.');
}

/**
 * Best-effort "open this URL in the user's browser". Every failure mode is
 * non-fatal — the caller has already printed the URL, so the worst case is the
 * user clicks it themselves.
 */
export function openBrowser(url: string): void {
  const opener = browserOpenCommand(url);
  if (!opener) return;
  try {
    spawnSync(opener.command, opener.args, { stdio: 'ignore' });
  } catch {
    // [ANTI-PATTERN IGNORED]: opening a browser is a convenience, not a step of the
    // install; the recovery is the URL already printed above this call, which the
    // user can open by hand. A headless box legitimately has no opener at all.
  }
}

/** At Home's answer to "Keep Cloud Sync on?" from the setup page; null when the page did not ask (sync off, older page). */
let browserCloudSyncDecision: CloudSyncKeepDecision | null = null;
/** Where the setup page saw Cloud Sync coming from when it asked (the worker's cloudSyncSource); older pages send none. */
let browserCloudSyncSource: CloudSyncSource | undefined;

/** What On The Go does on a machine that may already be set up (onTheGoWithExistingSetup). */
export const ON_THE_GO_EXISTING_SETUP = ['keep', 'activate-token', 'pair'] as const;
export type OnTheGoExistingSetup = (typeof ON_THE_GO_EXISTING_SETUP)[number];

/**
 * On The Go on a machine that may already be set up.
 * - 'activate-token': this run's install command delivered CMEM Pro memory and no hosted observer was active before
 *   this run: switch it on, with no checkout. The page sends a Cloud Sync offer with every On The Go choice (the
 *   'existing' billing default), so the offer alone does not decide this.
 * - 'pair': the usual checkout, when the person picked a paid Cloud Sync purchase. The page shows one only when it
 *   reports no existing plan (alreadyPro false); with alreadyPro it shows "Keep your existing plan" and opens no
 *   checkout, so its offer is only the default.
 * - 'keep': a hosted observer was active before this run, or an existing plan (alreadyPro) with no token memory.
 */
export function onTheGoWithExistingSetup(input: {
  hostedObserverBeforeRun: boolean;
  alreadyPro: boolean;
  tokenMemoryDelivered: boolean;
  cloudSyncOffer?: SetupCloudSyncOffer;
}): OnTheGoExistingSetup {
  if (input.hostedObserverBeforeRun) return 'keep';
  const pickedPurchase = Boolean(input.cloudSyncOffer) && !input.alreadyPro;
  if (input.tokenMemoryDelivered && !pickedPurchase) return 'activate-token';
  return input.alreadyPro ? 'keep' : 'pair';
}
/**
 * This install run saved a sync connection (saveReadyPairing: `--token`, or a sign-in that delivered sync). The
 * person just chose sync, so "Keep Cloud Sync on?" is not asked again in the same run.
 */
let cloudSyncConnectedThisRun = false;

let cloudSyncKeepPrompt: () => Promise<CloudSyncKeepDecision> = async () => {
  const choice = await p.select<CloudSyncKeepDecision>({
    message: `${CLOUD_SYNC_KEEP_QUESTION.title} ${CLOUD_SYNC_KEEP_QUESTION.detail}`,
    options: CLOUD_SYNC_KEEP_DECISIONS.map(value => ({ value, label: CLOUD_SYNC_KEEP_LABELS[value] })),
    initialValue: 'keep',
  });
  // Escaping the question changes nothing: sync stays as it was.
  return p.isCancel(choice) ? 'keep' : choice;
};
let terminalCanAsk = (): boolean => isInteractive;
/** Tests: the setup page's At Home answer and the Cloud Sync source it saw, as applyChoice records them. */
export function setBrowserCloudSyncAnswerForTests(decision: CloudSyncKeepDecision | null, source?: CloudSyncSource): void {
  browserCloudSyncDecision = decision;
  browserCloudSyncSource = source;
}
/** Tests: answer "Keep Cloud Sync on?" as an interactive terminal would. */
export function setCloudSyncKeepPromptForTests(prompt: () => Promise<CloudSyncKeepDecision>): void {
  cloudSyncKeepPrompt = prompt;
  terminalCanAsk = () => true;
}

/**
 * Memory now runs on this computer (the Claude plan, or At Home). When Cloud Sync is on, the person decides whether
 * it stays on: the setup page asked for At Home, an interactive terminal asks here. A run that cannot ask keeps sync
 * and says how to turn it off. Sync connected earlier in this same run is kept without asking. Turning it off blanks the same sync settings the Claude plan used to clear
 * (CLOUD_SYNC_OFF_SETTINGS); nothing else changes.
 */
async function settleCloudSyncForLocalMemory(options: InstallOptions, settings: Record<string, unknown>): Promise<void> {
  // The same answer the worker gives the setup page: the file with environment variables on top.
  const installerSource = cloudSyncSource(settings);
  const fromPage = options.providerSource === 'browser';
  // The page asked only because the worker saw sync on: a "turn off" then needs an answer even when this installer
  // sees none (the worker's own environment may hold it).
  if (installerSource === 'off' && !(fromPage && browserCloudSyncDecision === 'turn-off')) return;
  // An answer the page gave is the person's own; otherwise sync connected in this same run is kept without asking.
  const decision = fromPage
    ? browserCloudSyncDecision ?? (cloudSyncConnectedThisRun ? 'keep' : null)
    : cloudSyncConnectedThisRun ? 'keep' : terminalCanAsk() ? await cloudSyncKeepPrompt() : null;
  // The page's reading of the worker wins when it differs: the worker is the process that syncs.
  const source = decision === 'turn-off' ? cloudSyncTurnOffSource(installerSource, fromPage ? browserCloudSyncSource : undefined) : installerSource;
  if (decision === 'turn-off' && source !== 'settings') {
    // settings.json cannot turn off what an environment sets: say what to change, and never claim it is off.
    log.warn(CLOUD_SYNC_ENV_NOTES[source === 'env' ? 'turn-off' : 'worker-env']);
    return;
  }
  if (decision === 'turn-off') {
    if (!mergeSettings(CLOUD_SYNC_OFF_SETTINGS)) {
      p.cancel('Could not turn off Cloud Sync.');
      process.exit(1);
    }
    log.info('Cloud Sync is off. Memory stays on this computer.');
    return;
  }
  log.info(decision === 'keep' ? 'Cloud Sync stays on.' : source === 'env' ? cloudSyncEnvNote(false) : cloudSyncKeptNote(USER_SETTINGS_PATH));
}

/** Exported for tests: the provider step of `install` and `update`. */
export async function promptProvider(
  options: InstallOptions,
  /**
   * Null when login was skipped for an explicit local provider, or when an
   * interactive run left sign-in to this prompt (see `signIn`). The CMEM
   * branch below re-checks rather than assuming.
   */
  pairing: InstallerOAuthPairing | null,
  version: string,
  /** Runs the claude-mem sign-in when CMEM Pro is picked and no pairing exists yet. */
  signIn?: () => Promise<InstallerOAuthPairing | null>,
): Promise<ProviderId> {
  const initialProvider = (getSetting('CLAUDE_MEM_PROVIDER') as ProviderId) || 'claude';
  const persistedSettings = readPersistedInstallerSettings();

  const useSubscriptionAuth = () => {
    const wrote = mergeSettings(buildAnthropicMaxLocalSettings(persistedSettings));
    if (!wrote) {
      p.cancel('Could not save the local Anthropic Max configuration.');
      process.exit(1);
    }
    saveClaudeMemEnv({
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_BASE_URL: '',
      ANTHROPIC_AUTH_TOKEN: '',
    });
    log.info('Saved local Anthropic Max configuration.');
    log.info('Configured claude-mem to use your logged-in Claude SDK account.');
  };

  // A provider reused from settings on an update or non-interactive run is already
  // configured. Re-running the claude branch would call useSubscriptionAuth(),
  // which blanks the Pro memory key — a persisted Pro config
  // must survive a non-TTY `npx claude-mem update` untouched.
  if (options.providerSource === 'persisted' && options.provider) {
    return options.provider;
  }

  let selectedProvider: ProviderChoice;
  if (options.provider) {
    selectedProvider = options.provider;
  } else {
    if (!isInteractive) {
      throw new Error('Non-interactive provider validation did not run.');
    }
    options.providerSource = 'prompt';
    const labels = buildProviderLabels();

    // Multiselect gives both choices square controls. Exactly one provider is
    // still required; selecting both re-opens the prompt instead of guessing.
    while (true) {
      const providerResult = await p.multiselect<ProviderChoice>({
        message: PROVIDER_PROMPT_MESSAGE,
        options: [
          { value: 'cmem', label: labels.cmem, hint: labels.cmemHint },
          { value: 'claude', label: labels.claude, hint: labels.claudeHint },
        ],
        // CMEM Pro pre-selected: it is the recommended path and the one the
        // funnel is built around. Selecting it no longer means "pay now" —
        // it opens the offer page to read first.
        initialValues: ['cmem'],
        required: true,
      });
      // @clack/prompts 1.8: isCancel narrows to unique CANCEL_SYMBOL, not generic symbol.
      if (p.isCancel(providerResult) || !Array.isArray(providerResult)) {
        p.cancel('Installation cancelled.');
        process.exit(1);
      }
      if (providerResult.length === 1) {
        selectedProvider = providerResult[0];
        break;
      }
      log.warn('Select exactly one provider.');
    }
  }

  // CMEM Pro: no new provider code. The worker's OpenRouter client is a generic
  // OpenAI-compatible client whose endpoint and model both come from settings,
  // so "use the CMEM observer model" is four settings writes and nothing else.
  if (selectedProvider === 'cmem') {
    if (!pairing && signIn) {
      pairing = await signIn();
      if (!pairing) {
        p.cancel('CMEM Pro needs a claude-mem sign-in. Run npx claude-mem install again to retry, or pick your Anthropic plan.');
        process.exit(1);
      }
    }
    if (!pairing) {
      // Unreachable via the flag that skips login (it forces 'claude'), but a
      // future caller passing null here would otherwise enroll against nothing.
      throw new Error('CMEM Pro requires a signed-in claude-mem account.');
    }
    // The billing disclosure lives on the checkout page, not here. It is a term
    // of the charge, so it belongs on the screen that takes the payment method,
    // where it can be shown next to the price and the card field. Re-asking for
    // it in the terminal made the user consent twice to the same thing, before
    // ever seeing what they were agreeing to.
    const enrollment = await completeCmemTrialPairing(pairing, version);
    if (!enrollment) {
      p.cancel('CMEM Pro setup was not completed. Run npx claude-mem install to try again.');
      process.exit(1);
    }
    // A sync-only account (Cloud Sync or a TeamBrain seat) gets no CMEM Pro
    // observer. Its sync connection is already saved; the observer and the
    // provider settings stay exactly as they are, and no staged or earlier
    // gateway key is promoted in their place. This pairing comes from a plain sign-in
    // (requireInstallerOAuthLogin), never a Cloud-only one, so readyForPairing keeps a Pro
    // or trial memory key here and a memory-less delivery is Cloud Sync or a seat.
    if (!enrollment.memory) {
      if (enrollment.plan === 'cloud_sync') {
        log.info(`Cloud Sync is connected. Memory keeps its current provider (${initialProvider}). Hosted tokens are available separately at https://cmem.ai/hosted-tokens.`);
      } else {
        log.warn(`This account syncs through a TeamBrain seat, which does not include CMEM Pro's observer. Memory keeps its current provider (${initialProvider}). CMEM Pro: ${proTrialUrl('installer')}`);
      }
      return initialProvider;
    }
    const cmemCredentials = resolveCmemMemoryCredentials(enrollment.memory, persistedSettings);
    if (!cmemCredentials) {
      p.cancel('CMEM Pro did not return memory credentials. Run npx claude-mem install to try again.');
      process.exit(1);
    }

    const wrote = mergeSettings(buildCmemActivationSettings(cmemCredentials));
    if (!wrote) {
      p.cancel('Could not save the CMEM Pro configuration.');
      process.exit(1);
    }
    if (cmemCredentials.clearFallback) clearProFallback();
    log.info('CMEM Pro configured with your signed-in memory key.');
    return 'openrouter';
  }

  if (selectedProvider === 'claude') {
    useSubscriptionAuth();
    await settleCloudSyncForLocalMemory(options, persistedSettings);
    return 'claude';
  }

  if (selectedProvider === 'codex') {
    const model = options.model?.trim();
    if (options.model !== undefined && !model) {
      throw new Error('Codex model must not be empty. Omit --model to keep the current Codex model setting.');
    }
    const wrote = mergeSettings({
      CLAUDE_MEM_PROVIDER: 'codex',
      ...(model ? { CLAUDE_MEM_CODEX_MODEL: model } : {}),
    });
    if (!wrote) {
      p.cancel('Could not save the Codex provider configuration.');
      process.exit(1);
    }
    log.info('Configured Codex subscription provider. Run `codex login` before starting the worker.');
    return 'codex';
  }

  if (selectedProvider === 'host') {
    const observerModel = options.ide === 'grok-bot' ? 'grok-bot' : 'cursor';
    const wrote = mergeSettings(buildHostObserverSettings(observerModel, persistedSettings));
    if (!wrote) {
      p.cancel('Could not save the host observer configuration.');
      process.exit(1);
    }
    log.info(`Configured host observer for ${observerModel}.`);
    return 'openrouter';
  }

  if (selectedProvider === 'openai-compatible') {
    // Only a persisted configuration carries this provider, and it returned
    // above. The installer has no setup flow for it: the endpoint, model and
    // key are set in ~/.claude-mem/settings.json.
    throw new Error('The openai-compatible provider is configured in ~/.claude-mem/settings.json, not by the installer.');
  }

  const providerLabel = selectedProvider === 'gemini' ? 'Gemini' : 'OpenRouter';
  const keyEnvName = selectedProvider === 'gemini'
    ? 'CLAUDE_MEM_GEMINI_API_KEY'
    : 'CLAUDE_MEM_OPENROUTER_API_KEY';

  const existingKey = getSetting(keyEnvName as keyof SettingsDefaults) as string | undefined;
  const existingOpenRouterBaseUrl = selectedProvider === 'openrouter'
    ? String(getSetting('CLAUDE_MEM_OPENROUTER_BASE_URL') ?? '')
    : '';
  const existingKeyIsCmem = selectedProvider === 'openrouter'
    && isCmemGatewayUrl(existingOpenRouterBaseUrl);
  if (existingKey && existingKey.trim().length > 0 && !existingKeyIsCmem) {
    const wrote = mergeSettings({ CLAUDE_MEM_PROVIDER: selectedProvider });
    if (wrote) log.info(`Saved provider=${selectedProvider} to ~/.claude-mem/settings.json`);
    return selectedProvider;
  }

  if (!isInteractive) {
    throw new Error(`Non-interactive ${providerLabel} configuration is missing a personal API key.`);
  }

  const apiKeyResult = await p.password({
    message: `Paste your ${providerLabel} API key:`,
    mask: '*',
    validate: (v?: string) => (!v || v.trim().length === 0) ? 'API key required' : undefined,
  });

  // The owner chose this provider with --provider, so a cancel is a stop, never a request for the
  // Anthropic plan. Nothing is written and nothing is substituted (#5675).
  if (p.isCancel(apiKeyResult)) {
    p.cancel(
      `${providerLabel} setup cancelled: no API key was entered and your provider setting was not changed. `
      + `Run \`npx claude-mem install --provider ${selectedProvider}\` to try again, `
      + 'or `--provider claude` to use your Anthropic plan.',
    );
    process.exit(1);
  }

  const apiKey = String(apiKeyResult).trim();
  const updates = selectedProvider === 'openrouter'
    ? buildPersonalOpenRouterSettings(
      apiKey,
      readPersistedInstallerSettings(),
      SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_OPENROUTER_MODEL,
    )
    : {
      CLAUDE_MEM_PROVIDER: selectedProvider,
      [keyEnvName]: apiKey,
    };
  const wrote = mergeSettings(updates);
  if (wrote) {
    log.info(`Saved provider=${selectedProvider} to ~/.claude-mem/settings.json`);
  }
  return selectedProvider;
}

/**
 * The Claude models `--model` accepts outside the gateway. Model policy (CLAUDE.md): offer Claude Code's
 * aliases, never dated ids, so every install follows each new and cheaper release. Pinned ids stay accepted.
 */
export const CLAUDE_MODEL_CHOICES: ReadonlySet<string> = new Set([
  'haiku',
  'sonnet',
  'opus',
  'claude-haiku-4-5-20251001',
  'claude-sonnet-5',
  'claude-opus-4-8',
]);

/** `interactive: false` keeps the defaults (or `--model`) without asking: the browser funnel's At Home branch. */
async function promptClaudeModel(options: InstallOptions, interactive: boolean = isInteractive): Promise<void> {
  const allowed = CLAUDE_MODEL_CHOICES;
  const allowCustomModel = resolveClaudeAuthMethod() === 'gateway';

  if (options.model && !allowCustomModel) {
    if (!allowed.has(options.model)) {
      throw new Error(
        `Unknown Claude model: ${options.model}. Allowed: ${[...allowed].join(', ')}`,
      );
    }
    const wrote = mergeSettings({ CLAUDE_MEM_MODEL: options.model });
    if (wrote) {
      log.info(`Saved Claude model=${options.model} to ~/.claude-mem/settings.json`);
    }
    return;
  }
  if (options.model && allowCustomModel) {
    const wrote = mergeSettings({ CLAUDE_MEM_MODEL: options.model });
    if (wrote) {
      log.info(`Saved gateway model=${options.model} to ~/.claude-mem/settings.json`);
    }
    return;
  }

  if (!interactive) return;

  const initialModel = getSetting('CLAUDE_MEM_MODEL');

  if (allowCustomModel) {
    const result = await p.text({
      message: 'Which model should the gateway use?',
      placeholder: 'haiku',
      defaultValue: initialModel || 'haiku',
      validate: (v?: string) => (!v || v.trim().length === 0) ? 'Model required' : undefined,
    });

    if (p.isCancel(result)) {
      p.cancel('Installation cancelled.');
      process.exit(0);
    }

    const selectedModel = String(result).trim();
    const wrote = mergeSettings({ CLAUDE_MEM_MODEL: selectedModel });
    if (wrote) {
      log.info(`Saved gateway model=${selectedModel} to ~/.claude-mem/settings.json`);
    }
    return;
  }

  const initialValue = allowed.has(initialModel) ? initialModel : 'haiku';
  const choices = [
    { value: 'haiku', label: 'Haiku, newest version (recommended — fast, cheap, great for compression)' },
    { value: 'sonnet', label: 'Sonnet, newest version (balanced quality and cost)' },
    { value: 'opus', label: 'Opus, newest version (highest quality, slowest)' },
  ];
  // A pinned id saved by an older install stays selectable, so rerunning the installer can keep it.
  if (!choices.some((o) => o.value === initialValue)) {
    choices.push({ value: initialValue, label: `${initialValue} (your saved pin; never updates)` });
  }

  const result = await p.select<string>({
    message: 'Which Claude model should claude-mem use to compress observations?\nThis runs whenever you and Claude touch a file — keep it cheap and fast.',
    options: choices,
    initialValue,
  });

  if (p.isCancel(result)) {
    p.cancel('Installation cancelled.');
    process.exit(0);
  }
  const selectedModel = result as string;

  const wrote = mergeSettings({ CLAUDE_MEM_MODEL: selectedModel });
  if (wrote) {
    log.info(`Saved Claude model=${selectedModel} to ~/.claude-mem/settings.json`);
  }
}

// --- claude-mem OAuth pairing ----------------------------------------------
// Every installer authenticates through the same GitHub/Google OAuth screen as
// cmem.ai. Login only proves account ownership; provider selection happens
// afterward, and only the CMEM Pro choice continues into trial enrollment.

function nonEmptyTrimmedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

const OAUTH_START_TIMEOUT_MS = 10_000;
const OAUTH_POLL_TIMEOUT_MS = 10_000;
// Fallback budget when the server does not report `expires_in`. The server
// pairing lives 30 minutes; polling past that only yields `gone`.
const OAUTH_POLL_BUDGET_MS = 240_000;
const OAUTH_POLL_BUDGET_MAX_MS = 30 * 60 * 1000;
const OAUTH_DEFAULT_POLL_INTERVAL_S = 3;

type InstallerPollStage = 'awaiting_login' | 'awaiting_checkout' | 'awaiting_approval';
/** `teambrain_seat`: a TeamBrain seat, which grants cloud sync and no CMEM Pro observer. */
type TrialPlan = 'trial' | 'pro' | 'none' | 'teambrain_seat' | 'cloud_sync';
/**
 * What a poll loop waits for. `login` returns once the browser signs in;
 * `enrollment` (CMEM Pro) and `teambrain_join` only once credentials are ready.
 */
export type InstallerPairingPhase = 'login' | 'enrollment' | 'teambrain_join';

export interface InstallerOAuthPairing {
  pairingId: string;
  secret: string;
  userCode: string;
  authorizationUrl: string;
  checkoutUrl: string;
  /** Present only after the server confirms the separate Cloud Sync contract and chosen offer. */
  cloudSyncOffer?: SetupCloudSyncOffer;
  /** Local opt-in, retained with the selected plan across pairing retries. */
  shareWorkView?: true;
  pollIntervalMs: number;
  /**
   * Absolute epoch ms after which polling stops, derived from the server's
   * `expires_in` at parse time and clamped to OAUTH_POLL_BUDGET_MAX_MS.
   * Undefined when the server did not report one (fallback budget applies).
   */
  expiresAt?: number;
  /** Defensive compatibility for a server that returns ready during login. */
  delivered?: TrialReadyResult;
  /**
   * Set for a pairing made from `install --token`: cmem.ai bound and approved
   * it when the token was exchanged, so there is no device code to type.
   */
  preApproved?: true;
  /** The signed-in account, once cmem.ai has said which one (token exchange, or the login poll). */
  account?: InstallerAccount;
}

function parseBrowserUrl(value: unknown, expectedPath: string): URL | null {
  const candidate = nonEmptyTrimmedString(value);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    const expectedOrigin = new URL(CMEM_INSTALLER_OAUTH_START_URL).origin;
    if (
      parsed.origin !== expectedOrigin
      || parsed.pathname !== expectedPath
      || parsed.username
      || parsed.password
      || parsed.hash
    ) return null;
    return parsed;
  } catch {
    return null;
  }
}

function hasExactSearchParams(url: URL, expected: Record<string, string>): boolean {
  const entries = [...url.searchParams.entries()];
  const expectedEntries = Object.entries(expected);
  return entries.length === expectedEntries.length
    && expectedEntries.every(([key, value]) => url.searchParams.get(key) === value);
}

/**
 * The checkout URL must carry exactly `pairing` and `trial`, and nothing else —
 * but the trial LENGTH is not the installer's business to pin.
 *
 * This previously required `trial: '7'` exactly. That made the server unable to
 * change the offer without breaking every installer already published: a
 * `trial=30` URL was rejected outright, surfacing as "Could not start OAuth
 * login" with no hint that the length was the reason. The shape stays strict
 * (both params present, pairing must match, no extras); only the number is now
 * the server's to choose.
 */
function hasPairingAndTrialParams(url: URL, pairingId: string): boolean {
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 2) return false;
  if (url.searchParams.get('pairing') !== pairingId) return false;
  const trial = url.searchParams.get('trial');
  if (trial === null || !/^[0-9]{1,3}$/.test(trial)) return false;
  const days = Number(trial);
  return days >= 1 && days <= 365;
}

/**
 * cmem.ai copies the setup episode the installer sent (`setup_flow_id`) into
 * both claim URLs so checkout can be tied to the setup that started it. The
 * strict shape checks below predate that, so every start that sent an episode
 * was rejected as `bad_body` (#5493). Accept the parameter only when it equals
 * the episode this installer sent, then check the rest of the URL as before.
 * Returns null when the URL carries an episode we did not send.
 */
function withoutEchoedSetupFlowId(url: URL, sentSetupFlowId: string | undefined): URL | null {
  const echoed = url.searchParams.getAll('setup_flow_id');
  if (echoed.length === 0) return url;
  if (echoed.length !== 1 || !sentSetupFlowId || echoed[0] !== sentSetupFlowId) return null;
  const stripped = new URL(url.toString());
  stripped.searchParams.delete('setup_flow_id');
  return stripped;
}

/**
 * Pure parser used by the mock-server contract tests. `sentSetupFlowId` is
 * the `setup_flow_id` this installer put in the start request, if any.
 */
export function parseInstallerOAuthStartBody(
  body: unknown,
  sentSetupFlowId?: string,
  cloudSyncOffer?: SetupCloudSyncOffer,
  /**
   * `preApproved`: an `install --token` pairing (exchange plus confirm answers), which has no device code.
   * `answeredAt`: when the answer that carried `expires_in` arrived (default now), so a pairing parsed later (after
   * the confirm and its question) does not count its expiry from too late.
   */
  { preApproved, answeredAt }: { preApproved?: true; answeredAt?: number } = {},
): InstallerOAuthPairing | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as {
    pairing_id?: unknown;
    secret?: unknown;
    user_code?: unknown;
    authorization_url?: unknown;
    checkout_url?: unknown;
    poll_interval?: unknown;
    expires_in?: unknown;
    cloud_sync_offer?: unknown;
    cloud_sync_contract?: unknown;
  };
  const pairingId = nonEmptyTrimmedString(b.pairing_id);
  const secret = nonEmptyTrimmedString(b.secret);
  const userCode = nonEmptyTrimmedString(b.user_code);
  const authorizationUrl = parseBrowserUrl(b.authorization_url, '/login');
  const checkoutUrl = parseBrowserUrl(b.checkout_url, '/api/pro/trial/claim');
  if (
    !pairingId
    || !/^[0-9a-f]{32}$/.test(pairingId)
    || !secret
    || !/^[0-9a-f]{48}$/.test(secret)
    || (preApproved ? b.user_code !== undefined : !userCode || !SETUP_DEVICE_CODE_PATTERN.test(userCode))
    || !authorizationUrl
    || !checkoutUrl
  ) return null;

  const expectedOrigin = new URL(CMEM_INSTALLER_OAUTH_START_URL).origin;
  const loginNext = authorizationUrl.searchParams.get('next');
  if (
    !loginNext
    || !loginNext.startsWith('/')
    || loginNext.startsWith('//')
    || !hasExactSearchParams(authorizationUrl, { next: loginNext })
  ) return null;

  const parsedLoginClaim = parseBrowserUrl(`${expectedOrigin}${loginNext}`, '/api/pro/trial/claim');
  const loginClaim = parsedLoginClaim ? withoutEchoedSetupFlowId(parsedLoginClaim, sentSetupFlowId) : null;
  const checkoutClaim = withoutEchoedSetupFlowId(checkoutUrl, sentSetupFlowId);
  // The browser may echo the product on the login continuation too. If present, both values must match.
  if (cloudSyncOffer && loginClaim?.searchParams.has('product')) {
    if (loginClaim.searchParams.getAll('product').length !== 1 || loginClaim.searchParams.get('product') !== 'cloud_sync'
      || loginClaim.searchParams.getAll('offer').length !== 1 || loginClaim.searchParams.get('offer') !== cloudSyncOffer) return null;
    loginClaim.searchParams.delete('product');
    loginClaim.searchParams.delete('offer');
  }
  const correctCheckout = checkoutClaim && (cloudSyncOffer
    ? b.cloud_sync_contract === CLOUD_SYNC_SETUP_CONTRACT && b.cloud_sync_offer === cloudSyncOffer
      && hasExactSearchParams(checkoutClaim, { pairing: pairingId, product: 'cloud_sync', offer: cloudSyncOffer })
    : b.cloud_sync_contract === undefined && b.cloud_sync_offer === undefined && hasPairingAndTrialParams(checkoutClaim, pairingId));
  if (
    !loginClaim
    || !checkoutClaim
    || !hasExactSearchParams(loginClaim, { pairing: pairingId, login_only: '1' })
    || !correctCheckout
  ) return null;

  const pollIntervalS =
    typeof b.poll_interval === 'number' && Number.isFinite(b.poll_interval) && b.poll_interval > 0
      ? Math.min(Math.max(b.poll_interval, 1), 30)
      : OAUTH_DEFAULT_POLL_INTERVAL_S;

  const expiresAt =
    typeof b.expires_in === 'number' && Number.isFinite(b.expires_in) && b.expires_in > 0
      ? (answeredAt ?? Date.now()) + Math.min(b.expires_in * 1000, OAUTH_POLL_BUDGET_MAX_MS)
      : undefined;

  return {
    pairingId,
    secret,
    userCode: userCode ?? '',
    ...(preApproved ? { preApproved } : {}),
    authorizationUrl: authorizationUrl.toString(),
    checkoutUrl: checkoutUrl.toString(),
    ...(cloudSyncOffer ? { cloudSyncOffer } : {}),
    pollIntervalMs: pollIntervalS * 1000,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

export type OAuthStartFailure = 'http_error' | 'network' | 'timeout' | 'bad_body' | 'credentials';

// Why the most recent startInstallerOAuthPairing() returned null. A closed enum
// for the installer_oauth_start_failed telemetry event — never a URL, status
// text, or error message.
let lastStartFailure: OAuthStartFailure | null = null;
let lastStartErrorMessage: string | null = null;
export function lastOAuthStartFailure(): OAuthStartFailure | null {
  return lastStartFailure;
}
/** User-visible server/configuration details stay out of the telemetry failure enum. */
export function lastOAuthStartErrorMessage(): string | null {
  return lastStartErrorMessage;
}

export type InstallState = 'fresh' | 'update';

/**
 * What this install tells cmem.ai alongside the sign-in start request: whether
 * it ran over an existing install, and the numbers-only local usage summary
 * (see install/usage-summary.ts). Set once by the install command before any
 * pairing starts; both are optional on the wire and omitted when unknown.
 */
let signupContext: { installState?: InstallState; usageSummary?: UsageSummary | null; webRef?: string } = {};
export function setInstallerSignupContext(ctx: { installState?: InstallState; usageSummary?: UsageSummary | null; webRef?: string }): void {
  signupContext = { ...ctx };
}

/**
 * Pure: the JSON body for POST /api/installer/oauth/start. `teamInvite` is
 * the TeamBrain invite token a `teambrain_join` pairing carries; it travels
 * only in this POST body, never in a URL.
 */
export function buildInstallerOAuthStartBody(
  source: string,
  deviceName: string,
  ctx: { installState?: InstallState; usageSummary?: UsageSummary | null; setupFlowId?: string; webRef?: string } = {},
  teamInvite?: string,
): Record<string, unknown> {
  const webRef = parseWebRef(ctx.webRef);
  return {
    source,
    device_name: deviceName,
    ...(ctx.installState ? { install_state: ctx.installState } : {}),
    ...(ctx.usageSummary ? { usage_summary: ctx.usageSummary } : {}),
    ...(isSetupId(ctx.setupFlowId) ? { setup_flow_id: ctx.setupFlowId } : {}),
    ...(webRef ? { web_ref: webRef } : {}),
    ...(teamInvite ? { team_invite: teamInvite } : {}),
  };
}

/**
 * Starts an OAuth pairing. The pairing takes no email address or identity from
 * the CLI. The only email the CLI ever sends is the optional opt-in
 * (promptEmailOptIn), which goes to the waitlist and is never used to sign in.
 */
export async function startInstallerOAuthPairing(
  opts: { source?: string; timeoutMs?: number; teamInvite?: string; setupFlowId?: string; cloudSyncOffer?: SetupCloudSyncOffer } = {},
): Promise<InstallerOAuthPairing | null> {
  const source = opts.source ?? 'npx-installer';
  lastStartFailure = null;
  lastStartErrorMessage = null;
  let installHeaders: Record<string, string>;
  try {
    // Bind the already-issued installation at sign-in. An invalid explicit
    // identity must stop here, before any request can create another pairing.
    installHeaders = intentCredentialHeaders(readIntentCredentials());
  } catch (error: unknown) {
    lastStartFailure = 'credentials';
    lastStartErrorMessage = error instanceof Error ? error.message : String(error);
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? OAUTH_START_TIMEOUT_MS);
  const { webRef, ...installFacts } = signupContext;
  const startBody = buildInstallerOAuthStartBody(source, hostname(), {
    ...installFacts,
    ...(isSetupId(opts.setupFlowId) && resolveTelemetryConsent(process.env, loadTelemetryConfig()) ? { setupFlowId: opts.setupFlowId } : {}),
    // The website's trial code follows the same consent rule as the setup id.
    ...(parseWebRef(webRef) && resolveTelemetryConsent(process.env, loadTelemetryConfig()) ? { webRef } : {}),
  }, opts.teamInvite);
  if (opts.cloudSyncOffer) {
    startBody.cloud_sync_contract = CLOUD_SYNC_SETUP_CONTRACT;
    startBody.cloud_sync_offer = opts.cloudSyncOffer;
  }
  const sentSetupFlowId = typeof startBody.setup_flow_id === 'string' ? startBody.setup_flow_id : undefined;
  try {
    const response = await fetch(CMEM_INSTALLER_OAUTH_START_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...installHeaders },
      body: JSON.stringify(startBody),
      signal: controller.signal,
    });
    if (!response.ok) {
      lastStartFailure = 'http_error';
      try {
        const body: unknown = await response.json();
        if (body && typeof body === 'object') {
          lastStartErrorMessage = nonEmptyTrimmedString((body as { message?: unknown }).message);
        }
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
      }
      // Without a server-supplied message, at least name the HTTP answer
      // (#5493): the caller's fallback says "when cmem.ai is reachable", which
      // sent a user with an HTTP 429 refusal hunting for a network problem.
      if (!lastStartErrorMessage) {
        lastStartErrorMessage = `cmem.ai answered HTTP ${response.status}`;
      }
      return null;
    }
    // A 2xx with unparseable JSON is a server-response problem, not a
    // connection failure; keep it out of the `network` bucket.
    let body: unknown;
    try {
      body = await response.json();
    } catch (error: unknown) {
      // The request timer can fire while the body is still streaming; that is
      // the same timeout as a stalled connect, not a malformed response.
      lastStartFailure = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'bad_body';
      return null;
    }
    const pairing = parseInstallerOAuthStartBody(body, sentSetupFlowId, opts.cloudSyncOffer);
    if (!pairing) {
      lastStartFailure = 'bad_body';
      if (opts.cloudSyncOffer) lastStartErrorMessage = 'cmem.ai did not confirm the selected standalone Cloud Sync offer. No bundled checkout was opened. Update Claude-Mem and retry.';
    }
    return pairing;
  } catch (error: unknown) {
    lastStartFailure = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network';
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Everything a ready poll delivers. The memory credentials are staged before
 * provider activation so one-shot delivery cannot be lost after enrollment.
 */
export interface TrialReadyResult {
  userId: string;
  setupToken: string;
  hubUrl: string;
  /**
   * The CMEM Pro observer credentials, or null when the server sent none: a
   * sync-only account (Cloud Sync or a TeamBrain seat), which keeps its own observer.
   */
  memory: DeliveredCmemMemoryCredentials | null;
  plan: TrialPlan;
  trialEndsAt: string | null;
  /** The TeamBrain team a `teambrain_join` pairing joined, when the server names it. */
  team: TeamBrainTeamRef | null;
  /** Where that team's TeamBrain API lives, when the server says. */
  teambrainUrl: string | null;
}

/**
 * The cloud sync connection every ready poll delivers, seat or Pro: the keys
 * the worker's CloudSync reads, and nothing for the observer. A new pairing
 * starts a new device (CloudSync mints the id on its next start).
 */
export function buildSyncConnectionSettings(
  result: Pick<TrialReadyResult, 'userId' | 'setupToken' | 'hubUrl'>,
  deviceName: string = hostname(),
): Record<string, string> {
  return {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: result.setupToken,
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: result.userId,
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: result.hubUrl,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: deviceName,
  };
}

export function buildTrialReadySettings(
  result: TrialReadyResult,
  deviceName: string = hostname(),
): Record<string, string> {
  const syncConnection = buildSyncConnectionSettings(result, deviceName);
  // Without memory credentials there is no CMEM Pro observer to stage, so only
  // the sync connection and the plan the account reported are written. The
  // provider, a key staged by an earlier pairing, the trial fields and the
  // fallback marker all stay as they are. The plan stages nothing; it tells
  // the rest of claude-mem what this account is, the way `teambrain join` and
  // `sync setup` record it. Without it a complimentary Pro account or a
  // TeamBrain seat reads as a free install: upgrade prompts, the prompt import
  // refused, and device approval asked again.
  if (!result.memory) return { ...syncConnection, CLAUDE_MEM_PRO_PLAN: result.plan };
  return {
    ...syncConnection,
    CLAUDE_MEM_PRO_TRIAL_STATE: 'active',
    CLAUDE_MEM_PRO_TRIAL_ENDS_AT: result.trialEndsAt ?? '',
    CLAUDE_MEM_PRO_PLAN: result.plan,
    CLAUDE_MEM_PRO_MEMORY_KEY: result.memory.memoryKey,
    CLAUDE_MEM_PRO_MEMORY_BASE_URL: result.memory.memoryBaseUrl,
    CLAUDE_MEM_PRO_MEMORY_MODEL: result.memory.memoryModel,
    CLAUDE_MEM_PRO_FALLBACK_AT: '',
  };
}

export function parseTrialReadyBody(body: unknown): TrialReadyResult | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as {
    status?: unknown;
    user_id?: unknown;
    setup_token?: unknown;
    hub_url?: unknown;
    memory_key?: unknown;
    memory_base_url?: unknown;
    memory_model?: unknown;
    plan?: unknown;
    trial?: { ends_at?: unknown };
    team?: unknown;
    teambrain_url?: unknown;
  };
  const userId = nonEmptyTrimmedString(b.user_id);
  const setupToken = nonEmptyTrimmedString(b.setup_token);
  const hubUrl = nonEmptyTrimmedString(b.hub_url);
  if (b.status !== 'ready' || !userId || !setupToken || !hubUrl) return null;

  // Observer credentials come from the server or not at all. A body without a
  // memory key is a sync-only account: nothing may stand in for the key, since
  // the setup token is no gateway key and the gateway refuses an account that
  // is not Pro. Filling it in pointed a seat member's observer at a gateway
  // that turns them away.
  const memoryKey = nonEmptyTrimmedString(b.memory_key);
  return {
    userId,
    setupToken,
    hubUrl,
    memory: memoryKey
      ? {
          memoryKey,
          memoryBaseUrl: nonEmptyTrimmedString(b.memory_base_url) ?? CMEM_PRO_BASE_URL,
          memoryModel: nonEmptyTrimmedString(b.memory_model) ?? CMEM_PRO_MODEL,
        }
      : null,
    plan: b.plan === 'trial' || b.plan === 'pro' || b.plan === 'none' || b.plan === 'teambrain_seat' || b.plan === 'cloud_sync' ? b.plan : 'trial',
    trialEndsAt: nonEmptyTrimmedString(b.trial?.ends_at),
    team: parseTeamBrainTeamRef(b.team),
    teambrainUrl: nonEmptyTrimmedString(b.teambrain_url),
  };
}

export type InstallerPollOutcome =
  | { kind: 'authenticated'; userId: string; email?: string }
  | { kind: 'pending'; stage: InstallerPollStage }
  /** `email`: the signed-in account, which newer servers name on a ready answer too (after approval). */
  | ({ kind: 'ready'; email?: string } & TrialReadyResult)
  /** The server refused a TeamBrain join (team full, invite no longer valid, ...): final. */
  | { kind: 'join_failed'; reason: string; message: string | null }
  | { kind: 'gone' }
  | { kind: 'unreachable' };

/** What to say for a refused join when the server sent no words of its own. */
const JOIN_FAILED_FALLBACKS: Record<string, string> = {
  team_full: 'the team has no free seat. Ask its owner to add one.',
  invite_invalid: 'the invite is no longer valid. Ask the team owner for a new invite link.',
  team_inactive: 'the team is not active.',
  not_a_member: 'this account is not a member of the team.',
};

/** One line for a refused join: the server's own words when it sent them, and its reason code. */
export function joinFailedMessage(outcome: { reason: string; message: string | null }): string {
  const said = relayedLine(outcome.message) || JOIN_FAILED_FALLBACKS[outcome.reason] || 'cmem.ai refused the join.';
  const reason = relayedLine(outcome.reason);
  return `Could not join the team: ${said}${reason && reason !== 'unknown' ? ` (${reason})` : ''}`;
}

async function pollInstallerPairingOnce(pairing: InstallerOAuthPairing): Promise<InstallerPollOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_POLL_TIMEOUT_MS);
  try {
    const response = await fetch(CMEM_INSTALLER_OAUTH_POLL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairing_id: pairing.pairingId, secret: pairing.secret }),
      signal: controller.signal,
    });

    const body = await response.json().catch(() => ({})) as {
      status?: unknown;
      stage?: unknown;
      user_id?: unknown;
      email?: unknown;
      reason?: unknown;
      error?: unknown;
    };
    // A refused TeamBrain join also answers 410, so it is told apart from an
    // expired pairing by its body: at sign-in or at device approval, the
    // server says why (team_full, invite_invalid, team_inactive, not_a_member).
    if (body.status === 'join_failed') {
      return {
        kind: 'join_failed',
        reason: nonEmptyTrimmedString(body.reason) ?? 'unknown',
        message: nonEmptyTrimmedString(body.error),
      };
    }
    if (response.status === 404 || response.status === 410) return { kind: 'gone' };
    if (response.status === 202) {
      const stage: InstallerPollStage =
        body.stage === 'awaiting_checkout' || body.stage === 'awaiting_approval'
          ? body.stage
          : 'awaiting_login';
      return { kind: 'pending', stage };
    }
    // Newer servers also name the verified email, so the installer can say who signed in before it saves anything.
    const email = response.ok ? nonEmptyTrimmedString(body.email) : null;
    if (response.ok && body.status === 'authenticated') {
      const userId = nonEmptyTrimmedString(body.user_id);
      return userId ? { kind: 'authenticated', userId, ...(email ? { email } : {}) } : { kind: 'unreachable' };
    }
    if (response.ok) {
      const ready = parseTrialReadyBody(body);
      return ready ? { kind: 'ready', ...ready, ...(email ? { email } : {}) } : { kind: 'unreachable' };
    }
    return { kind: 'unreachable' };
  } catch {
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

function sleepUnlessCancelled(ms: number, isCancelled: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (isCancelled() || Date.now() - startedAt >= ms) {
        clearInterval(timer);
        resolve();
      }
    }, 250);
  });
}

/** True when the last waitForInstallerPairing ended on Ctrl-C, so a caller can tell a cancel from a failure. */
let lastPairingWaitCancelled = false;

export async function waitForInstallerPairing(
  pairing: InstallerOAuthPairing,
  phase: InstallerPairingPhase,
  version: string,
  /**
   * True once the browser funnel replaced this pairing with a fresh one (createPairingCheckout): its expiry then ends
   * this wait quietly, with no timeout event and no "timed out" line, since the fresh pairing's wait goes on.
   */
  { superseded }: { superseded?: () => Promise<boolean> } = {},
): Promise<InstallerPollOutcome | null> {
  const startedAt = Date.now();
  const rerun = phase === 'teambrain_join' ? 'Run npx claude-mem teambrain join again'
    : phase === 'enrollment' && pairing.cloudSyncOffer ? 'Reopen Cloud Sync setup in your installer tab for a fresh code'
      : 'Run the installer again';
  // The login phase must never name CMEM Pro. Logging in is required of every
  // user and happens BEFORE the provider choice, so naming a paid plan here
  // reads as an upsell attached to a mandatory step and muddies the funnel.
  // The poll loop prints whatever stage the server reports, so a server-side
  // 'awaiting_checkout' during login would otherwise leak the Pro wording.
  // A TeamBrain join is neither: the server is adding this account to a team.
  const stageMessages: Record<InstallerPollStage, string> = {
    awaiting_login: phase === 'teambrain_join'
      ? 'Waiting for you to sign in in the browser…'
      : pairing.preApproved ? 'Connecting your account…' : 'Waiting for OAuth login in the browser…',
    awaiting_checkout: phase === 'login'
      ? pairing.preApproved ? 'Connecting your account…' : 'Waiting for the browser to finish signing you in…'
      : phase === 'teambrain_join'
        ? 'Waiting for the browser to finish joining the team…'
        : pairing.cloudSyncOffer ? 'Waiting for Cloud Sync setup in the browser…' : 'Waiting for CMEM Pro setup in the browser…',
    // A join's invite is redeemed at device approval, on a page that names the team. A pre-approved (install token)
    // pairing has no code to enter: cmem.ai approved it when the account was confirmed.
    awaiting_approval: pairing.preApproved
      ? 'Finishing the connection to your account…'
      : phase === 'teambrain_join'
        ? `Approve this device on the page (code ${pairing.userCode}) to join the team…`
        : `Enter code ${pairing.userCode} in the browser to approve this device…`,
  };
  let stage: InstallerPollStage = phase === 'enrollment' ? 'awaiting_checkout' : 'awaiting_login';
  log.info(stageMessages[stage]);

  let cancelled = false;
  lastPairingWaitCancelled = false;
  const onStdinData = (chunk: Buffer | string): void => {
    if (typeof chunk === 'string' ? chunk.includes('\x03') : chunk.includes(0x03)) cancelled = true;
  };
  const onSigint = (): void => {
    cancelled = true;
  };
  const useRawInput = process.stdin.isTTY === true;
  const stdinWasRaw = process.stdin.isRaw === true;
  let changedRawMode = false;
  if (useRawInput) {
    process.stdin.on('data', onStdinData);
    if (!stdinWasRaw) {
      process.stdin.setRawMode(true);
      changedRawMode = true;
    }
    process.stdin.resume();
  }
  process.on('SIGINT', onSigint);

  try {
    let consecutiveFailures = 0;
    // The deadline belongs to the pairing, not the phase: login and enrollment
    // share one pairing, so both poll until the server's own expiry.
    const deadline = pairing.expiresAt ?? (startedAt + OAUTH_POLL_BUDGET_MS);
    while (Date.now() < deadline) {
      if (cancelled) return null;
      const result = await pollInstallerPairingOnce(pairing);
      if (cancelled) return null;

      if (result.kind === 'authenticated' && phase === 'login') return result;
      if (result.kind === 'ready') return result;
      if (result.kind === 'join_failed') {
        log.error(joinFailedMessage(result));
        return null;
      }
      if (result.kind === 'gone') {
        log.error(`This browser authorization expired. ${rerun}.`);
        return null;
      }
      if (result.kind === 'unreachable') {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          log.error(`cmem.ai is not responding. ${rerun} when it is reachable.`);
          return null;
        }
      } else {
        consecutiveFailures = 0;
        if (result.kind === 'pending' && result.stage !== stage) {
          stage = result.stage;
          log.info(stageMessages[stage]);
        }
      }
      await sleepUnlessCancelled(pairing.pollIntervalMs, () => cancelled);
    }

    if (superseded && await superseded()) return null;
    // The telemetry `phase` enum is the installer's (login / enrollment);
    // a TeamBrain join is not reported.
    if (phase !== 'teambrain_join') {
      await captureCliEvent('installer_oauth_timeout', {
        version,
        phase,
        duration_ms: Date.now() - startedAt,
      });
    }
    log.error(`${SIGN_IN_FINISH_MESSAGES[signInPathOf(pairing)].timedOut}. ${rerun}.`);
    return null;
  } finally {
    lastPairingWaitCancelled = cancelled;
    process.off('SIGINT', onSigint);
    if (useRawInput) {
      process.stdin.off('data', onStdinData);
      if (changedRawMode) process.stdin.setRawMode(false);
      process.stdin.pause();
    }
  }
}

/**
 * What a ready delivery may write for this pairing, or null to refuse it. A Cloud-only intent must never stage or
 * activate a customer's separate hosted memory credentials. A CMEM Pro account (paid, trial or complimentary) or a
 * TeamBrain seat that signs in on a Cloud-only pairing gets here when this machine has no Pro settings yet, since
 * setup then offers only Cloud Sync. Both include Cloud Sync, so the sync connection is kept and any observer
 * credentials are dropped. A seat that unexpectedly carries a memory key is refused.
 */
function readyForPairing(pairing: InstallerOAuthPairing, ready: TrialReadyResult): TrialReadyResult | null {
  if (!pairing.cloudSyncOffer || (ready.plan === 'cloud_sync' && !ready.memory)) return ready;
  if (ready.plan === 'pro' || ready.plan === 'trial') return { ...ready, memory: null };
  if (ready.plan === 'teambrain_seat' && !ready.memory) return ready;
  log.error('The account did not return the selected Cloud Sync connection. Your existing memory provider was kept.');
  return null;
}

/**
 * Apply the new Work View choice only after the owner has approved this device.
 * The hub's independent work_state capability still gates every reserved record.
 */
function saveReadyPairing(pairing: InstallerOAuthPairing, result: TrialReadyResult, { syncOnly = false }: { syncOnly?: boolean } = {}): boolean {
  // `syncOnly`: the token sign-in, before anything is chosen. The memory key stays in memory (pairing.delivered) and
  // is written only when CMEM Pro or On The Go is chosen (completeCmemTrialPairing); At Home and Cloud Sync never write it.
  const saved = mergeSettings(buildTrialReadySettings(syncOnly ? { ...result, memory: null } : result), USER_SETTINGS_PATH, workViewChoice(pairing, result));
  if (saved) cloudSyncConnectedThisRun = true;
  return saved;
}

/** The Work View setting the pairing's choice writes alongside a ready delivery (saveReadyPairing's mutator). */
function workViewChoice(pairing: InstallerOAuthPairing, result: TrialReadyResult): (target: Record<string, unknown>) => void {
  // Callers pass readyForPairing's result, so on a Cloud-only pairing this is a sync connection with no hosted
  // memory key: Cloud Sync itself, or a Pro, trial or TeamBrain seat plan that includes it.
  const selectedWorkView = pairing.cloudSyncOffer && pairing.shareWorkView && !result.memory
    && (result.plan === 'cloud_sync' || result.plan === 'pro' || result.plan === 'trial' || result.plan === 'teambrain_seat');
  const canonicalHub = result.hubUrl.replace(/\/+$/, '') === CANONICAL_CLOUD_SYNC_HUB_URL;
  const configuredHub = process.env.CLAUDE_MEM_CLOUD_SYNC_HUB_URL;
  return target => {
    if (selectedWorkView && canonicalHub && (configuredHub === undefined || configuredHub.replace(/\/+$/, '') === CANONICAL_CLOUD_SYNC_HUB_URL)
      && process.env.CLAUDE_MEM_WORK_VIEW_SHARED_STATE === undefined
      && (target.CLAUDE_MEM_WORK_VIEW_SHARED_STATE === undefined || target.CLAUDE_MEM_WORK_VIEW_SHARED_STATE === '')) {
      target.CLAUDE_MEM_WORK_VIEW_SHARED_STATE = 'true';
    }
  };
}

/**
 * Required account step. OAuth completes before provider choice and never chooses a paid provider.
 *
 * `confirmAccount` asks about the account the poll named, before anything is saved: an account that already has
 * sync answers 'ready' with its credentials, and those are written only after a yes. A no returns false with nothing
 * saved (the caller's callback knows it said no). The token path asked before its confirm step and passes none.
 * An answer with no readable email asks nothing.
 */
export async function completeInstallerOAuthLogin(
  pairing: InstallerOAuthPairing,
  version: string,
  confirmAccount?: (account: InstallerAccount) => Promise<boolean>,
  /** The token path: save only the sync part of a ready delivery (saveReadyPairing's `syncOnly`). */
  { syncOnly = false }: { syncOnly?: boolean } = {},
): Promise<boolean> {
  const result = await waitForInstallerPairing(pairing, 'login', version);
  if (!result || (result.kind !== 'authenticated' && result.kind !== 'ready')) return false;
  if (!pairing.account) {
    const account = parseInstallerAccount({ email: result.email });
    if (account) pairing.account = account;
  }
  if (confirmAccount && pairing.account && !await confirmAccount(pairing.account)) return false;
  if (result.kind === 'ready') {
    const accepted = readyForPairing(pairing, result);
    if (!accepted) return false;
    if (!saveReadyPairing(pairing, accepted, { syncOnly })) return false;
    pairing.delivered = accepted;
  }
  log.success(SIGN_IN_FINISH_MESSAGES[signInPathOf(pairing)].connected);
  // cmem.ai already captured installer_token_confirmed for an install-command pairing; no OAuth ran here.
  if (!pairing.preApproved) await captureCliEvent('installer_oauth_completed', { version });
  return true;
}

/**
 * Holds until the user presses Return, then the caller opens the browser. The
 * URL is printed BEFORE this, so a user who cannot use an opener (headless box,
 * SSH) is never blocked — they can open it by hand and the wait still clears on
 * Return. Ctrl-C falls through to the normal SIGINT handling.
 *
 * Raw mode mirrors waitForInstallerPairing: only toggled when this call turned
 * it on, and always restored.
 */
export async function waitForReturnToOpenBrowser(message: string): Promise<void> {
  if (!isInteractive || process.stdin.isTTY !== true) return;
  log.info(message);
  await new Promise<void>((resolve) => {
    const wasRaw = process.stdin.isRaw === true;
    let changedRawMode = false;
    const finish = (): void => {
      process.stdin.off('data', onData);
      if (changedRawMode) process.stdin.setRawMode(false);
      process.stdin.pause();
      resolve();
    };
    const onData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (text.includes('\r') || text.includes('\n') || text.includes('\x03')) finish();
    };
    if (!wasRaw) {
      process.stdin.setRawMode(true);
      changedRawMode = true;
    }
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

/**
 * The sign-in the install needs. null: it could not finish (the reason is already printed). 'cancelled': the person
 * said no to the account the browser signed in; the caller stops the install with status 0 (exitCancelledSignIn).
 */
async function requireInstallerOAuthLogin(version: string): Promise<InstallerOAuthPairing | null | 'cancelled'> {
  // `install --token` already signed in up front (connectWithInstallToken): use that pairing once, unless it expired.
  const tokenPairing = heldInstallTokenPairing();
  if (tokenPairing) {
    installTokenPairing = null;
    return tokenPairing;
  }
  noteInstallTokenAccountBeforeBrowserSignIn();
  const spinner = isInteractive ? p.spinner() : null;
  spinner?.start('Starting secure OAuth login…');
  const pairing = await startInstallerOAuthPairing();
  if (!pairing) {
    await captureCliEvent('installer_oauth_start_failed', {
      version,
      outcome: lastOAuthStartFailure() ?? 'network',
      interactive: isInteractive,
      phase: 'login',
    });
    spinner?.stop(styleText('red', 'Could not start OAuth login.'));
    log.error(lastOAuthStartErrorMessage()
      ? `OAuth login is required. Could not start it: ${lastOAuthStartErrorMessage()}`
      : 'OAuth login is required. Run npx claude-mem install again when cmem.ai is reachable.');
    return null;
  }
  spinner?.stop('OAuth login ready.');

  // No provider, plan, or pricing language on this step: the checkout page
  // carries the plan and price, so anything about a paid plan here would be an
  // upsell bolted onto the sign-in.
  log.info(`Open this URL: ${pairing.authorizationUrl}`);
  await waitForReturnToOpenBrowser('Continue setup in browser... (hit return to open automatically)');
  openBrowser(pairing.authorizationUrl);
  await captureCliEvent('installer_oauth_started', { version });

  // The browser may already have been signed in to another account. Say which
  // one it was before anything is connected to it (or saved from it).
  let declined = false;
  const completed = await completeInstallerOAuthLogin(pairing, version, async (account) => {
    declined = await confirmInstallerAccount(account, false) !== 'connect';
    return !declined;
  });
  if (declined) {
    log.info(SWITCH_ACCOUNT_HELP.browser);
    return 'cancelled';
  }
  return completed ? pairing : null;
}

/** The person said no to the signed-in account: stop with status 0, not as a failure. */
function exitCancelledSignIn(): never {
  if (isInteractive) p.cancel('Installation cancelled.');
  else console.log('Installation cancelled.');
  process.exit(0);
}

/** Overridable in tests; the interactive question otherwise. */
let accountDecisionPrompt: (account: InstallerAccount, canSwitch: boolean) => Promise<AccountDecision> = async (account, canSwitch) => {
  const choice = await p.select<AccountDecision>({
    message: `Connect claude-mem as ${describeInstallerAccount(account)}?`,
    options: ACCOUNT_DECISIONS.filter(value => canSwitch || value !== 'switch')
      .map(value => ({ value, label: ACCOUNT_DECISION_LABELS[value] })),
    initialValue: 'connect',
  });
  return p.isCancel(choice) ? 'cancel' : choice;
};
export function setAccountDecisionPromptForTests(prompt: typeof accountDecisionPrompt): void {
  accountDecisionPrompt = prompt;
}

/**
 * Shows which account the install is about to connect, and in a terminal asks
 * to go on. A non-interactive run cannot ask, so it only says it. `canSwitch`
 * offers the browser sign-in instead (the token path, where nothing has been
 * signed in through the browser yet).
 */
async function confirmInstallerAccount(account: InstallerAccount, canSwitch: boolean): Promise<AccountDecision> {
  if (!isInteractive) {
    log.info(`Connecting as ${describeInstallerAccount(account)}.`);
    return 'connect';
  }
  return accountDecisionPrompt(account, canSwitch);
}

/** The pairing `install --token` made up front, handed once to the next sign-in step. */
let installTokenPairing: InstallerOAuthPairing | null = null;
/** The account this run's `install --token` connected, kept after its pairing is used or dropped. */
let installTokenAccount: InstallerAccount | null = null;

/**
 * Before a browser sign-in in a run whose install command already connected this computer: say which account that
 * was, since the browser must sign in with that same one (cmem.ai refuses another account for a linked install).
 */
function noteInstallTokenAccountBeforeBrowserSignIn(): void {
  if (installTokenAccount) log.warn(installTokenLinkedHelp(describeInstallerAccount(installTokenAccount)));
}

/** Why On The Go could not switch on the CMEM Pro memory the install command delivered; the existing setup stays. */
export const ON_THE_GO_TOKEN_FAILURE_KINDS = ['expired', 'not-delivered', 'not-saved'] as const;
export type OnTheGoTokenFailure = (typeof ON_THE_GO_TOKEN_FAILURE_KINDS)[number];
export const ON_THE_GO_TOKEN_FAILURES: Record<OnTheGoTokenFailure, string> = {
  expired: 'On The Go: the install command\'s connection expired before CMEM Pro memory could be switched on. Your existing setup is unchanged; run the install command again from https://cmem.ai/connect.',
  'not-delivered': 'On The Go: cmem.ai did not deliver CMEM Pro memory for this computer. Your existing setup is unchanged; run npx claude-mem install again to retry.',
  'not-saved': 'On The Go: CMEM Pro memory could not be saved on this computer. Your existing setup is unchanged; run npx claude-mem install again to retry.',
};

/** What a non-interactive `install --token` with no `--provider` does with the account the token connected. */
export const TOKEN_DEFAULT_PROVIDER_CASES = ['pro-memory', 'own-plan'] as const;
export type TokenDefaultProviderCase = (typeof TOKEN_DEFAULT_PROVIDER_CASES)[number];
export const TOKEN_DEFAULT_PROVIDER_NOTES: Record<TokenDefaultProviderCase, (account: string) => string> = {
  'pro-memory': (account) => `${account} has CMEM Pro memory: using it (no --provider was given).`,
  'own-plan': (account) => `Connected ${account}. Memory runs on your own Anthropic plan; pass --provider <name>, or run the install in a terminal, to pick another.`,
};

/**
 * A non-interactive `install --token` with no `--provider` defaults to claude before the token step runs. When the
 * held token pairing delivered CMEM Pro memory, that default would drop it: switch to cmem instead, the way On The Go
 * applies it (promptProvider's cmem branch writes the memory key from the held pairing). A free account keeps the
 * default, with one line naming the account and how to pick a provider.
 */
export function applyInstallTokenToDefaultProvider(options: InstallOptions): void {
  if (options.providerSource !== 'default' || options.provider !== 'claude' || !installTokenAccount) return;
  const account = describeInstallerAccount(installTokenAccount);
  if (heldInstallTokenPairing()?.delivered?.memory) {
    // The prompt-only 'cmem' sentinel, as index.ts sets it for grok-bot: promptProvider's cmem branch maps it to the
    // CMEM observer settings, and it never reaches settings.json.
    options.provider = 'cmem' as InstallOptions['provider'];
    log.info(TOKEN_DEFAULT_PROVIDER_NOTES['pro-memory'](account));
    return;
  }
  log.info(TOKEN_DEFAULT_PROVIDER_NOTES['own-plan'](account));
}

/** A held token pairing this close to its expiry is not handed out: the sign-in after it needs time to finish. */
const INSTALL_TOKEN_PAIRING_MARGIN_MS = 60_000;

/**
 * The held token pairing, or null once it has expired (it is dropped then, and the caller starts a fresh pairing).
 * A pairing that already delivered its account's connection needs no more polling, so its expiry does not matter.
 */
function heldInstallTokenPairing(): InstallerOAuthPairing | null {
  const pairing = installTokenPairing;
  if (pairing && !pairing.delivered && pairing.expiresAt !== undefined
    && Date.now() >= pairing.expiresAt - INSTALL_TOKEN_PAIRING_MARGIN_MS) {
    installTokenPairing = null;
    return null;
  }
  return pairing;
}

/**
 * The token pairing for an On The Go sign-in, once, so a token install never starts a second browser sign-in. It
 * serves as it is when the token already delivered the account's sync (or Pro) connection, or when it carries the
 * offer asked for (none for the CMEM Pro checkout). A free account's pairing has no offer yet (the exchange runs
 * before the setup page picks one), so a Cloud Sync offer is added to it on cmem.ai first (POST
 * /api/installer/token/offer), and its new checkout URL is checked like a sign-in start's. Null when none is held, it
 * expired, or the offer could not be added: the caller then starts a fresh pairing.
 */
async function takeInstallTokenPairing(cloudSyncOffer?: SetupCloudSyncOffer): Promise<InstallerOAuthPairing | null> {
  const pairing = heldInstallTokenPairing();
  if (!pairing) return null;
  // Every way out that does not use it drops it too: it is handed out once, and never half-used later.
  const drop = (): null => {
    installTokenPairing = null;
    return null;
  };
  if (!pairing.delivered && pairing.cloudSyncOffer !== cloudSyncOffer) {
    // An offer can be added once, never changed or taken away.
    if (!cloudSyncOffer || pairing.cloudSyncOffer) return drop();
    const sentSetupFlowId = installTokenSetupFlowId();
    let headers: Record<string, string>;
    try {
      headers = intentCredentialHeaders(readIntentCredentials());
    } catch {
      return drop();
    }
    const added = await addInstallTokenOffer({
      pairingId: pairing.pairingId,
      secret: pairing.secret,
      offer: cloudSyncOffer,
      contract: CLOUD_SYNC_SETUP_CONTRACT,
      ...(sentSetupFlowId ? { setupFlowId: sentSetupFlowId } : {}),
      headers,
    });
    const withOffer = added.ok ? parseInstallerOAuthStartBody({
      pairing_id: pairing.pairingId,
      secret: pairing.secret,
      authorization_url: pairing.authorizationUrl,
      checkout_url: added.body.checkout_url,
      cloud_sync_offer: added.body.cloud_sync_offer,
      cloud_sync_contract: added.body.cloud_sync_contract,
    }, sentSetupFlowId, cloudSyncOffer, { preApproved: true }) : null;
    if (!withOffer) {
      log.warn(`${added.ok ? 'cmem.ai sent an answer this installer does not understand.' : added.message} Cloud Sync starts its own sign-in.`);
      return drop();
    }
    pairing.checkoutUrl = withOffer.checkoutUrl;
  }
  installTokenPairing = null;
  // A Pro account that picks Cloud Sync keeps sync and drops the hosted observer, as a browser pairing does.
  if (cloudSyncOffer) pairing.cloudSyncOffer = cloudSyncOffer;
  return pairing;
}

/**
 * The setup id made before the token step when this run goes on to browser setup: the exchange sends it (under
 * consent) and startSetupSession later reuses it, so the funnel, the exchange, the confirm and the offer share one id.
 */
let preparedSetupFlowId: string | undefined;
export function prepareInstallTokenSetupFlowId(): string {
  preparedSetupFlowId ??= randomUUID();
  return preparedSetupFlowId;
}

/** The setup id the token exchange actually sent, stored then and reused for the confirm and the offer. */
let installTokenSentSetupFlowId: string | undefined;

/** The setup id the token exchange sent (under consent), so an echo of it is recognised on every answer. */
function installTokenSetupFlowId(): string | undefined {
  return installTokenSentSetupFlowId;
}

/**
 * The sign-in start's install facts: install state, usage summary, and the setup id under consent. The exchange gets
 * only the setup id; cmem.ai records the install facts at the confirm, so an unconfirmed pairing is not a bound install.
 */
function installTokenExchangeFields(): Record<string, unknown> {
  // TODO: send install_id from installIdForSignIn() (src/services/telemetry/consent.ts, PR #6920) once that lands.
  const { webRef: _webRef, ...installFacts } = signupContext;
  const setupFlowId = preparedSetupFlowId ?? readSetupTelemetryContext()?.setup_flow_id;
  const { source: _source, device_name: _deviceName, ...fields } = buildInstallerOAuthStartBody('npx-installer-token', hostname(), {
    ...installFacts,
    ...(isSetupId(setupFlowId) && resolveTelemetryConsent(process.env, loadTelemetryConfig()) ? { setupFlowId } : {}),
  });
  return fields;
}

export const INSTALL_TOKEN_OUTCOMES = ['connected', 'browser', 'cancelled', 'refused'] as const;
export type InstallTokenOutcome = (typeof INSTALL_TOKEN_OUTCOMES)[number];

/**
 * `npx claude-mem install --token <token>`: trade the one-time token for a
 * pairing that is not yet approved, show the account, and only after a yes
 * (said, not asked, in an agent shell) confirm it on cmem.ai, which approves
 * it. The sign-in then finishes with no browser and no device code. An account
 * that already has sync gets its credentials here (saved exactly as a browser
 * sign-in's ready delivery is); nothing is delivered before the confirm.
 *
 * 'browser': the token could not be used, or the person wants another account;
 * the install goes on and signs in through the browser wherever it would have.
 * 'cancelled': the person stopped the install. 'refused': a run that cannot ask
 * had no matching `--account`; nothing was connected and the install stops with status 1.
 */
export async function connectWithInstallToken(
  token: string,
  version: string,
  /** `--account`: the account the command is for. Required (and checked) when the run cannot ask. */
  account?: string,
): Promise<InstallTokenOutcome> {
  const spinner = isInteractive ? p.spinner() : null;
  spinner?.start('Connecting with your install command…');
  let headers: Record<string, string>;
  try {
    headers = intentCredentialHeaders(readIntentCredentials());
  } catch (error: unknown) {
    spinner?.stop(styleText('red', 'Could not use the install command.'));
    log.warn(`${error instanceof Error ? error.message : String(error)} ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  const { install_state: installState, usage_summary: usageSummary, ...fields } = installTokenExchangeFields();
  installTokenSentSetupFlowId = typeof fields.setup_flow_id === 'string' ? fields.setup_flow_id : undefined;
  const exchanged = await exchangeInstallToken({ token, deviceName: hostname(), headers, fields });
  // The pairing's expiry counts from the exchange's answer, not from after the confirm and its question.
  const exchangedAt = Date.now();
  if (!exchanged.ok) {
    spinner?.stop(styleText('red', 'Could not use the install command.'));
    log.warn(`${exchanged.message} ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  // The exchange hands out the pairing's id and secret only: the browser links come with the confirm.
  const pairingId = typeof exchanged.body.pairing_id === 'string' && /^[0-9a-f]{32}$/.test(exchanged.body.pairing_id) ? exchanged.body.pairing_id : null;
  const secret = typeof exchanged.body.secret === 'string' && /^[0-9a-f]{48}$/.test(exchanged.body.secret) ? exchanged.body.secret : null;
  if (!pairingId || !secret) {
    spinner?.stop(styleText('red', 'Could not use the install command.'));
    log.warn(`cmem.ai sent an answer this installer does not understand. ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  spinner?.stop('Install command accepted.');

  // The exchange connected nothing: cmem.ai approves the pairing only after the person running the command confirms
  // the account it named, so a command copied from someone else's account cannot quietly link this computer to it.
  // In a terminal they are asked (a matching --account skips the question). A run that cannot ask (an agent shell)
  // connects only with an --account that matches; otherwise it names the account and stops. With no account to
  // show, nothing is confirmed.
  const shown = describeInstallerAccount(exchanged.account);
  if (!exchanged.account.email || !shown) {
    log.warn(`cmem.ai did not say which account this install command is for, so nothing was connected. ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  let confirmedBy: InstallTokenConfirmedBy;
  const step = installTokenConfirmStep(account, exchanged.account, isInteractive);
  if (step === 'flag') {
    log.info(`Connecting as ${shown} (--account matches).`);
    confirmedBy = 'flag';
  } else if (step !== 'ask') {
    log.error(NON_INTERACTIVE_ACCOUNT_HELP[step](shown, exchanged.account.email));
    return 'refused';
  } else {
    if (account?.trim()) log.warn(`--account does not match: this install command is for ${shown}.`);
    const decision = await confirmInstallerAccount(exchanged.account, true);
    if (decision === 'cancel') {
      log.info(SWITCH_ACCOUNT_HELP.token);
      return 'cancelled';
    }
    if (decision === 'switch') {
      log.info('Nothing was connected. If your memory provider needs an account, you will sign in through the browser; pick the account you want there.');
      return 'browser';
    }
    confirmedBy = 'interactive';
  }
  const setupFlowId = installTokenSetupFlowId();
  const confirmed = await confirmInstallToken({
    pairingId,
    secret,
    confirmedBy,
    fields: { ...(installState !== undefined ? { install_state: installState } : {}), ...(usageSummary !== undefined ? { usage_summary: usageSummary } : {}) },
    ...(confirmedBy === 'flag' && account ? { account: account.trim() } : {}),
    ...(setupFlowId ? { setupFlowId } : {}),
    headers,
  });
  if (!confirmed.ok) {
    log.warn(`${confirmed.message} ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  // The pairing as a browser sign-in's: the exchange's id, secret and expiry, the confirm's links. cmem.ai may echo
  // the setup id it was sent on its URLs; recognise it, as startInstallerOAuthPairing does. Approved by the confirm,
  // so there is no device code to type.
  const pairing = parseInstallerOAuthStartBody({
    ...exchanged.body,
    authorization_url: confirmed.body.authorization_url,
    checkout_url: confirmed.body.checkout_url,
    cloud_sync_offer: confirmed.body.cloud_sync_offer,
    cloud_sync_contract: confirmed.body.cloud_sync_contract,
  }, installTokenSentSetupFlowId, undefined, { preApproved: true, answeredAt: exchangedAt });
  if (!pairing) {
    log.warn(`cmem.ai sent an answer this installer does not understand. ${INSTALL_TOKEN_NOT_USED}`);
    return 'browser';
  }
  pairing.account = exchanged.account;
  // Only the sync part is saved now; a Pro or trial memory key waits for the CMEM Pro or On The Go choice.
  if (!await completeInstallerOAuthLogin(pairing, version, undefined, { syncOnly: true })) return lastPairingWaitCancelled ? 'cancelled' : 'browser';
  // Only once connected: a run whose token step failed names no "already linked" account before a browser sign-in.
  installTokenAccount = exchanged.account;
  // No provider changes here. A Pro (or trial) account's hosted observer is written and switched on only when the
  // setup choice is CMEM Pro or On The Go (completeCmemTrialPairing and its callers); Cloud Sync and At Home keep the
  // provider and never write the memory key. The sync connection stays whichever provider the rest of the install picks.
  if (pairing.delivered) log.success(`Connected as ${shown}.`);
  installTokenPairing = pairing;
  return 'connected';
}

export function noteDeviceCode(
  pairing: InstallerOAuthPairing,
  instruction: string = 'Enter this code in the browser to approve this device.',
): void {
  const message = [
    styleText(['bold', 'cyan'], pairing.userCode),
    '',
    instruction,
  ].join('\n');
  if (isInteractive) p.note(message, 'Your device code');
  else log.info(`Device code: ${pairing.userCode}`);
}

/**
 * Continues the already-authenticated pairing only after the CMEM Pro choice
 * and required trial acknowledgement.
 */
/** Activate a fresh enrollment before the browser reports checkout paid. Sync-only seats keep their provider. */
export function activateBrowserEnrollment(result: TrialReadyResult): ProviderId | null {
  if (!result.memory) return null;
  const credentials = resolveCmemMemoryCredentials(result.memory, SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH));
  if (!credentials || !mergeSettings(buildCmemActivationSettings(credentials))) throw new Error('Could not save the CMEM Pro memory configuration.');
  if (credentials.clearFallback) clearProFallback();
  return 'openrouter';
}

export async function completeCmemTrialPairing(
  pairing: InstallerOAuthPairing,
  version: string,
  /**
   * `opened`: the browser funnel's reopen already noted this pairing's code and opened its page. `superseded`: a fresh
   * pairing replaced this one (both from createPairingCheckout; see waitForInstallerPairing).
   */
  { opened = false, superseded }: { opened?: boolean; superseded?: () => Promise<boolean> } = {},
): Promise<TrialReadyResult | null> {
  if (pairing.delivered) {
    // Delivered at the token sign-in, before the setup page chose Cloud Sync and Work View: apply that choice now.
    // The sign-in saved only the sync part; CMEM Pro (or On The Go) is chosen now, so its memory key is written now.
    const accepted = readyForPairing(pairing, pairing.delivered);
    if (accepted?.memory && !mergeSettings(buildTrialReadySettings(accepted), USER_SETTINGS_PATH, workViewChoice(pairing, accepted))) {
      log.error('Could not save the one-time CMEM Pro credentials.');
      return null;
    }
    if (accepted && !accepted.memory && pairing.shareWorkView && !mergeSettings({}, USER_SETTINGS_PATH, workViewChoice(pairing, accepted))) {
      log.warn('Could not save the Work View setting. Turn it on from My Work.');
    }
    return accepted;
  }

  if (!opened) {
    // A token pairing was approved when it was made: there is no code to type.
    if (!pairing.preApproved) noteDeviceCode(pairing);
    // Deliberately NO return-wait here, unlike the login hand-off.
    //
    // A second wait at this point stalled the install: stdin has already been
    // through the login wait and a clack prompt by now, and the listener did not
    // reliably receive the keypress, so the flow stopped before it could even
    // print "Waiting for CMEM Pro setup in the browser…". Opening directly is
    // also the better behaviour here — the user has already chosen CMEM Pro, so
    // there is nothing left to confirm before the browser takes over.
    log.info(`Continue ${pairing.cloudSyncOffer ? 'Cloud Sync' : 'CMEM Pro'} setup: ${pairing.checkoutUrl}`);
    openBrowser(pairing.checkoutUrl);
  }

  const result = await waitForInstallerPairing(pairing, 'enrollment', version, { superseded });
  if (!result || result.kind !== 'ready') return null;
  const accepted = readyForPairing(pairing, result);
  if (!accepted) return null;

  const wrote = saveReadyPairing(pairing, accepted);
  if (!wrote) {
    log.error(`Could not save the one-time ${pairing.cloudSyncOffer ? 'Cloud Sync' : 'CMEM Pro'} credentials.`);
    return null;
  }
  pairing.delivered = accepted;
  // A sync-only account (Cloud Sync or a TeamBrain seat) has no CMEM Pro to announce, and
  // no gateway key whose fallback a fresh delivery would clear.
  if (accepted.memory) {
    clearProFallback();
    log.success(`CMEM Pro ${PRO_TRIAL_LABEL} active.`);
    await captureCliEvent('trial_activated', { version });
  } else if (accepted.plan === 'cloud_sync') {
    log.success('Cloud Sync connected. Memory keeps your existing provider.');
    log.info(`Open your private Work View: ${PRIVATE_WORK_VIEW_URL}`);
  } else if (pairing.cloudSyncOffer && (accepted.plan === 'pro' || accepted.plan === 'trial')) {
    log.success('Cloud Sync connected through your CMEM Pro plan. Memory keeps your existing provider.');
  } else if (pairing.cloudSyncOffer && accepted.plan === 'teambrain_seat') {
    log.success('Cloud Sync connected through your TeamBrain seat. Memory keeps your existing provider.');
  }
  return accepted;
}

// --- Email opt-in ------------------------------------------------------------
// Interactive, optional, asked once. The CLI POSTs the email + optional note to
// the waitlist endpoint (cmem.ai/api/waitlist), which handles persistence, dedup,
// and the confirmation email server-side. CLAUDE_MEM_SIGNUP_URL overrides the
// default for testing/staging. No API keys ever ship in the npx package — the
// endpoint is unauthenticated and the secret (Resend) stays server-side.
// Anything that goes wrong here is swallowed — a marketing opt-in must never
// block or fail the install.

const DEFAULT_SIGNUP_ENDPOINT = 'https://cmem.ai/api/waitlist';
const SIGNUP_ENDPOINT = process.env.CLAUDE_MEM_SIGNUP_URL?.trim() || DEFAULT_SIGNUP_ENDPOINT;
const SIGNUP_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface StoredSignup {
  email: string;
  note: string;
  sent: boolean;
}

function parseStoredSignup(): StoredSignup | null {
  const flat = readFlatSettings(USER_SETTINGS_PATH);
  if (!flat) return null;
  const email = typeof flat.CLAUDE_MEM_ONLINE_SIGNUP_EMAIL === 'string' ? flat.CLAUDE_MEM_ONLINE_SIGNUP_EMAIL : '';
  if (!email) return null;
  return {
    email,
    note: typeof flat.CLAUDE_MEM_ONLINE_SIGNUP_NOTE === 'string' ? flat.CLAUDE_MEM_ONLINE_SIGNUP_NOTE : '',
    sent: flat.CLAUDE_MEM_ONLINE_SIGNUP_SENT === 'true',
  };
}

/**
 * settings.json is there but is not a settings document. The email save would
 * move it aside before the overwrite question, so the opt-in leaves it alone.
 */
function settingsFileUnreadable(): boolean {
  if (!existsSync(USER_SETTINGS_PATH)) return false;
  try {
    return readFlatSettings(USER_SETTINGS_PATH) === null;
  } catch {
    // [ANTI-PATTERN IGNORED]: a parse failure is exactly the unreadable case this reports; the install's own settings writes handle the file later.
    return true;
  }
}

function readStoredSignup(): StoredSignup | null {
  try {
    return parseStoredSignup();
  } catch {
    // [ANTI-PATTERN IGNORED]: settings.json is optional and may be missing or hand-edited into invalid JSON; treating that as "no stored signup" simply re-asks the opt-in, the designed recovery for this never-blocking marketing flow.
    return null;
  }
}

async function postSignup(payload: { email: string; note: string; version: string }, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(SIGNUP_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: payload.email,
      note: payload.note,
      version: payload.version,
      platform: process.platform,
      source: 'npx-installer',
    }),
    signal,
  });
  return res.ok;
}

async function submitEmailSignup(payload: { email: string; note: string; version: string }): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await postSignup(payload, controller.signal);
  } catch {
    // [ANTI-PATTERN IGNORED]: network/timeout failures of this optional waitlist POST are expected offline; the caller persists the email locally and retries silently on the next install run.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Optional email + "how can we help" note, asked once near the start of an
 * interactive install. Never asked in non-TTY (agent-run) or CI installs, and
 * CLAUDE_MEM_ONLINE_OPTIN=false turns it off for scripted ones. Enter skips it.
 * Exported for the opt-in fixture test.
 */
export async function promptEmailOptIn(version: string): Promise<void> {
  if (!isInteractive) return;
  if (process.env.CI) return;
  if (String(process.env.CLAUDE_MEM_ONLINE_OPTIN ?? '').trim().toLowerCase() === 'false') return;
  if (settingsFileUnreadable()) return;

  const prior = readStoredSignup();
  if (prior) {
    // We already captured this email — don't re-nag. If a previous send never
    // reached the service, quietly retry once now and record the result.
    if (!prior.sent) {
      const ok = await submitEmailSignup({ email: prior.email, note: prior.note, version });
      if (ok) mergeSettings({ CLAUDE_MEM_ONLINE_SIGNUP_SENT: 'true' });
    }
    return;
  }

  p.note(
    [
      "Share your email and we'll keep you posted on what's new in claude-mem.",
      'Optional: press Enter to skip.',
    ].join('\n'),
    'Stay in touch',
  );

  const emailResult = await p.text({
    message: 'Your work email (press Enter to skip):',
    placeholder: 'you@company.com',
    defaultValue: '',
    validate: (v?: string) => {
      const value = (v ?? '').trim();
      if (value.length === 0) return undefined; // empty = skip, not an error
      if (!SIGNUP_EMAIL_RE.test(value)) return "That doesn't look like an email — fix it, or clear the field to skip.";
      return undefined;
    },
  });

  if (p.isCancel(emailResult)) return;
  const email = String(emailResult).trim();
  if (email.length === 0) return;

  const noteResult = await p.text({
    message: 'Optionally: what are you working on, or how can we help you and your team? (Enter to skip)',
    placeholder: 'e.g. migrating a monorepo, onboarding a 5-dev team…',
    defaultValue: '',
  });
  const note = p.isCancel(noteResult) ? '' : String(noteResult).trim();

  const spin = p.spinner();
  spin.start('Sending…');
  const ok = await submitEmailSignup({ email, note, version });
  // Persist locally regardless of the network result so we never re-prompt;
  // a failed send is retried silently on the next install (see above).
  mergeSettings({
    CLAUDE_MEM_ONLINE_SIGNUP_EMAIL: email,
    CLAUDE_MEM_ONLINE_SIGNUP_NOTE: note,
    CLAUDE_MEM_ONLINE_SIGNUP_AT: new Date().toISOString(),
    CLAUDE_MEM_ONLINE_SIGNUP_SENT: ok ? 'true' : 'false',
  });
  if (ok) {
    spin.stop(`Thanks — we'll be in touch at ${styleText('cyan', email)}.`);
  } else {
    spin.stop(styleText('yellow', `Saved ${email} — we'll finish sending it next time you run the installer.`));
  }
}

/**
 * Final step of the install flow: tell the user telemetry is on by default
 * (opt-out) and let them decide. Asked ONCE — a telemetry.json with a recorded
 * enabled decision means the user already chose, and we never re-nag. An
 * installId-only config (written by the worker's ID bootstrap) does NOT count
 * as a decision. Respects DO_NOT_TRACK (skip entirely: they already answered),
 * CI, and non-TTY. See docs/public/telemetry.mdx for what is/isn't collected.
 */
async function promptTelemetryOptIn(): Promise<void> {
  if (!isInteractive) return;
  if (process.env.CI) return;
  const dnt = process.env.DO_NOT_TRACK;
  if (dnt !== undefined && dnt !== '' && dnt !== '0' && dnt !== 'false') return;
  const existing = loadTelemetryConfig();
  if (existing?.enabled !== undefined) return;

  p.log.message(styleText('dim', 
    'Anonymous install ID only — no prompts, file paths, code, or project names, ever.\n'
    + 'Details: https://docs.claude-mem.ai/telemetry · Change anytime: claude-mem telemetry disable',
  ));
  const consent = await p.confirm({
    message: 'Share anonymized usage data with CMEM? It is on by default and helps us make the product better.',
    initialValue: true,
  });
  if (p.isCancel(consent)) return;

  recordTelemetryDecision(consent === true);
  log.success(consent ? 'Thanks! Anonymized usage sharing is on.' : 'No problem — telemetry is off.');
}

/**
 * Whether an install still has an account question to answer.
 *
 * `--provider claude` and `--provider host` are exempt: they use the user's
 * existing local credentials and need no claude-mem account. `gemini`,
 * `openrouter` and `codex` are NOT exempt — openrouter is the transport for
 * the cmem gateway, so an explicit `openrouter` install may still be reaching
 * cmem.ai, and gemini and codex are bring-your-own providers that sign in
 * like any other. With no flag at all the provider screen can still offer
 * CMEM Pro, so login must happen first.
 */
export function providerNeedsAccount(provider: InstallOptions['provider']): boolean {
  return provider !== 'claude' && provider !== 'host';
}

export interface InstallOptions {
  /** Agent shells can open human setup now, or leave it pending for the first GUI visit. */
  setup?: SetupMode;
  /** `--token`: the one-time install token from cmem.ai/connect, already checked by parseInstallToken (install/install-token.ts). */
  installToken?: string;
  /** `--account`: the account the --token command is for (an agent shell connects only when it matches). */
  installAccount?: string;
  /** Internal command purpose: updates keep configured choices and ask only for missing requirements. */
  update?: boolean;
  ide?: string;
  dshProfile?: string;
  /**
   * `openai-compatible` is never a flag value: it is only ever kept from
   * settings.json by an update or non-interactive run (`providerSource: 'persisted'`).
   */
  provider?: 'claude' | 'codex' | 'gemini' | 'openrouter' | 'openai-compatible' | 'host';
  /**
   * How `provider` was decided. `flag` for an explicit `--provider` (and the
   * grok-bot implicit cmem default set in index.ts), `default` when a fresh
   * non-interactive run fell back to claude, `persisted` when an update or non-interactive
   * run reused the provider already in settings, `prompt` for the interactive
   * multiselect, `browser` for the install funnel's At Home choice. Reported on
   * install_completed as `provider_source`.
   */
  providerSource?: 'flag' | 'default' | 'persisted' | 'prompt' | 'browser';
  model?: string;
  noAutoStart?: boolean;
  disableAutoMemory?: boolean;
  // #2543 — non-interactive runtime selection. `server` is the operator-facing
  // alias for the canonical `server-beta` runtime id.
  runtime?: 'worker' | 'server' | 'server-beta';
  // Base URL the server runtime (and the injected IDE MCP config) targets.
  serverUrl?: string;
  /** `--ref`: the website's anonymous trial code, already checked by parseWebRef (install/web-ref.ts). */
  webRef?: string;
}

/** The worker stop's wait, as the abort messages state it. */
const WORKER_EXIT_WAIT_SECONDS = WORKER_EXIT_WAIT_MS / 1000;

/**
 * How the installer reacts when the worker port is not free. This runs before
 * the sign-in/trial step, which the install must still reach, so it aborts only
 * when a live claude-mem worker demonstrably holds the port: the verified owner
 * of the PID file, the worker the stop targeted, is still alive. Its in-memory
 * configuration would outlive the overwrite. A port some other process holds,
 * or one taken again after that worker exited, only warns. Exported for tests.
 */
export function workerShutdownFailure(
  blocker: ShutdownBlocker,
  port: number | string,
): { severity: ErrorSeverity; cause: string; remediation: string } {
  switch (blocker.kind) {
    case 'port-held-by-other-process':
      return {
        severity: ErrorSeverity.WARN_CONTINUE,
        cause: `Port ${port} is held by a process that is not a claude-mem worker (no live claude-mem worker owns it), so the worker cannot listen there.`,
        remediation: `Stop the process using port ${port}, or set CLAUDE_MEM_WORKER_PORT to a free port in ${USER_SETTINGS_PATH}, then run \`npx claude-mem start\`.`,
      };
    case 'port-rebound': {
      const owner = blocker.ownerPid === null ? 'another process' : `another claude-mem worker (PID ${blocker.ownerPid})`;
      return {
        severity: ErrorSeverity.WARN_CONTINUE,
        cause: `The claude-mem worker stopped, but ${owner} took port ${port} again before the install finished: a hook, the MCP server or a process manager started it, or a leftover process still holds the socket.`,
        remediation: 'When the install finishes, run `npx claude-mem restart` (or restart the worker with whatever manages it) so it runs the new version.',
      };
    }
    case 'worker-still-running': {
      if (blocker.pid === null) {
        // Identified only by its /api/health answers: never name that PID in
        // a kill command (it may belong to a container, or be reused).
        return {
          severity: ErrorSeverity.ABORT,
          cause: `The running claude-mem worker accepted the shutdown request but was still serving after ${WORKER_EXIT_WAIT_SECONDS} seconds.`,
          remediation: 'Run `npx claude-mem stop`, verify it exits, rerun the command you were running (`npx claude-mem update` for an update), then run `npx claude-mem start` if no worker answers.',
        };
      }
      // The PID was verified as ours (PID file plus start token) at the
      // deadline, so naming it cannot point the user at an unrelated process.
      const killCommand = process.platform === 'win32' ? `taskkill /PID ${blocker.pid} /F` : `kill ${blocker.pid}`;
      return {
        severity: ErrorSeverity.ABORT,
        cause: `The claude-mem worker (PID ${blocker.pid}) did not stop within ${WORKER_EXIT_WAIT_SECONDS} seconds.`,
        remediation: `Run \`npx claude-mem stop\`, or end PID ${blocker.pid} (\`${killCommand}\`), rerun the command you were running (\`npx claude-mem update\` for an update), then run \`npx claude-mem start\` if no worker answers.`,
      };
    }
  }
}

/** Evidence sources for the installer's worker stop, injectable so tests never touch a real worker. */
export interface WorkerStopDeps {
  stopWorker?: typeof shutdownWorkerAndWait;
  /** The live, verified PID-file owner, or null. */
  readOwnedWorker?: () => PidInfo | null;
  /** How long to wait for the spawn lock; defaults to the lock's staleness window. */
  spawnLockWaitMs?: number;
}

/**
 * How long the installer waits for the spawn lock: a launcher normally holds
 * it for seconds, and any lock not refreshed within the staleness window can
 * be broken, so waiting that long gets it from a stuck or crashed holder too.
 */
const INSTALL_SPAWN_LOCK_WAIT_MS = SPAWN_LOCK_STALE_MS + 5_000;

/**
 * Stop the running worker, then overwrite the plugin files, holding the spawn
 * lock from before the stop until the overwrite is done. Without it a hook or
 * the MCP server could lazily start a worker from half-copied files the moment
 * the old one exited; the stop then found the port taken again. Exported for
 * tests.
 */
export async function overwriteWithWorkerStopped(
  port: number | string,
  summary: InstallSummary,
  overwrite: () => Promise<void>,
  deps: WorkerStopDeps = {},
): Promise<void> {
  let releaseSpawnLock = await holdSpawnLock(0);
  if (!releaseSpawnLock) {
    log.info('Waiting for another claude-mem launcher to finish starting the worker…');
    releaseSpawnLock = await holdSpawnLock(deps.spawnLockWaitMs ?? INSTALL_SPAWN_LOCK_WAIT_MS);
  }
  if (!releaseSpawnLock) {
    // Only a holder that keeps refreshing the lock (another install running
    // now) gets here. Aborting is not an option before sign-in, so overwrite
    // and say how to recover if a worker started from the half-copied files.
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'worker-shutdown',
      phase: 'pre-overwrite',
      cause: new Error('Another claude-mem process held the worker spawn lock, so the plugin files were overwritten without it.'),
      remediation: 'When the install finishes, run `npx claude-mem restart` so the worker runs the new files.',
    }, summary);
  }
  try {
    await requireWorkerStopped(port, 'pre-overwrite', summary, deps);
    await overwrite();
  } finally {
    releaseSpawnLock?.();
  }
}

/** The verified PID-file owner on `port`, or null; never throws. */
function readOwnedWorkerOnPort(port: number | string, readOwnedWorker: () => PidInfo | null): PidInfo | null {
  try {
    const owner = readOwnedWorker();
    return owner && (!owner.port || Number(owner.port) === Number(port)) ? owner : null;
  } catch {
    return null;
  }
}

/** Exported for tests. */
export async function requireWorkerStopped(
  port: number | string,
  phase: 'pre-overwrite' | 'provider-cutover',
  summary: InstallSummary,
  deps: WorkerStopDeps = {},
): Promise<void> {
  const stopWorker = deps.stopWorker ?? shutdownWorkerAndWait;
  // CLAUDE_MEM_WORKER_AUTOSTART=false: the worker is managed externally
  // (#2828). claude-mem never stops, kills or recycles it, and its manager
  // would restart it the moment it exited, so leave it running and say once
  // how to load the new version.
  if (isWorkerAutostartDisabled({
    CLAUDE_MEM_WORKER_AUTOSTART: getSetting('CLAUDE_MEM_WORKER_AUTOSTART'),
    CLAUDE_MEM_WORKER_URL: getSetting('CLAUDE_MEM_WORKER_URL'),
  })) {
    if (phase === 'pre-overwrite') {
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'worker-shutdown',
        phase,
        cause: new Error('CLAUDE_MEM_WORKER_AUTOSTART=false or CLAUDE_MEM_WORKER_URL is set: the worker is managed externally, so the installer did not stop it.'),
        remediation: 'When the install finishes, restart the worker with whatever manages it so it runs the new version.',
      }, summary);
    }
    return;
  }

  const spinner = isInteractive ? p.spinner() : null;
  const action = phase === 'pre-overwrite'
    ? 'Stopping running worker (so we can overwrite cleanly)…'
    : 'Confirming the old worker is stopped before provider cutover…';
  spinner?.start(action);

  try {
    // One request, one wait as long as the worker's own shutdown may take. A second request does not buy a slow
    // worker time: its listener closes first, so the request is refused at once while the process is still alive; and
    // one it does accept ends in process.exit in the middle of the first shutdown.
    const result = await stopWorker(port, WORKER_EXIT_WAIT_MS);
    if (!result.stopped) {
      const failure = workerShutdownFailure(result.blocker, port);
      if (failure.severity === ErrorSeverity.ABORT) {
        spinner?.error('Running worker did not stop; refusing to overwrite its live configuration.');
      }
      // ABORT throws; WARN_CONTINUE records the warning for the end-of-install summary.
      installerError(failure.severity, {
        component: 'worker-shutdown',
        phase,
        cause: new Error(failure.cause),
        remediation: failure.remediation,
      }, summary);
    }

    const stopMessage = result.stopped
      ? result.workerWasRunning
        ? 'Stopped running worker before configuration cutover.'
        : 'No worker running — proceeding.'
      : result.blocker.kind === 'port-rebound'
        ? `Stopped the running worker, but port ${port} was taken again — proceeding.`
        : `Port ${port} is held by another process, not a claude-mem worker — proceeding.`;
    if (spinner) spinner.stop(stopMessage);
    else if (result.workerWasRunning) log.info(stopMessage);
  } catch (error: unknown) {
    if (error instanceof InstallAbortError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (spinner) spinner.error(`Worker shutdown failed: ${message}`);
    // The stop itself failed, so decide from the ownership record alone: a
    // live, verified worker on this port must not have its files overwritten;
    // with none, nothing shows a claude-mem worker holds the port, and the
    // install must still reach sign-in.
    const owner = readOwnedWorkerOnPort(port, deps.readOwnedWorker ?? readOwnedWorkerPidInfo);
    if (owner) {
      const failure = workerShutdownFailure({ kind: 'worker-still-running', pid: owner.pid }, port);
      // ABORT: throws.
      installerError(failure.severity, { component: 'worker-shutdown', phase, cause: error, remediation: failure.remediation }, summary);
      return;
    }
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'worker-shutdown',
      phase,
      cause: error,
      remediation: 'When the install finishes, run `npx claude-mem restart` so the worker runs the new version.',
    }, summary);
  }
}

function holdsKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsKey);
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Whether a personal Gemini or OpenRouter setup holds a key the worker can use.
 * The worker reads the single key and the rotation pool (which may hold every
 * key, with the single key left empty) from settings.json, the environment and
 * ~/.claude-mem/.env, so each of those counts. Read for validation only: an
 * exported or .env key is never copied to disk.
 */
function hasPersonalProviderKey(provider: 'gemini' | 'openrouter', persisted: Record<string, unknown>): boolean {
  const vendor = provider === 'gemini' ? 'GEMINI' : 'OPENROUTER';
  const credentials = loadClaudeMemEnv() as Record<string, string | undefined>;
  return [`${vendor}_API_KEY`, `${vendor}_API_KEYS`].some(name =>
    holdsKey(persisted[`CLAUDE_MEM_${name}`])
    || holdsKey(process.env[`CLAUDE_MEM_${name}`])
    || holdsKey(credentials[name]),
  );
}

function isPersistedProvider(value: unknown): value is ProviderId {
  return value === 'claude' || value === 'codex' || value === 'gemini'
    || value === 'openrouter' || value === 'openai-compatible';
}

/** Match the worker's credential lookup, including the saved CMEM gateway tuple lock. */
function missingProviderKey(provider: ProviderId, persisted: Record<string, unknown>): { keyName: string; cmemGateway: boolean } | null {
  if (provider !== 'gemini' && provider !== 'openrouter') return null;
  const keyName = provider === 'gemini' ? 'CLAUDE_MEM_GEMINI_API_KEY' : 'CLAUDE_MEM_OPENROUTER_API_KEY';
  const cmemGateway = provider === 'openrouter'
    && isPersistedCmemTupleLocked(persisted.CLAUDE_MEM_OPENROUTER_BASE_URL);
  const hasKey = cmemGateway ? holdsKey(persisted[keyName]) : hasPersonalProviderKey(provider, persisted);
  return hasKey ? null : { keyName, cmemGateway };
}

/** An update repairs only the missing credential; it never switches a saved provider on cancellation. */
async function completeUpdateProviderSetup(options: InstallOptions, version: string): Promise<InstallerOAuthPairing | null> {
  if (!options.update || options.providerSource !== 'persisted' || !options.provider) return null;
  const missing = missingProviderKey(options.provider, readPersistedInstallerSettings());
  if (!missing) return null;
  if (!isInteractive) throw new Error('Provider credentials are missing. Run npx claude-mem update in an interactive terminal to finish setup.');
  log.info(`The configured ${options.provider} provider needs its missing API key to finish setup.`);
  if (missing.cmemGateway) {
    const pairing = await requireInstallerOAuthLogin(version);
    if (pairing === 'cancelled') exitCancelledSignIn();
    const enrollment = pairing && await completeCmemTrialPairing(pairing, version);
    if (!enrollment || !enrollment.memory || !activateBrowserEnrollment(enrollment)) {
      throw new Error('CMEM Pro credentials are still missing. Run npx claude-mem install to finish account setup.');
    }
    return pairing;
  }
  const apiKey = await p.password({
    message: `Paste your ${options.provider === 'gemini' ? 'Gemini' : 'OpenRouter'} API key:`,
    mask: '*',
    validate: (value?: string) => value?.trim() ? undefined : 'API key required',
  });
  if (p.isCancel(apiKey) || !String(apiKey).trim()) {
    throw new Error('Provider setup cancelled. Your existing provider configuration was kept.');
  }
  // Keep the endpoint, model, sync account and any custom provider settings.
  if (!mergeSettings({ [missing.keyName]: String(apiKey).trim() })) {
    throw new Error('Could not save the missing provider API key.');
  }
  return null;
}

/** Exported for the non-interactive contract tests; not part of the CLI surface. */
export function validateNonInteractiveProvider(
  options: InstallOptions,
  summary: InstallSummary,
): void {
  if (isInteractive) return;

  if (!options.provider) {
    // No `--provider` on a non-TTY run. Aborting here taught agents to re-run
    // with `--provider claude`, which reached the same place with more friction,
    // so the missing flag now resolves instead of failing.
    //
    // A persisted provider wins: `npx claude-mem update` calls this path with no
    // options, and defaulting an existing Pro (openrouter) config to claude would
    // run useSubscriptionAuth(), which blanks the Pro memory key. Cloud Sync is
    // kept either way: it is asked about separately. A persisted personal
    // provider still needs a non-empty key, or the install would report success
    // with a worker that cannot talk to its provider. Unlike the explicit-flag
    // check below, a cmem gateway URL is accepted here: a persisted Pro config
    // keeps its memory key in CLAUDE_MEM_OPENROUTER_API_KEY by design.
    const persisted = readPersistedInstallerSettings();
    const persistedProvider = persisted.CLAUDE_MEM_PROVIDER;
    if (isPersistedProvider(persistedProvider)) {
      // Codex, like claude, authenticates through a local login rather than a
      // saved key, and openai-compatible may point at a local server that takes
      // no key at all, so there is nothing to validate before keeping them.
      const missing = missingProviderKey(persistedProvider, persisted);
      if (missing) {
        const { keyName: persistedKeyName, cmemGateway: persistedCmemGateway } = missing;
        installerError(ErrorSeverity.ABORT, {
          component: 'provider-credentials',
          phase: 'non-interactive-validation',
          cause: new Error(`The configured ${persistedProvider} provider has no API key saved${persistedCmemGateway ? '' : ' or exported'}, so a non-interactive run cannot keep it.`),
          remediation: persistedCmemGateway
            ? `Save ${persistedKeyName} in ~/.claude-mem/settings.json (the cmem gateway ignores an exported key), pass --provider claude to switch to your Anthropic plan, or run the installer in an interactive terminal.`
            : `Save ${persistedKeyName} in ~/.claude-mem/settings.json or export it in the environment, pass --provider claude to switch to your Anthropic plan, or run the installer in an interactive terminal.`,
        }, summary);
      }
      options.provider = persistedProvider;
      options.providerSource = 'persisted';
      log.info(`Non-interactive run: keeping the configured provider (${persistedProvider}).`);
      return;
    }
    options.provider = 'claude';
    options.providerSource = 'default';
    log.info('No --provider given on a non-interactive run: defaulting to your Anthropic plan (local memory).');
  }

  if (options.provider === 'host') return;
  if (options.provider !== 'gemini' && options.provider !== 'openrouter') return;
  const keyName = options.provider === 'gemini'
    ? 'CLAUDE_MEM_GEMINI_API_KEY'
    : 'CLAUDE_MEM_OPENROUTER_API_KEY';
  const key = String(getSetting(keyName as keyof SettingsDefaults) ?? '').trim();
  const configuredCmemKey = options.provider === 'openrouter'
    && isCmemGatewayUrl(String(getSetting('CLAUDE_MEM_OPENROUTER_BASE_URL') ?? ''));
  if (!key || configuredCmemKey) {
    installerError(ErrorSeverity.ABORT, {
      component: 'provider-credentials',
      phase: 'non-interactive-validation',
      cause: new Error(`${options.provider} requires a preconfigured personal API key when stdin is not interactive.`),
      remediation: `Save ${keyName} first, or run the installer in an interactive terminal so it can ask securely.`,
    }, summary);
  }
}

/**
 * Compiles the version-stable hook launcher from the freshly cached plugin and
 * puts `claude-mem` on PATH (plan-17 #3605, Phase 3). Skips the compile when the
 * placed binary already prints the current LAUNCHER_PROTOCOL, but still checks
 * PATH. A failure warns
 * and continues: `doctor` reports the gap and the plugin's SessionStart
 * self-heal (scripts/ensure-launcher.cjs) retries on the next session.
 * Runs inside a spinner task, so lines are returned or queued on the summary,
 * never printed live. Returns the one-line status for the task result.
 */
function placeHookLauncherOnPath(pluginRoot: string, summary: InstallSummary): string {
  const warnHookLauncher = (cause: Error, remediation?: string) => installerError(ErrorSeverity.WARN_CONTINUE, {
    component: 'hook-launcher',
    phase: 'setup-runtime',
    cause,
    remediation: remediation ?? 'Re-run `npx claude-mem install`; `npx claude-mem doctor` shows the hook launcher row.',
  }, summary);
  const launcherStatusLines: string[] = [];
  try {
    const ensureResult = ensureLauncherOnPath({
      pluginRoot,
      // ensureBun ran just before this step and aborts the install without Bun.
      resolveBunPath: getBunPath,
      invocationContext: 'npx-installer',
      logger: {
        info: (line) => launcherStatusLines.push(line),
        success: (line) => launcherStatusLines.push(line),
        warn: (line) => warnHookLauncher(new Error(line)),
      },
    });
    if (ensureResult.status === 'already-current') {
      launcherStatusLines.unshift(`claude-mem launcher already current at ${ensureResult.binaryPath}`);
    } else if (ensureResult.status === 'newer-protocol-kept') {
      launcherStatusLines.unshift(`claude-mem launcher at ${ensureResult.binaryPath} is newer than this installer; kept`);
    } else if (ensureResult.status === 'foreign-binary-kept') {
      return `claude-mem launcher not placed (${ensureResult.binaryPath} is another program; see warnings below)`;
    } else if (ensureResult.status === 'bun-not-found') {
      warnHookLauncher(new Error('Bun not found, the claude-mem launcher was not compiled'));
      return 'claude-mem launcher not placed (Bun not found)';
    }
    return launcherStatusLines.join('\n  ');
  } catch (error: unknown) {
    warnHookLauncher(error instanceof Error ? error : new Error(String(error)));
    return 'claude-mem launcher not placed (see warnings below)';
  }
}

/**
 * The worker script the installer starts: the plugin cache copy for this
 * version, because that is the root "Setting up runtime" runs `bun install` in.
 * The marketplace clone has no node_modules, so a worker started there cannot
 * load its native dependencies (sharp resolved to its wasm build and froze the
 * worker, #5601). The marketplace copy is used only when the cache has none.
 */
export function installedWorkerScriptPath(
  version: string,
  locations: { cacheDirectory: string; marketplaceDirectory: string } = {
    cacheDirectory: pluginCacheDirectory(version),
    marketplaceDirectory: marketplaceDirectory(),
  },
): string {
  const cacheScriptPath = join(locations.cacheDirectory, 'scripts', 'worker-service.cjs');
  if (existsSync(cacheScriptPath)) return cacheScriptPath;
  return join(locations.marketplaceDirectory, 'plugin', 'scripts', 'worker-service.cjs');
}

/**
 * The browser funnel's early worker start, before any login or provider
 * question. Same steps as the final "Starting worker daemon" task.
 */
async function startInstallWorker(version: string, summary: InstallSummary, message: (msg: string) => void): Promise<WorkerStartResult> {
  const port = Number(getSetting('CLAUDE_MEM_WORKER_PORT'));
  const scriptPath = installedWorkerScriptPath(version);
  message(workerStartProgressMessage(isInstallWorkerManagedExternally()));
  await requireWorkerStopped(port, 'provider-cutover', summary);
  return ensureWorkerStarted(port, scriptPath);
}

/**
 * CLAUDE_MEM_WORKER_AUTOSTART=false or CLAUDE_MEM_WORKER_URL: its own manager runs
 * the worker, so the installer only checks it and never launches one.
 */
function isInstallWorkerManagedExternally(): boolean {
  return isWorkerAutostartDisabled({
    CLAUDE_MEM_WORKER_AUTOSTART: getSetting('CLAUDE_MEM_WORKER_AUTOSTART'),
    CLAUDE_MEM_WORKER_URL: getSetting('CLAUDE_MEM_WORKER_URL'),
  });
}

/** The worker ensureWorkerStarted probes: CLAUDE_MEM_WORKER_URL when set, else CLAUDE_MEM_WORKER_HOST on the port. */
function installWorkerBaseUrl(port: number | string): string {
  const explicitWorkerUrl = getSetting('CLAUDE_MEM_WORKER_URL').trim().replace(/\/+$/, '');
  return explicitWorkerUrl || `http://${formatHostForUrl(getSetting('CLAUDE_MEM_WORKER_HOST'))}:${port}`;
}

/** The worker task's progress line. An externally managed worker is checked, not spawned (#6419). */
export function workerStartProgressMessage(managedExternally: boolean): string {
  const port = getSetting('CLAUDE_MEM_WORKER_PORT');
  return managedExternally
    ? `Checking the externally managed worker at ${installWorkerBaseUrl(port)}...`
    : `Spawning worker on port ${port}...`;
}

export function describeWorkerStart(result: WorkerStartResult): string {
  const port = getSetting('CLAUDE_MEM_WORKER_PORT');
  switch (result) {
    case 'ready':
      return `Worker ready at ${installWorkerBaseUrl(port)} ${styleText('green', 'OK')}`;
    case 'warming':
      return `Worker starting on port ${port} — finishing in background ${styleText('yellow', '⏳')}`;
    case 'dead': {
      const startFailure = getLastWorkerBootFailure()?.split('\n')[0];
      return `Worker did not start${startFailure ? ` (${startFailure})` : ''} ${styleText('red', '✗')}`;
    }
  }
}

/** Finish Setup's local tool ids (setup-data.ts SETUP_TOOLS) and the installer IDE each one is. */
const FINISH_SETUP_LOCAL_TOOL_IDES: Record<string, string> = { 'claude-code': 'claude-code', codex: 'codex-cli' };

function readSettingsSnapshot(): string {
  return existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf8') : '';
}

/**
 * On The Go in the browser funnel: starts the sign-in pairing, carrying any
 * earlier hosted-intent installation identity. The checkout that completes it is the
 * funnel's next step (completeCmemTrialPairing, funnel Phase 8).
 */
/** Exported for tests. */
export async function startOnTheGoPairing(version: string, cloudSyncOffer?: SetupCloudSyncOffer, shareWorkView?: true): Promise<InstallerOAuthPairing> {
  // `install --token` already signed in: use that pairing rather than a second browser sign-in when it can serve.
  const tokenPairing = await takeInstallTokenPairing(cloudSyncOffer);
  if (tokenPairing) {
    tokenPairing.shareWorkView = shareWorkView;
    return tokenPairing;
  }
  noteInstallTokenAccountBeforeBrowserSignIn();
  const spinner = isInteractive ? p.spinner() : null;
  const product = cloudSyncOffer ? 'Cloud Sync' : 'CMEM Pro';
  spinner?.start(`Starting ${product} sign-in…`);
  const setupFlowId = readSetupTelemetryContext()?.setup_flow_id;
  const pairing = await startInstallerOAuthPairing({ setupFlowId, cloudSyncOffer });
  if (!pairing) {
    const failureTelemetry = captureCliEvent('installer_oauth_start_failed', {
      version,
      outcome: lastOAuthStartFailure() ?? 'network',
      interactive: isInteractive,
      phase: 'enrollment',
    });
    // A device failure must not delay the account-first recovery link.
    if (cloudSyncOffer === 'cloud_sync_monthly') void failureTelemetry.catch(() => {});
    else await failureTelemetry;
    spinner?.stop(styleText('red', `Could not start the ${product} sign-in.`));
    if (cloudSyncOffer === 'cloud_sync_monthly') {
      const trialUrl = independentCloudSyncTrialUrl(
        resolveTelemetryConsent(process.env, loadTelemetryConfig()) ? setupFlowId : undefined,
      );
      log.info(`Start your free Cloud Sync trial independently: ${trialUrl}`);
      throw new Error('This computer could not connect yet. Your free trial can start in the browser without a device code. Reopen Cloud Sync setup when you are ready to connect.');
    }
    throw new Error(lastOAuthStartErrorMessage()
      ? `Could not start the ${product} sign-in: ${lastOAuthStartErrorMessage()}`
      : `Could not start the ${product} sign-in. Run npx claude-mem install again when cmem.ai is reachable.`);
  }
  pairing.shareWorkView = shareWorkView;
  spinner?.stop(`${product} sign-in ready. Continue setup in the browser.`);
  return pairing;
}

/**
 * Whether the installer leaves the worker for the user to start. A fresh
 * non-interactive install skips it, but an update or reinstall must not: the
 * overwrite already stopped the old worker, so skipping would leave none
 * running. Exported for tests.
 */
export function shouldSkipWorkerAutostart(input: {
  interactive: boolean;
  noAutoStart?: boolean;
  runtime: RuntimeId;
  alreadyInstalled: boolean;
}): boolean {
  // The server runtime is brought up via its own stack (Docker pg+redis +
  // `claude-mem server start`), never the worker-service spawner (#2543).
  if (input.noAutoStart || input.runtime === 'server') return true;
  return !input.interactive && !input.alreadyInstalled;
}

export async function runInstallCommand(options: InstallOptions = {}): Promise<void> {
  const summary = createInstallSummary();
  try {
    await runInstallCommandInner(options, summary);
    clearLastInstallError();
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      // err.category.id is OUR taxonomy id (error-taxonomy.ts), never a message.
      await captureInstallFailed({
        error_category: err.category.id,
        interactive: isInteractive,
        install_method: detectInstallMethod(),
        claude_code_version: detectClaudeCodeVersion(),
      });
      // Flush whatever warnings accrued before the abort, then print the
      // remediation headline and exit non-zero. ABORT must never reach the
      // "Installation Complete" path.
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Installation Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
        p.log.error(err.remediation);
        p.outro(styleText('red', 'claude-mem installation aborted.'));
      } else {
        console.error(`\n  ${headline}`);
        console.error(`  ${err.remediation}`);
        console.error(`  ${err.message}`);
      }
      process.exit(1);
    }
    throw error;
  }
}

async function runInstallCommandInner(options: InstallOptions, summary: InstallSummary): Promise<void> {
  // Explicit host/runtime incompatibility must refuse before provider getters,
  // runtime settings persistence, or server API-key bootstrap.
  if (options.ide && options.runtime !== undefined) {
    const requested = normalizeRuntimeFlag(options.runtime);
    if (requested !== null) requireSupportedRuntime([canonicalIntegrationId(options.ide)], requested);
  }

  const installStartedAt = Date.now();
  const version = readPluginVersion();
  // Snapshot before settings getters can fill defaults. A legacy install has
  // no browser completion marker; its saved provider still counts as setup.
  const savedSetup = readSetupState();
  if (options.update && !options.provider) {
    const persisted = readPersistedInstallerSettings();
    const provider = persisted.CLAUDE_MEM_PROVIDER;
    const legacyDefault = provider === undefined && !savedSetup.install
      && existsSync(join(marketplaceDirectory(), 'plugin', '.claude-plugin', 'plugin.json'));
    if ((isInteractive && isPersistedProvider(provider)) || legacyDefault) {
      options.provider = isPersistedProvider(provider) ? provider : 'claude';
      options.providerSource = 'persisted';
    }
  }
  const resumeSetup = options.setup === 'resume';
  // A --token run is not deferred by default: deferring returns before the sign-in the token made is used, and a later
  // resumed run would have to sign in again.
  const defaultDeferredSetup = !isInteractive && !options.update && !options.provider && !options.ide && !options.noAutoStart
    && !options.installToken
    && (!options.runtime || options.runtime === 'worker') && !isInstallRunByAutoUpdate();
  const deferSetup = options.setup === 'defer' || (!options.setup && defaultDeferredSetup);
  if (!deferSetup && options.setup !== 'browser' && !resumeSetup) validateNonInteractiveProvider(options, summary);
  // Captured by the runtime-setup task below; reported on install_completed
  // so funnel dropoff can be sliced by toolchain versions.
  let installedBunVersion: string | undefined;
  let installedUvVersion: string | undefined;

  if (isInteractive) {
    if (!options.update) await playBanner();
    p.intro(styleText(['bgCyan', 'black'], options.update ? ' claude-mem update ' : ' claude-mem install '));
  } else {
    console.log(options.update ? 'claude-mem update' : 'claude-mem install');
  }
  const marketplaceDir = marketplaceDirectory();
  const alreadyInstalled = existsSync(join(marketplaceDir, 'plugin', '.claude-plugin', 'plugin.json'));

  let existingVersion: string | undefined;
  if (alreadyInstalled) {
    try {
      const existingPluginJson = JSON.parse(
        readFileSync(join(marketplaceDir, 'plugin', '.claude-plugin', 'plugin.json'), 'utf-8'),
      );
      existingVersion = existingPluginJson.version ?? undefined;
    } catch (error: unknown) {
      console.warn('[install] Failed to read existing plugin version:', error instanceof Error ? error.message : String(error));
    }
  }

  const dot = styleText('dim', '·');
  const segments = [`${styleText('bold', 'claude-mem')} ${styleText('cyan', `v${version}`)}`];
  if (existingVersion && existingVersion !== version) {
    segments.push(`installed ${styleText('yellow', `v${existingVersion}`)}`);
  } else if (existingVersion) {
    segments.push(styleText('dim', 'reinstall'));
  }
  log.info(segments.join(` ${dot} `));

  // Numbers-only local usage summary for the sign-in start request, the token
  // exchange and the block below. Read before the worker is restarted; any
  // failure omits it.
  const usageSummary = await readUsageSummary({ dbPath: resolveDbPath(), bunPath: getBunPath() })
    .catch(() => null);
  setInstallerSignupContext({ installState: alreadyInstalled ? 'update' : 'fresh', usageSummary, webRef: options.webRef });
  const usageLines = formatUsageSummaryLines(usageSummary);
  if (usageLines.length > 0) log.info(usageLines.join('\n'));

  // Runtime hooks run the on-PATH claude-mem launcher in exec form, with no
  // shell. Only the Setup hook (version-check.js) still declares
  // `"shell": "bash"`, and Claude Code fires it only for `claude --init` /
  // `--maintenance`; on Windows it resolves bash through Git for Windows with
  // no WSL fallback. A warning, not a hard stop: memory capture works without
  // Git Bash, and Git for Windows can be installed later without a reinstall.
  if (IS_WINDOWS) {
    const gitBash = checkWindowsGitBash();
    if (!gitBash.ok) {
      log.warn(gitBash.detail);
    }
  }

  // An older Claude Code ignores the hooks' `args` and runs bare `claude-mem`,
  // which captures nothing and tells no one, so say it here.
  const claudeCodeTooOldWarning = claudeCodeVersionTooOldWarning(detectClaudeCodeVersion());
  if (claudeCodeTooOldWarning) log.warn(claudeCodeTooOldWarning);

  const setupComplete = savedSetup.status === 'complete';
  const browserSetup = deferSetup || resumeSetup || options.setup === 'browser' || shouldUseBrowserSetup({
    interactive: isInteractive, provider: options.provider, noAutoStart: options.noAutoStart,
    runtime: normalizeRuntimeFlag(options.runtime ?? 'worker') ?? 'worker', setupComplete, update: options.update,
  });
  const resumedState = resumeSetup ? readSetupState() : null;
  if (resumeSetup && !resumedState?.install) throw new Error('There is no deferred setup to resume.');
  if (!options.update && !deferSetup && !resumeSetup) await promptEmailOptIn(version);
  const installCatalog = resumedState?.install?.catalog ?? (browserSetup ? browserInstallCatalog(options, alreadyInstalled) : null);

  if (alreadyInstalled && !browserSetup && !options.update) {
    if (process.stdin.isTTY) {
      const shouldContinue = await p.confirm({
        message: 'Overwrite existing installation?',
        initialValue: true,
      });

      if (p.isCancel(shouldContinue) || !shouldContinue) {
        p.cancel('Installation cancelled.');
        process.exit(0);
      }
    }
  }

  // An unknown --ide stops the run below; check it now so the token is not spent first.
  if (options.installToken && options.ide && !detectInstalledIDEs().some((i) => i.id === canonicalIntegrationId(options.ide!))) {
    log.error(`Unknown agent for --ide: ${options.ide}`);
    process.exit(1);
  }
  // `--token`: sign in from the one-time command after the intro and every check
  // that can still stop the run (provider validation, --ide, the overwrite
  // question), so a stopped run never spends the token. It still comes before
  // any provider or setup decision, so an account that already has sync
  // arrives configured and the steps below see it as an existing account. It
  // changes no provider: that waits for the setup choice.
  // What this machine had before this run, so the token sign-in's own sync connection does not count as an existing
  // CMEM Pro setup (On The Go would otherwise keep it and never switch the delivered hosted observer on).
  const settingsBeforeRun = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }) as unknown as Record<string, unknown>;
  const setupBeforeRun = { hostedObserver: hasHostedObserver(settingsBeforeRun), proConfiguration: hasProConfiguration(settingsBeforeRun) };
  if (options.installToken) {
    // Made now when browser setup follows, so the exchange, confirm, offer and setup funnel share one setup id.
    if (browserSetup) prepareInstallTokenSetupFlowId();
    const outcome = await connectWithInstallToken(options.installToken, version, options.installAccount);
    if (outcome === 'cancelled') exitCancelledSignIn();
    if (outcome === 'refused') process.exit(1);
  }

  // A pre-12.4.7 `alias claude-mem=` in the shell rc beats PATH, so it shadows
  // the launcher and roots the CLI — and, through `start`, the worker — in
  // the marketplace clone (#6228). Uninstall already strips it; install and
  // update are the commands a user carrying the alias actually runs, so strip
  // it here too. The strip runs only after the overwrite confirmation above:
  // declining or cancelling a reinstall must leave the user's shell files
  // exactly as they were. The strip prints one line per file it rewrites.
  // With CLAUDE_MEM_SKIP_SHELL_RC set, no shell file is rewritten: the alias is
  // reported and the person removes it.
  stripLegacyClaudeMemAliasUnlessSkipped({ warn: log.warn });

  let selectedIDEs: string[];
  if (options.ide) {
    const ideId = canonicalIntegrationId(options.ide);
    selectedIDEs = [ideId];
    const allIDEs = detectInstalledIDEs();
    const match = allIDEs.find((i) => i.id === ideId);
    if (!match) {
      log.error(`Unknown agent for --ide: ${options.ide}`);
      log.info(`Available --ide values: ${allIDEs.map((i) => i.id).join(', ')}`);
      process.exit(1);
    }
  } else if (browserSetup) {
    selectedIDEs = [];
  } else if (options.update && (alreadyInstalled || setupComplete || savedSetup.install?.selection || options.providerSource === 'persisted')) {
    const savedAgents = savedSetup.install?.selection?.agents ?? [];
    const savedTools = (savedSetup.tools ?? []).map(tool => FINISH_SETUP_LOCAL_TOOL_IDES[tool]).filter(Boolean);
    selectedIDEs = [...new Set([...savedAgents, ...savedTools].map(canonicalIntegrationId))];
    // With no recorded agents, refresh the shared plugin and any existing OpenCode copy.
    if (!selectedIDEs.length) {
      selectedIDEs = ['claude-code'];
      if (existsSync(getInstalledPluginPath())) selectedIDEs.push('opencode');
    }
    options.dshProfile ??= savedSetup.install?.selection?.dshProfile;
  } else if (process.stdin.isTTY) {
    selectedIDEs = await promptForIDESelection();
  } else {
    selectedIDEs = ['claude-code'];
  }

  const selectedRuntime = browserSetup ? 'worker' : await promptRuntime(options, selectedIDEs);
  if (browserSetup && !mergeSettings({ CLAUDE_MEM_RUNTIME: 'worker' })) throw new Error('Could not configure the worker runtime.');

  let workerStartResult: WorkerStartResult = 'dead';
  // Claude Code consumes the marketplace plugin system directly, so any selection
  // (claude-code or otherwise) needs the marketplace + plugin registration steps.
  // The only time we'd skip is a hypothetical no-IDE install, which the prompt above
  // doesn't allow today.
  const needsMarketplace = browserSetup || selectedIDEs.length > 0;

  if (!resumeSetup) {
    const tasks: TaskDescriptor[] = [
      {
        title: 'Caching plugin version',
        task: async (message) => {
          message(`Caching v${version}...`);
          await copyPluginToCache(version);
          return `Plugin cached (v${version}) ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Setting up runtime (first install can take ~30s)',
        task: async (message) => {
          message('Checking Bun…');
          const { version: bunVersion } = await ensureBun(summary);
          message('Checking uv…');
          const { version: uvVersion } = await ensureUv(summary);
          installedBunVersion = bunVersion;
          installedUvVersion = uvVersion;
          const cacheDir = pluginCacheDirectory(version);
          if (!isInstallCurrent(cacheDir, version)) {
            const { bunPath } = await ensureBun();
            const stopHeartbeat = startHeartbeat(message, 'Installing plugin dependencies (bun install)…');
            try {
              await installPluginDependencies(cacheDir, bunPath);
            } finally {
              stopHeartbeat();
            }
            writeInstallMarker(cacheDir, version, bunVersion, uvVersion);
          }
          // Installs run with lifecycle scripts suppressed, so tree-sitter-cli's
          // own download never ran (#2910). This runs before the sign-in/trial
          // step, so a failure only warns and a stalled download is cut off at
          // TREE_SITTER_INSTALL_BUDGET_MS; `npx claude-mem repair` retries it
          // with the full dependency timeout.
          const stopTreeSitterHeartbeat = startHeartbeat(message, 'Checking the tree-sitter CLI…');
          try {
            await provisionTreeSitterCli(cacheDir, ErrorSeverity.WARN_CONTINUE, summary, TREE_SITTER_INSTALL_BUDGET_MS);
          } finally {
            stopTreeSitterHeartbeat();
          }
          writeInstallMarker(join(marketplaceDirectory(), 'plugin'), version, bunVersion, uvVersion);
          message('Placing the claude-mem hook launcher on PATH…');
          const launcherStatus = placeHookLauncherOnPath(cacheDir, summary);
          return `Runtime ready (Bun ${bunVersion}, uv ${uvVersion}) ${styleText('green', 'OK')}\n  ${launcherStatus}`;
        },
      },
    ];

    if (!browserSetup) tasks.splice(1, 0,
      {
        title: 'Registering marketplace',
        task: async () => {
          registerMarketplace();
          return `Marketplace registered ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Registering plugin',
        task: async () => {
          registerPlugin(version);
          return `Plugin registered ${styleText('green', 'OK')}`;
        },
      },
      {
        title: 'Enabling plugin in Claude settings',
        task: async () => {
          if (options.update && alreadyInstalled) return 'Keeping Claude Code plugin preferences';
          enablePluginInClaudeSettings();
          return `Plugin enabled ${styleText('green', 'OK')}`;
        },
      },
    );

    if (needsMarketplace) {
      tasks.unshift({
        title: 'Copying plugin files to marketplace',
        task: async (message) => {
          message('Copying to marketplace directory...');
          copyPluginToMarketplace();
          return `Plugin files copied ${styleText('green', 'OK')}`;
        },
      });
      tasks.push({
        title: 'Installing marketplace dependencies',
        task: async (message) => {
          // runNpmInstallInMarketplace throws InstallAbortError on a real
          // failure (non-ERESOLVE, or ERESOLVE that --legacy-peer-deps could
          // not fix). We deliberately do NOT swallow it here — the top-level
          // handler turns it into "Installation Aborted" + exit 1.
          const stopHeartbeat = startHeartbeat(message, 'Running npm install…');
          try {
            await runNpmInstallInMarketplace(summary);
            writeMarketplaceInstallMarkers(
              marketplaceDirectory(),
              version,
              installedBunVersion ?? 'unknown',
              installedUvVersion ?? 'unknown',
            );
          } finally {
            stopHeartbeat();
          }
          return `Dependencies installed ${styleText('green', 'OK')}`;
        },
      });
    }

    if (needsMarketplace) {
      await overwriteWithWorkerStopped(getSetting('CLAUDE_MEM_WORKER_PORT'), summary, () => runTasks(tasks));
    } else {
      await runTasks(tasks);
    }
  }

  if (deferSetup) {
    writeSetupState({ ...INITIAL_SETUP_STATE, install: { status: 'waiting', catalog: installCatalog!, selection: null, error: null } });
    if (!options.noAutoStart) {
      await runTasks([{
        title: 'Starting worker daemon',
        task: async message => {
          workerStartResult = await startInstallWorker(version, summary, message);
          return describeWorkerStart(workerStartResult);
        },
      }]);
    }
    if (!options.noAutoStart && (workerStartResult as WorkerStartResult) === 'dead') {
      // The setup page is served by the worker, so a saved setup with no worker is not "waiting" for anyone.
      // --no-auto-start skips the start on purpose; that run leaves the worker to the caller.
      log.error('Setup is saved, but the worker did not start, so the setup page is not available. Run npx claude-mem doctor, then retry npx claude-mem install --setup defer.');
      process.exitCode = 1;
      return;
    }
    log.info(`Installed. Setup is waiting at http://127.0.0.1:${getSetting('CLAUDE_MEM_WORKER_PORT')}/?setup=1`);
    log.info('AGENT: If the user is available, run npx claude-mem install --setup browser. Otherwise leave setup pending for their first visit.');
    return;
  }

  if (resumedState?.install?.status === 'ready' && resumedState.install.selection) {
    selectedIDEs = [...resumedState.install.selection.agents];
    options.model = browserModelChoice(resumedState.install.selection, resumedState.install.catalog, options.model);
  }

  const failedIDEs = browserSetup ? [] : await setupIDEs(selectedIDEs, summary, options.dshProfile);

  // Optionally disable Claude Code's built-in auto-memory (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)
  // when the user explicitly opts in, either through the interactive prompt or
  // via --disable-auto-memory. claude-mem's hook-based memory is the intended
  // source of cross-session context, but we no longer mutate settings.json silently.
  // Four-state so the summary can distinguish "wrote", "already set", "left enabled",
  // and "failed". A boolean would conflate the error path with a deliberate no-op.
  let autoMemoryStatus: 'disabled' | 'already-disabled' | 'left-enabled' | 'failed' | null = null;
  const autoMemoryChoice = browserSetup ? 'not-applicable' : await resolveClaudeAutoMemoryChoice(selectedIDEs, options);
  if (autoMemoryChoice === 'disable') {
    try {
      const wrote = disableClaudeAutoMemory();
      autoMemoryStatus = wrote ? 'disabled' : 'already-disabled';
      if (wrote) {
        log.success('Claude Code: auto-memory disabled (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1).');
      } else {
        log.info('Claude Code: auto-memory already disabled, leaving settings.json untouched.');
      }
    } catch (error: unknown) {
      // Don't fail the install over this — WARN_CONTINUE via the central handler.
      autoMemoryStatus = 'failed';
      const err = error instanceof Error ? error : new Error(String(error));
      // [ANTI-PATTERN IGNORED]: recorded via installerError(WARN_CONTINUE) and flushed after the spinners; a direct console call would be clobbered by the clack UI.
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'auto-memory',
        phase: 'post-ide',
        cause: err,
      }, summary);
    }
  } else if (autoMemoryChoice === 'leave-enabled') {
    autoMemoryStatus = 'left-enabled';
    log.info('Claude Code: leaving native auto-memory enabled unless you explicitly opt in to disabling it.');
  }

  // Browser funnel (GUI mode): the worker starts before any login or provider
  // question, the setup page opens, and the terminal waits on the worker's
  // setup state with no time limit. Login happens only if the page picks On
  // The Go. Everything else keeps the terminal flow below unchanged.
  let oauthPairing: InstallerOAuthPairing | null = null;
  let browserCloudSyncOffer: SetupCloudSyncOffer | undefined;
  let shareWorkView: true | undefined;
  let browserProvider: ProviderId = (getSetting('CLAUDE_MEM_PROVIDER') as ProviderId) || 'claude';
  // On The Go's checkout hand-off (funnel Phase 8): it holds the pairing the choice started, and
  // completeCmemTrialPairing runs on it when the page asks for checkout. The claim route carries the
  // pairing's confirmed product/offer through sign-in and checkout.
  const startPairing = () => startOnTheGoPairing(version, browserCloudSyncOffer, shareWorkView);
  const onTheGoCheckout = createPairingCheckout<InstallerOAuthPairing>({
    start: startPairing,
    complete: async (pairing, opened, superseded) => {
      const delivered = await completeCmemTrialPairing(pairing, version, { opened, superseded });
      if (!delivered) return false;
      if (!browserCloudSyncOffer) browserProvider = activateBrowserEnrollment(delivered) ?? browserProvider;
      return true;
    },
    noteCode: pairing => noteDeviceCode(pairing),
    openBrowser,
    log,
  });
  let browserOutcome: BrowserSetupOutcome | null = null;
  let settingsBeforeBrowserSetup: string | null = null;
  if (browserSetup) {
    startSetupSession(undefined, setupBeforeRun.proConfiguration, preparedSetupFlowId);
    const setupStateBeforeBrowser = readSetupState();
    try {
      // Mark this GUI setup before the worker's first refresh tick: its scan uses hosted extraction,
      // so existing prompts must not launch a local agent while the browser is still opening.
      if (!resumeSetup) writeSetupState({ ...INITIAL_SETUP_STATE });
      settingsBeforeBrowserSetup = readSettingsSnapshot();
      if (resumeSetup) workerStartResult = 'ready';
      else await runTasks([{
        title: 'Starting worker daemon',
        task: async (message) => {
          workerStartResult = await startInstallWorker(version, summary, message);
          return describeWorkerStart(workerStartResult);
        },
      }]);
      if ((workerStartResult as WorkerStartResult) === 'dead') {
        throw new Error('The setup page needs the worker, which did not start. Run npx claude-mem doctor, then retry npx claude-mem install.');
      } else {
        browserOutcome = await runBrowserSetup({
          workerBaseUrl: `http://127.0.0.1:${getSetting('CLAUDE_MEM_WORKER_PORT')}`,
          resume: resumeSetup,
          openBrowser,
          log,
          install: {
            catalog: installCatalog!,
            apply: async (served) => {
              // The worker never serves the email or note, so read the submitted selection from the state file.
              const stored = readSetupState().install?.selection;
              const selection = { ...served, email: stored?.email, note: stored?.note };
              // The worker validates against this run's catalog; keep the CLI boundary safe too.
              if (!selection.agents.length || selection.agents.some(id => !installCatalog!.agents.some(agent => agent.id === id))) {
                throw new Error('Choose at least one supported agent.');
              }
              if (selection.installClaudeCode && selection.agents.includes('claude-code') && !await installClaudeCode()) {
                throw new Error('Claude Code could not be installed. Try again, or turn off Install Claude Code and install it later.');
              }
              const disabledSkills = installCatalog!.skills
                .filter(skill => !skill.required && !selection.skills.includes(skill.id)).map(skill => skill.id);
              if (!installCatalog!.skillsLocked && !mergeSettings({ CLAUDE_MEM_SKILLS_DISABLED: disabledSkills.join(',') })) {
                throw new Error('Could not save the selected skills.');
              }
              for (const root of [pluginCacheDirectory(version), join(marketplaceDirectory(), 'plugin')]) {
                const applied = applyConfiguredSkillSelection(root);
                for (const warning of applied.warnings) log.warn(warning);
              }
              registerMarketplace();
              registerPlugin(version);
              if (selection.agents.includes('claude-code')) enablePluginInClaudeSettings();
              const attempt = createInstallSummary();
              await setupIDEs(selection.agents, attempt, selection.dshProfile ?? options.dshProfile);
              if (attempt.failedIDEs.length) {
                throw new Error(`Could not finish setup for ${attempt.failedIDEs.join(', ')}. ${attempt.warnings.map(w => w.message).join(' ')}`);
              }
              summary.warnings.push(...attempt.warnings);
              selectedIDEs = [...selection.agents];
              options.model = browserModelChoice(selection, installCatalog!, options.model);
              if (selectedIDEs.includes('claude-code')) {
                autoMemoryStatus = selection.disableAutoMemory
                  ? disableClaudeAutoMemory() ? 'disabled' : 'already-disabled'
                  : 'left-enabled';
                if (!selection.disableAutoMemory) enableClaudeAutoMemory();
              }
              if (!installCatalog!.telemetryLocked) recordTelemetryDecision(selection.telemetryEnabled);
              if (resumedState?.install?.catalog.emailEnabled) await applyLegacyBrowserEmail(selection, version);
            },
          },
          applyChoice: async (choice, state) => {
            browserCloudSyncOffer = setupCloudSyncOffer(choice);
            shareWorkView = choice.shareWorkView;
            if (choice.branch === 'home') {
              // At Home: the existing local branch (logged-in Claude SDK account, no claude-mem login).
              browserCloudSyncDecision = choice.cloudSync ?? null;
              browserCloudSyncSource = choice.cloudSyncSource;
              options.provider = 'claude';
              options.providerSource = 'browser';
              browserProvider = await promptProvider(options, null, version);
              await promptClaudeModel(options, false);
              return 'home-ready';
            }
            const onTheGo = onTheGoWithExistingSetup({
              hostedObserverBeforeRun: setupBeforeRun.hostedObserver,
              alreadyPro: state.alreadyPro,
              tokenMemoryDelivered: Boolean(heldInstallTokenPairing()?.delivered?.memory),
              cloudSyncOffer: browserCloudSyncOffer,
            });
            if (onTheGo === 'activate-token') {
              // This run's install command delivered CMEM Pro memory: On The Go switches it on, with no checkout.
              const tokenPairing = await takeInstallTokenPairing();
              const delivered = tokenPairing && await completeCmemTrialPairing(tokenPairing, version);
              let activated: ProviderId | null = null;
              let saveFailed = false;
              try {
                activated = delivered ? activateBrowserEnrollment(delivered) : null;
              } catch {
                saveFailed = true;
              }
              if (activated) {
                browserProvider = activated;
                log.info('On The Go: CMEM Pro memory from your install command is on.');
                return 'go-kept-existing-pro';
              }
              // Never falls through to a new pairing or checkout: the account already has Pro, and this machine's
              // setup still works as it was.
              log.warn(ON_THE_GO_TOKEN_FAILURES[!tokenPairing ? 'expired' : saveFailed ? 'not-saved' : 'not-delivered']);
              return 'go-kept-existing-pro';
            } else if (onTheGo === 'keep') {
              log.info('On The Go: keeping your existing Cloud Sync and memory configuration.');
              return 'go-kept-existing-pro';
            }
            // Monthly acquisition must survive a failed pairing. Let checkout
            // report a device-start failure as recoverable, not a failed choice.
            if (browserCloudSyncOffer !== 'cloud_sync_monthly') onTheGoCheckout.hold(await startPairing());
            return 'go-awaiting-checkout';
          },
          // A pairing whose checkout failed, or one past its expiry, is not reused; a fresh one gets a new code.
          checkout: onTheGoCheckout,
        });
      }
    } catch (error) {
      // A reinstall that fails before its install hand-off exists must not leave a machine that completed
      // onboarding reading as pending with nothing to resume. Once the hand-off is written, keep it: My Work and
      // SessionStart then point back to the pending choices.
      const current = readSetupState();
      if (setupStateBeforeBrowser.status === 'complete' && current.status !== 'complete' && !current.install) {
        writeSetupState(setupStateBeforeBrowser);
      }
      throw error;
    } finally {
      // Preserve saved choices and errors, but release the local-work pause on every hand-off exit.
      endSetupSession();
    }
  }

  // Finish Setup's picked local tools that this run did not install yet are set up now, the same way.
  const pickedTools = (browserOutcome as BrowserSetupOutcome | null)?.state.tools ?? [];
  const newlyPickedIDEs = pickedTools.map((tool) => FINISH_SETUP_LOCAL_TOOL_IDES[tool]).filter((ide): ide is string => Boolean(ide) && !selectedIDEs.includes(ide!));
  if (newlyPickedIDEs.length) {
    // Failures land on summary.failedIDEs, the same list the summary reads.
    await setupIDEs(newlyPickedIDEs, summary, options.dshProfile);
    selectedIDEs = [...selectedIDEs, ...newlyPickedIDEs];
  }

  // The terminal flow: non-TTY (agent-run) installs, --provider, --no-auto-start,
  // the server runtime, and machines that already finished the funnel.
  const terminalAccountAndProvider = async (): Promise<ProviderId> => {
    oauthPairing = await completeUpdateProviderSetup(options, version);
    applyInstallTokenToDefaultProvider(options);
    // Login runs up front for an install that named an account-backed provider.
    // An install that named a provider needing no claude-mem account skips it.
    // `--provider claude` (or the non-interactive default to claude) runs memory on the user's own Anthropic
    // plan, so gating it on browser OAuth made an unrelated cmem.ai outage fail
    // an install that could have completed offline — and there is no account
    // question left to ask, because the provider already answered it.
    //
    // Deliberately keyed on the resolved provider, not on reachability: a silent
    // fallback to a local install whenever cmem.ai is down would quietly change
    // what the user gets. This only skips a step the provider choice made moot.
    //
    // A provider reused from settings on a non-interactive run (`persisted`) is
    // exempt too, even when it is account-backed: the machine already holds its
    // account and credentials, and promptProvider returns early for it without
    // enrolling anything. Running the blocking browser login here would hang an
    // agent shell polling for up to the pairing TTL and then exit 1.
    //
    // An interactive run with no provider named signs in only if the provider
    // prompt picks CMEM Pro: the email opt-in up front is the lead capture, so
    // the account is no longer a gate in front of a local install.
    if (options.providerSource === 'persisted') {
      if (!oauthPairing) log.info(`Skipping claude-mem login: keeping the existing account and ${options.provider} configuration.`);
    } else if (isInteractive && !options.provider) {
      // Sign-in waits for the provider prompt (CMEM Pro only).
    } else if (providerNeedsAccount(options.provider)) {
      const signedIn = await requireInstallerOAuthLogin(version);
      if (signedIn === 'cancelled') exitCancelledSignIn();
      oauthPairing = signedIn;
      if (!oauthPairing) {
        if (isInteractive) p.cancel('OAuth login is required to finish installation.');
        else console.error('OAuth login is required to finish installation.');
        process.exit(1);
      }
    } else {
      const skipReason = options.provider === 'host'
        ? 'host observer uses the logged-in host agent over a local OpenAI-compatible shim.'
        : options.providerSource === 'default'
          ? 'no --provider was given, so memory defaults to your own Anthropic plan.'
          : '--provider claude runs memory on your own Anthropic plan.';
      log.info(`Skipping claude-mem login: ${skipReason}`);
    }
    const signInForCmem = async (): Promise<InstallerOAuthPairing | null> => {
      const signedIn = await requireInstallerOAuthLogin(version);
      if (signedIn === 'cancelled') exitCancelledSignIn();
      oauthPairing = signedIn;
      return oauthPairing;
    };
    const selectedProvider = await promptProvider(options, oauthPairing, version, signInForCmem);
    if (selectedProvider === 'claude') {
      await promptClaudeModel(options, isInteractive && !(options.update && options.providerSource === 'persisted'));
    }
    return selectedProvider;
  };
  const selectedProvider = browserOutcome ? browserProvider : await terminalAccountAndProvider();
  const cloudSyncConfigured = [
    getSetting('CLAUDE_MEM_CLOUD_SYNC_TOKEN'),
    getSetting('CLAUDE_MEM_CLOUD_SYNC_USER_ID'),
    getSetting('CLAUDE_MEM_CLOUD_SYNC_HUB_URL'),
  ].every((value) => typeof value === 'string' && value.trim().length > 0);

  const autoStartSkipped = shouldSkipWorkerAutostart({
    interactive: isInteractive,
    noAutoStart: options.noAutoStart,
    runtime: selectedRuntime,
    alreadyInstalled,
  });
  // CLAUDE_MEM_WORKER_AUTOSTART=false: its own manager runs the worker, so a
  // worker that is not up yet is that manager's to start, not an install failure.
  const workerManagedExternally = isInstallWorkerManagedExternally();

  await runTasks([
    {
      title: selectedRuntime === 'server' ? 'Starting server daemon' : 'Starting worker daemon',
      task: async (message) => {
        if (selectedRuntime === 'server') {
          return `Server runtime selected — start it with ${styleText('bold', 'npx claude-mem server start')} ${styleText('dim', '(or via Docker compose)')}`;
        }
        if (autoStartSkipped) {
          return options.noAutoStart
            ? `Skipped (--no-auto-start)`
            : `Skipped (non-TTY)`;
        }
        // The browser funnel started the worker already. It reads the provider and model live, so it restarts only
        // for settings it reads at boot (cloud sync after On The Go's checkout), and never while it is extracting
        // goals, work and rules or importing history: the restart waits for that work, however long it takes.
        if (browserOutcome) {
          const needRestart = settingsChangesNeedingRestart(settingsBeforeBrowserSetup ?? '', readSettingsSnapshot());
          if (!needRestart.length) return describeWorkerStart(workerStartResult);
          message('Waiting for the worker to finish its setup work before it restarts...');
          // GET /api/setup/state takes the local API token when that mode is on (#5141).
          await waitForBackgroundWorkToFinish({
            workerBaseUrl: `http://127.0.0.1:${getSetting('CLAUDE_MEM_WORKER_PORT')}`,
            headers: workerAuthHeaders({ readOnly: true }),
            log: { info: message, warn: message },
          });
        }
        const port = Number(getSetting('CLAUDE_MEM_WORKER_PORT'));
        const scriptPath = installedWorkerScriptPath(version);
        // selectedRuntime is narrowed to 'worker' here: the server case
        // returned above and never reaches the worker-service spawner.
        message(workerStartProgressMessage(workerManagedExternally));
        // Stop any worker that came up during install with the previous
        // provider so the RAM queue cannot mix old/new settings. Runtime
        // POST /api/settings still must not recycle a healthy worker.
        await requireWorkerStopped(port, 'provider-cutover', summary);
        workerStartResult = await ensureWorkerStarted(port, scriptPath);
        return describeWorkerStart(workerStartResult);
      },
    },
  ]);

  // "Installation Complete" only when no ABORT fired (we'd have thrown) AND no
  // IDE failed. Any failed IDE => "Installation Partial". Reads summary.failedIDEs
  // (which captures failures that happen AFTER bufferConsole returns), not a
  // stale local count.
  const hasFailures = summary.failedIDEs.length > 0;
  const installStatus = options.update
    ? hasFailures ? 'Update Partial' : 'Update Complete'
    : hasFailures ? 'Installation Partial' : 'Installation Complete';
  // Keyed on whether a pairing actually ran, not on the provider class: a
  // persisted account-backed provider skips login and must not claim it. A
  // persisted claude/host provider holds no claude-mem account at all, so it
  // reports "not required" rather than a kept account.
  const browserAccountStatus = browserOutcome?.checkoutPaid
    ? browserCloudSyncOffer ? 'Cloud Sync connected' : `CMEM Pro ${PRO_TRIAL_LABEL} active`
    : browserOutcome?.stage === 'go-awaiting-checkout'
    ? `${browserCloudSyncOffer ? 'Cloud Sync' : 'CMEM Pro'} sign-in started (device setup incomplete)`
    : browserOutcome?.stage === 'go-kept-existing-pro'
      ? 'Kept existing Cloud Sync and memory configuration'
      : null;
  // The provider this run ended up with: an interactive run with no
  // --provider picks it at the prompt, so options.provider is unset there.
  // A named provider wins, because host reports its transport (openrouter).
  const summaryProvider = options.provider ?? selectedProvider;
  const accountStatus = oauthPairing
    ? 'OAuth login complete'
    : summaryProvider === 'host'
      ? 'Not required (host observer)'
      : !providerNeedsAccount(summaryProvider)
        ? 'Not required (local provider)'
        : options.providerSource === 'persisted'
          ? 'Kept existing account (no login this run)'
          : 'No login this run';
  const summaryLines = [
    `Version:     ${styleText('cyan', version)}`,
    `Plugin dir:  ${styleText('cyan', marketplaceDir)}`,
    `Agents:      ${styleText('cyan', selectedIDEs.join(', '))}`,
  ];
  summaryLines.push(`Account:     ${styleText('cyan', browserAccountStatus ?? accountStatus)}`);
  summaryLines.push(`Cloud sync:  ${styleText('cyan', cloudSyncConfigured ? 'ON' : 'OFF (local)')}`);
  if (autoMemoryStatus === 'disabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'disabled')} (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)`);
  } else if (autoMemoryStatus === 'already-disabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'already disabled')} (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1)`);
  } else if (autoMemoryStatus === 'left-enabled') {
    summaryLines.push(`Auto-memory: ${styleText('cyan', 'left enabled')} (native Claude Code memory preserved)`);
  } else if (autoMemoryStatus === 'failed') {
    summaryLines.push(`Auto-memory: ${styleText('red', 'write failed')} (see warning above)`);
  }
  if (failedIDEs.length > 0) {
    summaryLines.push(`Failed:      ${styleText('red', failedIDEs.join(', '))}`);
  }

  if (isInteractive) {
    p.note(summaryLines.join('\n'), installStatus);
  } else {
    console.log(`\n  ${installStatus}`);
    summaryLines.forEach(l => console.log(`  ${l}`));
  }

  // Flush all WARN_CONTINUE / FAIL_LOUD_PER_IDE warnings + remediation AFTER the
  // spinners and summary note (a live print would be clobbered by clack).
  flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.log(`  ${line}`)));

  const workerHost = getSetting('CLAUDE_MEM_WORKER_HOST');
  const workerUrlHost = formatHostForUrl(workerHost);
  const workerPort = getSetting('CLAUDE_MEM_WORKER_PORT');

  let actualPort: number | string = workerPort;
  let workerReady = false;
  // Don't poll the worker or imply it's "still starting" when autostart was
  // intentionally skipped (--no-auto-start, or non-interactive default). The
  // user knows they have to start it themselves; lying about a starting worker
  // is misleading.
  if (!autoStartSkipped) {
    const healthSpinner = isInteractive ? p.spinner() : null;
    healthSpinner?.start(`Verifying worker on port ${workerPort}…`);
    try {
      const healthResponse = await fetch(`http://${workerUrlHost}:${workerPort}/api/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (healthResponse.ok) {
        workerReady = true;
        try {
          const body = await healthResponse.json() as { port?: number | string };
          if (body && (typeof body.port === 'number' || typeof body.port === 'string')) {
            actualPort = body.port;
          }
        } catch {
          // Health endpoint returned non-JSON — keep using the requested port.
        }
      }
      healthSpinner?.stop(
        workerReady
          ? `Worker ready at http://${workerUrlHost}:${actualPort}`
          : `Worker reachable but not ready on port ${workerPort}`,
      );
    } catch {
      healthSpinner?.stop(`Worker not yet responding on port ${workerPort} (still starting)`);
    }

    // A sign-in just wrote cloud-sync settings, so one read of /api/sync/status says whether the worker runs with
    // them. A worker that booted before they were saved reports `configured: false`: restart it the way
    // `teambrain join` does, once its extraction or history import has finished, so setup does not end with an
    // approved device that never syncs. A worker that cannot answer yet is left alone; sync state stays visible
    // via the cloud-sync skill. A worker the person's own manager runs is never restarted here: they are told to.
    if (cloudSyncConfigured && workerReady) {
      // The same worker address and local API token (#5141) as the restart that may follow.
      clearPortCache();
      const sync = await workerSyncStatus();
      if (sync?.configured === false) await restartWorkerToPickUpCloudSync({ log, managedExternally: workerManagedExternally });
      else if (sync) log.success('Cloud sync: configured — the worker is reporting sync status.');
    }
  }

  const finalWorkerState = workerStartResult as WorkerStartResult;
  const workerAlive = finalWorkerState !== 'dead' || workerReady;
  const workerFailedToStart = !autoStartSkipped && !workerManagedExternally && !workerAlive;
  const workerBootFailure = workerFailedToStart ? getLastWorkerBootFailure() : undefined;
  const runtimeLabel = selectedRuntime === 'server' ? 'Server' : 'Worker';
  const runtimeStartCommand = selectedRuntime === 'server' ? 'npx claude-mem server start' : 'npx claude-mem start';
  const workerBaseUrl = `http://${workerUrlHost}:${actualPort}`;
  const configuredWorkerBaseUrl = `http://${workerUrlHost}:${workerPort}`;
  const workerHeadline = autoStartSkipped
    ? `${styleText('yellow', '!')} ${runtimeLabel} autostart skipped — start it manually with ${styleText('bold', runtimeStartCommand)}`
    : workerReady || finalWorkerState === 'ready'
      ? `${styleText('green', '✓')} ${runtimeLabel} running at ${styleText('underline', workerBaseUrl)}`
      : `${styleText('yellow', '⏳')} ${runtimeLabel} starting at ${styleText('underline', workerBaseUrl)} — give it ~30s, then refresh`;
  const nextStepsHeadline = workerFailedToStart
    ? `${styleText('red', '✗')} Worker did not start on port ${styleText('cyan', String(workerPort))}${workerBootFailure ? `: ${workerBootFailure}` : ''} — run ${styleText('bold', 'npx claude-mem doctor')}, then ${styleText('bold', 'npx claude-mem start')}`
    : autoStartSkipped || workerAlive
      ? workerHeadline
      : `${styleText('yellow', '!')} Worker not yet ready on port ${styleText('cyan', String(workerPort))} -- still starting up; check ${styleText('bold', 'claude-mem status')} later, or start manually: ${styleText('bold', 'npx claude-mem start')}`;
  const firstSuccessOpener = autoStartSkipped
    ? `once the worker is running, keep ${styleText('underline', configuredWorkerBaseUrl)} open in a browser`
    : workerAlive
      ? 'keep that URL open in a browser'
      : `keep ${styleText('underline', configuredWorkerBaseUrl)} open in a browser`;
  // Last screen of the funnel: it should read as an invitation to start, not a
  // manual. Everything here has to earn its line.
  //
  // Cut deliberately: the WELCOME_HINT_ENABLED env var (opting out of a hint
  // they have not seen yet), the uninstall warning (uninstall trivia on the
  // install screen), and the A/B "two paths" framing that dressed up "just
  // start working" as a decision the user has to make.
  const nextSteps = options.update ? [nextStepsHeadline] : [
    nextStepsHeadline,
    ``,
    `${styleText('bold', 'Start working.')} Memory builds passively from your first prompt — observations stream in as your agent reads, edits, and runs commands.`,
    `To watch them live, ${firstSuccessOpener}.`,
    ``,
    `Memory injection starts on your second session in a project.`,
    cloudSyncConfigured
      ? 'Saved memories sync across your connected agents and devices.'
      : `Everything stays in ${styleText('cyan', '~/.claude-mem')} on this machine. cmem.ai gets only your email and optional note (with the claude-mem version and OS) if you share them when an interactive terminal install asks, and a numbers-only usage summary (observation counts and token totals, no prompts, paths, or project names) when setup creates a sign-in link; nothing else is sent to cmem.ai unless you choose to upload your prompts during browser setup (telemetry is separate: npx claude-mem telemetry).`,
    ...(cloudSyncConfigured ? [] : [`Try Cloud Sync and private Work View free for 30 days. No card needed for your first trial. ${styleText('underline', 'https://cmem.ai/cloud-sync/start?trial_entry=installer_terminal&utm_source=installer_terminal')}`]),
    ``,
    `${styleText('dim', `Optional: ${'/learn-codebase'} ingests a whole repo up front (~5 min)   ·   How it works: /how-it-works`)}`,
  ];

  if (isInteractive) {
    p.note(nextSteps.join('\n'), 'Next Steps');
    // Deliberately the last interaction of the flow: consent is asked after
    // the product is installed and working, never as a gate in front of it.
    if (!browserSetup && !options.update) await promptTelemetryOptIn();
    if (workerFailedToStart) {
      p.outro(styleText('red', 'claude-mem installed, but the worker did not start.'));
      process.exitCode = 1;
    } else if (failedIDEs.length > 0) {
      p.outro(styleText('yellow', 'claude-mem installed, but setup failed for some agents.'));
    } else {
      p.outro(styleText('green', options.update ? 'claude-mem updated successfully!' : 'claude-mem installed successfully!'));
    }
  } else {
    console.log('\n  Next Steps');
    nextSteps.forEach(l => console.log(`  ${l}`));
    if (workerFailedToStart) {
      console.error('\nclaude-mem installed, but the worker did not start.');
      process.exitCode = 1;
    } else if (failedIDEs.length > 0) {
      console.log('\nclaude-mem installed, but setup failed for some agents.');
      process.exitCode = 1;
    } else {
      console.log(options.update ? '\nclaude-mem updated successfully!' : '\nclaude-mem installed successfully!');
    }
    if (shouldPrintAgentBrowserSetupHint({
      ci: Boolean(process.env.CI),
      alreadyInstalled,
      setupComplete,
      failedIdeCount: failedIDEs.length,
      providerSource: options.providerSource,
      runtime: selectedRuntime,
      noAutoStart: options.noAutoStart,
    })) {
      log.info(AGENT_BROWSER_SETUP_HINT);
    }
  }

  // After promptTelemetryOptIn so a just-made consent choice is honored.
  // ide/provider/runtime_mode/install_method are installer enums, the
  // *_version values are tool version strings — never user data.
  await captureInstallCompleted({
    ide: selectedIDEs.join(','),
    provider: selectedProvider,
    provider_source: options.providerSource ?? 'prompt',
    runtime_mode: selectedRuntime,
    is_update: alreadyInstalled,
    outcome: failedIDEs.length > 0 ? 'partial' : 'ok',
    duration_ms: Date.now() - installStartedAt,
    interactive: isInteractive,
    install_method: detectInstallMethod(),
    bun_version: installedBunVersion,
    uv_version: installedUvVersion,
    claude_code_version: detectClaudeCodeVersion(),
  });
}

/**
 * The install funnel's last event. An installer run the auto-updater started
 * sends none: it is not a person installing, and the supervisor's
 * auto_update_applied / auto_update_failed events report it
 * (shared/auto-update-install-run.ts).
 */
export async function captureInstallCompleted(properties: Record<string, unknown>): Promise<void> {
  if (isInstallRunByAutoUpdate()) return;
  await captureCliEvent('install_completed', properties, { person: true });
}

/**
 * The install funnel's event for an aborted install. Skipped for an installer
 * run the auto-updater started, as install_completed is: the supervisor's
 * auto_update_failed reports that run, with the stage it failed at
 * (shared/auto-update-install-run.ts).
 */
export async function captureInstallFailed(properties: Record<string, unknown>): Promise<void> {
  if (isInstallRunByAutoUpdate()) return;
  await captureCliEvent('install_failed', properties, { person: true });
}

async function runRepairCommandInner(summary: InstallSummary): Promise<void> {
  const version = readPluginVersion();
  const cacheDir = pluginCacheDirectory(version);
  const marketplaceDir = marketplaceDirectory();
  let bunVersion = 'unknown';
  let uvVersion = 'unknown';

  if (isInteractive) {
    p.intro(styleText(['bgCyan', 'black'], ' claude-mem repair '));
  } else {
    console.log('claude-mem repair');
  }
  log.info(`Version: ${styleText('cyan', version)}`);

  await runTasks([
    {
      title: 'Setting up runtime',
      task: async (message) => {
        message('Checking Bun…');
        const bun = await ensureBun(summary);
        bunVersion = bun.version;
        message('Checking uv…');
        const uv = await ensureUv(summary);
        uvVersion = uv.version;
        // Repair must regenerate the cache if it was wiped (e.g. user ran
        // `rm -rf ~/.claude/plugins/cache`). Without this, bun install would
        // fail immediately with no package.json to install against.
        if (!existsSync(join(cacheDir, 'package.json'))) {
          message('Cache missing — repopulating from npm package…');
          await copyPluginToCache(version);
        }
        applyInstalledSkillSelection(cacheDir);
        message('Reinstalling plugin dependencies…');
        const { bunPath } = bun;
        await installPluginDependencies(cacheDir, bunPath);
        message('Provisioning the tree-sitter CLI…');
        await provisionTreeSitterCli(cacheDir, ErrorSeverity.ABORT, summary);
        writeInstallMarker(cacheDir, version, bunVersion, uvVersion);
        message('Placing the claude-mem hook launcher on PATH…');
        const launcherStatus = placeHookLauncherOnPath(cacheDir, summary);
        return `Runtime ready (Bun ${bunVersion}, uv ${uvVersion}) ${styleText('green', 'OK')}\n  ${launcherStatus}`;
      },
    },
    {
      title: 'Repairing marketplace runtime',
      task: async (message) => {
        message('Repopulating marketplace root from npm package…');
        copyPluginToMarketplace();
        message('Reinstalling marketplace dependencies…');
        const stopHeartbeat = startHeartbeat(message, 'Running npm install…');
        try {
          await runNpmInstallInMarketplace(summary);
          writeMarketplaceInstallMarkers(marketplaceDir, version, bunVersion, uvVersion);
        } finally {
          stopHeartbeat();
        }
        return `Marketplace runtime ready ${styleText('green', 'OK')}`;
      },
    },
  ]);

  flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.log(`  ${line}`)));

  if (isInteractive) {
    p.outro(styleText('green', 'claude-mem repair complete.'));
  } else {
    console.log('claude-mem repair complete.');
  }
}

export async function runRepairCommand(): Promise<void> {
  const summary = createInstallSummary();
  try {
    await runRepairCommandInner(summary);
    clearLastInstallError();
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err instanceof InstallAbortError) {
      flushSummary(summary, (line) => (isInteractive ? p.log.message(line) : console.error(`  ${line}`)));
      const headline = `Repair Aborted: ${err.category.id}`;
      if (isInteractive) {
        p.log.error(headline);
        p.log.error(err.remediation);
        p.outro(styleText('red', 'claude-mem repair aborted.'));
      } else {
        console.error(`\n  ${headline}`);
        console.error(`  ${err.remediation}`);
        console.error(`  ${err.message}`);
      }
      process.exit(1);
    }
    throw error;
  }
}
