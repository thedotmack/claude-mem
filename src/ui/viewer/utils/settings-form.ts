import { providersMappedBySource } from '../../../shared/provider-by-source';
import { SETTINGS_GROUPS, SETTINGS_SCHEMA, SETTING_KEYS, type PresetId, type SettingKey, type SettingsGroup, type SettingsMetadata } from '../../../shared/settings-schema';
import type { Locale } from '../../i18n';
import type { Settings } from '../types';
import { claudeProviderOptionLabel } from './claude-auth-method';
import { isClaudeMemObserverBaseUrl } from './observer-endpoint';

export { SETTINGS_GROUPS as SETTINGS_SECTIONS };
export type SettingsSection = SettingsGroup;

export function settingOptionLabel(key: SettingKey, option: { value: string; label: string }, settings: Settings): string {
  const provider = key === 'CLAUDE_MEM_PROVIDER' || key === 'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER';
  return provider && option.value === 'claude' ? claudeProviderOptionLabel(settings.CLAUDE_MEM_CLAUDE_AUTH_METHOD) : option.label;
}

export function findSettingKeys(query: string, locale: Locale, t: (english: string) => string): SettingKey[] {
  const fold = (text: string) => text.normalize('NFKC').toLocaleLowerCase(locale);
  const terms = fold(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return SETTING_KEYS.filter(key => {
    const { label, help } = SETTINGS_SCHEMA[key];
    const words = [key, label, help, t(label), t(help)].map(fold);
    return terms.every(term => words.some(word => word.includes(term)));
  });
}

export function settingVisible(key: SettingKey, draft: Settings): boolean {
  const primary = draft.CLAUDE_MEM_PROVIDER || 'claude';
  const fallback = draft.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER || 'claude';
  const { visibleFor } = SETTINGS_SCHEMA[key];
  if (key === 'CLAUDE_MEM_CLAUDE_AUTH_METHOD') return primary === 'claude' || fallback === 'claude';
  if (key === 'CLAUDE_MEM_QUOTA_FALLBACK_MODEL') return fallback === 'claude';
  if (key === 'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT' && isClaudeMemObserverBaseUrl(draft.CLAUDE_MEM_OPENROUTER_BASE_URL)) return false;
  if (!visibleFor) return true;
  if (key === 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS') {
    const selected = [primary, fallback, ...providersMappedBySource(draft.CLAUDE_MEM_PROVIDER_BY_SOURCE)];
    return visibleFor.some(provider => selected.includes(provider));
  }
  if ((key === 'CLAUDE_MEM_CODEX_MODEL' || key === 'CLAUDE_MEM_CODEX_REASONING_EFFORT') && fallback === 'codex') return true;
  return visibleFor.some(provider => provider === primary);
}

/**
 * What the settings page's footer says about the form. One writer: settingsFooterState() below; the page words
 * each state through FOOTER_WORDS, a Record<SettingsFooterState, …> in ContextSettingsModal.tsx.
 *
 *   loading ──GET answers──> clean ──a field changes──> dirty ──Save──> saving ──saved──> saved
 *   loading ──GET fails──> load-failed ──Retry──> loading     saving ──refused──> dirty (the reason under Details)
 *   dirty ──the change is undone──> clean                      saved ──a field changes──> dirty
 */
export const SETTINGS_FOOTER_STATES = ['loading', 'load-failed', 'clean', 'dirty', 'saving', 'saved'] as const;
export type SettingsFooterState = (typeof SETTINGS_FOOTER_STATES)[number];

export function settingsFooterState({ isLoaded, loadError, isSaving, changedCount, savedAt }: {
  isLoaded: boolean;
  loadError: string | null;
  isSaving: boolean;
  /** How many settings the form changed and did not save yet. */
  changedCount: number;
  /** When the settings pages last saw a save succeed with nothing changed since; null otherwise (useSettingsDraft). */
  savedAt: number | null;
}): SettingsFooterState {
  if (!isLoaded) return loadError ? 'load-failed' : 'loading';
  if (isSaving) return 'saving';
  if (changedCount > 0) return 'dirty';
  return savedAt === null ? 'clean' : 'saved';
}

export function changedSettingKeys(form: Settings, saved: Settings): SettingKey[] {
  return SETTING_KEYS.filter(key => {
    const field = SETTINGS_SCHEMA[key];
    if (field.fileOnly) return false;
    return field.secret ? form[key] !== saved[key] : (form[key] ?? '') !== (saved[key] ?? '');
  }).sort();
}

export function outOfRange(value: string, key: SettingKey): boolean {
  const field = SETTINGS_SCHEMA[key];
  if (field.kind !== 'count' && field.kind !== 'number') return false;
  if (value === '') return !field.allowEmpty;
  const number = Number(value);
  return !Number.isFinite(number) || (field.kind === 'count' && !Number.isInteger(number))
    || number < field.min || (field.max !== undefined && number > field.max);
}

export type PresetChange = { key: SettingKey; before: string; after: string };

export function presetDiff(id: PresetId, draft: Settings, metadata: SettingsMetadata): PresetChange[] {
  return SETTING_KEYS.flatMap(key => {
    const field = SETTINGS_SCHEMA[key];
    const value = field.presets?.[id];
    if (value === undefined || field.fileOnly || field.secret || metadata.fileOnlyKeys.includes(key)
      || metadata.envOverriddenKeys.includes(key) || !settingVisible(key, draft)) return [];
    const after = value === 'default' ? metadata.defaults[key] : value;
    const before = draft[key] || metadata.defaults[key] || '';
    if (after === undefined || before === after) return [];
    if (before && (field.kind === 'count' || field.kind === 'number') && Number(before) === Number(after)) return [];
    return [{ key, before, after }];
  });
}
