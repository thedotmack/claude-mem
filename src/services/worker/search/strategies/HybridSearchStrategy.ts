import type { SessionSearch } from '../../../sqlite/SessionSearch.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import { logger } from '../../../../utils/logger.js';
import { MeaningSearchUnavailableError } from '../errors.js';
import { projectReadKeysFor } from '../project-where-filter.js';
import { SEARCH_CONSTANTS, acceptsSemanticDistance, type StrategySearchOptions } from '../types.js';
import type { VectorSearchHit, VectorSearchSource } from './VectorSearchStrategy.js';

export class HybridSearchStrategy {
  constructor(
    private readonly vectors: VectorSearchSource,
    private readonly sessionStore: SessionStore,
    private readonly sessionSearch: SessionSearch,
    private readonly maxDistance = Infinity,
  ) {}

  async findByFile(filePath: string, options: StrategySearchOptions) {
    const { limit = SEARCH_CONSTANTS.DEFAULT_LIMIT, offset, project, projects, platformSource, dateRange, orderBy, isFolder } = options;
    const readKeys = projectReadKeysFor(this.sessionStore, project, projects);
    const byDate = orderBy === 'date_asc' || orderBy === 'date_desc';
    const filter = {
      limit, offset, projects: readKeys.length > 0 ? readKeys : undefined, platformSource, dateRange, orderBy, isFolder,
    };
    if (byDate) {
      return { ...this.sessionSearch.findByFile(filePath, filter), usedVector: false };
    }

    const allowedIds = this.sessionSearch.findFileObservationIds(filePath, filter);
    if (allowedIds.size === 0) {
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
      const start = Number(offset ?? 0);
      const page = ranked.concat([...remaining]).slice(start, start + Number(limit));
      const usedVector = ranked.length > 0;
      return {
        observations: this.sessionStore.getObservationsByIds(page, { orderBy: 'relevance' }),
        sessions: this.sessionSearch.findFileSessions(filePath, filter),
        usedVector, keywordFallback: !usedVector,
      };
    })();
  }
}
