
import { DEFAULT_SEARCH_RECENCY_WINDOW_MS } from '../../../shared/search-settings.js';
import type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult, SearchOptions, DateRange } from '../../sqlite/types.js';
import type { DocKind } from '../../vector/doc-kind.js';

export type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult, SearchOptions, DateRange };

// The settings parsers live in src/shared so the viewer's settings schema can use them without importing worker code.
export { parseSearchMaxDistance, parseSearchRecencyWindowMs } from '../../../shared/search-settings.js';

export const SEARCH_CONSTANTS = {
  RECENCY_WINDOW_MS: DEFAULT_SEARCH_RECENCY_WINDOW_MS,
  DEFAULT_LIMIT: 20,
  // Semantic rows of each kind that vote in a relevance search, and the pool a
  // date-ordered search sorts: as many as the keyword leg votes with. A deeper
  // relevance page reads to its end; a deeper date page doubles the pool.
  SEMANTIC_LEG_CANDIDATES: 100,
  // Keyword (FTS5) rows a relevance search fuses with the semantic ones, at
  // least: the server's HYBRID_LEG_CANDIDATES. A deeper page reads to its end.
  KEYWORD_LEG_CANDIDATES: 100
} as const;

export function acceptsSemanticDistance(distance: unknown, maxDistance: number): boolean {
  return maxDistance === Infinity
    || (typeof distance === 'number' && Number.isFinite(distance) && distance <= maxDistance);
}

export const SEARCH_CATEGORIES = ['observations', 'sessions', 'prompts'] as const;

export type SearchCategory = typeof SEARCH_CATEGORIES[number];

export const SEARCH_CATEGORY_KIND: Record<SearchCategory, DocKind> = {
  observations: 'observation', sessions: 'summary', prompts: 'prompt',
};

export const SEARCH_FALLBACK_REASONS = ['none', 'vector_off', 'vector_unavailable', 'vector_timeout', 'vector_zero_results'] as const;
export type SearchFallbackReason = typeof SEARCH_FALLBACK_REASONS[number];

export type SearchSelection = SearchCategory | SearchCategory[] | 'all';

export function isCategoryRequested(
  searchType: SearchSelection | undefined,
  category: SearchCategory
): boolean {
  return !searchType || searchType === 'all' || (Array.isArray(searchType) ? searchType.includes(category) : searchType === category);
}

export type SearchResult = ObservationSearchResult | SessionSummarySearchResult | UserPromptSearchResult;

export interface SearchResults {
  observations: ObservationSearchResult[];
  sessions: SessionSummarySearchResult[];
  prompts: UserPromptSearchResult[];
}

export interface ExtendedSearchOptions extends SearchOptions {
  searchType?: SearchSelection;
  obsType?: string | string[];
  concepts?: string | string[];
  files?: string | string[];
  format?: 'text' | 'json';
  /**
   * Skip the implicit 90-day window semantic results get when no dateRange is given. Corpus
   * builds set it: a corpus is defined by its stored filter, so a date-less corpus must not
   * lose everything older than 90 days each time it is rebuilt.
   */
  ignoreDefaultRecencyWindow?: boolean;
}

export type SearchStrategyHint = 'vector' | 'sqlite' | 'hybrid' | 'auto';

export interface StrategySearchOptions extends ExtendedSearchOptions {
  query?: string;
  strategyHint?: SearchStrategyHint;
}

export interface StrategySearchResult {
  results: SearchResults;
  usedVector: boolean;
  strategy: SearchStrategyHint;
  /** Search by meaning could not answer, or found nothing, and keyword matches answered instead. */
  keywordFallback?: boolean;
  /** Relevance candidates beyond the fixed voting prefix, appended after keyword matches. */
  semanticContinuation?: SearchResults;
  /** The index does not hold every record yet; keyword hits may fill a page's remaining slots. */
  semanticIncomplete?: boolean;
  /** Categories whose keyword leg FTS5 widened from every query word to any one word. */
  keywordWidened?: Partial<Record<SearchCategory, boolean>>;
  /** Per-project decision orders identified while ranking the observation keyword hits. */
  decisionChains?: number[][];
  /** Cosine distances (1 - similarity) per document ID for hits accepted by the vector leg. */
  semanticDistances?: Record<SearchCategory, Map<number, number>>;
  /** Document IDs matched by the FTS5 keyword leg, used for opt-in score attribution. */
  keywordMatchIds?: Record<SearchCategory, Set<number>>;
}

export interface CombinedResult {
  type: 'observation' | 'session' | 'prompt';
  data: SearchResult;
  epoch: number;
  created_at: string;
}
