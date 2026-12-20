import { SessionSearch } from '../../sqlite/SessionSearch.js';
import { SessionStore } from '../../sqlite/SessionStore.js';
import type { DocKind } from '../../vector/doc-kind.js';
import type { VectorSearchHit, VectorSearchSource } from './strategies/VectorSearchStrategy.js';
import { SQLiteSearchStrategy, type KeywordSearchReader } from './strategies/SQLiteSearchStrategy.js';
import { HybridSearchStrategy } from './strategies/HybridSearchStrategy.js';

import type {
  StrategySearchOptions,
  StrategySearchResult,
  ObservationSearchResult,
  SearchResults,
  SearchCategory
} from './types.js';
import { SEARCH_CATEGORIES, SEARCH_CATEGORY_KIND, SEARCH_CONSTANTS, acceptsSemanticDistance, isCategoryRequested } from './types.js';
import { MeaningSearchUnavailableError } from './errors.js';
import { projectReadKeysFor, requestedSearchProjects } from './project-where-filter.js';
import { AppError } from '../../server/ErrorHandler.js';
import { logger } from '../../../utils/logger.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { fuseByReciprocalRank } from '../../../shared/reciprocal-rank-fusion.js';
import { epochMs } from '../../../shared/epoch-ms.js';
import { resolveDateBound } from '../../../shared/date-bounds.js';

interface NormalizedParams extends StrategySearchOptions {
  concepts?: string[];
  files?: string[];
  obsType?: string[];
}

// One SQL statement binds one parameter per id, and SQLite caps those.
const HYDRATION_BATCH_SIZE = 500;

function hydrateInBatches<T>(ids: number[], read: (batch: number[]) => T[]): T[] {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += HYDRATION_BATCH_SIZE) {
    for (const row of read(ids.slice(start, start + HYDRATION_BATCH_SIZE))) rows.push(row);
  }
  return rows;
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
  hasToolError?: unknown;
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
    || input.hasToolError === true
    || [input.project, input.platformSource, input.obsType, input.concepts, input.files].some(isPresent);
  if (!isPresent(input.query) && !hasFilter) {
    throw new AppError('Either query or filters required for search', 400, 'INVALID_SEARCH_REQUEST');
  }
}

function takeTurns<T>(first: T[], second: T[]): T[] {
  return Array.from({ length: Math.max(first.length, second.length) },
    (_, index) => [...first.slice(index, index + 1), ...second.slice(index, index + 1)]).flat();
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
     * apply (CLAUDE_MEM_SEARCH_RECENCY_DAYS); 0 disables it. Corpus builds
     * bypass it per request via `ignoreDefaultRecencyWindow`.
     */
    private defaultRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS,
    private maxDistance: number = Infinity,
    keywordReader: KeywordSearchReader | null = null,
    /**
     * Hybrid fusion on by default (CLAUDE_MEM_SEARCH_HYBRID_FUSION). Off,
     * relevance order ranks each category by meaning alone; the keyword leg
     * keeps its other roles (keyword-only search, empty-category refill and
     * the zero-result fallback in `fuseWithKeywordMatches`).
     */
    private hybridFusion: boolean = true
  ) {
    this.sqliteStrategy = new SQLiteSearchStrategy(sessionSearch, keywordReader);

    if (vectorSearch) {
      this.hybridStrategy = new HybridSearchStrategy(vectorSearch, sessionStore, sessionSearch, maxDistance);
    }
  }

  /** `unpaged` is for corpus builds: they need search by meaning, and fail rather than store keyword matches. */
  async search(args: any, { unpaged = false } = {}): Promise<StrategySearchResult> {
    const options = this.normalizeParams(args);
    assertSearchHasQueryOrFilter(options);

    return await this.executeWithFallback(options, unpaged);
  }

  /**
   * Shared semantic candidate selection; callers retain their own fallback and formatting.
   *
   * The index ranks every row the request's filters admit, so the requested
   * rows are exact and need no widening. In relevance order the first
   * SEMANTIC_LEG_CANDIDATES rows of each kind are `results`, the fixed set that
   * votes in the fusion, and the rows after them up to the page end are
   * `semanticContinuation`, so a deeper page never reorders an earlier one. In
   * date order the pool is sorted by date and paged; it doubles, as the Chroma
   * search's did, so pages that share a pool never repeat or skip a row.
   *
   * Throws MeaningSearchUnavailableError when the index or the model cannot
   * answer, or cannot answer before `deadlineMs`.
   */
  async searchVector(options: StrategySearchOptions, { deadlineMs }: { deadlineMs?: number } = {}): Promise<StrategySearchResult> {
    if (!this.vectorSearch) throw new MeaningSearchUnavailableError('Search by meaning is off');
    const {
      query, searchType, obsType, concepts, files, hasToolError, viewerSearch = false,
      project, projects, platformSource, orderBy = 'date_desc', ignoreDefaultRecencyWindow,
    } = options;
    const offset = Number(options.offset ?? 0);
    const pageEnd = offset + Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    // The viewer lists a project's own rows; every other search also reads the projects merged into it.
    const scopeProjects = viewerSearch ? requestedSearchProjects(project, projects)
      : projectReadKeysFor(this.sessionStore, project, projects);
    const scope = {
      project, projects: scopeProjects.length > 0 ? scopeProjects : undefined, platformSource,
      ...(viewerSearch && { viewerSearch: true }),
      ...(options.branchScope && { branchScope: options.branchScope }),
    };
    const dateRange = options.dateRange ?? (!ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
      ? { start: Date.now() - this.defaultRecencyWindowMs } : undefined);
    const observationFilters = { type: obsType, concepts, files, ...(hasToolError === true && { hasToolError: true }) };
    // Only observations carry tool-error evidence.
    const kinds = SEARCH_CATEGORIES
      .filter(category => isCategoryRequested(searchType, category) && (category === 'observations' || !hasToolError))
      .map(category => SEARCH_CATEGORY_KIND[category]);

    const allowedIds = new Map<DocKind, { has(id: number): boolean }>();
    for (const kind of kinds) {
      const ids = await this.sessionSearch.getVectorScopeIds(kind, { ...scope, dateRange, ...observationFilters });
      if (ids) allowedIds.set(kind, ids);
    }
    const votes = SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES;
    let pool: number = votes;
    while (pool < pageEnd) pool = orderBy === 'relevance' ? pageEnd : pool * 2;
    const hits = query
      ? await this.vectorSearch.searchByMeaning(query, { kinds, allowedIds }, pool, deadlineMs)
      : [];
    // Reading summaries by id takes no file filter, so that one is asked for again.
    if (files?.length && allowedIds.has('summary')) {
      const current = await this.sessionSearch.getVectorScopeIds('summary', { ...scope, dateRange, files });
      if (current) allowedIds.set('summary', current);
    }
    const ids: Record<DocKind, number[]> = { observation: [], summary: [], prompt: [] };
    for (const hit of hits) {
      if (kinds.includes(hit.kind) && (allowedIds.get(hit.kind)?.has(hit.id) ?? true)
        && acceptsSemanticDistance(hit.distance, this.maxDistance)) ids[hit.kind].push(hit.id);
    }

    // Cloud Sync may change a row while the query is being embedded, so the
    // current row has to pass the same filters again.
    const readEpoch = epochMs;
    const { start, end } = dateRange ?? {};
    const startEpoch = start != null && start !== '' ? resolveDateBound(start, 'start') : undefined;
    const endEpoch = end != null && end !== '' ? resolveDateBound(end, 'end') : undefined;
    const acceptsDate = ({ created_at_epoch }: { created_at_epoch: number }) => {
      if (created_at_epoch == null) return false;
      const epoch = readEpoch(created_at_epoch);
      return (startEpoch === undefined || epoch >= startEpoch) && (endEpoch === undefined || epoch <= endEpoch);
    };
    const rowOptions = { ...scope, orderBy: 'relevance' as const };
    const hydrate = (from: number, to?: number): SearchResults => ({
      observations: hydrateInBatches(ids.observation.slice(from, to), batch => this.sessionStore
        .getObservationsByIds(batch, { ...rowOptions, ...observationFilters, omitMetadata: true })).filter(acceptsDate),
      sessions: hydrateInBatches(ids.summary.slice(from, to), batch => this.sessionStore
        .getSessionSummariesByIds(batch, rowOptions)).filter(acceptsDate),
      prompts: hydrateInBatches(ids.prompt.slice(from, to), batch => this.sessionStore
        .getUserPromptsByIds(batch, rowOptions)).filter(acceptsDate),
    });
    const { indexed, total, quarantined = 0 } = this.vectorSearch.status();
    const base = {
      usedVector: true, strategy: 'vector' as const,
      // A quarantined record stays out until its text is edited, so it does not keep the index "still being built".
      ...(indexed + quarantined < total && { semanticIncomplete: true }),
    };
    if (orderBy === 'relevance') {
      return {
        ...base,
        results: hydrate(0, votes),
        ...(kinds.some(kind => ids[kind].length > votes) && { semanticContinuation: hydrate(votes) }),
      };
    }
    const page = <T extends { id: number; created_at_epoch: number }>(rows: T[]): T[] => rows
      .sort((a, b) => orderBy === 'date_asc'
        ? readEpoch(a.created_at_epoch) - readEpoch(b.created_at_epoch) || a.id - b.id
        : readEpoch(b.created_at_epoch) - readEpoch(a.created_at_epoch) || b.id - a.id)
      .slice(offset, pageEnd);
    const rows = hydrate(0);
    return {
      ...base,
      results: { observations: page(rows.observations), sessions: page(rows.sessions), prompts: page(rows.prompts) },
    };
  }

  private async executeWithFallback(
    options: NormalizedParams,
    unpaged: boolean,
  ): Promise<StrategySearchResult> {
    // Resolve the same one-hop project scope as semantic search. Keep the
    // original options for searchVector, which performs its own single expansion.
    const readKeys = projectReadKeysFor(this.sessionStore, options.project, options.projects);
    const sqliteOptions = { ...options, projects: readKeys.length > 0 ? readKeys : undefined };
    if (!options.query) {
      logger.debug('SEARCH', 'Orchestrator: Filter-only query, using SQLite', {});
      return await this.sqliteStrategy.search(sqliteOptions);
    }

    if (this.vectorSearch) {
      logger.debug('SEARCH', 'Orchestrator: Searching by meaning', {});
      // Supplement genuinely empty categories before paging; an exhausted
      // semantic page must not switch to a different keyword result set.
      const offset = Number(options.offset ?? 0);
      const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
      let vectorResult: StrategySearchResult;
      try {
        vectorResult = await this.searchVector({ ...options, offset: 0, limit: offset + limit });
      } catch (error) {
        if (unpaged || !(error instanceof MeaningSearchUnavailableError)) throw error;
        logger.debug('SEARCH', 'Orchestrator: Search by meaning is unavailable for this query', { timedOut: error.timedOut });
        return { ...await this.sqliteStrategy.search(sqliteOptions), keywordFallback: true };
      }
      const pageOptions = { ...sqliteOptions, offset: 0, limit: offset + limit };
      const supplemented = options.orderBy === 'relevance'
        ? await this.fuseWithKeywordMatches(pageOptions, vectorResult)
        : await this.supplementEmptyCategories(pageOptions, vectorResult);
      return {
        ...supplemented,
        results: {
          observations: supplemented.results.observations.slice(offset, offset + limit),
          sessions: supplemented.results.sessions.slice(offset, offset + limit),
          prompts: supplemented.results.prompts.slice(offset, offset + limit),
        },
      };
    }

    // Search by meaning is turned off (CLAUDE_MEM_SEARCH_BY_MEANING=false).
    // Answer from SQLite/FTS5, as SearchManager.search() does, instead of an
    // empty result that reads as "no matches" (#4284). Knowledge corpus builds
    // with a query filter reach this path.
    logger.debug('SEARCH', 'Orchestrator: Search by meaning is off, using SQLite', {});
    return await this.sqliteStrategy.search(sqliteOptions);
  }

  /**
   * Relevance order: rank each requested category by reciprocal rank fusion of
   * the semantic rows and the keyword (FTS5) rows, as the server's hybrid search
   * does. A keyword match counts whether or not search by meaning ranked it, so
   * an exact identifier the embedding ranks badly still reaches the page
   * (#6539), and a category search by meaning left empty takes the keyword
   * order alone.
   *
   * Only the first 100 rows of each leg vote (SEMANTIC_LEG_CANDIDATES in
   * `searchVector`, KEYWORD_LEG_CANDIDATES here). The rows after them extend
   * the result without voting. So a row both legs rank just below a small page
   * still reaches it, and the fused order does not change with the page. The
   * keyword leg applies the row filters and an explicit date range.
   *
   * A typed search reads keyword matches of any age, as the keyword-only path
   * does. Per-prompt injection sets `keywordRecencyWindow`, so a row nobody
   * asked for keeps the semantic window. `keepSemanticWindow` is for a request
   * that omitted its limit: a category keeps at least as many rows as search by
   * meaning voted for it, which such a request has always received.
   *
   * Hybrid fusion off (CLAUDE_MEM_SEARCH_HYBRID_FUSION=false, #7538): when
   * search by meaning ranked at least one requested row, the keyword leg does
   * not vote and each category keeps the semantic order. Under RRF a row both
   * lists rank just below the winner outranks the winner, so a keyword list
   * holding only weak lexical overlaps demoted correct first hits on
   * paraphrase queries that the keyword leg itself did not rank. A meaning
   * search that matched nothing still falls through to the keyword order
   * below: that is the zero-result refill, not a vote.
   */
  async fuseWithKeywordMatches(
    options: StrategySearchOptions,
    vectorResult: StrategySearchResult,
    { keywordRecencyWindow = false, keepSemanticWindow = false }:
      { keywordRecencyWindow?: boolean; keepSemanticWindow?: boolean } = {}
  ): Promise<StrategySearchResult> {
    const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const semantic = vectorResult.results;
    const semanticFound = SEARCH_CATEGORIES.some(category => isCategoryRequested(options.searchType, category)
      && (semantic[category].length > 0 || (vectorResult.semanticContinuation?.[category].length ?? 0) > 0));
    if (!this.hybridFusion && semanticFound) {
      const fuse = <T extends { id: number; created_at_epoch: number }>(
        category: SearchCategory, semanticRows: T[], continuation: T[] = []
      ): T[] => {
        if (!isCategoryRequested(options.searchType, category)) return semanticRows;
        const end = keepSemanticWindow ? Math.max(limit, semanticRows.length) : limit;
        const seen = new Set<number>();
        return [...semanticRows, ...continuation].filter(row => {
          if (seen.has(row.id)) return false;
          seen.add(row.id);
          return true;
        }).slice(0, end);
      };
      return {
        results: {
          observations: fuse('observations', semantic.observations, vectorResult.semanticContinuation?.observations ?? []),
          sessions: fuse('sessions', semantic.sessions, vectorResult.semanticContinuation?.sessions ?? []),
          prompts: fuse('prompts', semantic.prompts, vectorResult.semanticContinuation?.prompts ?? []),
        },
        usedVector: true,
        strategy: 'vector',
        ...(vectorResult.semanticIncomplete && { semanticIncomplete: true }),
      };
    }
    const dateRange = keywordRecencyWindow && !options.dateRange
      && !options.ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
      ? { start: Date.now() - this.defaultRecencyWindowMs } : options.dateRange;
    const keyword = await this.sqliteStrategy.search({
      ...options, dateRange, orderBy: 'relevance', offset: 0,
      limit: Math.max(limit, SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES),
    });

    const fuse = <T extends { id: number; created_at_epoch: number }>(
      category: SearchCategory, semanticRows: T[], keywordRows: T[], continuation: T[] = []
    ): T[] => {
      if (!isCategoryRequested(options.searchType, category)) return semanticRows;
      const end = keepSemanticWindow ? Math.max(limit, semanticRows.length) : limit;
      // Freeze the ranks that vote in the fusion. Additional keyword rows can
      // extend the result without promoting any previous result across a page boundary.
      const window = SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES;
      const voters = keywordRows.slice(0, window);
      // While the index is being built, a record it does not hold yet cannot get
      // a vote by meaning and would fall behind every record that can. Until
      // then the two groups take turns, the one with the best keyword match first.
      const indexed = vectorResult.semanticIncomplete && semanticRows.length > 0
        ? this.vectorSearch?.indexedIds(SEARCH_CATEGORY_KIND[category], voters.map(row => row.id)) : undefined;
      const waiting = indexed ? voters.filter(row => !indexed.has(row.id)) : [];
      const fused = fuseByReciprocalRank([semanticRows, indexed ? voters.filter(row => indexed.has(row.id)) : voters]);
      const ranked = waiting[0] && waiting[0] === voters[0] ? takeTurns(waiting, fused) : takeTurns(fused, waiting);
      const seen = new Set<number>();
      // Read at least `end` keyword rows above. Until that leg is exhausted,
      // its union with the ranked prefix already fills the page, so semantic
      // continuation cannot precede keyword rows discovered by a later page.
      return [...ranked, ...keywordRows.slice(window), ...continuation].filter(row => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      }).slice(0, end);
    };
    const results: SearchResults = {
      observations: fuse('observations', semantic.observations, keyword.results.observations, vectorResult.semanticContinuation?.observations),
      sessions: fuse('sessions', semantic.sessions, keyword.results.sessions, vectorResult.semanticContinuation?.sessions),
      prompts: fuse('prompts', semantic.prompts, keyword.results.prompts, vectorResult.semanticContinuation?.prompts),
    };

    const requested = SEARCH_CATEGORIES.filter(category => isCategoryRequested(options.searchType, category));
    const keywordRows = requested.some(category => keyword.results[category].length > 0);
    return {
      results,
      usedVector: true,
      strategy: !keywordRows ? 'vector' : !semanticFound ? 'sqlite' : 'hybrid',
      ...(vectorResult.semanticIncomplete && { semanticIncomplete: true }),
    };
  }

  /**
   * Date order: the empty-category fallback policy, shared by this pipeline and SearchManager.search().
   * A requested category can come back empty even though SQLite would find rows: the index does
   * not hold them yet, or the default recency window or a distance cutoff dropped every hit. When
   * every requested category is empty, fall back to SQLite entirely; otherwise refill each empty
   * category from SQLite and keep the semantic results for the rest.
   * No recency window is applied on the SQLite side: an exact keyword hit older than 90 days
   * is the row this exists to surface, and the keyword-only path applies none either.
   * While the index is still being built, also fill partial pages without dropping their
   * semantic rows. These additions honor the active date window and row filters.
   */
  async supplementEmptyCategories(
    options: StrategySearchOptions,
    vectorResult: StrategySearchResult
  ): Promise<StrategySearchResult> {
    const requestedCategories = SEARCH_CATEGORIES
      .filter(category => isCategoryRequested(options.searchType, category));
    const limit = Number(options.limit ?? SEARCH_CONSTANTS.DEFAULT_LIMIT);
    const readEpoch = epochMs;
    const emptyCategories = requestedCategories
      .filter(category => vectorResult.results[category].length === 0);
    const refillCategories = requestedCategories.filter(category =>
      vectorResult.results[category].length === 0
      || (vectorResult.semanticIncomplete && vectorResult.results[category].length < limit));

    if (refillCategories.length === 0) {
      return vectorResult;
    }

    if (emptyCategories.length === requestedCategories.length) {
      logger.debug('SEARCH', 'Orchestrator: Search by meaning found nothing in any requested category; falling back to SQLite', {});
      return {
        ...await this.sqliteStrategy.search(options), keywordFallback: true,
        ...(vectorResult.semanticIncomplete && { semanticIncomplete: true }),
      };
    }

    logger.debug('SEARCH', 'Orchestrator: Supplementing semantic categories from SQLite', {
      categories: refillCategories.join(',')
    });

    const mergedResults: SearchResults = { ...vectorResult.results };
    let supplemented = false;
    for (const category of refillCategories) {
      const semanticRows = vectorResult.results[category];
      // Empty categories keep the existing all-history fallback. A partial
      // page must retain its active semantic date window.
      const dateRange = semanticRows.length > 0 && !options.dateRange
        && !options.ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0
        ? { start: Date.now() - this.defaultRecencyWindowMs } : options.dateRange;
      const sqliteResult = await this.sqliteStrategy.search({ ...options, dateRange, searchType: category });
      if (sqliteResult.results[category].length > 0) {
        if (semanticRows.length === 0) {
          copyCategory(mergedResults, sqliteResult.results, category);
        } else {
          const seen = new Set(semanticRows.map(row => row.id));
          const rows = [...semanticRows, ...sqliteResult.results[category].filter(row => {
            if (seen.has(row.id)) return false;
            seen.add(row.id);
            return true;
          })];
          const orderBy = options.orderBy ?? 'date_desc';
          if (orderBy === 'date_asc' || orderBy === 'date_desc') rows.sort((a, b) => orderBy === 'date_asc'
            ? readEpoch(a.created_at_epoch) - readEpoch(b.created_at_epoch) || a.id - b.id
            : readEpoch(b.created_at_epoch) - readEpoch(a.created_at_epoch) || b.id - a.id);
          // Each category owns a separate SQLite ID space.
          copyCategory(mergedResults, { ...mergedResults, [category]: rows.slice(0, limit) }, category);
        }
        supplemented = true;
      }
    }

    return supplemented
      ? {
          results: mergedResults, usedVector: true, strategy: 'hybrid',
          ...(vectorResult.semanticIncomplete && { semanticIncomplete: true }),
        }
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

    // The keys the hybrid strategy scopes its file lookup by, so turning
    // search by meaning off never changes which projects a file search reads.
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

    if (normalized.hasToolError === true || normalized.hasToolError === 'true') {
      normalized.hasToolError = true;
    } else {
      delete normalized.hasToolError;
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
