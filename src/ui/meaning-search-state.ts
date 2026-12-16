export const MEANING_SEARCH_STATES = ['off', 'standby', 'installing', 'loading', 'ready', 'unavailable'] as const;

/**
 * VectorSearchStrategy.status() reports the state for an enabled worker,
 * combining EmbeddingService's lifecycle with the indexer's progress.
 * standby → installing → loading → ready → standby (idle)
 * standby ─────────────→ loading (runtime already installed)
 * ready → loading (backfill) → ready
 * ready / loading → standby (the first stop of a loaded host; the next demand starts another)
 * standby / installing / loading / ready → unavailable (model or index failure)
 * unavailable → standby (next demand after a host failure expires)
 * unavailable → current model state (a busy index write has cleared)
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
  quarantined?: number;
  reason?: string;
}

/**
 * How much of one viewer text search the index answered, reported by SearchManager.
 * Attempt → complete (no notice) | limited (index still being built) | unavailable (keywords only).
 */
export const MEANING_SEARCH_COVERAGES = ['unavailable', 'limited'] as const;
export type MeaningSearchCoverage = typeof MEANING_SEARCH_COVERAGES[number];

export function isMeaningSearchCoverage(value: unknown): value is MeaningSearchCoverage {
  return MEANING_SEARCH_COVERAGES.some(coverage => coverage === value);
}

export const MEANING_SEARCH_COVERAGE_WORDS = {
  unavailable: 'Search by meaning is unavailable',
  limited: 'Some matches by meaning may be missing',
} as const satisfies Record<MeaningSearchCoverage, string>;

export const MEANING_SEARCH_STATE_WORDS = {
  off: 'Search by meaning is off',
  standby: 'Search by meaning starts on demand',
  installing: 'Installing the search model runtime',
  loading: 'Search by meaning is getting ready',
  ready: 'Search by meaning is ready',
  unavailable: 'Search by meaning is unavailable',
} as const satisfies Record<MeaningSearchState, string>;

export type MeaningSearchTranslations = Record<typeof MEANING_SEARCH_STATE_WORDS[MeaningSearchState], string>;
export const KEYWORD_FALLBACK_NOTICE = 'This search used keyword matching.';

export function meaningSearchNotice({ state, indexed, total }: MeaningSearchProgress): string {
  const partial = indexed < total ? ` (${indexed.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} records indexed)` : '';
  return `${MEANING_SEARCH_STATE_WORDS[state]}${partial}.`;
}

export function meaningSearchResultNotice(progress: MeaningSearchProgress, keywordFallback: boolean): string {
  const notice = progress.state === 'ready' ? '' : meaningSearchNotice(progress);
  if (!keywordFallback) return notice;
  return `${notice ? notice + '\n' : ''}${KEYWORD_FALLBACK_NOTICE}`;
}
