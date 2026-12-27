import { foldCase } from '../../../shared/fold-case';
import { providersMappedBySource } from '../../../shared/provider-by-source';
import { isValidNumericSetting, SETTINGS_GROUPS, SETTINGS_SCHEMA, SETTING_KEYS, type PresetId, type SettingIssue, type SettingKey, type SettingsGroup, type SettingsMetadata } from '../../../shared/settings-schema';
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
  const foldEnglish = (text: string) => foldCase(text.normalize('NFKC'));
  const foldLocalized = (text: string) => text.normalize('NFKC').toLocaleLowerCase(locale).replaceAll('i\u0307', 'i').normalize('NFC');
  const terms = query.normalize('NFKC').trim().split(/\s+/).filter(Boolean).map(term => ({
    english: foldCase(term),
    localized: term.toLocaleLowerCase(locale).replaceAll('i\u0307', 'i').normalize('NFC'),
  }));
  if (!terms.length) return [];
  return SETTING_KEYS.filter(key => {
    const { label, help } = SETTINGS_SCHEMA[key];
    const translatedLabel = t(label);
    const translatedHelp = t(help);
    const englishWords = [key, label, help].map(foldEnglish);
    const localizedWords = [
      ...(translatedLabel !== label ? [translatedLabel] : []),
      ...(translatedHelp !== help ? [translatedHelp] : []),
    ].map(foldLocalized);
    return terms.every(term =>
      englishWords.some(word => word.includes(term.english))
      || localizedWords.some(word => word.includes(term.localized)));
  });
}

export function settingVisible(key: SettingKey, draft: Settings): boolean {
  const primary = draft.CLAUDE_MEM_PROVIDER || 'claude';
  const fallback = draft.CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER?.trim() || 'claude';
  const { visibleFor } = SETTINGS_SCHEMA[key];
  if (key === 'CLAUDE_MEM_QUOTA_FALLBACK_MODEL') return fallback === 'claude';
  if (isHostedObserverReasoningSetting(key, draft)) return false;
  if (!visibleFor) return true;
  const selected = [primary, fallback, ...providersMappedBySource(draft.CLAUDE_MEM_PROVIDER_BY_SOURCE)];
  return visibleFor.some(provider => selected.includes(provider));
}

export function isHostedObserverReasoningSetting(key: SettingKey, settings: Settings): boolean {
  return key === 'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT' && isClaudeMemObserverBaseUrl(settings.CLAUDE_MEM_OPENROUTER_BASE_URL);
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
    const requiredNumber = (field.kind === 'count' || field.kind === 'number') && !field.allowEmpty;
    return field.secret || requiredNumber ? form[key] !== saved[key] : (form[key] ?? '') !== (saved[key] ?? '');
  }).sort();
}

export function numericSettingIssue(value: string, key: SettingKey): SettingIssue | undefined {
  const field = SETTINGS_SCHEMA[key];
  if ((field.kind !== 'count' && field.kind !== 'number') || isValidNumericSetting(key, value)) return;
  const { min, max } = field;
  return { key, code: 'range', params: max === undefined ? { min } : { min, max } };
}

export type PresetChange = { key: SettingKey; before: string; after: string };

export function presetDiff(id: PresetId, draft: Settings, metadata: SettingsMetadata): PresetChange[] {
  return SETTING_KEYS.flatMap(key => {
    const field = SETTINGS_SCHEMA[key];
    const value = field.presets?.[id];
    if (value === undefined || field.fileOnly || field.secret || metadata.fileOnlyKeys.includes(key)
      || metadata.envOverriddenKeys.includes(key) || !settingVisible(key, draft)) return [];
    const after = value === 'default' ? metadata.defaults[key] : value;
    const before = draft[key] ?? metadata.defaults[key] ?? '';
    if (after === undefined || before === after) return [];
    if (before && isValidNumericSetting(key, before) && Number(before) === Number(after)) return [];
    return [{ key, before, after }];
  });
}

/**
 * A saved count as the worker reads it. A hand-edited value it cannot parse (say `"lots"`) falls back to the default,
 * so screens show that default rather than NaN. Null when neither the saved value nor the default is a valid count.
 */
export function savedCount(key: SettingKey, settings: Settings, defaultValue: string | undefined): number | null {
  for (const value of [settings[key], defaultValue]) {
    if (value !== undefined && value !== '' && isValidNumericSetting(key, value)) return Number(value);
  }
  return null;
}
