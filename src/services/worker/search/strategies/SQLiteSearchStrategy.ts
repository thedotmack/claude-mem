
import {
  StrategySearchOptions,
  StrategySearchResult,
  SEARCH_CONSTANTS,
  isCategoryRequested,
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult
} from '../types.js';
import { SessionSearch } from '../../../sqlite/SessionSearch.js';
import type { ContextReadWorkerClient } from '../../../context/ContextReadWorkerClient.js';
import { logger } from '../../../../utils/logger.js';

export class SQLiteSearchStrategy {
  constructor(
    private sessionSearch: SessionSearch,
    /**
     * Optional off-thread reader for the keyword legs. A text query's FTS5
     * match and its substring/any-term fallbacks do per-term work that grows
     * with the prompt length (#7019); inline, that blocks the worker's event
     * loop for the whole read, so /api/health stops answering and hooks
     * reclaim the worker. When a context reader is wired (the worker service
     * always has one), the legs run there under its deadline instead.
     * Filter-only reads stay inline: they are indexed lookups, not per-term
     * scans.
     */
    private contextReader: ContextReadWorkerClient | null = null
  ) {}

  async search(options: StrategySearchOptions): Promise<StrategySearchResult> {
    const {
      query,
      searchType = 'all',
      obsType,
      concepts,
      files,
      hasToolError,
      viewerSearch,
      limit = SEARCH_CONSTANTS.DEFAULT_LIMIT,
      offset = 0,
      project,
      projects,
      platformSource,
      dateRange,
      orderBy = 'date_desc'
    } = options;

    const searchObservations = isCategoryRequested(searchType, 'observations');
    const searchSessions = !hasToolError && isCategoryRequested(searchType, 'sessions');
    const searchPrompts = !hasToolError && isCategoryRequested(searchType, 'prompts');

    let observations: ObservationSearchResult[] = [];
    let sessions: SessionSummarySearchResult[] = [];
    let prompts: UserPromptSearchResult[] = [];

    const baseOptions = { limit, offset, orderBy, project, projects, platformSource, dateRange, ...(viewerSearch && { viewerSearch }) };

    logger.debug('SEARCH', 'SQLiteSearchStrategy: SQLite query', {
      searchType,
      hasQuery: !!query,
      hasDateRange: !!dateRange,
      hasProject: !!project
    });

    const obsOptions = searchObservations ? {
      ...baseOptions, type: obsType, concepts, files, ...(hasToolError === true ? { hasToolError: true } : {}),
    } : null;

    try {
      if (query && this.contextReader) {
        return await this.executeReaderSearch(query, obsOptions, searchSessions, searchPrompts, baseOptions);
      }
      return this.executeSqliteSearch(query, obsOptions, searchSessions, searchPrompts, baseOptions);
    } catch (error) {
      const errorObj = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'SQLiteSearchStrategy: Search failed', {}, errorObj);
      throw errorObj;
    }
  }

  private executeSqliteSearch(
    query: string | undefined,
    obsOptions: Record<string, any> | null,
    searchSessions: boolean,
    searchPrompts: boolean,
    baseOptions: Record<string, any>
  ): StrategySearchResult {
    let observations: ObservationSearchResult[] = [];
    let sessions: SessionSummarySearchResult[] = [];
    let prompts: UserPromptSearchResult[] = [];

    if (obsOptions) {
      observations = this.sessionSearch.searchObservations(query, obsOptions);
    }
    if (searchSessions) {
      sessions = this.sessionSearch.searchSessions(query, baseOptions);
    }
    if (searchPrompts) {
      prompts = this.sessionSearch.searchUserPrompts(query, baseOptions);
    }

    return {
      results: { observations, sessions, prompts },
      usedChroma: false,
      strategy: 'sqlite'
    };
  }

  /**
   * The same legs as executeSqliteSearch, run on the context reader thread.
   * The reader answers one message at a time and enforces its own read
   * deadline, so a pathological query burns its worker, not this one. A read
   * failure (including ContextReadTimeoutError) propagates to the caller, the
   * same contract as the inline legs.
   */
  private async executeReaderSearch(
    query: string,
    obsOptions: Record<string, any> | null,
    searchSessions: boolean,
    searchPrompts: boolean,
    baseOptions: Record<string, any>
  ): Promise<StrategySearchResult> {
    const reader = this.contextReader!;
    const [observations, sessions, prompts] = await Promise.all([
      obsOptions ? reader.searchObservations(query, obsOptions) : Promise.resolve<ObservationSearchResult[]>([]),
      searchSessions ? reader.searchSessions(query, baseOptions) : Promise.resolve<SessionSummarySearchResult[]>([]),
      searchPrompts ? reader.searchUserPrompts(query, baseOptions) : Promise.resolve<UserPromptSearchResult[]>([]),
    ]);

    return {
      results: { observations, sessions, prompts },
      usedChroma: false,
      strategy: 'sqlite'
    };
  }

  findByFile(filePath: string, options: StrategySearchOptions): {
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
  } {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy = 'date_desc', isFolder, hasToolError } = options;
    return this.sessionSearch.findByFile(filePath, {
      limit, offset, project, projects, platformSource, dateRange, orderBy, isFolder,
      ...(hasToolError === true ? { hasToolError: true } : {}),
    });
  }
}
