// Binds the slices into the one My Work store, after MemeDeck's lib/store: immer for updates, devtools to watch
// them, persist for the display preferences only. The browser instance is index.ts; tests make their own.
import { enableMapSet, setAutoFreeze } from 'immer'
import { create, type StateCreator } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { createFocusSlice } from './slices/focus-slice.ts'
import { createRulesSlice } from './slices/rules-slice.ts'
import { createViewSlice } from './slices/view-slice.ts'
import { createWorkSlice } from './slices/work-slice.ts'
import { OLDEST_MIGRATED_PREFERENCES_VERSION, PREFERENCES_STORAGE_KEY, PREFERENCES_VERSION } from './preferences.ts'
import type { BoundStore, StoreEnvironment, ViewState } from './store-types.ts'

export { PREFERENCES_STORAGE_KEY }

enableMapSet()
// The sample source edits its fixture objects in place (sample-source.ts), and those objects sit in the model.
// Immer would freeze them on the way in, so freezing stays off; slices still update only through set().
setAutoFreeze(false)

type Mutators = [['zustand/persist', unknown], ['zustand/devtools', never], ['zustand/immer', never]]
export type SliceCreator<Slice> = StateCreator<BoundStore, Mutators, [], Slice>

// The theme is not among them: since design pass Phase 11 it is saved under the key My Work and Memory share
// (src/ui/theme-choice.ts; view-slice setTheme). From 16.0.0 it was saved here as `state.theme`; lib/theme.ts
// savedThemeChoice moves that value to the shared key once, and the next save of these preferences leaves it out. No
// version bump: a field these preferences no longer have is dropped on read, as `listView` and `filter` are.
type Preferences = Pick<ViewState, 'sort' | 'focusArtwork'>

const SORTS: readonly ViewState['sort'][] = ['attention', 'started', 'progress']
const FOCUS_ARTWORK: readonly ViewState['focusArtwork'][] = ['full', 'compact', 'off']

/**
 * Saved preferences are read back field by field; a value this version doesn't know is left at its default, and a field
 * it no longer has is dropped: the old board's view and filter (`listView`, `filter`) left with it (design pass Phase 8),
 * and `theme` moved to the key both apps share (design pass Phase 11).
 */
function validPreferences(saved: unknown): Partial<Preferences> {
  const value = (saved ?? {}) as Record<string, unknown>
  const preferences: Partial<Preferences> = {}
  if (SORTS.includes(value.sort as ViewState['sort'])) preferences.sort = value.sort as ViewState['sort']
  if (FOCUS_ARTWORK.includes(value.focusArtwork as ViewState['focusArtwork'])) preferences.focusArtwork = value.focusArtwork as ViewState['focusArtwork']
  return preferences
}

/** The first saved version in which `focusArtwork` is the person's choice (preferences.ts PREFERENCES_VERSION, 2). */
const FOCUS_ARTWORK_CHOSEN_FROM_VERSION = 2

/**
 * Saved preferences from another version, in this version's meaning; persist calls it when the saved version differs
 * and then saves the result as this version. A version-1 `focusArtwork: 'full'` is dropped, so the board opens at this
 * version's default: 15.19.0 saved its own default on every visit, so it was never a choice. A choice made from
 * version 2 on is kept as made. A version this store cannot read is dropped whole, as the pre-paint script drops it.
 */
export function migratePreferences(saved: unknown, version: number): Partial<Preferences> {
  if (version < OLDEST_MIGRATED_PREFERENCES_VERSION || version > PREFERENCES_VERSION) return {}
  const { focusArtwork, ...kept } = validPreferences(saved)
  if (version < FOCUS_ARTWORK_CHOSEN_FROM_VERSION && focusArtwork === 'full') return kept
  return focusArtwork ? { ...kept, focusArtwork } : kept
}

export function createBoundStore(environment: StoreEnvironment) {
  return create<BoundStore>()(
    persist(
      devtools(
        immer((...a) => ({
          ...createWorkSlice(...a),
          ...createViewSlice(environment)(...a),
          ...createRulesSlice(...a),
          ...createFocusSlice(...a),
        })),
        // Zustand turns devtools off in production builds by itself.
        { name: 'claude-mem-my-work' },
      ),
      {
        name: PREFERENCES_STORAGE_KEY,
        version: PREFERENCES_VERSION,
        migrate: migratePreferences,
        ...(environment.storage ? { storage: createJSONStorage(() => environment.storage!) } : {}),
        // Only how the person likes to see My Work is saved. Server records stay in memory.
        partialize: ({ view: { sort, focusArtwork } }): Preferences => ({ sort, focusArtwork }),
        merge: (saved, current) => ({ ...current, view: { ...current.view, ...validPreferences(saved) } }),
      },
    ),
  )
}
