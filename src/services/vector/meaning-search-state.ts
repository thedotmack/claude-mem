export const MEANING_SEARCH_STATES = ['off', 'installing', 'loading', 'ready', 'unavailable'] as const;

/**
 * EmbeddingService writes the state for an enabled worker.
 * loading → installing → loading → ready → loading (idle)
 * installing / loading / ready → unavailable (failure)
 * A worker with search disabled reports off.
 */
export type MeaningSearchState = typeof MEANING_SEARCH_STATES[number];

export const MEANING_SEARCH_STATE_WORDS: Record<MeaningSearchState, string> = {
  off: 'Search by meaning is off',
  installing: 'Installing the search model runtime',
  loading: 'The search model is loading or idle',
  ready: 'Search by meaning is ready',
  unavailable: 'Search by meaning is unavailable',
};
