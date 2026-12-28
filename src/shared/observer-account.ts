import { isAbsolute } from 'path';
import { logger } from '../utils/logger.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from './paths.js';
import { resolveEffectiveClaudeConfigDir } from './oauth-token.js';
import { resolveSessionConfigDirProfileKey } from './EnvManager.js';

/** Settings shape this module reads; keeps tests and partial callers simple. */
export interface ObserverAccountSettings {
  CLAUDE_MEM_OBSERVER_ACCOUNT?: unknown;
}

/**
 * Whether the observer bills each observed session's own Claude account
 * (`CLAUDE_MEM_OBSERVER_ACCOUNT=session`) or the worker-wide one (default).
 * Unknown values keep the original worker-wide behaviour.
 */
export function observerUsesSessionAccount(settings: ObserverAccountSettings): boolean {
  return typeof settings.CLAUDE_MEM_OBSERVER_ACCOUNT === 'string'
    && settings.CLAUDE_MEM_OBSERVER_ACCOUNT.trim().toLowerCase() === 'session';
}

/**
 * The hook's resolved account marker for one live event:
 *   - a string: the session exported that CLAUDE_CONFIG_DIR
 *   - null: the session exported none, so it uses Claude Code's default login
 *   - undefined: the opt-in is off, so the worker-wide setting applies
 */
export function observerConfigDirForHook(
  settings: ObserverAccountSettings,
  env: NodeJS.ProcessEnv = process.env,
): string | null | undefined {
  if (!observerUsesSessionAccount(settings)) return undefined;
  const raw = env.CLAUDE_CONFIG_DIR?.trim();
  return raw ? resolveEffectiveClaudeConfigDir(raw) : null;
}

/**
 * The account a live session must spawn under, or undefined when the opt-in is
 * off or this session predates a hook that sent the marker. The latter keeps
 * upgrade compatibility: old hooks fall back to the worker-wide account.
 */
export function sessionObserverConfigDir(
  session: { observerClaudeConfigDir?: string | null },
  settings: ObserverAccountSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH),
): string | null | undefined {
  if (!observerUsesSessionAccount(settings)) return undefined;
  return session.observerClaudeConfigDir;
}

/**
 * Normalize a wire value: null/blank = default profile, an absolute path = that
 * profile. The hook always sends an absolute path, so anything else is not
 * ours: it is ignored (the worker-wide account applies) and logged.
 */
export function normalizeSessionObserverConfigDir(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!isAbsolute(trimmed)) {
    logger.warn('SESSION', 'Ignoring a per-session observer account that is not an absolute path (CLAUDE_MEM_OBSERVER_ACCOUNT=session)', { length: trimmed.length });
    return undefined;
  }
  return resolveEffectiveClaudeConfigDir(trimmed);
}

/** The quota/credential key for the account a session must spawn under. */
export function sessionObserverProfileKey(
  session: { observerClaudeConfigDir?: string | null },
  settings: ObserverAccountSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH),
): string | undefined {
  const configDir = sessionObserverConfigDir(session, settings);
  return configDir === undefined ? undefined : resolveSessionConfigDirProfileKey(configDir);
}
