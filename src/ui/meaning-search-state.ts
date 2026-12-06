export const MEANING_SEARCH_STATES = ['unavailable', 'limited'] as const;

/**
 * SearchManager reports coverage for each viewer text search.
 * Attempt → complete (no notice) | limited (candidate cap) | unavailable (keywords only).
 */
export type MeaningSearchState = typeof MEANING_SEARCH_STATES[number];

export function isMeaningSearchState(value: unknown): value is MeaningSearchState {
  return MEANING_SEARCH_STATES.some(state => state === value);
}

export const MEANING_SEARCH_STATE_WORDS = {
  unavailable: 'Search by meaning is unavailable',
  limited: 'Some matches by meaning may be missing',
} as const satisfies Record<MeaningSearchState, string>;
