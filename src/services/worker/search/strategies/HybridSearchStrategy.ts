import type { SessionSearch } from '../../../sqlite/SessionSearch.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import { logger } from '../../../../utils/logger.js';
import { MeaningSearchUnavailableError } from '../errors.js';
import { projectReadKeysFor } from '../project-where-filter.js';
import {
  SEARCH_CONSTANTS, acceptsSemanticDistance,
  type ObservationSearchResult, type SessionSummarySearchResult, type StrategySearchOptions,
} from '../types.js';
import type { VectorSearchHit, VectorSearchSource } from './VectorSearchStrategy.js';

/** A page number SQLite can use, or NaN for a blank, boolean or non-numeric value. */
function pageNumber(value: unknown): number {
  return typeof value === 'boolean' || (typeof value === 'string' && value.trim() === '') ? NaN : Number(value);
}

export class HybridSearchStrategy {
  constructor(
    private readonly vectors: VectorSearchSource,
    private readonly sessionStore: SessionStore,
    private readonly sessionSearch: SessionSearch,
    private readonly maxDistance = Infinity,
  ) {}

  async findByFile(filePath: string, options: StrategySearchOptions): Promise<{
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
    usedVector: boolean;
    keywordFallback?: boolean;
  }> {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy, isFolder, hasToolError } = options;
    // Resolved once: the lookup that decides which rows match the file and the
    // hydration read the same projects.
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const filter = {
      limit, offset, projects: readKeys.length > 0 ? readKeys : undefined, platformSource, dateRange, orderBy, isFolder,
      ...(options.branchScope && { branchScope: options.branchScope }),
      ...(hasToolError === true && { hasToolError: true }),
    };

    // SQLite serves explicit date-ordered pages without waiting on the search
    // model, and reports a malformed limit or offset as it always has.
    const pageLimit = pageNumber(limit);
    const requestedOffset = pageNumber(offset ?? 0);
    if (orderBy === 'date_asc' || orderBy === 'date_desc'
      || !Number.isSafeInteger(pageLimit) || pageLimit < 0 || !Number.isSafeInteger(requestedOffset)) {
      return { ...this.sessionSearch.findByFile(filePath, filter), usedVector: false };
    }
    if (pageLimit === 0) return { observations: [], sessions: [], usedVector: false };
    // A negative offset reads from the start, as SQLite's OFFSET does.
    const pageStart = Math.max(0, requestedOffset);

    const allowedIds = this.sessionSearch.findFileObservationIds(filePath, filter);
    // Ranking only permutes the matching rows, so a page past the end stays empty.
    if (allowedIds.size <= pageStart) {
      return { observations: [], sessions: this.sessionSearch.findFileSessions(filePath, filter), usedVector: false };
    }
    const scope = { kinds: ['observation'] as const, allowedIds: new Map([['observation' as const, allowedIds]]) };
    let hits: VectorSearchHit[];
    try {
      hits = await this.vectors.searchByMeaning(filePath, scope, allowedIds.size);
    } catch (error) {
      if (!(error instanceof MeaningSearchUnavailableError)) throw error;
      logger.debug('SEARCH', 'Search by meaning unavailable for this file', { timedOut: error.timedOut });
      hits = [];
    }
    return this.sessionStore.db.transaction(() => {
      // An edit during embedding can change the scope. Recheck it in the same
      // SQLite snapshot used to load the page.
      const remaining = this.sessionSearch.findFileObservationIds(filePath, filter);
      const ranked: number[] = [];
      for (const hit of hits) {
        if (acceptsSemanticDistance(hit.distance, this.maxDistance) && remaining.delete(hit.id)) ranked.push(hit.id);
      }
      const page = ranked.concat([...remaining]).slice(pageStart, pageStart + pageLimit);
      const usedVector = ranked.length > 0;
      return {
        observations: this.sessionStore.getObservationsByIds(page, { orderBy: 'relevance', omitMetadata: true }),
        sessions: this.sessionSearch.findFileSessions(filePath, filter),
        usedVector, keywordFallback: !usedVector,
      };
    })();
  }
}
