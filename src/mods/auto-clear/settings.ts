/** Settings for the auto-clear mod (settings-file.ts says how a mod reads them). */
import { settingValue, type SettingsSources } from '../settings-file.js';
import { isWorkStateEnabled } from '../../shared/work-state-setting.js';

/** 40: the maintainer's choice, raised from 33 on 2026-11-17 after a day of running auto-clear. SettingsDefaultsManager keeps the same value. */
export const AUTO_CLEAR_DEFAULT_PERCENT = 40;
export const AUTO_CLEAR_MIN_PERCENT = 1;
export const AUTO_CLEAR_MAX_PERCENT = 95;

export interface AutoClearSettings {
  /** CLAUDE_MEM_AUTO_CLEAR_ENABLED is 'true' (it ships off) and CLAUDE_MEM_WORK_STATE_ENABLED is on. */
  enabled: boolean;
  /** Context window use, in whole percent, that starts the auto-clear. */
  percent: number;
}

export type AutoClearSettingsSources = SettingsSources<
  'CLAUDE_MEM_AUTO_CLEAR_ENABLED' | 'CLAUDE_MEM_AUTO_CLEAR_PERCENT' | 'CLAUDE_MEM_WORK_STATE_ENABLED'
>;

/** A percent from 1 to 95; anything else falls back to the default. */
export function parseAutoClearPercent(value: string | undefined): number {
  const percent = Number(String(value ?? '').trim());
  if (!Number.isFinite(percent) || percent < AUTO_CLEAR_MIN_PERCENT || percent > AUTO_CLEAR_MAX_PERCENT) {
    return AUTO_CLEAR_DEFAULT_PERCENT;
  }
  return percent;
}

export function resolveAutoClearSettings(sources: AutoClearSettingsSources): AutoClearSettings {
  // Opt-in: only an explicit 'true' turns it on.
  const autoClearOn = String(settingValue(sources, 'CLAUDE_MEM_AUTO_CLEAR_ENABLED') ?? 'false').trim().toLowerCase() === 'true';
  const workStateOn = isWorkStateEnabled(settingValue(sources, 'CLAUDE_MEM_WORK_STATE_ENABLED'));
  return {
    enabled: autoClearOn && workStateOn,
    percent: parseAutoClearPercent(settingValue(sources, 'CLAUDE_MEM_AUTO_CLEAR_PERCENT')),
  };
}
