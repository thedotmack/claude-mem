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
import { sep } from 'path';
import {
  buildIsolatedEnv,
  envFilePath,
  hasConfiguredClaudeOAuthToken,
} from '../../shared/EnvManager.js';
import { findClaudeExecutable, hasClaudeExecutableCandidate } from '../../shared/find-claude-executable.js';
import { resolveClaudeCredentialProfile } from '../../shared/oauth-token.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { buildSpawnSyncInvocation } from '../../shared/spawn.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';

const AUTH_STATUS_TIMEOUT_MS = 10_000;

/** Why the Claude observer cannot write notes on this computer. */
export type ClaudeObserverGap = 'signed-out' | 'no-claude-code';

/**
 * The environment the observer's own Claude Code runs in, minus the login
 * token the worker injects: the CLI reads the stored login itself here, so
 * install and doctor never open the keychain.
 */
function observerSignInEnv(claudeConfigDirSetting: string): NodeJS.ProcessEnv {
  const env = sanitizeEnv(buildIsolatedEnv());
  // A transcript-only config dir (#4689) holds no login: the worker reads the
  // default profile and injects its token, so ask about the default profile.
  if (!resolveClaudeCredentialProfile(claudeConfigDirSetting).explicitConfigDir) delete env.CLAUDE_CONFIG_DIR;
  return env;
}

/**
 * `claude auth status` without the user's settings, which is what the observer
 * sees. True only when Claude Code plainly says it is signed out: a timeout, an
 * older CLI without the command or unreadable output says nothing, and a false
 * alarm would send a working install off to fix a login it already has.
 */
export function isClaudeObserverSignedOut(claudePath: string): boolean {
  // Both are used by the worker and invisible to this check's environment.
  if (hasConfiguredClaudeOAuthToken() || process.env.CLAUDE_CODE_OAUTH_TOKEN) return false;
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  const env = observerSignInEnv(settings.CLAUDE_MEM_CLAUDE_CONFIG_DIR);
  // A gateway may need no key at all.
  if (env.ANTHROPIC_BASE_URL) return false;
  const invocation = buildSpawnSyncInvocation(claudePath, ['--setting-sources=', 'auth', 'status', '--json'], {
    timeout: AUTH_STATUS_TIMEOUT_MS,
    encoding: 'utf-8',
    env,
  });
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  try {
    return (JSON.parse(result.stdout ?? '') as { loggedIn?: unknown }).loggedIn === false;
  } catch {
    // [ANTI-PATTERN IGNORED]: unreadable output is the "cannot tell" case described above.
    return false;
  }
}

/** The gap to tell the person about at the end of an install, or null. */
export async function findClaudeObserverGap(): Promise<ClaudeObserverGap | null> {
  const configuredPath = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }).CLAUDE_CODE_PATH ?? '';
  if (!hasClaudeExecutableCandidate(configuredPath)) return 'no-claude-code';
  let claudePath: string;
  try {
    claudePath = await findClaudeExecutable('SYSTEM');
  } catch {
    // [ANTI-PATTERN IGNORED]: a CLI that is present but too old or broken is reported by the worker and doctor in their own words.
    return null;
  }
  return isClaudeObserverSignedOut(claudePath) ? 'signed-out' : null;
}

function envFileForPeople(): string {
  const file = envFilePath();
  const home = homedir();
  return file.startsWith(home + sep) ? `~${file.slice(home.length)}` : file;
}

/** Doctor's one line for a signed-out observer. */
export function signedOutObserverDetail(): string {
  return `Claude-Mem can't sign in to Claude, so no notes are saved. It never uses an API key from your shell or from Claude Code's settings. `
    + `Run \`claude auth login\`, or add ANTHROPIC_API_KEY=<your key> to ${envFileForPeople()}, then \`npx claude-mem restart\``;
}

const GAP_HEADLINES: Record<ClaudeObserverGap, string> = {
  'signed-out': "One thing left: Claude-Mem can't sign in to Claude yet, so it isn't saving notes.",
  'no-claude-code': "One thing left: Claude Code isn't on this computer, and Claude-Mem writes its notes with it.",
};

const GAP_STEPS: Record<ClaudeObserverGap, (envFile: string) => string[]> = {
  'signed-out': envFile => [
    'It never uses an API key from your shell or from Claude Code\'s settings, so give it its own way in. Pick one:',
    '  - Claude plan: run claude auth login',
    `  - API key: open ${envFile} (make it if it isn't there) and add this line: ANTHROPIC_API_KEY=<your key>`,
  ],
  'no-claude-code': () => [
    'Pick one:',
    '  - Install Claude Code (npm install -g @anthropic-ai/claude-code), then sign in with claude auth login',
  ],
};

/** The closing lines of an install whose observer cannot write notes yet. */
export function claudeObserverGapLines(gap: ClaudeObserverGap, settingsUrl: string): string[] {
  return [
    GAP_HEADLINES[gap],
    ...GAP_STEPS[gap](envFileForPeople()),
    `  - Another model: choose OpenRouter or Gemini in Claude-Mem's settings at ${settingsUrl}`,
    'Then run npx claude-mem restart, and npx claude-mem doctor to check it.',
  ];
}

/** For the agent running the install: the key is the person's to enter, never to paste in a chat. */
export const CLAUDE_OBSERVER_GAP_AGENT_NOTE =
  "AGENT: Tell the user this before you say setup is done. Let them add the key themselves: don't ask for it in the chat, and don't copy it from their shell or settings.";
