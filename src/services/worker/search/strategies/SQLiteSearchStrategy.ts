
import {
  StrategySearchOptions,
  StrategySearchResult,
  SEARCH_CONSTANTS,
  isCategoryRequested,
  ObservationSearchResult,
  SessionSummarySearchResult,
  RankedSearchResults
} from '../types.js';
import { SessionSearch } from '../../../sqlite/SessionSearch.js';
import { logger } from '../../../../utils/logger.js';

export class SQLiteSearchStrategy {
  constructor(private sessionSearch: SessionSearch) {}

  async search(options: StrategySearchOptions): Promise<StrategySearchResult> {
    return this.read(options);
  }

  searchRanks(options: StrategySearchOptions): RankedSearchResults {
    return this.read(options, 'rank').results;
  }

  private read(options: StrategySearchOptions): StrategySearchResult;
  private read(options: StrategySearchOptions, projection: 'rank'): StrategySearchResult<RankedSearchResults>;
  private read(options: StrategySearchOptions, projection?: 'rank'): StrategySearchResult<RankedSearchResults> {
    const {
      query,
      searchType = 'all',
      obsType,
      concepts,
      files,
      limit = SEARCH_CONSTANTS.DEFAULT_LIMIT,
      offset = 0,
      project,
      projects,
      platformSource,
      dateRange,
      orderBy = 'date_desc'
    } = options;

    const searchObservations = isCategoryRequested(searchType, 'observations');
    const searchSessions = isCategoryRequested(searchType, 'sessions');
    const searchPrompts = isCategoryRequested(searchType, 'prompts');

    const baseOptions = { limit, offset, orderBy, project, projects, platformSource, dateRange, files, ...(projection && { projection }) };

    logger.debug('SEARCH', 'SQLiteSearchStrategy: SQLite query', {
      searchType,
      hasQuery: !!query,
      hasDateRange: !!dateRange,
      hasProject: !!project
    });

    try {
      return {
        results: {
          observations: searchObservations ? this.sessionSearch.searchObservations(
            query, { ...baseOptions, type: obsType, concepts },
          ) : [],
          sessions: searchSessions ? this.sessionSearch.searchSessions(query, baseOptions) : [],
          prompts: searchPrompts ? this.sessionSearch.searchUserPrompts(query, baseOptions) : [],
        },
        usedVector: false,
        strategy: 'sqlite',
      };
    } catch (error) {
      const errorObj = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'SQLiteSearchStrategy: Search failed', {}, errorObj);
      throw errorObj;
    }
  }

  findByFile(filePath: string, options: StrategySearchOptions): {
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
  } {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy = 'date_desc', isFolder } = options;
    return this.sessionSearch.findByFile(filePath, { limit, offset, project, projects, platformSource, dateRange, orderBy, isFolder });
  }
}
