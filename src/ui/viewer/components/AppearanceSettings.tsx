import React, { useId } from 'react';
import { useI18n } from '../../i18n';
import {
  APPEARANCE_WORDS, FONT_CHOICES, FONT_CHOICE_LABELS, READING_CHOICES, READING_CHOICE_LABELS,
  THEME_PRESETS, THEME_PRESET_LABELS, type FontChoice, type ReadingChoice, type ThemePreset,
} from '../../theme-appearance';
import { useAppearance } from '../hooks/useAppearance';

/**
 * Reading appearance on Memory's Display settings: the curated palette, the face and the reading size, then optional
 * page and text colours. The pre-paint script (utils/theme-pre-paint.ts) already put the saved choice on <html>, and
 * useAppearance (App.tsx) keeps it there; this only changes the shared saved value.
 */
export function AppearanceSettings() {
  const { t } = useI18n();
  const id = useId();
  const { appearance, update } = useAppearance();
  return (
    <div className="appearance-settings" role="group" aria-label={t(APPEARANCE_WORDS.appearance)}>
      <div className="mem-formrow">
        <label htmlFor={`${id}-palette`}>{t(APPEARANCE_WORDS.palette)}</label>
        <select id={`${id}-palette`} className="mem-select" value={appearance.preset}
          onChange={event => update({ preset: event.target.value as ThemePreset })}>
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
        <label htmlFor={`${id}-reading`}>{t(APPEARANCE_WORDS.reading)}</label>
        <select id={`${id}-reading`} className="mem-select" value={appearance.reading}
          onChange={event => update({ reading: event.target.value as ReadingChoice })}>
          {READING_CHOICES.map(reading => <option key={reading} value={reading}>{t(READING_CHOICE_LABELS[reading])}</option>)}
        </select>
      </div>
      <div className="mem-formrow">
        <label htmlFor={`${id}-background`}>{t(APPEARANCE_WORDS.background)}</label>
        <input id={`${id}-background`} type="color" value={appearance.background ?? '#f6f5f0'}
          onChange={event => update({ background: event.target.value })} />
      </div>
      <div className="mem-formrow">
        <label htmlFor={`${id}-text`}>{t(APPEARANCE_WORDS.text)}</label>
        <input id={`${id}-text`} type="color" value={appearance.text ?? '#202923'}
          onChange={event => update({ text: event.target.value })} />
      </div>
      {(appearance.background !== null || appearance.text !== null) && (
        <button type="button" className="mem-textbtn" onClick={() => update({ background: null, text: null })}>
          {t(APPEARANCE_WORDS.reset)}
        </button>
      )}
    </div>
  );
}
