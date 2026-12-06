export const MEANING_SEARCH_STATES = ['off', 'installing', 'loading', 'ready', 'unavailable'] as const;

/**
 * EmbeddingService writes the state for an enabled worker.
 * loading → installing → loading → ready → loading (idle)
 * installing / loading / ready → unavailable (failure)
 * A worker with search disabled reports off.
 */
export type MeaningSearchState = typeof MEANING_SEARCH_STATES[number];

export function isMeaningSearchState(value: unknown): value is MeaningSearchState {
  return MEANING_SEARCH_STATES.some(state => state === value);
}

export interface MeaningSearchProgress {
  state: MeaningSearchState;
  indexed: number;
  total: number;
}

export interface MeaningSearchStatus extends MeaningSearchProgress {
  model: string | null;
  reason?: string;
}

export const MEANING_SEARCH_STATE_WORDS: Record<MeaningSearchState, string> = {
  off: 'Search by meaning is off',
  installing: 'Installing the search model runtime',
  loading: 'Search by meaning is getting ready',
  ready: 'Search by meaning is ready',
  unavailable: 'Search by meaning is unavailable',
};

export function meaningSearchNotice({ state, indexed, total }: MeaningSearchProgress): string {
  const partial = indexed < total ? ` (${indexed.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} records indexed)` : '';
  return `${MEANING_SEARCH_STATE_WORDS[state]}${partial}.`;
}
