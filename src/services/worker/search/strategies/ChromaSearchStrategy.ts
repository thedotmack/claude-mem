
import {
  StrategySearchOptions,
  SearchSelection,
  SearchResults,
  SearchCategory,
  StrategySearchResult,
  SEARCH_CONSTANTS,
  acceptsSemanticDistance,
  isCategoryRequested,
  buildCategoryWhereFilter,
  ChromaMetadata,
  DateRange,
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult
} from '../types.js';
import { ChromaSync, type ChromaQueryProgress } from '../../../sync/ChromaSync.js';
import { getChromaSearchBudgetMs } from '../../../sync/chroma-search-budget.js';
import { SessionStore } from '../../../sqlite/SessionStore.js';
import { logger } from '../../../../utils/logger.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { resolveDateBound } from '../../../../shared/date-bounds.js';
import { epochMs } from '../../../../ui/epoch-ms.js';
import { buildProjectWhereFilter, projectReadKeysFor, requestedSearchProjects } from '../project-where-filter.js';
import { scopeRowIdsFor } from '../scope-row-ids.js';

const MAX_ADAPTIVE_CANDIDATES = 1600;

export class ChromaSearchStrategy {
  constructor(
    private chromaSync: ChromaSync,
    private sessionStore: SessionStore,
    /**
     * Implicit window, in milliseconds, that date-less searches apply to
     * Chroma matches (CLAUDE_MEM_SEARCH_RECENCY_DAYS). 0 disables it; an
     * explicit `dateRange` on a request always wins over it.
     */
    private defaultRecencyWindowMs: number = SEARCH_CONSTANTS.RECENCY_WINDOW_MS,
    private maxDistance: number = Infinity
  ) {}

  private emptyResult(strategy: 'chroma'): StrategySearchResult {
    return {
      results: { observations: [], sessions: [], prompts: [] },
      usedChroma: true,
      strategy
    };
  }

  async search(options: StrategySearchOptions, deadlineMs?: number): Promise<StrategySearchResult> {
    const {
      query,
      searchType = 'all',
      obsType,
      concepts,
      files,
      hasToolError,
      limit = SEARCH_CONSTANTS.DEFAULT_LIMIT,
      offset = 0,
      project,
      projects,
      platformSource,
      dateRange,
      orderBy = 'date_desc',
      ignoreDefaultRecencyWindow = false,
      keepCandidateWindow = false,
      fixedCandidateWindow = false,
      viewerSearch = false,
    } = options;

    if (!query) {
      return this.emptyResult('chroma');
    }

    const searchObservations = isCategoryRequested(searchType, 'observations');
    const searchSessions = !hasToolError && isCategoryRequested(searchType, 'sessions');
    const searchPrompts = !hasToolError && isCategoryRequested(searchType, 'prompts');

    // Chroma's metadata filter uses stored spellings. SQLite applies the
    // viewer's direct project scope to the current rows before paging.
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const whereFilter = this.buildWhereFilter(searchType, readKeys, platformSource);
    const candidateProjects = viewerSearch ? requestedSearchProjects(project, projects) : readKeys;

    logger.debug('SEARCH', 'ChromaSearchStrategy: Querying Chroma', { query, searchType });

    return await this.executeChromaSearch(query, whereFilter, {
      searchObservations, searchSessions, searchPrompts,
      obsType, concepts, files, hasToolError, orderBy, limit, offset, project,
      projects: candidateProjects.length > 0 ? candidateProjects : undefined,
      platformSource, dateRange, ignoreDefaultRecencyWindow, keepCandidateWindow, fixedCandidateWindow, viewerSearch,
    }, deadlineMs);
  }

  private async executeChromaSearch(
    query: string,
    whereFilter: Record<string, any> | undefined,
    options: {
      searchObservations: boolean;
      searchSessions: boolean;
      searchPrompts: boolean;
      obsType?: string | string[];
      concepts?: string | string[];
      files?: string | string[];
      hasToolError?: boolean;
      orderBy: 'relevance' | 'date_desc' | 'date_asc';
      limit: number;
      offset: number;
      project?: string;
      projects?: string[];
      platformSource?: string;
      dateRange?: DateRange;
      ignoreDefaultRecencyWindow: boolean;
      keepCandidateWindow: boolean;
      fixedCandidateWindow: boolean;
      viewerSearch: boolean;
    },
    deadlineMs?: number
  ): Promise<StrategySearchResult> {
    const offset = Number(options.offset);
    const limit = Number(options.limit);
    const requiredResults = offset + limit;
    // Reuse native observation search's finite 100..1600 windows (#4510):
    // at most ten transport calls / 13100 requested raw fragments. Explicit
    // larger budgets (e.g. corpus builds) retain their existing single window.
    const maxCandidates = Math.max(MAX_ADAPTIVE_CANDIDATES, requiredResults);
    // Ranked pages vote over the same bounded prefix of raw candidate ranks.
    // The viewer keeps its existing single 1,600-candidate window. Generic
    // searches vote over the first CHROMA_BATCH_SIZE ranks, the same size as
    // the keyword leg's vote (KEYWORD_LEG_CANDIDATES), and widen adaptively as
    // before; deeper ranks only extend the continuation, never the votes.
    // A 1,600-candidate first read pushed every project-filtered search off
    // ChromaSync's over-fetch fast path into Chroma's slow filtered query.
    const viewerWindow = options.fixedCandidateWindow && options.viewerSearch;
    const votingPrefix = viewerWindow ? MAX_ADAPTIVE_CANDIDATES : SEARCH_CONSTANTS.CHROMA_BATCH_SIZE;
    let candidateLimit: number = viewerWindow ? MAX_ADAPTIVE_CANDIDATES
      : requiredResults > MAX_ADAPTIVE_CANDIDATES ? requiredResults : SEARCH_CONSTANTS.CHROMA_BATCH_SIZE;
    const observationCache = new Map<number, ObservationSearchResult | undefined>();
    const sessionCache = new Map<number, SessionSummarySearchResult | undefined>();
    const promptCache = new Map<number, UserPromptSearchResult | undefined>();
    const readEpoch = options.viewerSearch ? epochMs : (epoch: number) => epoch;
    const acceptsDate = this.recencyFilter(options.dateRange, options.ignoreDefaultRecencyWindow, readEpoch);
    let results: SearchResults = { observations: [], sessions: [], prompts: [] };
    let semanticContinuation: SearchResults | undefined;
    let budgetReached = false;
    const sqlOptions = {
      orderBy: options.orderBy,
      project: options.project,
      projects: options.projects,
      platformSource: options.platformSource,
      ...(options.viewerSearch && { viewerSearch: true }),
    };
    const fallbackRowIds = scopeRowIdsFor(this.sessionStore, {
      observations: options.searchObservations,
      sessions: options.searchSessions,
      prompts: options.searchPrompts,
    }, sqlOptions);
    // Every widening step and filtered retry shares one deadline, so a slow
    // first read cannot leave a later one running past the caller's budget;
    // when it runs out, the search falls back to SQLite/FTS5 as a whole.
    const deadline = Math.min(deadlineMs ?? Infinity, Date.now() + getChromaSearchBudgetMs());

    const hydrate = (categorized: { obsIds: number[]; sessionIds: number[]; promptIds: number[] }): SearchResults => ({
      observations: this.hydrateCandidates(categorized.obsIds, observationCache, ids =>
        this.sessionStore.getObservationsByIds(ids, { ...sqlOptions, type: options.obsType, concepts: options.concepts, files: options.files, hasToolError: options.hasToolError, omitMetadata: true }), options.orderBy, acceptsDate, readEpoch),
      sessions: this.hydrateCandidates(categorized.sessionIds, sessionCache, ids =>
        this.sessionStore.getSessionSummariesByIds(ids, sqlOptions), options.orderBy, acceptsDate, readEpoch),
      prompts: this.hydrateCandidates(categorized.promptIds, promptCache, ids =>
        this.sessionStore.getUserPromptsByIds(ids, sqlOptions), options.orderBy, acceptsDate, readEpoch),
    });

    while (true) {
      const progress: ChromaQueryProgress = {};
      const chromaResults = await this.chromaSync.queryChroma(query, candidateLimit, whereFilter, progress, fallbackRowIds, deadline);
      // Partition the original candidate ranks before row filtering. Otherwise
      // later eligible rows could gain votes that earlier pages never saw.
      results = hydrate(this.categorizeByDocType(chromaResults, options, 0,
        options.fixedCandidateWindow ? votingPrefix : undefined));
      semanticContinuation = options.fixedCandidateWindow && candidateLimit > votingPrefix
        ? hydrate(this.categorizeByDocType(chromaResults, options, votingPrefix))
        : undefined;
      const found = (category: SearchCategory) => results[category].length + (semanticContinuation?.[category].length ?? 0);
      // Each requested category is paged independently. A full prompt page
      // cannot make a partial observation or summary page sufficient.
      const enoughResults = (!options.searchObservations || found('observations') >= requiredResults)
        && (!options.searchSessions || found('sessions') >= requiredResults)
        && (!options.searchPrompts || found('prompts') >= requiredResults);
      const exhausted = progress.exhausted ?? chromaResults.ids.length < candidateLimit;
      if (viewerWindow) {
        budgetReached = !exhausted;
        break;
      }
      if (enoughResults || exhausted) break;
      if (candidateLimit >= maxCandidates) {
        budgetReached = true;
        break;
      }
      candidateLimit = Math.min(candidateLimit * 2, maxCandidates);
    }

    const end = options.keepCandidateWindow || options.fixedCandidateWindow ? undefined : offset + limit;
    return {
      results: {
        observations: results.observations.slice(offset, end),
        sessions: results.sessions.slice(offset, end),
        prompts: results.prompts.slice(offset, end),
      },
      usedChroma: true,
      strategy: 'chroma',
      ...(semanticContinuation && { semanticContinuation }),
      ...(budgetReached && { semanticBudgetReached: true }),
    };
  }

  private hydrateCandidates<T extends { id: number; created_at_epoch: number }>(
    ids: number[],
    cache: Map<number, T | undefined>,
    hydrate: (ids: number[]) => T[],
    orderBy: 'relevance' | 'date_desc' | 'date_asc',
    acceptsDate: (row: T) => boolean,
    readEpoch: (epoch: number) => number,
  ): T[] {
    const unseen = ids.filter(id => !cache.has(id));
    for (let offset = 0; offset < unseen.length; offset += 500) {
      const batch = unseen.slice(offset, offset + 500);
      // Cache rejected IDs too. Repeated prefixes must not repeat native work.
      for (const id of batch) cache.set(id, undefined);
      // Sync can update SQLite before its Chroma metadata copy. Apply the
      // date window to the current row, before counting or paging survivors.
      for (const row of hydrate(batch)) if (acceptsDate(row)) cache.set(row.id, row);
    }
    const rows = ids.flatMap(id => {
      const row = cache.get(id);
      return row ? [row] : [];
    });
    if (orderBy !== 'relevance') rows.sort((a, b) => orderBy === 'date_asc'
      ? readEpoch(a.created_at_epoch) - readEpoch(b.created_at_epoch) || a.id - b.id
      : readEpoch(b.created_at_epoch) - readEpoch(a.created_at_epoch) || b.id - a.id);
    return rows;
  }

  private buildWhereFilter(searchType: SearchSelection, readKeys: string[], platformSource?: string): Record<string, any> | undefined {
    const filters: Array<Record<string, any>> = [];

    const categoryFilter = buildCategoryWhereFilter(searchType);
    if (categoryFilter) filters.push(categoryFilter);

    if (readKeys.length > 0) {
      filters.push(buildProjectWhereFilter(readKeys));
    }

    if (platformSource) {
      filters.push({ platform_source: normalizePlatformSource(platformSource) });
    }

    if (filters.length === 0) {
      return undefined;
    }
    if (filters.length === 1) {
      return filters[0];
    }
    return { $and: filters };
  }

  private recencyFilter(
    dateRange: DateRange | undefined,
    ignoreDefaultRecencyWindow: boolean,
    readEpoch: (epoch: number) => number = epoch => epoch,
  ): (row: { created_at_epoch: number }) => boolean {
    let startEpoch: number | undefined;
    let endEpoch: number | undefined;

    if (dateRange) {
      if (dateRange.start != null && dateRange.start !== '') {
        startEpoch = resolveDateBound(dateRange.start, 'start');
      }
      if (dateRange.end != null && dateRange.end !== '') {
        endEpoch = resolveDateBound(dateRange.end, 'end');
      }
    } else if (!ignoreDefaultRecencyWindow && this.defaultRecencyWindowMs > 0) {
      startEpoch = Date.now() - this.defaultRecencyWindowMs;
    }

    return row => {
      if (row.created_at_epoch == null) return false;
      const epoch = readEpoch(row.created_at_epoch);
      return (startEpoch === undefined || epoch >= startEpoch) && (endEpoch === undefined || epoch <= endEpoch);
    };
  }

  private categorizeByDocType(
    chromaResults: { ids: number[]; distances: number[]; metadatas: ChromaMetadata[] },
    options: {
      searchObservations: boolean;
      searchSessions: boolean;
      searchPrompts: boolean;
    },
    start = 0,
    end = chromaResults.ids.length,
  ): { obsIds: number[]; sessionIds: number[]; promptIds: number[] } {
    const obsIds: number[] = [];
    const sessionIds: number[] = [];
    const promptIds: number[] = [];

    // ChromaSync deduplicates by (document type, SQLite id) and returns
    // aligned arrays. IDs are table-local: an observation and a prompt can
    // both be id 1, so keying metadata by the numeric id loses one category.
    for (let index = start; index < Math.min(end, chromaResults.ids.length); index++) {
      const id = chromaResults.ids[index];
      if (!acceptsSemanticDistance(chromaResults.distances?.[index], this.maxDistance)) continue;
      const docType = chromaResults.metadatas[index]?.doc_type;
      if (docType === 'observation' && options.searchObservations) {
        obsIds.push(id);
      } else if (docType === 'session_summary' && options.searchSessions) {
        sessionIds.push(id);
      } else if (docType === 'user_prompt' && options.searchPrompts) {
        promptIds.push(id);
      }
    }

    return { obsIds, sessionIds, promptIds };
  }
}
