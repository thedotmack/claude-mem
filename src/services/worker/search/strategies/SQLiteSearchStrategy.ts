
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

export type KeywordSearchReader = Pick<ContextReadWorkerClient, 'searchObservations' | 'searchSessions' | 'searchUserPrompts'>;

export class SQLiteSearchStrategy {
  constructor(private sessionSearch: SessionSearch, private keywordReader: KeywordSearchReader | null = null) {}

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
      return await this.executeSqliteSearch(query, obsOptions, searchSessions, searchPrompts, baseOptions);
    } catch (error) {
      const errorObj = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'SQLiteSearchStrategy: Search failed', {}, errorObj);
      throw errorObj;
    }
  }

  private async executeSqliteSearch(
    query: string | undefined,
    obsOptions: Record<string, any> | null,
    searchSessions: boolean,
    searchPrompts: boolean,
    baseOptions: Record<string, any>
  ): Promise<StrategySearchResult> {
    let observations: ObservationSearchResult[] = [];
    let sessions: SessionSummarySearchResult[] = [];
    let prompts: UserPromptSearchResult[] = [];

    // Fusion and empty-category supplementation run even when Chroma is
    // healthy. Keep their potentially expensive keyword scans on the same
    // reader used by SearchManager's no-Chroma fallback.
    const reader = this.keywordReader;
    if (obsOptions) {
      observations = reader ? await reader.searchObservations(query, obsOptions)
        : this.sessionSearch.searchObservations(query, obsOptions);
    }
    if (searchSessions) {
      sessions = reader ? await reader.searchSessions(query, baseOptions)
        : this.sessionSearch.searchSessions(query, baseOptions);
    }
    if (searchPrompts) {
      prompts = reader ? await reader.searchUserPrompts(query, baseOptions)
        : this.sessionSearch.searchUserPrompts(query, baseOptions);
    }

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
