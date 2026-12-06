import { SessionSearch } from '../../sqlite/SessionSearch.js';
import { SessionStore } from '../../sqlite/SessionStore.js';
import type { DocKind } from '../../vector/doc-kind.js';
import { DEFAULT_SEMANTIC_PAGE_END, semanticPageCandidateCount, type VectorSearchHit, type VectorSearchSource } from './strategies/VectorSearchStrategy.js';
import { SQLiteSearchStrategy } from './strategies/SQLiteSearchStrategy.js';
import { HybridSearchStrategy } from './strategies/HybridSearchStrategy.js';

import type {
  StrategySearchOptions,
  StrategySearchResult,
  ObservationSearchResult,
  RankedSearchResults,
  SearchResults,
  SearchCategory
} from './types.js';
import { SEARCH_CATEGORIES, SEARCH_CATEGORY_KIND, SEARCH_CONSTANTS, acceptsSemanticDistance, isCategoryRequested, vectorCandidateCount } from './types.js';
import { MeaningSearchUnavailableError } from './errors.js';
import { projectReadKeysFor } from './project-where-filter.js';
import { AppError } from '../../server/ErrorHandler.js';
import { logger } from '../../../utils/logger.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { resolveDateBound } from '../../../shared/date-bounds.js';
import { fuseByReciprocalRank } from '../../../shared/reciprocal-rank-fusion.js';

interface NormalizedParams extends StrategySearchOptions {
  concepts?: string[];
  files?: string[];
  obsType?: string[];
}

type RankedVectorResult = StrategySearchResult<RankedSearchResults> & {
  omittedLimitCounts?: Record<DocKind, number>;
};

const OMITTED_LIMIT_MAX_CANDIDATES = 1600;

/** Apply Chroma's shared 100..1600 window to the local ranked documents. */
function omittedLimitCounts(hits: VectorSearchHit[], results: RankedSearchResults, kinds: DocKind[]): Record<DocKind, number> {
  const counts = { observation: 0, summary: 0, prompt: 0 };
  const seen = { ...counts };
  const prefix: VectorSearchHit[] = [];
  for (const hit of hits) {
    seen[hit.kind]++;
    if (seen[hit.kind] <= OMITTED_LIMIT_MAX_CANDIDATES) prefix.push(hit);
  }
  prefix.sort((a, b) => b.similarity - a.similarity || b.id - a.id);
  // Results keep hit order, so every id in prefix is within each list's first 1600 rows.
  const accepted = {
    observation: new Set(results.observations.map(row => row.id)),
    summary: new Set(results.sessions.map(row => row.id)),
    prompt: new Set(results.prompts.map(row => row.id)),
  };
  let start = 0;
  for (let window = DEFAULT_SEMANTIC_PAGE_END; window <= OMITTED_LIMIT_MAX_CANDIDATES; window *= 2) {
    for (; start < Math.min(window, prefix.length); start++) {
      const { kind, id } = prefix[start];
      if (accepted[kind].has(id)) counts[kind]++;
    }
    if (start === prefix.length || kinds.every(kind => counts[kind] >= DEFAULT_SEMANTIC_PAGE_END)) break;
  }
  return counts;
}

function copyCategory<K extends SearchCategory>(
  target: SearchResults,
  source: SearchResults,
  category: K
): void {
  target[category] = source[category];
}

interface SearchRequestInput {
  query?: unknown;
  project?: unknown;
  platformSource?: unknown;
  dateRange?: { start?: unknown; end?: unknown } | null;
  obsType?: unknown;
  concepts?: unknown;
  files?: unknown;
}

function isPresent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== '';
}

/**
 * Request-boundary check for search: a request needs query text or at least one row filter.
 * Each SessionSearch leg returns [] when none of the filters apply to it (so an obs_type-only
 * search is not rejected by the sessions and prompts legs), which means an empty request would
 * otherwise come back as a silent zero-result success instead of a 400.
 * A document category (`type: 'observations'`) selects what to search, not which rows, so it
 * does not count as a filter.
 */
export function assertSearchHasQueryOrFilter(input: SearchRequestInput): void {
  const hasDateRange = !!input.dateRange && (isPresent(input.dateRange.start) || isPresent(input.dateRange.end));
  const hasFilter = hasDateRange
    || [input.project, input.platformSource, input.obsType, input.concepts, input.files].some(isPresent);
  if (!isPresent(input.query) && !hasFilter) {
    throw new AppError('Either query or filters required for search', 400, 'INVALID_SEARCH_REQUEST');
  }
}

export class SearchOrchestrator {
  private sqliteStrategy: SQLiteSearchStrategy;
  private hybridStrategy: HybridSearchStrategy | null = null;

  constructor(
    private sessionSearch: SessionSearch,
    private sessionStore: SessionStore,
    private vectorSearch: VectorSearchSource | null,
    /**
     * Implicit window, in milliseconds, that date-less semantic searches
     * apply (CLAUDE_MEM_SEARCH_RECENCY_DAYS). Corpus builds bypass it per request.
     */
    private defaultRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS,
    private maxDistance: number = Infinity
  ) {
    this.sqliteStrategy = new SQLiteSearchStrategy(sessionSearch);

    if (vectorSearch) {
      this.hybridStrategy = new HybridSearchStrategy(vectorSearch, sessionStore, sessionSearch, maxDistance);
    }
  }

  async search(args: any, { unpaged = false } = {}): Promise<StrategySearchResult> {
    const options = this.normalizeParams(args);
    assertSearchHasQueryOrFilter(options);

    return await this.executeWithFallback(options, unpaged);
  }

  /** Shared semantic candidate selection; callers retain their own fallback/formatting. */
  async searchVector(options: StrategySearchOptions, settings?: { unpaged?: boolean }): Promise<StrategySearchResult>;
  async searchVector(options: StrategySearchOptions, settings: { projection: 'rank'; unpaged?: boolean; keepSemanticWindow?: boolean }): Promise<RankedVectorResult>;
  async searchVector(
    options: StrategySearchOptions,
    { unpaged = false, projection, keepSemanticWindow = false }: { unpaged?: boolean; projection?: 'rank'; keepSemanticWindow?: boolean } = {},
  ): Promise<RankedVectorResult> {
    if (!this.vectorSearch) throw new MeaningSearchUnavailableError('Search by meaning is off');
    const {
      query, searchType, obsType, concepts, files, project, projects, platformSource,
      orderBy = 'date_desc', ignoreDefaultRecencyWindow,
    } = options;
    const offset = Number(options.offset ?? 0);
    const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const dateRange = options.dateRange ?? (!ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
      ? { start: Date.now() - this.defaultRecencyWindowMs } : undefined);
    const sqlOptions = { project, projects: readKeys, platformSource, orderBy };
    const observationFilters = { type: obsType, concepts, files };
    const kinds = SEARCH_CATEGORIES.filter(category => isCategoryRequested(searchType, category))
      .map(category => SEARCH_CATEGORY_KIND[category]);
    const allowedIds = new Map<DocKind, { has(id: number): boolean }>();
    for (const kind of kinds) {
      const ids = this.sessionSearch.getVectorScopeIds(kind, { ...sqlOptions, dateRange, ...observationFilters });
      if (ids) allowedIds.set(kind, ids);
    }
    // Select by similarity before applying date order or reciprocal rank fusion.
    const pageEnd = offset + limit;
    let candidateCount: number;
    if (projection === 'rank') {
      candidateCount = semanticPageCandidateCount(Math.max(DEFAULT_SEMANTIC_PAGE_END, pageEnd));
    } else if (!unpaged && orderBy !== 'relevance') {
      candidateCount = semanticPageCandidateCount(pageEnd);
    } else {
      candidateCount = vectorCandidateCount(offset, limit);
    }
    const hits = query
      ? await this.vectorSearch.searchByMeaning(query, { kinds, allowedIds }, candidateCount)
      : [];
    const ids: Record<DocKind, number[]> = { observation: [], summary: [], prompt: [] };
    for (const hit of hits) {
      if (kinds.includes(hit.kind) && (allowedIds.get(hit.kind)?.has(hit.id) ?? true)
        && acceptsSemanticDistance(hit.distance, this.maxDistance)) ids[hit.kind].push(hit.id);
    }
    const { start, end: dateEnd } = dateRange ?? {};
    const startEpoch = start != null && start !== '' ? resolveDateBound(start, 'start') : undefined;
    const endEpoch = dateEnd != null && dateEnd !== '' ? resolveDateBound(dateEnd, 'end') : undefined;
    // Cloud Sync may change dates while the query embedding is in flight.
    const acceptsDate = ({ created_at_epoch: epoch }: { created_at_epoch: number }) =>
      (startEpoch === undefined || (epoch != null && epoch >= startEpoch))
      && (endEpoch === undefined || (epoch != null && epoch <= endEpoch));
    const end = projection === 'rank' ? undefined : pageEnd;
    const hydration = {
      ...sqlOptions,
      ...(projection && { projection }),
      ...(startEpoch !== undefined || endEpoch !== undefined ? { createdAt: { start: startEpoch, end: endEpoch } } : {}),
      // SQLite orders and filters before reading the page's content.
      ...(end !== undefined && Number.isSafeInteger(end) && end > 0 && { limit: end }),
    };
    const results: RankedSearchResults = {
      observations: ids.observation.length ? this.sessionStore
        .getObservationsByIds(ids.observation, { ...hydration, ...observationFilters }).filter(acceptsDate).slice(offset, end) : [],
      sessions: ids.summary.length ? this.sessionStore.getSessionSummariesByIds(
        ids.summary, { ...hydration, ...(files?.length && { files }) },
      ).filter(acceptsDate).slice(offset, end) : [],
      prompts: ids.prompt.length ? this.sessionStore.getUserPromptsByIds(ids.prompt, hydration).filter(acceptsDate).slice(offset, end) : [],
    };
    return {
      results,
      usedVector: true,
      strategy: 'vector',
      ...(keepSemanticWindow && { omittedLimitCounts: omittedLimitCounts(hits, results, kinds) }),
    };
  }

  private async executeWithFallback(
    options: NormalizedParams,
    unpaged: boolean,
  ): Promise<StrategySearchResult> {
    // Both legs resolve the same one-hop project scope.
    const readKeys = projectReadKeysFor(this.sessionStore, options.project, options.projects);
    const sqliteOptions = { ...options, projects: readKeys.length > 0 ? readKeys : undefined };
    if (!options.query) {
      logger.debug('SEARCH', 'Orchestrator: Filter-only query, using SQLite', {});
      return await this.sqliteStrategy.search(sqliteOptions);
    }

    if (this.vectorSearch) {
      // Supplement genuinely empty categories before paging; an exhausted
      // semantic page must not switch to a different keyword result set.
      const offset = Number(options.offset ?? 0);
      const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
      const candidateOptions = { ...options, offset: 0, limit: offset + limit };
      let vectorResult: StrategySearchResult;
      try {
        if (options.orderBy === 'relevance') {
          return await this.searchRelevance({ ...sqliteOptions, limit, offset }, { originalProjects: options.projects });
        }
        vectorResult = await this.searchVector(candidateOptions, { unpaged });
      } catch (error) {
        if (unpaged || !(error instanceof MeaningSearchUnavailableError)) throw error;
        logger.debug('SEARCH', 'Search by meaning unavailable for this query', { timedOut: error.timedOut });
        return { ...await this.sqliteStrategy.search(sqliteOptions), keywordFallback: true };
      }
      const pageOptions = { ...sqliteOptions, offset: 0, limit: offset + limit };
      const supplemented = await this.supplementEmptyCategories(pageOptions, vectorResult);
      return {
        ...supplemented,
        results: {
          observations: supplemented.results.observations.slice(offset, offset + limit),
          sessions: supplemented.results.sessions.slice(offset, offset + limit),
          prompts: supplemented.results.prompts.slice(offset, offset + limit),
        },
      };
    }

    return await this.sqliteStrategy.search(sqliteOptions);
  }

  async searchRelevance(
    options: StrategySearchOptions,
    { originalProjects, keywordRecencyWindow = false, keepSemanticWindow = false }:
      { originalProjects?: string[]; keywordRecencyWindow?: boolean; keepSemanticWindow?: boolean },
  ): Promise<StrategySearchResult> {
    const offset = Number(options.offset ?? 0);
    const pageEnd = offset + Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const { results: semantic, omittedLimitCounts: windowCounts } = await this.searchVector({
      ...options, projects: originalProjects, orderBy: 'relevance', offset: 0,
      limit: pageEnd,
    }, { projection: 'rank', keepSemanticWindow });
    // Typed search keeps all-history keyword matches. Prompt injection uses
    // the same implicit recency window for both legs.
    const dateRange = keywordRecencyWindow && !options.dateRange
      && !options.ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
      ? { start: Date.now() - this.defaultRecencyWindowMs } : options.dateRange;
    const keyword = this.sqliteStrategy.searchRanks({
      ...options, dateRange, orderBy: 'relevance', offset: 0,
      limit: Math.max(SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES, pageEnd),
    });
    const pageIds = (category: SearchCategory): number[] => {
      const ranks = semantic[category];
      const windowSize = windowCounts?.[SEARCH_CATEGORY_KIND[category]] ?? ranks.length;
      const end = windowCounts ? Math.max(pageEnd, windowSize) : pageEnd;
      const window = windowSize < ranks.length ? ranks.slice(0, windowSize) : ranks;
      let page = fuseByReciprocalRank([window, keyword[category]]).slice(offset, end);
      // A deep offset can exhaust Chroma's window even with more local matches.
      if (offset > 0 && page.length === 0 && windowSize < ranks.length) {
        page = fuseByReciprocalRank([ranks, keyword[category]]).slice(offset, end);
      }
      return page.map(row => row.id);
    };
    const observations = pageIds('observations');
    const sessions = pageIds('sessions');
    const prompts = pageIds('prompts');
    const { project, projects, platformSource } = options;
    const scope = { project, projects, platformSource, orderBy: 'relevance' as const };
    const keywordRows = SEARCH_CATEGORIES.some(category => keyword[category].length > 0);
    const semanticRows = SEARCH_CATEGORIES.some(category => semantic[category].length > 0);
    return {
      results: {
        observations: observations.length ? this.sessionStore.getObservationsByIds(observations, scope) : [],
        sessions: sessions.length ? this.sessionStore.getSessionSummariesByIds(sessions, scope) : [],
        prompts: prompts.length ? this.sessionStore.getUserPromptsByIds(prompts, scope) : [],
      },
      usedVector: true,
      strategy: !semanticRows ? 'sqlite' : !keywordRows ? 'vector' : 'hybrid',
    };
  }

  /**
   * Date order: refill empty vector categories with keyword matches.
   * Preserve the existing all-history keyword fallback.
   */
  async supplementEmptyCategories(
    options: StrategySearchOptions,
    vectorResult: StrategySearchResult
  ): Promise<StrategySearchResult> {
    const requestedCategories = SEARCH_CATEGORIES
      .filter(category => isCategoryRequested(options.searchType, category));
    const emptyCategories = requestedCategories
      .filter(category => vectorResult.results[category].length === 0);
    if (emptyCategories.length === 0) return vectorResult;

    if (emptyCategories.length === requestedCategories.length) {
      return { ...await this.sqliteStrategy.search(options), keywordFallback: true };
    }

    const mergedResults: SearchResults = { ...vectorResult.results };
    let supplemented = false;
    for (const category of emptyCategories) {
      const sqliteResult = await this.sqliteStrategy.search({ ...options, searchType: category });
      if (sqliteResult.results[category].length > 0) {
        copyCategory(mergedResults, sqliteResult.results, category);
        supplemented = true;
      }
    }

    return supplemented
      ? { results: mergedResults, usedVector: true, strategy: 'hybrid' }
      : vectorResult;
  }

  async findByFile(filePath: string, args: any): Promise<{
    observations: ObservationSearchResult[];
    sessions: any[];
    usedVector: boolean;
    keywordFallback?: boolean;
  }> {
    const options = this.normalizeParams(args);

    if (this.hybridStrategy) {
      return await this.hybridStrategy.findByFile(filePath, options);
    }

    // Both strategies resolve the same project aliases for file lookups.
    const readKeys = projectReadKeysFor(this.sessionStore, options.project, options.projects);
    const results = this.sqliteStrategy.findByFile(filePath, {
      ...options,
      projects: readKeys.length > 0 ? readKeys : undefined,
    });
    return { ...results, usedVector: false };
  }

  private normalizeParams(args: any): NormalizedParams {
    const normalized: any = { ...args };

    if (normalized.concepts && typeof normalized.concepts === 'string') {
      normalized.concepts = normalized.concepts.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.files && typeof normalized.files === 'string') {
      normalized.files = normalized.files.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.obs_type && typeof normalized.obs_type === 'string') {
      normalized.obsType = normalized.obs_type.split(',').map((s: string) => s.trim()).filter(Boolean);
      delete normalized.obs_type;
    }

    if (normalized.type && typeof normalized.type === 'string' && normalized.type.includes(',')) {
      normalized.type = normalized.type.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (normalized.type && !normalized.searchType) {
      const categories = Array.isArray(normalized.type) ? normalized.type : [normalized.type];
      if (categories.length > 0 && categories.every((category: string) => SEARCH_CATEGORIES.includes(category as SearchCategory))) {
        normalized.searchType = normalized.type;
        delete normalized.type;
      }
    }

    const dateStart = normalized.dateStart ?? normalized.date_start ?? normalized.date_from;
    const dateEnd = normalized.dateEnd ?? normalized.date_end ?? normalized.date_to;
    if (dateStart || dateEnd) {
      normalized.dateRange = {
        start: dateStart,
        end: dateEnd
      };
    }
    delete normalized.dateStart;
    delete normalized.dateEnd;
    delete normalized.date_start;
    delete normalized.date_end;
    delete normalized.date_from;
    delete normalized.date_to;

    if (normalized.isFolder === 'true') {
      normalized.isFolder = true;
    } else if (normalized.isFolder === 'false') {
      normalized.isFolder = false;
    }

    const rawPlatformSource = normalized.platformSource ?? normalized.platform_source;
    if (typeof rawPlatformSource === 'string' && rawPlatformSource.trim()) {
      normalized.platformSource = normalizePlatformSource(rawPlatformSource);
    } else {
      delete normalized.platformSource;
    }
    delete normalized.platform_source;

    return normalized;
  }
}
