import { useLayoutEffect, useSyncExternalStore } from 'react'
import { resolveTheme, type ResolvedTheme, type ThemeChoice } from './theme'

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)'

function subscribeToSystemTheme(onChange: () => void) {
  const query = window.matchMedia(SYSTEM_DARK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

const systemPrefersDark = () => window.matchMedia(SYSTEM_DARK_QUERY).matches

/**
 * Keeps <html> on the chosen theme (G8), following the operating system while the choice is "system". Every screen
 * follows it, the install funnel (setup) included since the design pass (Phase 12: setup looks like the app, in both
 * themes). A layout effect, so a change lands before the browser paints it.
 */
export function useAppliedTheme(choice: ThemeChoice): ResolvedTheme {
  const systemDark = useSyncExternalStore(subscribeToSystemTheme, systemPrefersDark, () => false)
  const resolved: ResolvedTheme = resolveTheme(choice, systemDark)
  useLayoutEffect(() => { document.documentElement.classList.toggle('dark', resolved === 'dark') }, [resolved])
  return resolved
}
