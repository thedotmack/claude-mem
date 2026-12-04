// Decision G8: the theme is on <html> before the first paint, so the loading and error screens are dark for a dark
// user instead of flashing light. This is the script that does it. vite.config.ts puts it inline in index.html's
// <head> (in the dev server and the build), where it runs before the page draws anything; the app's own code loads
// later, so the script cannot import it. Its values come from their one definitions instead of being typed again:
// the choices and the key both apps save the theme under from src/ui/theme-choice.ts (through lib/theme.ts), the
// display preferences' key and versions from store/preferences.ts. Plain JavaScript in a string, so the dev server,
// the build and the tests all get the same text. No imports beyond those: vite.config.ts and the browser tests load
// this file outside the app.
import { THEME_CHOICE_STORAGE_KEY, THEME_CHOICES, type ResolvedTheme, type ThemeChoice } from './theme.ts'
import { OLDEST_MIGRATED_PREFERENCES_VERSION, PREFERENCES_STORAGE_KEY, PREFERENCES_VERSION } from '../store/preferences.ts'
import {
  DEFAULT_THEME_APPEARANCE, FONT_CHOICES, READING_CHOICES, THEME_APPEARANCE_STORAGE_KEY, THEME_PRESETS,
} from '../../../theme-appearance.ts'

/** The choice that follows the operating system, and the one resolved theme that puts `.dark` on <html>. */
const FOLLOWS_SYSTEM: ThemeChoice = 'system'
const DARK: ResolvedTheme = 'dark'

/** Where index.html wants the script; vite.config.ts puts it there and fails the build when the mark is missing. */
export const THEME_PRE_PAINT_MARK = '<!-- theme-pre-paint -->'

/**
 * G8 order: a known `?theme=` for this visit, then the saved choice, then the system, on every page, the install funnel
 * (`?setup=1`) included (design pass Phase 12: setup follows the theme). The saved choice is the one both apps save
 * (src/ui/theme-choice.ts); when none is saved there, the one My Work saved in its display preferences before
 * (lib/theme.ts savedThemeChoice, which moves it to the shared key), read from the versions the store migrates
 * (OLDEST_MIGRATED_PREFERENCES_VERSION up to PREFERENCES_VERSION; the theme means the same in each) and dropped from any other, so the first frame and the app agree. Saved values that cannot
 * be read (blocked storage, broken JSON) leave the system's theme and say why in the console; the store then starts
 * from the same defaults.
 */
export const THEME_PRE_PAINT_SCRIPT = `(function (choices, followsSystem, dark, themeKey, preferencesKey, oldest, version, appearanceKey, presets, fonts, readings, defaultAppearance) {
  var params = new URLSearchParams(location.search)
  var choice = params.get('theme')
  if (choices.indexOf(choice) < 0) {
    choice = followsSystem
    try {
      var shared = localStorage.getItem(themeKey)
      if (choices.indexOf(shared) >= 0) choice = shared
      else {
        var saved = JSON.parse(localStorage.getItem(preferencesKey) || 'null')
        if (saved && saved.version >= oldest && saved.version <= version && saved.state && choices.indexOf(saved.state.theme) >= 0) choice = saved.state.theme
      }
    } catch (error) {
      console.warn('[my-work] The saved theme could not be read, so the page follows the system theme:', error)
    }
  }
  var resolved = choice === followsSystem ? (matchMedia('(prefers-color-scheme: dark)').matches ? dark : null) : choice
  if (resolved === dark) document.documentElement.classList.add('dark')
  var root = document.documentElement
  var look = defaultAppearance
  try {
    var stored = JSON.parse(localStorage.getItem(appearanceKey) || 'null')
    if (stored) look = {
      preset: presets.indexOf(stored.preset) >= 0 ? stored.preset : defaultAppearance.preset,
      font: fonts.indexOf(stored.font) >= 0 ? stored.font : defaultAppearance.font,
      reading: readings.indexOf(stored.reading) >= 0 ? stored.reading : defaultAppearance.reading,
      background: stored.background,
      text: stored.text
    }
  } catch (error) {
    console.warn('[my-work] The saved reading appearance could not be read, so the default is used:', error)
  }
  root.setAttribute('data-palette', look.preset)
  root.setAttribute('data-font', look.font)
  root.setAttribute('data-reading', look.reading)
  var colour = /^#[0-9a-f]{6}$/i
  if (colour.test(look.background)) { root.style.setProperty('--background', look.background); root.style.setProperty('--color-bg-primary', look.background) }
  if (colour.test(look.text)) { root.style.setProperty('--foreground', look.text); root.style.setProperty('--color-text-primary', look.text) }
})(${[THEME_CHOICES, FOLLOWS_SYSTEM, DARK, THEME_CHOICE_STORAGE_KEY, PREFERENCES_STORAGE_KEY, OLDEST_MIGRATED_PREFERENCES_VERSION, PREFERENCES_VERSION,
  THEME_APPEARANCE_STORAGE_KEY, THEME_PRESETS, FONT_CHOICES, READING_CHOICES, DEFAULT_THEME_APPEARANCE]
  .map(value => JSON.stringify(value)).join(', ')})`

/** index.html with the script where its mark is. Fails loudly when the mark is missing, so a build never ships without it. */
export function withThemePrePaintScript(html: string): string {
  if (!html.includes(THEME_PRE_PAINT_MARK)) throw new Error(`index.html has no ${THEME_PRE_PAINT_MARK} mark for the pre-paint theme script (decision G8)`)
  // A function, so no `$` in the script is read as a replacement pattern.
  return html.replace(THEME_PRE_PAINT_MARK, () => `<script>${THEME_PRE_PAINT_SCRIPT}</script>`)
}
