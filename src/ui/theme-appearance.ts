// The readable palettes and type choices both apps save, beside the theme (src/ui/theme-choice.ts): a curated warm
// palette for long reading, a font and a reading size, and optional background and text colours on top. No imports and
// no React, so the pre-paint scripts, My Work's store helpers and the viewer bundle can all take the one definition.

/** The curated palettes, in the order both apps offer them. "Default" keeps the palette each theme already has. */
export const THEME_PRESETS = ['default', 'warm-cream', 'neutral-light', 'warm-tint', 'neutral-dark'] as const
export type ThemePreset = (typeof THEME_PRESETS)[number]

export const THEME_PRESET_LABELS: Record<ThemePreset, string> = {
  default: 'Current default',
  'warm-cream': 'Warm cream',
  'neutral-light': 'Neutral light',
  'warm-tint': 'Warm tint',
  'neutral-dark': 'Neutral dark',
}

/** The faces words can use. "Default" is the app's own (Geist); the others are faces people already have. */
export const FONT_CHOICES = ['default', 'sans', 'serif', 'mono'] as const
export type FontChoice = (typeof FONT_CHOICES)[number]

export const FONT_CHOICE_LABELS: Record<FontChoice, string> = {
  default: 'Geist',
  sans: 'System sans',
  serif: 'Serif',
  mono: 'Monospace',
}

/** How large reading text runs. Each also sets its line height (compact 1.45, default 1.54, comfortable 1.65). */
export const READING_CHOICES = ['compact', 'default', 'comfortable'] as const
export type ReadingChoice = (typeof READING_CHOICES)[number]

export const READING_CHOICE_LABELS: Record<ReadingChoice, string> = {
  compact: 'Compact',
  default: 'Default',
  comfortable: 'Comfortable',
}

/** The words the appearance controls show. Passed through t(), so a catalog can translate them. */
export const APPEARANCE_WORDS = {
  appearance: 'Appearance',
  palette: 'Reading palette',
  font: 'Font',
  reading: 'Text size',
  background: 'Background colour',
  text: 'Text colour',
  reset: 'Reset colours',
} as const

/** The localStorage key the appearance is saved under, beside the theme's `claude-mem-theme`. */
export const THEME_APPEARANCE_STORAGE_KEY = 'claude-mem-theme-appearance'

export interface ThemeAppearance {
  preset: ThemePreset
  /** A #rrggbb override on the preset's page colour, or null for the preset's own. */
  background: string | null
  /** A #rrggbb override on the preset's text colour, or null for the preset's own. */
  text: string | null
  font: FontChoice
  reading: ReadingChoice
}

/** What both apps use when nothing (or nothing readable) is saved. */
export const DEFAULT_THEME_APPEARANCE: ThemeAppearance = Object.freeze({
  preset: 'default',
  background: null,
  text: null,
  font: 'default',
  reading: 'default',
})

/** The part of localStorage the appearance uses. My Work's store passes its own; left out, the browser's localStorage. */
export type AppearanceStorage = Pick<Storage, 'getItem' | 'setItem'>

const HEX_COLOUR = /^#[0-9a-f]{6}$/i

export function isThemePreset(value: unknown): value is ThemePreset {
  return (THEME_PRESETS as readonly unknown[]).includes(value)
}

export function isFontChoice(value: unknown): value is FontChoice {
  return (FONT_CHOICES as readonly unknown[]).includes(value)
}

export function isReadingChoice(value: unknown): value is ReadingChoice {
  return (READING_CHOICES as readonly unknown[]).includes(value)
}

/** A colour a colour input can be given, kept as lowercase #rrggbb; anything else reads as no override. */
export function isHexColour(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOUR.test(value)
}

/** A saved or hand-edited value in this version's meaning: each field a choice it knows, else its default. */
export function normalizeThemeAppearance(value: unknown): ThemeAppearance {
  const saved = (value ?? {}) as Partial<Record<keyof ThemeAppearance, unknown>>
  return {
    preset: isThemePreset(saved.preset) ? saved.preset : DEFAULT_THEME_APPEARANCE.preset,
    background: isHexColour(saved.background) ? saved.background.toLowerCase() : null,
    text: isHexColour(saved.text) ? saved.text.toLowerCase() : null,
    font: isFontChoice(saved.font) ? saved.font : DEFAULT_THEME_APPEARANCE.font,
    reading: isReadingChoice(saved.reading) ? saved.reading : DEFAULT_THEME_APPEARANCE.reading,
  }
}

/**
 * The saved appearance, or the default when none is saved or the saved value is not readable. Storage that cannot be
 * read (blocked site data) is said in the console and reads as the default, as the theme's saved value does.
 */
export function readSavedThemeAppearance(storage?: AppearanceStorage): ThemeAppearance {
  try {
    const saved = (storage ?? localStorage).getItem(THEME_APPEARANCE_STORAGE_KEY)
    return saved === null ? DEFAULT_THEME_APPEARANCE : normalizeThemeAppearance(JSON.parse(saved))
  } catch (error: unknown) {
    console.warn('The saved reading appearance could not be read, so the default is used:', error instanceof Error ? error.message : String(error))
    return DEFAULT_THEME_APPEARANCE
  }
}

/** Saves the appearance for both apps. Storage that cannot be written is said in the console; the choice then lasts only while the page is open. */
export function saveThemeAppearance(appearance: ThemeAppearance, storage?: AppearanceStorage): ThemeAppearance {
  const normalized = normalizeThemeAppearance(appearance)
  try {
    (storage ?? localStorage).setItem(THEME_APPEARANCE_STORAGE_KEY, JSON.stringify(normalized))
  } catch (error: unknown) {
    console.warn('The reading appearance could not be saved, so it lasts only while this page is open:', error instanceof Error ? error.message : String(error))
  }
  return normalized
}
