import React, { useId } from 'react';
import { LOCALES, LOCALE_NAMES, useI18n } from '../../i18n';
import type { ResolvedTheme } from '../../theme-choice';
import {
  APPEARANCE_WORDS, DEFAULT_THEME_APPEARANCE, FONT_CHOICES, FONT_CHOICE_LABELS, PALETTE_THEMES, THEME_PRESETS, THEME_PRESET_LABELS,
  type FontChoice, type ThemePreset,
} from '../../theme-appearance';
import { useAppearance } from '../hooks/useAppearance';

/**
 * Reading appearance on Memory's Display settings: the curated palette and the face. The text size is My Work's alone
 * (Memory's type sizes are a fixed sheet; viewer-template.html says why), so it is not offered here. The pre-paint
 * script (utils/theme-pre-paint.ts) already put the saved choice on <html>, and useAppearance (App.tsx) keeps it there;
 * this only changes the shared saved value. A palette also picks its own theme (PALETTE_THEMES).
 */
export function AppearanceSettings({ onThemeChange }: { onThemeChange: (theme: ResolvedTheme) => void }) {
  const { t, locale, setLocale } = useI18n();
  const id = useId();
  const { appearance, update } = useAppearance();
  const choosePalette = (preset: ThemePreset) => {
    update({ preset });
    const theme = PALETTE_THEMES[preset];
    if (theme) onThemeChange(theme);
  };
  return (
    <div className="appearance-settings" role="group" aria-label={t(APPEARANCE_WORDS.appearance)}>
      <div className="mem-formrow">
        <label htmlFor={`${id}-palette`}>{t(APPEARANCE_WORDS.palette)}</label>
        <select id={`${id}-palette`} className="mem-select" value={appearance.preset}
          onChange={event => choosePalette(event.target.value as ThemePreset)}>
          {THEME_PRESETS.map(preset => <option key={preset} value={preset}>{t(THEME_PRESET_LABELS[preset])}</option>)}
        </select>
      </div>
      <div className="mem-formrow">
        <label htmlFor={`${id}-font`}>{t(APPEARANCE_WORDS.font)}</label>
        <select id={`${id}-font`} className="mem-select" value={appearance.font}
          onChange={event => update({ font: event.target.value as FontChoice })}>
          {FONT_CHOICES.map(font => <option key={font} value={font}>{t(FONT_CHOICE_LABELS[font])}</option>)}
        </select>
      </div>
      <div className="mem-formrow">
        <label htmlFor={`${id}-language`}>{t('Language')}</label>
        <select id={`${id}-language`} className="mem-select" value={locale}
          onChange={event => setLocale(LOCALES.find(choice => choice === event.target.value) ?? 'en')}>
          {LOCALES.map(choice => <option key={choice} value={choice}>{LOCALE_NAMES[choice]}</option>)}
        </select>
      </div>
      <button type="button" className="mem-textbtn" onClick={() => {
        update({ preset: DEFAULT_THEME_APPEARANCE.preset, font: DEFAULT_THEME_APPEARANCE.font });
        const theme = PALETTE_THEMES[DEFAULT_THEME_APPEARANCE.preset];
        if (theme) onThemeChange(theme);
        setLocale('en');
      }}>{t('Reset appearance and language')}</button>
    </div>
  );
}
