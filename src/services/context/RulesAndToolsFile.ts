import { existsSync, readFileSync } from 'fs';
import { contextStrings } from '../../shared/context-language.js';
import { ModeManager } from '../domain/ModeManager.js';
import type { ModeConfig } from '../domain/types.js';
import { withGstackTypes } from './context-modes.js';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { isWorkStateEnabled } from '../../shared/work-state-setting.js';
import { isWorkerAutostartDisabled } from '../../shared/worker-autostart.js';
import { mcpServerInstructions } from '../../shared/memory-instructions.js';
import { repoIndexTraceEnabled } from '../../shared/repository-recall.js';
import { homeRelativePath, rulesAndToolsFilePath } from '../../shared/claude-code-rules-import.js';
import { logger } from '../../utils/logger.js';

/**
 * How to read the startup timeline and use claude-mem's tools, kept in one file.
 * Claude Code loads it through MY-RULES.md when My Rules is loaded there
 * (shared/claude-code-rules-import.ts); otherwise the SessionStart message
 * carries one line pointing here (rulesAndToolsPointerLine).
 */
export {
  RULES_AND_TOOLS_FILENAME,
  rulesAndToolsFilePath,
  rulesAndToolsPointerLine,
} from '../../shared/claude-code-rules-import.js';

/** The path as the reader should type it: `~/…` under the home directory. */
export function rulesAndToolsDisplayPath(filePath: string = rulesAndToolsFilePath()): string {
  return homeRelativePath(filePath);
}

/**
 * The file's text for the active mode and runtime. Server runtime has no by-id
 * fetch (fetchByIdSupported false) and its own search tools.
 */
export function renderRulesAndToolsFile(fetchByIdSupported: boolean): string {
  // One file for every project and every render (startup, briefings, preview):
  // the worker's global mode as startup memory reads it. A render in another
  // mode carries its own legend line (modeLegendLine).
  const mode = fileMode();
  const strings = contextStrings(mode.language);
  // This renderer also lives in the persistent context-reader thread. A
  // hook-lifetime snapshot would keep disabled guidance until worker restart.
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const rules = mcpServerInstructions({
    language: mode.language,
    runtime: fetchByIdSupported ? 'worker' : 'server',
    workStateEnabled: isWorkStateEnabled(settings.CLAUDE_MEM_WORK_STATE_ENABLED),
    memoryInstructionsEnabled: settings.CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED !== 'false',
    repoIndexEnabled: fetchByIdSupported && repoIndexTraceEnabled(),
    workerManagedExternally: isWorkerAutostartDisabled(settings),
  });
  return [
    strings.title,
    '',
    strings.timeline,
    strings.description,
    strings.format,
    `${strings.legend} ${typeLegend(mode)}`,
    `${strings.mode} ${mode.name} (${mode.id})`,
    fetchByIdSupported ? strings.workerFetch : strings.serverFetch,
    ...(rules ? ['', rules] : []),
    '',
  ].join('\n');
}

function fileMode(): ModeConfig {
  return withGstackTypes(ModeManager.getInstance().getGlobalMode());
}

function typeLegend(mode: ModeConfig): string {
  return `🎯session ${mode.observation_types.map(t => `${t.emoji}${t.id}`).join(' ')}`;
}

/**
 * The startup block's own legend when this render's mode isn't the one the
 * shared file describes, so each project reads its own types. Null otherwise.
 */
export function modeLegendLine(language?: string): string | null {
  const modes = ModeManager.getInstance();
  const mode = modes.getActiveMode();
  const file = fileMode();
  // The global mode itself, widened or not, is what the file describes.
  if (mode.id === file.id || typeLegend(mode) === typeLegend(file)) return null;
  return contextStrings(language).projectMode(`${mode.name} (${mode.id})`, typeLegend(mode));
}

/**
 * Write the file when its text changed. Called wherever the pointer line is
 * rendered, so the line never points at a missing or stale file. A failed write
 * is logged and the render goes on: the timeline is still worth delivering.
 */
export function ensureRulesAndToolsFile(fetchByIdSupported: boolean, filePath: string = rulesAndToolsFilePath()): void {
  try {
    const text = renderRulesAndToolsFile(fetchByIdSupported);
    if (existsSync(filePath) && readFileSync(filePath, 'utf-8') === text) return;
    writeTextFileAtomic(filePath, text);
  } catch (error) {
    logger.error('SYSTEM', 'Could not write the Rules + Tools file the startup message points to', { filePath },
      error instanceof Error ? error : new Error(String(error)));
  }
}
