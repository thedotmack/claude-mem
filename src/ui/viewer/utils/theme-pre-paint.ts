// Memory's saved theme on <html> before the first paint, so a dark choice never flashes light. scripts/build-viewer.js
// puts this script inline in viewer.html's <head>, where the template has its mark; it runs before the page draws, and
// the bundle loads later, so the script cannot import anything. Its key and choices come from their one definition,
// src/ui/theme-choice.ts (My Work saves its choice under the same key), as My Work's own pre-paint script takes them
// (src/ui/my-work/src/lib/theme-pre-paint.ts). The app's useTheme keeps the attribute after. No imports beyond that
// module, so the build script and the browser tests can load this file outside the bundle.
import { THEME_CHOICE_STORAGE_KEY, THEME_CHOICES, type ResolvedTheme, type ThemeChoice } from '../../theme-choice';

/** The choice that follows the operating system, and the two themes it resolves to. */
const FOLLOWS_SYSTEM: ThemeChoice = 'system';
const DARK: ResolvedTheme = 'dark';
const LIGHT: ResolvedTheme = 'light';

/** Where viewer-template.html wants the script; the build puts it there and fails when the mark is missing. */
export const VIEWER_THEME_PRE_PAINT_MARK = '<!-- theme-pre-paint -->';

/** The saved choice, else the system's theme; storage that cannot be read follows the system and says why. */
export const VIEWER_THEME_PRE_PAINT_SCRIPT = `(function (key, choices, followsSystem, dark, light) {
  var choice = followsSystem
  try {
    var saved = localStorage.getItem(key)
    if (choices.indexOf(saved) >= 0) choice = saved
  } catch (error) {
    console.warn('The saved theme could not be read, so the page follows the system theme:', error)
  }
  if (choice === followsSystem) choice = matchMedia('(prefers-color-scheme: dark)').matches ? dark : light
  document.documentElement.setAttribute('data-theme', choice)
})(${[THEME_CHOICE_STORAGE_KEY, THEME_CHOICES, FOLLOWS_SYSTEM, DARK, LIGHT].map(value => JSON.stringify(value)).join(', ')})`;

/** The template with the script where its mark is. Fails loudly when the mark is missing, so no build ships without it. */
export function withViewerThemePrePaintScript(html: string): string {
  if (!html.includes(VIEWER_THEME_PRE_PAINT_MARK)) {
    throw new Error(`viewer-template.html has no ${VIEWER_THEME_PRE_PAINT_MARK} mark for the pre-paint theme script`);
  }
  // A function, so no `$` in the script is read as a replacement pattern.
  return html.replace(VIEWER_THEME_PRE_PAINT_MARK, () => `<script>${VIEWER_THEME_PRE_PAINT_SCRIPT}</script>`);
}
