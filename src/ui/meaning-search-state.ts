export const MEANING_SEARCH_STATES = ['unavailable'] as const;

/**
 * SearchManager reports an unavailable meaning search when its query fails
 * and SQLite provides the viewer's results.
 */
export type MeaningSearchState = typeof MEANING_SEARCH_STATES[number];

export function isMeaningSearchState(value: unknown): value is MeaningSearchState {
  return MEANING_SEARCH_STATES.some(state => state === value);
}

export const MEANING_SEARCH_STATE_WORDS = {
  unavailable: 'Search by meaning is unavailable',
} as const satisfies Record<MeaningSearchState, string>;
