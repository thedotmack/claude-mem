import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { readFlatSettings } from './settings.js';

const OWNERSHIP_KEY = 'CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED';

/** True only when an install of claude-mem wrote the override itself. */
export function ownsClaudeAutoMemoryOverride(settingsPath: string = USER_SETTINGS_PATH): boolean {
  try {
    return readFlatSettings(settingsPath)?.[OWNERSHIP_KEY] === 'true';
  } catch (error: unknown) {
    console.warn('[auto-memory] Could not read the ownership record, leaving the override in place:', error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** Written before the override, so a failed write stops the install instead of leaving an unowned key. */
export function recordClaudeAutoMemoryOwnership(settingsPath: string = USER_SETTINGS_PATH): void {
  const result = updateSettingsDocument(settingsPath, { [OWNERSHIP_KEY]: 'true' });
  if (result.status === 'refused') throw result.error instanceof Error ? result.error : new Error(String(result.error));
}

export function forgetClaudeAutoMemoryOwnership(settingsPath: string = USER_SETTINGS_PATH): void {
  const result = updateSettingsDocument(settingsPath, {}, {}, document => { delete document[OWNERSHIP_KEY]; });
  if (result.status === 'refused') throw result.error instanceof Error ? result.error : new Error(String(result.error));
}

/** Remove the native-memory override used by claude-mem, preserving every other host setting. */
export function clearClaudeAutoMemoryOverride(settings: Record<string, any>): boolean {
  if (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)
    || settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== '1') return false;
  delete settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  if (Object.keys(settings.env).length === 0) delete settings.env;
  return true;
}
