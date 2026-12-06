export const MEANING_SEARCH_STATES = ['off', 'standby', 'installing', 'loading', 'ready', 'unavailable'] as const;

/**
 * The worker's embedding service reports standby → installing → loading → ready → standby.
 * An installed runtime can go straight from standby to loading. Errors report unavailable.
 * A worker with search by meaning disabled reports off.
 */
export type MeaningSearchState = typeof MEANING_SEARCH_STATES[number];

export interface MeaningSearchProgress {
  state: MeaningSearchState;
  indexed: number;
  total: number;
}

export function isMeaningSearchState(value: unknown): value is MeaningSearchState {
  return MEANING_SEARCH_STATES.some(state => state === value);
}

export const MEANING_SEARCH_STATE_WORDS = {
  off: 'Search by meaning is off',
  standby: 'Search by meaning starts on demand',
  installing: 'Installing the search model runtime',
  loading: 'Search by meaning is getting ready',
  ready: 'Search by meaning is ready',
  unavailable: 'Search by meaning is unavailable',
} as const satisfies Record<MeaningSearchState, string>;
