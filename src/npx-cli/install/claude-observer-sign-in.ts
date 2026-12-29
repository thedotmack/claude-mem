/**
 * Whether the Claude observer has a login to write notes with, asked once at
 * install time and by doctor. Without this, a person whose Claude Code runs on
 * an API key gets a clean install that saves nothing: the observer never reads
 * a key from the shell (EnvManager BLOCKED_ENV_VARS, #733) or from Claude
 * Code's settings (hardened-options `settingSources: []`), so every note comes
 * back "Not logged in".
 *
 * The key is never copied for them. The person puts it in ~/.claude-mem/.env,
 * the one file the observer reads keys from.
 */

import { spawnSync } from 'child_process';
import { homedir } from 'os';
import { join, sep } from 'path';
import {
  buildIsolatedEnv,
  envFilePath,
  hasConfiguredClaudeOAuthToken,
} from '../../shared/EnvManager.js';
import { findClaudeExecutable, hasClaudeExecutableCandidate } from '../../shared/find-claude-executable.js';
import { readClaudeOAuthToken, resolveClaudeCredentialProfile } from '../../shared/oauth-token.js';
import { claudeCloudBackendOf } from '../../shared/observed-billing.js';
import { observerUsesSessionAccount } from '../../shared/observer-account.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { buildSpawnSyncInvocation } from '../../shared/spawn.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { readJsonSafe } from '../../utils/json-utils.js';

const AUTH_STATUS_TIMEOUT_MS = 10_000;

/** Why the Claude observer cannot write notes on this computer. */
export type ClaudeObserverGapKind = 'signed-out' | 'no-claude-code' | 'claude-path-missing';

export interface ClaudeObserverGap {
  kind: ClaudeObserverGapKind;
  /** Signs in to the profile the observer uses, which a setting can point away from the default one. */
  loginCommand: string;
  /** Claude Code itself goes through a gateway, whose key is no good at Anthropic. */
  usesGateway: boolean;
}

/** The `env` block of Claude Code's own settings: its hooks, and a worker they start, inherit it. */
function claudeCodeSettingsEnv(claudeConfigDir: string): NodeJS.ProcessEnv {
  try {
    return readJsonSafe<{ env?: NodeJS.ProcessEnv } | null>(join(claudeConfigDir, 'settings.json'), null)?.env ?? {};
  } catch {
    // [ANTI-PATTERN IGNORED]: Claude Code reports its own unreadable settings; here they just add nothing.
    return {};
  }
}

/**
 * Whether Claude Code is signed in, asked without the user's settings, which is
 * what the observer sees. Undefined when it does not plainly say: a timeout, an
 * older CLI without the command or unreadable output.
 */
function claudeCodeSignedIn(claudePath: string, env: NodeJS.ProcessEnv): boolean | undefined {
  const invocation = buildSpawnSyncInvocation(claudePath, ['--setting-sources=', 'auth', 'status', '--json'], {
    timeout: AUTH_STATUS_TIMEOUT_MS,
    encoding: 'utf-8',
    env: sanitizeEnv(env),
  });
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  try {
    const { loggedIn } = JSON.parse(result.stdout ?? '') as { loggedIn?: unknown };
    return typeof loggedIn === 'boolean' ? loggedIn : undefined;
  } catch {
    // [ANTI-PATTERN IGNORED]: unreadable output is the "cannot tell" case described above.
    return undefined;
  }
}

/**
 * What the observer could sign in with. Reads only: no settings file is created
 * or migrated, so doctor can call it. `withEnvFile` false leaves out the
 * credentials in ~/.claude-mem/.env.
 */
async function observerSignIn(withEnvFile: boolean): Promise<{ signedIn: boolean | undefined } | { gap: ClaudeObserverGap }> {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  // Each session brings its own login, so there is no one answer.
  if (observerUsesSessionAccount(settings)) return { signedIn: undefined };

  const profile = resolveClaudeCredentialProfile(settings.CLAUDE_MEM_CLAUDE_CONFIG_DIR);
  const settingsEnv = claudeCodeSettingsEnv(profile.configDir);
  const gap = (kind: ClaudeObserverGapKind) => ({ gap: {
    kind,
    loginCommand: settings.CLAUDE_MEM_CLAUDE_CONFIG_DIR?.trim()
      ? `CLAUDE_CONFIG_DIR="${profile.configDir}" claude auth login`
      : 'claude auth login',
    usesGateway: Boolean(process.env.ANTHROPIC_BASE_URL || settingsEnv.ANTHROPIC_BASE_URL),
  } });

  const configuredPath = settings.CLAUDE_CODE_PATH ?? '';
  if (!hasClaudeExecutableCandidate(configuredPath)) return gap(configuredPath ? 'claude-path-missing' : 'no-claude-code');
  // A worker started by a Claude Code hook gets these from its settings, and this terminal does not.
  if (claudeCloudBackendOf(settingsEnv) || settingsEnv.CLAUDE_CODE_OAUTH_TOKEN) return { signedIn: undefined };

  const env = buildIsolatedEnv(withEnvFile, { readOnlySettings: true });
  // A gateway may need no key at all.
  if (env.ANTHROPIC_BASE_URL || hasConfiguredClaudeOAuthToken()) return { signedIn: true };

  let signedIn: boolean | undefined;
  try {
    signedIn = claudeCodeSignedIn(await findClaudeExecutable('SYSTEM'), env);
  } catch {
    // [ANTI-PATTERN IGNORED]: a CLI that is present but too old or broken is reported by the worker and doctor in their own words.
  }
  if (signedIn) return { signedIn };
  // The worker also hands the observer a stored or headless token Claude Code
  // did not count here. Read last, so a signed-in Mac never opens its keychain.
  if ((signedIn === false || !withEnvFile) && (await readClaudeOAuthToken(undefined, profile)).kind === 'present') return { signedIn: true };
  return signedIn === false ? gap('signed-out') : { signedIn };
}

/**
 * What keeps the Claude observer from writing notes. Null when nothing does, and
 * also when it cannot be told: a false alarm would send a working install off to
 * fix a login it already has.
 */
export async function findClaudeObserverGap(): Promise<ClaudeObserverGap | null> {
  const found = await observerSignIn(true);
  return 'gap' in found ? found.gap : null;
}

/**
 * Whether the observer surely has a login besides the credentials in
 * ~/.claude-mem/.env. False when it cannot be told, so nobody's only key is
 * cleared on a guess.
 */
export async function hasClaudeLoginBesidesEnvFile(): Promise<boolean> {
  const found = await observerSignIn(false);
  return 'signedIn' in found && found.signedIn === true;
}

function envFileForPeople(): string {
  const file = envFilePath();
  const home = homedir();
  return file.startsWith(home + sep) ? `~${file.slice(home.length)}` : file;
}

function keyInstruction(usesGateway: boolean): string {
  return usesGateway
    ? `add the ANTHROPIC_BASE_URL and the key or token your gateway uses to ${envFileForPeople()}`
    : `add ANTHROPIC_API_KEY=<your key> to ${envFileForPeople()}`;
}

/** Doctor's one line for a signed-out observer. */
export function signedOutObserverDetail(gap: ClaudeObserverGap): string {
  return `Claude-Mem can't sign in to Claude, so no notes are saved. It never uses an API key from your shell or from Claude Code's settings. `
    + `Run \`${gap.loginCommand}\`, or ${keyInstruction(gap.usesGateway)}, then \`npx claude-mem restart\``;
}

const GAP_HEADLINES: Record<ClaudeObserverGapKind, string> = {
  'signed-out': "One thing left: Claude-Mem can't sign in to Claude yet, so it isn't saving notes.",
  'no-claude-code': "One thing left: Claude Code isn't on this computer, and Claude-Mem writes its notes with it.",
  'claude-path-missing': "One thing left: Claude-Mem can't find Claude Code, and it writes its notes with it.",
};

const GAP_STEPS: Record<ClaudeObserverGapKind, (gap: ClaudeObserverGap) => string[]> = {
  'signed-out': gap => [
    "It never uses an API key from your shell or from Claude Code's settings, so give it its own way in. Pick one:",
    `  - Claude plan: run ${gap.loginCommand}`,
    `  - ${gap.usesGateway ? 'Gateway' : 'API key'}: ${keyInstruction(gap.usesGateway)} (make the file if it isn't there, one per line)`,
  ],
  'no-claude-code': gap => [
    'Pick one:',
    `  - Install Claude Code (npm install -g @anthropic-ai/claude-code), then sign in with ${gap.loginCommand}`,
  ],
  'claude-path-missing': () => [
    'Pick one:',
    "  - CLAUDE_CODE_PATH names a file that isn't there: correct it or clear it in ~/.claude-mem/settings.json",
  ],
};

/** The closing lines of an install whose observer cannot write notes yet. */
export function claudeObserverGapLines(gap: ClaudeObserverGap, settingsUrl: string): string[] {
  return [
    GAP_HEADLINES[gap.kind],
    ...GAP_STEPS[gap.kind](gap),
    `  - Another model: choose Codex, OpenRouter or Gemini in Claude-Mem's settings at ${settingsUrl}`,
    'Then run npx claude-mem restart, and npx claude-mem doctor to check it.',
  ];
}

/** For the agent running the install: the key is the person's to enter, never to paste in a chat. */
export const CLAUDE_OBSERVER_GAP_AGENT_NOTE =
  "AGENT: Tell the user this before you say setup is done. Let them add the key themselves: don't ask for it in the chat, and don't copy it from their shell or settings.";
