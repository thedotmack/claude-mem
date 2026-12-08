
import {
  StrategySearchOptions,
  SEARCH_CONSTANTS,
  ObservationSearchResult,
  SessionSummarySearchResult
} from '../types.js';
import { ChromaSync } from '../../../sync/ChromaSync.js';
import { SessionStore } from '../../../sqlite/SessionStore.js';
import { SessionSearch } from '../../../sqlite/SessionSearch.js';
import { logger } from '../../../../utils/logger.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { buildProjectWhereFilter, projectReadKeysFor } from '../project-where-filter.js';

export class HybridSearchStrategy {
  constructor(
    private chromaSync: ChromaSync,
    private sessionStore: SessionStore,
    private sessionSearch: SessionSearch
  ) {}

  async findByFile(
    filePath: string,
    options: StrategySearchOptions
  ): Promise<{
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
    usedChroma: boolean;
  }> {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy, isFolder, hasToolError } = options;
    // The keys SearchManager scopes by, resolved once: the SQLite lookup that
    // decides which rows match the file, the Chroma ranking and the hydration
    // all read the same projects.
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const projectScope = readKeys.length > 0 ? { projects: readKeys } : {};
    const baseFilters = {
      ...projectScope, platformSource, dateRange, orderBy, isFolder,
      ...(hasToolError === true ? { hasToolError: true } : {}),
    };

    logger.debug('SEARCH', 'HybridSearchStrategy: findByFile', { filePath });

    // SQLite directly serves explicit date-ordered pages without waiting on or
    // failing with an unrelated embedding service.
    if (orderBy === 'date_asc' || orderBy === 'date_desc') {
      const metadataResults = this.sessionSearch.findByFile(filePath, { ...baseFilters, limit, offset });
      return { observations: metadataResults.observations, sessions: metadataResults.sessions, usedChroma: false };
    }

    const requestedLimit = typeof limit === 'boolean' ? NaN : Number(limit);
    const requestedOffset = typeof offset === 'boolean' ? NaN : Number(offset ?? 0);
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 0 || !Number.isSafeInteger(requestedOffset)) {
      const metadataResults = this.sessionSearch.findByFile(filePath, { ...baseFilters, limit, offset });
      return { observations: metadataResults.observations, sessions: metadataResults.sessions, usedChroma: false };
    }

    const pageLimit = requestedLimit;
    const pageOffset = Math.max(0, requestedOffset);
    if (pageLimit === 0) {
      return { observations: [], sessions: [], usedChroma: false };
    }
    const pageEnd = pageOffset + pageLimit;

    const metadataResults = this.sessionSearch.findByFile(filePath, { ...baseFilters, limit: pageEnd, offset: 0 });
    const sessions = pageOffset === 0 && metadataResults.sessions.length <= pageEnd
      ? metadataResults.sessions
      : metadataResults.sessions.slice(pageOffset, pageEnd);
    if (metadataResults.observations.length === 0) {
      return { observations: [], sessions, usedChroma: false };
    }

    return await this.rankAndHydrateForFile(
      filePath,
      metadataResults.observations,
      { pageOffset, pageLimit, pageEnd, readKeys, platformSource, orderBy, baseFilters, hasToolError },
      sessions,
    );
  }

  private async rankAndHydrateForFile(
    filePath: string,
    fallbackObservations: ObservationSearchResult[],
    options: {
      pageOffset: number;
      pageLimit: number;
      pageEnd: number;
      readKeys: string[];
      platformSource?: string;
      orderBy?: StrategySearchOptions['orderBy'];
      baseFilters: Record<string, unknown>;
      hasToolError?: boolean;
    },
    sessions: SessionSummarySearchResult[]
  ): Promise<{ observations: ObservationSearchResult[]; sessions: SessionSummarySearchResult[]; usedChroma: boolean }> {
    const chromaResults = await this.chromaSync.queryChroma(
      filePath,
      SEARCH_CONSTANTS.CHROMA_BATCH_SIZE,
      // Ranks across the project scope; SQLite verifies which candidates match the file.
      this.buildObservationWhereFilter(options.readKeys, options.platformSource)
    );

    const metadataIds = fallbackObservations.map(obs => obs.id);
    const matchedIds = new Set(metadataIds);
    if (fallbackObservations.length >= options.pageEnd && chromaResults.ids.length > 0) {
      const unseenIds = [...new Set(chromaResults.ids.filter(id => !matchedIds.has(id)))];
      if (unseenIds.length > 0) {
        const verified = this.sessionSearch.findByFile(filePath, options.baseFilters, unseenIds);
        for (const obs of verified.observations) {
          matchedIds.add(obs.id);
        }
      }
    }

    const rankedIds = this.intersectWithRanking(matchedIds, chromaResults.ids);

    if (rankedIds.length > 0) {
      const rankedSet = new Set(rankedIds);
      for (const id of metadataIds) {
        if (!rankedSet.has(id)) {
          rankedSet.add(id);
          rankedIds.push(id);
        }
      }

      const pageIds = rankedIds.slice(options.pageOffset, options.pageEnd);
      if (pageIds.length === 0) {
        return { observations: [], sessions, usedChroma: true };
      }

      const observations = this.sessionStore.getObservationsByIds(pageIds, {
        orderBy: 'relevance',
        limit: options.pageLimit,
        ...(options.readKeys.length > 0 ? { projects: options.readKeys } : {}),
        platformSource: options.platformSource,
        ...(options.hasToolError === true ? { hasToolError: true } : {}),
        omitMetadata: true
      });
      const rankById = new Map(pageIds.map((id, index) => [id, index]));
      observations.sort((a, b) => (rankById.get(a.id) ?? -1) - (rankById.get(b.id) ?? -1));

      return { observations, sessions, usedChroma: true };
    }

    return {
      observations: this.sortMetadataFallback(fallbackObservations, options.pageOffset, options.pageLimit, options.orderBy),
      sessions,
      usedChroma: false
    };
  }

  private sortMetadataFallback(
    observations: ObservationSearchResult[],
    offset: number,
    limit: number,
    orderBy: StrategySearchOptions['orderBy'] = 'date_desc'
  ): ObservationSearchResult[] {
    const sorted = [...observations].sort((a, b) => {
      const epochDelta = a.created_at_epoch - b.created_at_epoch;
      if (epochDelta !== 0) {
        return orderBy === 'date_asc' ? epochDelta : -epochDelta;
      }
      const idDelta = a.id - b.id;
      return orderBy === 'date_asc' ? idDelta : -idDelta;
    });
    return sorted.slice(offset, offset + limit);
  }

  private buildObservationWhereFilter(readKeys: string[], platformSource?: string): Record<string, any> {
    const filters: Array<Record<string, any>> = [{ doc_type: 'observation' }];
    if (readKeys.length > 0) {
      filters.push(buildProjectWhereFilter(readKeys));
    }
    if (platformSource) {
      filters.push({ platform_source: normalizePlatformSource(platformSource) });
    }
    return filters.length === 1 ? filters[0] : { $and: filters };
  }

  private intersectWithRanking(matchedIds: ReadonlySet<number>, chromaIds: number[]): number[] {
    const rankedIds: number[] = [];
    const seen = new Set<number>();

    for (const chromaId of chromaIds) {
      if (matchedIds.has(chromaId) && !seen.has(chromaId)) {
        seen.add(chromaId);
        rankedIds.push(chromaId);
      }
    }

    return rankedIds;
  }
}
