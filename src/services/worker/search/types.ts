
import { DEFAULT_SEARCH_RECENCY_WINDOW_MS } from '../../../shared/search-settings.js';
import type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult, SearchOptions, DateRange } from '../../sqlite/types.js';

export type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult, SearchOptions, DateRange };

// The settings parsers live in src/shared so the viewer's settings schema can use them without importing worker code.
export { parseSearchMaxDistance, parseSearchRecencyWindowMs } from '../../../shared/search-settings.js';

export const SEARCH_CONSTANTS = {
  RECENCY_WINDOW_MS: DEFAULT_SEARCH_RECENCY_WINDOW_MS,
  DEFAULT_LIMIT: 20,
  CHROMA_BATCH_SIZE: 100,
  // Keyword (FTS5) rows a relevance search fuses with Chroma's, at least: the
  // server's HYBRID_LEG_CANDIDATES. A deeper page reads to its end.
  KEYWORD_LEG_CANDIDATES: 100
} as const;

export function acceptsSemanticDistance(distance: unknown, maxDistance: number): boolean {
  return maxDistance === Infinity
    || (typeof distance === 'number' && Number.isFinite(distance) && distance <= maxDistance);
}

export type ChromaDocType = 'observation' | 'session_summary' | 'user_prompt';

export const SEARCH_CATEGORIES = ['observations', 'sessions', 'prompts'] as const;

export type SearchCategory = typeof SEARCH_CATEGORIES[number];

export type SearchSelection = SearchCategory | SearchCategory[] | 'all';

export function isCategoryRequested(
  searchType: SearchSelection | undefined,
  category: SearchCategory
): boolean {
  return !searchType || searchType === 'all' || (Array.isArray(searchType) ? searchType.includes(category) : searchType === category);
}

/** Scope the candidate budget to the selected document categories. */
export function buildCategoryWhereFilter(searchType: SearchSelection | undefined): Record<string, unknown> | undefined {
  if (!searchType || searchType === 'all') return undefined;
  const docTypes: Record<SearchCategory, ChromaDocType> = {
    observations: 'observation', sessions: 'session_summary', prompts: 'user_prompt'
  };
  const selected = Array.isArray(searchType) ? [...new Set(searchType)] : [searchType];
  return { doc_type: selected.length === 1 ? docTypes[selected[0]] : { $in: selected.map(category => docTypes[category]) } };
}

export interface ChromaMetadata {
  sqlite_id: number;
  doc_type: ChromaDocType;
  memory_session_id: string;
  project: string;
  platform_source?: string;
  created_at_epoch: number;
  type?: string;
  title?: string;
  subtitle?: string;
  concepts?: string;
  files_read?: string;
  files_modified?: string;
  field_type?: string;
  prompt_number?: number;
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
   * Skip the implicit 90-day window Chroma results get when no dateRange is given. Corpus
   * builds set it: a corpus is defined by its stored filter, so a date-less corpus must not
   * lose everything older than 90 days each time it is rebuilt.
   */
  ignoreDefaultRecencyWindow?: boolean;
  /**
   * Return every row hydrated from the Chroma windows already read, in Chroma's
   * order, not only the requested page. Relevance search fuses this window
   * with the keyword rows, so the fused order does not depend on the page and
   * costs no further Chroma reads.
   */
  keepCandidateWindow?: boolean;
  /** Freeze semantic votes on one bounded prefix; larger generic pages can continue beyond it. */
  fixedCandidateWindow?: boolean;
}

export type SearchStrategyHint = 'chroma' | 'sqlite' | 'hybrid' | 'auto';

export interface StrategySearchOptions extends ExtendedSearchOptions {
  query?: string;
  strategyHint?: SearchStrategyHint;
}

export interface StrategySearchResult {
  results: SearchResults;
  usedChroma: boolean;
  strategy: SearchStrategyHint;
  /** Generic relevance candidates beyond the fixed voting prefix, appended after keyword matches. */
  semanticContinuation?: SearchResults;
  /** The bounded semantic prefix was insufficient; keyword hits may fill its remaining slots. */
  semanticBudgetReached?: boolean;
}

export interface CombinedResult {
  type: 'observation' | 'session' | 'prompt';
  data: SearchResult;
  epoch: number;
  created_at: string;
}
