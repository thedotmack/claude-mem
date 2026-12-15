
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { paths } from '../../shared/paths.js';
import { ModeManager } from '../domain/ModeManager.js';
import { logger } from '../../utils/logger.js';
import type { ContextConfig } from './types.js';
import type { ModeConfig } from '../domain/types.js';
import { parseContextCountValue } from '../../shared/context-count.js';
import { CONVERSATION_OBSERVATION_TYPE_IDS } from '../../shared/conversation-observation-types.js';

/** Reinforcement weight; anything non-numeric or negative means off. */
function parseReinforcementAlpha(raw: string | undefined): number {
  const alpha = Number(raw);
  return Number.isFinite(alpha) && alpha > 0 ? alpha : 0;
}

/**
 * Keep direct file/env settings finite without narrowing valid custom counts.
 * Anything else falls back to the default, with a warning that names it.
 */
function parseContextCount(key: string, raw: unknown, fallback: string): number {
  const count = parseContextCountValue(raw);
  if (count !== undefined) return count;
  if (raw !== undefined) {
    logger.warn('CONFIG', `${key} must be a whole number >= 0; using the default`, { value: raw, default: fallback });
  }
  return Number(fallback);
}

function parseCsvSetting(raw: string | undefined): string[] | null {
  const values = (raw ?? '').split(',').map(v => v.trim()).filter(v => v !== '');
  return values.length > 0 ? values : null;
}

// Settings keep the ids of whatever mode was active when they were written, so
// after a CLAUDE_MEM_MODE switch they can name ids the active mode never emits
// and filter every observation out. Keep only the active mode's ids; if none
// survive (or nothing is configured), use the mode's full list.
export function filterToActiveModeIds(settingKey: string, raw: string | undefined, modeIds: string[]): Set<string> {
  const configuredIds = parseCsvSetting(raw);
  if (!configuredIds) return new Set(modeIds);

  const validIds = configuredIds.filter(id => modeIds.includes(id));
  const discardedIds = configuredIds.filter(id => !modeIds.includes(id));
  if (discardedIds.length > 0) {
    logger.warn('CONFIG', `${settingKey} has ids not in the active mode; ignoring them`, {
      discardedIds: discardedIds.join(','),
      fallingBackToModeList: validIds.length === 0,
    });
  }
  return new Set(validIds.length > 0 ? validIds : modeIds);
}

/**
 * `filterToActiveModeIds` for several modes at once. A mode whose ids all
 * belong to another mode in the list (`code` beside `code--gstack`) is
 * narrowed with that wider mode. Each remaining mode keeps the configured ids
 * it has when the filter names one of its own ids (ids no other mode has);
 * otherwise it keeps its full list. When every named id is shared, every mode
 * keeps the named ids it has. With one mode this is exactly
 * `filterToActiveModeIds`.
 */
export function filterEachModeToItsIds(settingKey: string, raw: string | undefined, idsByMode: string[][]): Set<string> {
  const sets = idsByMode.map(ids => new Set(ids));
  const isCoveredBy = (a: Set<string>, b: Set<string>) => a.size <= b.size && [...a].every(id => b.has(id));
  idsByMode = idsByMode.filter((_, i) =>
    !sets.some((other, j) => j !== i && isCoveredBy(sets[i], other) && (sets[i].size < other.size || j < i)),
  );
  if (idsByMode.length <= 1) return filterToActiveModeIds(settingKey, raw, idsByMode[0] ?? []);
  const configuredIds = parseCsvSetting(raw);
  const allIds = new Set(idsByMode.flat());
  if (!configuredIds) return allIds;
  const unknown = configuredIds.filter(id => !allIds.has(id));
  if (unknown.length > 0) {
    logger.warn('CONFIG', `${settingKey} has ids not in the active mode; ignoring them`, {
      discardedIds: unknown.join(','),
    });
  }
  // An id only one mode has says which mode the filter was written for. A mode
  // the filter names none of its own ids for keeps its full list, even when the
  // filter shares an id with it (`decision` is both a coding and a chat type).
  // When every named id is shared, the filter narrows every mode.
  const ownIds = idsByMode.map((ids, i) =>
    ids.filter(id => !idsByMode.some((other, j) => j !== i && other.includes(id))),
  );
  const claimed = ownIds.map(own => own.some(id => configuredIds.includes(id)));
  const anyClaimed = claimed.some(Boolean);
  const kept = new Set<string>();
  idsByMode.forEach((ids, i) => {
    const valid = anyClaimed && !claimed[i] ? [] : configuredIds.filter(id => ids.includes(id));
    for (const id of valid.length > 0 ? valid : ids) kept.add(id);
  });
  return kept;
}

/**
 * `mode` is the project's own mode (its `.claude-mem.json`); without it the
 * global mode decides. `alsoRecordedBy` adds the types and concepts of modes a
 * session can switch to by itself (GStack), so what those sessions recorded
 * still reaches the next session start.
 */
export function loadContextConfig(projectMode?: ModeConfig, alsoRecordedBy: ModeConfig[] = []): ContextConfig {
  const settingsPath = paths.settings();
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);

  const mode = projectMode ?? ModeManager.getInstance().getActiveMode();
  const modes = [mode, ...alsoRecordedBy];
  // CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES / _CONCEPTS are documented in
  // configuration.mdx and persisted by SettingsRoutes; they narrow the mode's
  // lists, never widen them. Empty keeps the mode-wide default.
  // Each mode is narrowed only by a filter written for it, so a filter written
  // for the coding mode never hides what another mode recorded (an iMessage
  // chat in group-chat).
  const observationTypes = filterEachModeToItsIds(
    'CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES',
    settings.CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES,
    // TITANS rows (conversation types) belong to no mode but are injected too.
    modes.map(m => [...new Set([...m.observation_types.map(t => t.id), ...CONVERSATION_OBSERVATION_TYPE_IDS])]),
  );
  const observationConcepts = filterEachModeToItsIds(
    'CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS',
    settings.CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS,
    modes.map(m => m.observation_concepts.map(c => c.id)),
  );

  const defaults = SettingsDefaultsManager.getAllDefaults();
  const count = (key: 'CLAUDE_MEM_CONTEXT_OBSERVATIONS' | 'CLAUDE_MEM_CONTEXT_FULL_COUNT' | 'CLAUDE_MEM_CONTEXT_SESSION_COUNT') =>
    parseContextCount(key, settings[key], defaults[key]);
  return {
    totalObservationCount: count('CLAUDE_MEM_CONTEXT_OBSERVATIONS'),
    fullObservationCount: count('CLAUDE_MEM_CONTEXT_FULL_COUNT'),
    sessionCount: count('CLAUDE_MEM_CONTEXT_SESSION_COUNT'),
    showReadTokens: settings.CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS === 'true',
    showWorkTokens: settings.CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS === 'true',
    observationTypes,
    observationConcepts,
    fullObservationField: settings.CLAUDE_MEM_CONTEXT_FULL_FIELD as 'narrative' | 'facts',
    showLastSummary: settings.CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY === 'true',
    showLastMessage: settings.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE === 'true',
    mainAgentOnly: settings.CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY !== 'false',
    reinforcementAlpha: parseReinforcementAlpha(settings.CLAUDE_MEM_REINFORCE_ALPHA),
    branchScopedMemory: settings.CLAUDE_MEM_BRANCH_SCOPED_MEMORY !== 'false',
  };
}
