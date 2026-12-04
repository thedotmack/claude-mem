import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react';
import {
  DEFAULT_THEME_APPEARANCE, readSavedThemeAppearance, saveThemeAppearance, type ThemeAppearance,
} from '../../theme-appearance';

const APPEARANCE_EVENT = 'claude-mem-theme-appearance-change';
let current: ThemeAppearance | null = null;

function snapshot(): ThemeAppearance {
  if (current === null) current = readSavedThemeAppearance();
  return current;
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === 'claude-mem-theme-appearance') { current = null; onChange(); }
  };
  // A change made here already set `current`; keep it even when storage is blocked, as the theme keeps its choice.
  const onLocalChange = () => onChange();
  window.addEventListener(APPEARANCE_EVENT, onLocalChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(APPEARANCE_EVENT, onLocalChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** Puts the appearance on <html>: its palette, face and reading size, and the person's own colours over them. */
function apply(appearance: ThemeAppearance): void {
  const root = document.documentElement;
  root.setAttribute('data-palette', appearance.preset);
  root.setAttribute('data-font', appearance.font);
  root.setAttribute('data-reading', appearance.reading);
  const setOrRemove = (name: string, value: string | null) => value === null ? root.style.removeProperty(name) : root.style.setProperty(name, value);
  for (const name of ['--color-bg-primary', '--background']) setOrRemove(name, appearance.background);
  for (const name of ['--color-text-primary', '--foreground']) setOrRemove(name, appearance.text);
}

/** The shared reading appearance: applies it to <html> and hands back a change function that saves for both apps. */
export function useAppearance() {
  const appearance = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_THEME_APPEARANCE);
  useLayoutEffect(() => { apply(appearance); }, [appearance]);
  const update = useCallback((change: Partial<ThemeAppearance>) => {
    current = saveThemeAppearance({ ...snapshot(), ...change });
    window.dispatchEvent(new Event(APPEARANCE_EVENT));
  }, []);
  return { appearance, update };
}
