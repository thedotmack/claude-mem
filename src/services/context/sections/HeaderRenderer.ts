import type { ContextConfig } from '../types.js';
import { colors } from '../types.js';
import { ensureRulesAndToolsFile, modeLegendLine, rulesAndToolsPointerLine } from '../RulesAndToolsFile.js';

/**
 * The one line above the timeline: where the rules for reading it and the
 * tools for using it live. The file is written (when changed) here, so the line
 * never points at a missing file.
 */
export function renderHeader(config: Pick<ContextConfig, 'fetchByIdSupported'>, forHuman: boolean): string[] {
  ensureRulesAndToolsFile(config.fetchByIdSupported !== false);
  const lines = [rulesAndToolsPointerLine(), modeLegendLine()].filter((line): line is string => line !== null);
  return [...lines.map(line => (forHuman ? `${colors.dim}${line}${colors.reset}` : line)), ''];
}
