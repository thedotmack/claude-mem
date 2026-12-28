import { join } from 'path';
import { paths } from './paths.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';

/**
 * The owner's cap on concurrent agent subprocesses, CLAUDE_MEM_MAX_CONCURRENT_AGENTS (default 2).
 * Work that starts its own agent sessions outside the observer's slot pool follows this cap rather
 * than a number of its own. Read on every call, so raising the setting takes effect without a restart.
 */
export function maxConcurrentAgents(dataDir: string = paths.dataDir()): number {
  // A 0, negative or non-numeric value would admit no work and fail every caller without saying why,
  // so each source is used only when it is a positive count: settings file, then environment, then built-in default.
  const positive = (value: string | undefined) => { const count = parseInt(value ?? '', 10); return Number.isFinite(count) && count >= 1 ? count : null; };
  return positive(SettingsDefaultsManager.loadFromFile(join(dataDir, 'settings.json'), true, { readOnly: true }).CLAUDE_MEM_MAX_CONCURRENT_AGENTS)
    ?? positive(SettingsDefaultsManager.get('CLAUDE_MEM_MAX_CONCURRENT_AGENTS'))
    ?? parseInt(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_MAX_CONCURRENT_AGENTS, 10);
}
