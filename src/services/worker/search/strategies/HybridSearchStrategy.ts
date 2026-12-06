import type { SessionSearch } from '../../../sqlite/SessionSearch.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import { logger } from '../../../../utils/logger.js';
import { MeaningSearchUnavailableError } from '../errors.js';
import { projectReadKeysFor } from '../project-where-filter.js';
import { SEARCH_CONSTANTS, acceptsSemanticDistance, vectorCandidateCount, type StrategySearchOptions } from '../types.js';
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
    const filter = {
      limit, offset, projects: readKeys.length > 0 ? readKeys : undefined, platformSource, dateRange, orderBy, isFolder,
    };
    let results = this.sessionSearch.findByFile(filePath, filter);
    if (results.observations.length === 0 || orderBy === 'date_asc' || orderBy === 'date_desc') {
      return { ...results, usedVector: false };
    }

    const allowedIds = new Set(results.observations.map(row => row.id));
    const scope = { kinds: ['observation'] as const, allowedIds: new Map([['observation' as const, allowedIds]]) };
    let hits: VectorSearchHit[];
    try {
      hits = await this.vectors.searchByMeaning(filePath, scope, vectorCandidateCount(Number(offset ?? 0), Number(limit)));
    } catch (error) {
      if (!(error instanceof MeaningSearchUnavailableError)) throw error;
      logger.debug('SEARCH', 'Search by meaning unavailable for this file', { timedOut: error.timedOut });
      hits = [];
    }
    // An edit or deletion during embedding can change which rows match the file.
    results = this.sessionSearch.findByFile(filePath, filter);
    const remaining = new Map(results.observations.map(row => [row.id, row]));
    const ranked = hits.flatMap(hit => {
      if (!acceptsSemanticDistance(hit.distance, this.maxDistance)) return [];
      const row = remaining.get(hit.id);
      if (!row) return [];
      remaining.delete(hit.id);
      return [row];
    });
    const unranked = [...remaining.values()];
    if (ranked.length === 0) unranked.sort((a, b) => b.created_at_epoch - a.created_at_epoch || b.id - a.id);
    return { ...results, observations: [...ranked, ...unranked].slice(0, limit), usedVector: ranked.length > 0 };
  }
}
