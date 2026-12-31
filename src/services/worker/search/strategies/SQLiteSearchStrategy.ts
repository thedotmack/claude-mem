
import {
  StrategySearchOptions,
  StrategySearchResult,
  SEARCH_CONSTANTS,
  isCategoryRequested,
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult,
  SearchCategory
} from '../types.js';
import { SessionSearch } from '../../../sqlite/SessionSearch.js';
import { slowContextReadFields, type ContextReadWorkerClient } from '../../../context/ContextReadWorkerClient.js';
import { logger } from '../../../../utils/logger.js';

export type KeywordSearchReader = Pick<ContextReadWorkerClient, 'searchObservations' | 'searchSessions' | 'searchUserPrompts'>
  & Partial<Pick<ContextReadWorkerClient, 'searchObservationsWithMatch' | 'searchSessionsWithMatch'>>;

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
      orderBy = 'date_desc',
      branchScope,
    } = options;

    const searchObservations = isCategoryRequested(searchType, 'observations');
    const searchSessions = !hasToolError && isCategoryRequested(searchType, 'sessions');
    const searchPrompts = !hasToolError && isCategoryRequested(searchType, 'prompts');

    const baseOptions = { limit, offset, orderBy, project, projects, platformSource, dateRange, files, ...(viewerSearch && { viewerSearch }), ...(branchScope && { branchScope }) };

    logger.debug('SEARCH', 'SQLiteSearchStrategy: SQLite query', {
      searchType,
      hasQuery: !!query,
      hasDateRange: !!dateRange,
      hasProject: !!project
    });

    const obsOptions = searchObservations ? {
      ...baseOptions, type: obsType, concepts, ...(hasToolError === true ? { hasToolError: true } : {}),
      ...(options.excludeSuperseded === true && { excludeSuperseded: true }),
    } : null;

    try {
      return await this.executeSqliteSearch(query, obsOptions, searchSessions, searchPrompts, baseOptions);
    } catch (error) {
      const errorObj = error instanceof Error ? error : new Error(String(error));
      const slowRead = slowContextReadFields(errorObj);
      if (slowRead) logger.warn('WORKER', 'SQLiteSearchStrategy: Search failed', slowRead, errorObj);
      else logger.error('WORKER', 'SQLiteSearchStrategy: Search failed', {}, errorObj);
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

    // Fusion and empty-category supplementation run beside a healthy search by
    // meaning. Keep their potentially expensive keyword scans on the same
    // reader used by SearchManager's keyword-only path.
    const reader = this.keywordReader;
    const keywordWidened: Partial<Record<SearchCategory, boolean>> = {};
    let decisionChains: number[][] | undefined;
    const mayWiden = typeof query === 'string'
      && (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token)).length >= 3;
    const read = async <T>(
      category: SearchCategory,
      options: Record<string, any>,
      withMatch: 'searchObservationsWithMatch' | 'searchSessionsWithMatch' | undefined,
      rows: 'searchObservations' | 'searchSessions' | 'searchUserPrompts',
    ): Promise<T[]> => {
      const source: any = reader ?? this.sessionSearch;
      // A one-word subject such as "cache" can carry a decision order too.
      const readDecisions = category === 'observations' && options.orderBy === 'relevance';
      if ((mayWiden || readDecisions) && withMatch && typeof source[withMatch] === 'function') {
        const result = await source[withMatch](query, options);
        if (mayWiden && result.widened) keywordWidened[category] = true;
        if (readDecisions) decisionChains = result.decisionChains;
        return result.rows;
      }
      return await source[rows](query, options);
    };
    if (obsOptions) {
      observations = await read('observations', obsOptions, 'searchObservationsWithMatch', 'searchObservations');
    }
    if (searchSessions) {
      sessions = await read('sessions', baseOptions, 'searchSessionsWithMatch', 'searchSessions');
    }
    if (searchPrompts) {
      prompts = await read('prompts', baseOptions, undefined, 'searchUserPrompts');
    }

    return {
      results: { observations, sessions, prompts },
      usedVector: false,
      strategy: 'sqlite',
      ...(Object.keys(keywordWidened).length > 0 && { keywordWidened }),
      ...(decisionChains && { decisionChains }),
    };
  }

  findByFile(filePath: string, options: StrategySearchOptions): {
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
  } {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy = 'date_desc', isFolder, hasToolError } = options;
    return this.sessionSearch.findByFile(filePath, {
      limit, offset, project, projects, platformSource, dateRange, orderBy, isFolder,
      ...(options.branchScope && { branchScope: options.branchScope }),
      ...(hasToolError === true ? { hasToolError: true } : {}),
    });
  }
}
