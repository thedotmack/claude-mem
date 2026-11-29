// The theme a person picks for My Work (decision G8). One choice for My Work and Memory, saved under one key
// (src/ui/theme-choice.ts, design pass Phase 11), put on <html> before the first paint by the inline script that
// vite.config.ts writes into index.html (lib/theme-pre-paint.ts), and kept there afterwards by useAppliedTheme
// (lib/use-applied-theme.ts). "System" follows the operating system, including when it changes. No React and no DOM
// here, so the store, its node tests and vite.config.ts can load it.
import { readSavedThemeChoice, saveThemeChoice, isThemeChoice, type ThemeChoice, type ThemeStorage } from '../../../theme-choice.ts'
import { OLDEST_MIGRATED_PREFERENCES_VERSION, PREFERENCES_STORAGE_KEY, PREFERENCES_VERSION } from '../store/preferences.ts'

/**
 * The theme choice's one definition is src/ui/theme-choice.ts, shared with Memory. The pre-paint script is written from
 * it (lib/theme-pre-paint.ts), and tests/ui/my-work/theme-first-paint.browser.test.ts runs that script for each value
 * against the store's own answer.
 */
export {
  isThemeChoice, resolveTheme, saveThemeChoice, THEME_CHOICES, THEME_CHOICE_STORAGE_KEY, type ResolvedTheme, type ThemeChoice,
} from '../../../theme-choice.ts'

/** The choice when none is saved: follow the operating system. */
const FOLLOWS_SYSTEM: ThemeChoice = 'system'

/**
 * The theme My Work saved inside its display preferences before the two apps shared one key (`state.theme`, from
 * 16.0.0), read from the versions the store migrates (the theme means the same in each), or null. Preferences that
 * cannot be read (broken JSON) are said in the console and read as none, as the pre-paint script reads them.
 */
function themeSavedInPreferences(storage?: ThemeStorage): ThemeChoice | null {
  try {
    const saved: unknown = JSON.parse((storage ?? localStorage).getItem(PREFERENCES_STORAGE_KEY) ?? 'null')
    const { version, state } = (saved ?? {}) as { version?: number; state?: { theme?: unknown } }
    if (!(version !== undefined && version >= OLDEST_MIGRATED_PREFERENCES_VERSION && version <= PREFERENCES_VERSION)) return null
    return isThemeChoice(state?.theme) ? state.theme : null
  } catch (error: unknown) {
    console.warn('[my-work] The theme saved in the display preferences could not be read:', error instanceof Error ? error.message : String(error))
    return null
  }
}

/**
 * The saved theme My Work starts with: the one both apps save. When none is saved there, the one My Work saved in its
 * display preferences before, moved to the shared key once, so Memory has it too and it is never read from there again
 * (the preferences stop carrying it on their next save). Neither: follow the system.
 */
export function savedThemeChoice(storage?: ThemeStorage): ThemeChoice {
  const shared = readSavedThemeChoice(storage)
  if (shared) return shared
  const fromPreferences = themeSavedInPreferences(storage)
  if (!fromPreferences) return FOLLOWS_SYSTEM
  saveThemeChoice(fromPreferences, storage)
  return fromPreferences
}
